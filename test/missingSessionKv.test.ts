import { describe, expect, it, vi } from "vitest";
import { handleFetch } from "../worker/app.ts";
import { createSessionToken } from "../worker/auth.ts";
import { MemoryScopeLockRepo } from "../worker/db.ts";
import type { WorkerEnv } from "../worker/routes.ts";
import { memoryDenylist } from "./helpers/sessionDenylist.ts";
import { cachedSessions } from "./helpers/sessionCache.ts";

describe("Sessions without a KV binding", () => {
  it("allows Pi sign-in, authenticated reads, and cookie logout", async () => {
    const repo = new MemoryScopeLockRepo();
    const env: WorkerEnv = { SESSION_SECRET: "test-secret", ALLOW_LOCAL_SANDBOX_AUTH: "false" };
    const fetcher: typeof fetch = async () => Response.json({ uid: "pi_uid_42", username: "pioneer_real" });
    const call = (path: string, init: RequestInit = {}, target = env) =>
      handleFetch(new Request("https://scopelock.test" + path, init), target, { repo, fetcher });

    const login = await call("/api/auth/pi", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ accessToken: "valid_pi_token" }),
    });
    expect(login.status).toBe(200);
    const { sessionToken, user } = (await login.json()) as { sessionToken: string; user: { id: string; username: string } };
    const cookie = "scopelock_session=" + sessionToken;

    const me = await call("/api/auth/me", { headers: { Cookie: cookie } });
    expect(me.status).toBe(200);
    expect(((await me.json()) as { user: { id: string } }).user.id).toBe(user.id);
    expect((await call("/api/jobs", { headers: { Authorization: "Bearer " + sessionToken } })).status).toBe(200);
    expect((await call("/api/jobs", { headers: { Cookie: cookie } })).status).toBe(200);
    expect(cachedSessions.size).toBe(0);

    expect((await call("/api/jobs", { headers: { Authorization: "Bearer invalid" } })).status).toBe(401);
    const expired = await createSessionToken({ id: user.id, piUid: "pi_uid_42", username: user.username }, "test-secret");
    const now = Date.now();
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(now + 8 * 24 * 60 * 60 * 1000);
      expect((await call("/api/jobs", { headers: { Authorization: "Bearer " + expired } })).status).toBe(401);
    } finally {
      vi.useRealTimers();
    }

    const logout = await call("/api/auth/logout", { method: "POST", headers: { Cookie: cookie } });
    expect(logout.status).toBe(200);
    const cleared = logout.headers.getSetCookie();
    expect(cleared.length).toBeGreaterThan(0);
    expect(cleared.every((value) => value.includes("Max-Age=0"))).toBe(true);
    expect(await (await call("/api/auth/me")).json()).toEqual({ user: null });
    expect((await call("/api/jobs")).status).toBe(401);

    // Adding the binding enables server-side revocation.
    const bound: WorkerEnv = { ...env, SESSION_DENYLIST: memoryDenylist() };
    expect((await call("/api/jobs", { headers: { Cookie: cookie } }, bound)).status).toBe(200);
    expect((await call("/api/auth/logout", { method: "POST", headers: { Cookie: cookie } }, bound)).status).toBe(200);
    expect((await call("/api/jobs", { headers: { Cookie: cookie } }, bound)).status).toBe(401);
  });

  it("allows sandbox sign-in and logout without a KV binding", async () => {
    const repo = new MemoryScopeLockRepo();
    const env: WorkerEnv = { SESSION_SECRET: "test-secret", ALLOW_LOCAL_SANDBOX_AUTH: "true" };
    const login = await handleFetch(new Request("https://scopelock.test/api/auth/demo", { method: "POST", body: "{}" }), env, { repo });
    expect(login.status).toBe(200);
    const { sessionToken } = (await login.json()) as { sessionToken: string };
    const headers = { Authorization: "Bearer " + sessionToken };
    expect((await handleFetch(new Request("https://scopelock.test/api/jobs", { headers }), env, { repo })).status).toBe(200);
    const logout = await handleFetch(new Request("https://scopelock.test/api/auth/logout", { method: "POST", headers }), env, { repo });
    expect(logout.status).toBe(200);
  });
});
