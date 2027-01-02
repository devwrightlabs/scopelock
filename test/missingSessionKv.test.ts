import { describe, expect, it, vi } from "vitest";
import { handleFetch } from "../worker/app.ts";
import { createSessionToken } from "../worker/auth.ts";
import { MemoryScopeLockRepo } from "../worker/db.ts";
import type { WorkerEnv } from "../worker/routes.ts";
import { memoryDenylist } from "./helpers/sessionDenylist.ts";
import { cachedSessions } from "./helpers/sessionCache.ts";

declare const process: { env: Record<string, string | undefined> };

describe("Sessions without a KV binding", () => {
  it("no binding with SESSION_REVOCATION off falls back to signed sessions", async () => {
    const repo = new MemoryScopeLockRepo();
    const env: WorkerEnv = { SESSION_SECRET: "test-secret", ALLOW_LOCAL_SANDBOX_AUTH: "false", SESSION_REVOCATION: process.env.SESSION_REVOCATION };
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

    const health = await call("/api/health");
    expect(health.status).toBe(200);
    expect(await health.json()).toMatchObject({ revocation: "off" });
  });

  it("allows sandbox sign-in and logout without a KV binding when revocation is off", async () => {
    const repo = new MemoryScopeLockRepo();
    const env: WorkerEnv = { SESSION_SECRET: "test-secret", ALLOW_LOCAL_SANDBOX_AUTH: "true", SESSION_REVOCATION: process.env.SESSION_REVOCATION };
    const login = await handleFetch(new Request("https://scopelock.test/api/auth/demo", { method: "POST", body: "{}" }), env, { repo });
    expect(login.status).toBe(200);
    const { sessionToken } = (await login.json()) as { sessionToken: string };
    const headers = { Authorization: "Bearer " + sessionToken };
    expect((await handleFetch(new Request("https://scopelock.test/api/jobs", { headers }), env, { repo })).status).toBe(200);
    const logout = await handleFetch(new Request("https://scopelock.test/api/auth/logout", { method: "POST", headers }), env, { repo });
    expect(logout.status).toBe(200);
  });

  it("no binding and no flag fails closed with 503", async () => {
    expect(process.env.SESSION_REVOCATION).toBe("off");
    const repo = new MemoryScopeLockRepo();
    const user = await repo.upsertUser("pi_uid_42", "pioneer_real");
    const token = await createSessionToken(user, "test-secret");
    const fetcher = vi.fn<typeof fetch>(async () => Response.json({ uid: "pi_uid_42", username: "pioneer_real" }));

    for (const flag of [undefined, "", "on", "OFF"]) {
      const env: WorkerEnv = {
        SESSION_SECRET: "test-secret",
        ALLOW_LOCAL_SANDBOX_AUTH: "true",
        ...(flag === undefined ? {} : { SESSION_REVOCATION: flag }),
      };
      const call = (path: string, init: RequestInit = {}) =>
        handleFetch(new Request("https://scopelock.test" + path, init), env, { repo, fetcher });
      const post = (body: unknown, headers: Record<string, string> = {}) => ({
        method: "POST",
        headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify(body),
      });

      expect((await call("/api/auth/pi", post({ accessToken: "valid_pi_token" }))).status).toBe(503);
      expect((await call("/api/auth/demo", post({}))).status).toBe(503);
      const bearer = { Authorization: "Bearer " + token };
      expect((await call("/api/jobs", { headers: bearer })).status).toBe(503);
      expect((await call("/api/jobs", { headers: { Cookie: "scopelock_session=" + token } })).status).toBe(503);
      expect((await call("/api/auth/me", { headers: bearer })).status).toBe(503);
      const logout = await call("/api/auth/logout", post({}, bearer));
      expect(logout.status).toBe(503);
      expect(logout.headers.getSetCookie()).toEqual([]);

    }
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("health reports kv-missing when there is no binding and no off flag", async () => {
    const repo = new MemoryScopeLockRepo();
    for (const flag of [undefined, "", "on", "OFF"]) {
      const env: WorkerEnv = {
        SESSION_SECRET: "test-secret",
        ...(flag === undefined ? {} : { SESSION_REVOCATION: flag }),
      };
      const health = await handleFetch(new Request("https://scopelock.test/api/health"), env, { repo });
      expect(health.status).toBe(200);
      expect(await health.json()).toMatchObject({ revocation: "kv-missing" });
    }
  });

  it("binding present enforces revocation even when SESSION_REVOCATION is off", async () => {
    for (const flag of [undefined, "off"]) {
      cachedSessions.clear();
      const repo = new MemoryScopeLockRepo();
      const kv = memoryDenylist();
      const env: WorkerEnv = {
        SESSION_SECRET: "test-secret",
        ALLOW_LOCAL_SANDBOX_AUTH: "true",
        SESSION_DENYLIST: kv,
        ...(flag === undefined ? {} : { SESSION_REVOCATION: flag }),
      };
      const call = (path: string, init: RequestInit = {}) =>
        handleFetch(new Request("https://scopelock.test" + path, init), env, { repo });
      const login = await call("/api/auth/demo", { method: "POST", body: "{}" });
      expect(login.status).toBe(200);
      const { sessionToken } = (await login.json()) as { sessionToken: string };
      const headers = { Authorization: "Bearer " + sessionToken };

      expect(await (await call("/api/health")).json()).toMatchObject({ revocation: "kv" });
      expect((await call("/api/jobs", { headers })).status).toBe(200);
      expect((await call("/api/auth/logout", { method: "POST", headers })).status).toBe(200);
      expect(kv.entries.size).toBe(1);
      expect((await call("/api/jobs", { headers })).status).toBe(401);
      expect(await (await call("/api/auth/me", { headers: { Cookie: "scopelock_session=" + sessionToken } })).json()).toEqual({ user: null });
    }
  });

});
