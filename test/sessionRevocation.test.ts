import { createHmac } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { handleFetch } from "../worker/app.ts";
import { createSessionToken, verifySessionToken } from "../worker/auth.ts";
import { MemoryScopeLockRepo } from "../worker/db.ts";
import type { WorkerEnv } from "../worker/routes.ts";
import { sha256Hex } from "../worker/shield.ts";
import { memoryDenylist } from "./helpers/sessionDenylist.ts";
import { cachedSessions, memoryCache } from "./helpers/sessionCache.ts";
import { build } from "esbuild";

const SECRET = "test-secret";

function payload(token: string) {
  return JSON.parse(Buffer.from(token.split(".")[0], "base64url").toString()) as {
    sub: string;
    jti?: string;
    exp: number;
  };
}

function signed(data: Record<string, unknown>): string {
  const body = Buffer.from(JSON.stringify(data)).toString("base64url");
  return body + "." + createHmac("sha256", SECRET).update(body).digest("base64url");
}

async function setup() {
  const repo = new MemoryScopeLockRepo();
  const kv = memoryDenylist();
  const env: WorkerEnv = {
    ALLOW_LOCAL_SANDBOX_AUTH: "true",
    SESSION_SECRET: SECRET,
    SESSION_DENYLIST: kv,
  };
  const call = (path: string, init: RequestInit = {}, target = env) =>
    handleFetch(new Request("https://scopelock.test" + path, init), target, { repo });
  const login = async () => {
    const res = await call("/api/auth/demo", {
      method: "POST",
      body: JSON.stringify({ username: "pioneer_homeowner" }),
    });
    expect(res.status).toBe(200);
    return ((await res.json()) as { sessionToken: string }).sessionToken;
  };
  const jobs = (token: string, target = env) =>
    call("/api/jobs", { headers: { Authorization: "Bearer " + token } }, target);
  const cookieJobs = (token: string) =>
    call("/api/jobs", { headers: { Cookie: "scopelock_session=" + encodeURIComponent(token) } });
  return { repo, kv, env, call, login, jobs, cookieJobs };
}

afterEach(() => {
  vi.useRealTimers();
});

// Cloudflare KV is eventually consistent: a revoked session can remain readable
// in another location for up to about 60 seconds after logout.
describe("Server-side session revocation", () => {
  it("stores the logout session ID for its remaining lifetime and rejects that session with 401", async () => {
    const s = await setup();
    const token = await s.login();
    const other = await s.login();
    const session = payload(token);
    expect(session.jti).toBeTruthy();
    expect(payload(other).jti).not.toBe(session.jti);
    expect((await s.jobs(token)).status).toBe(200);

    const now = Date.now();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now + 2 * 24 * 60 * 60 * 1000);

    const logout = await s.call("/api/auth/logout", {
      method: "POST",
      headers: { Authorization: "Bearer " + token, Cookie: "scopelock_session=" + token },
    });
    expect(logout.status).toBe(200);
    expect([...s.kv.entries.keys()]).toEqual(["revoked:" + session.jti]);
    expect(s.kv.entries.get("revoked:" + session.jti)?.ttl).toBe(Math.ceil((session.exp - Date.now()) / 1000));

    expect((await s.jobs(token)).status).toBe(401);
    expect((await s.cookieJobs(token)).status).toBe(401);
    const me = await s.call("/api/auth/me", { headers: { Authorization: "Bearer " + token } });
    expect(await me.json()).toEqual({ user: null });
    expect((await s.jobs(other)).status).toBe(200);

    // Retrying logout must keep the original expiration.
    vi.setSystemTime(Date.now() + 1000);
    expect((await s.call("/api/auth/logout", { method: "POST", headers: { Authorization: "Bearer " + token } })).status).toBe(200);
    expect(s.kv.entries.get("revoked:" + session.jti)?.ttl).toBe(Math.ceil((session.exp - (now + 2 * 24 * 60 * 60 * 1000)) / 1000));

    vi.setSystemTime(session.exp + 1000);
    expect(await s.kv.get("revoked:" + session.jti)).toBeNull();
    expect(await verifySessionToken(token, SECRET)).toBeNull();
    expect((await s.jobs(token)).status).toBe(401);
  });

  it("returns 401 for a session ID written directly to the denylist", async () => {
    const s = await setup();
    const token = await s.login();
    await s.kv.put("revoked:" + payload(token).jti, "1", { expirationTtl: 3600 });
    expect((await s.jobs(token)).status).toBe(401);
  });

  it("revokes cookie-only sessions and both legacy and partitioned cookies", async () => {
    const s = await setup();
    const legacyCookie = await s.login();
    const partitionedCookie = await s.login();
    const logout = await s.call("/api/auth/logout", {
      method: "POST",
      headers: { Cookie: "scopelock_session=" + legacyCookie + "; other=1; scopelock_session=" + partitionedCookie },
    });
    expect(logout.status).toBe(200);
    expect((await s.jobs(legacyCookie)).status).toBe(401);
    expect((await s.jobs(partitionedCookie)).status).toBe(401);
  });

  it("supports and revokes tokens issued before session IDs, using the KV minimum TTL near expiry", async () => {
    const s = await setup();
    const user = await s.repo.upsertUser("legacy_uid", "legacy");
    const token = signed({ sub: user.id, piUid: user.piUid, username: user.username, exp: Date.now() + 20_000 });
    expect((await s.jobs(token)).status).toBe(200);
    expect((await s.call("/api/auth/logout", { method: "POST", headers: { Cookie: "scopelock_session=" + token } })).status).toBe(200);
    const key = "revoked:legacy-" + (await sha256Hex(token));
    expect([...s.kv.entries.keys()]).toEqual([key]);
    expect(s.kv.entries.get(key)?.ttl).toBe(60);
    expect((await s.jobs(token)).status).toBe(401);
  });

  it("does not write invalid or expired tokens to the denylist", async () => {
    const s = await setup();
    const user = await s.repo.upsertUser("expired_uid", "expired");
    const expired = signed({ sub: user.id, jti: "expired", exp: Date.now() - 1000 });
    const valid = await createSessionToken(user, SECRET);
    for (const token of ["invalid", expired, valid + "x"]) {
      const res = await s.call("/api/auth/logout", { method: "POST", headers: { Authorization: "Bearer " + token } });
      expect(res.status).toBe(200);
    }
    expect(s.kv.entries.size).toBe(0);
  });

  it("fails closed when KV is unavailable and keeps cookies so logout can be retried", async () => {
    const s = await setup();
    const token = await s.login();
    const headers = { Authorization: "Bearer " + token };
    const unavailable: WorkerEnv[] = [
      { ...s.env, SESSION_DENYLIST: undefined },
      {
        ...s.env,
        SESSION_DENYLIST: {
          get: async () => { throw new Error("KV read failed"); },
          put: async () => { throw new Error("KV write failed"); },
        },
      },
      {
        ...s.env,
        SESSION_DENYLIST: {
          get: (key) => s.kv.get(key),
          put: async () => { throw new Error("KV write failed"); },
        },
      },
    ];
    for (const env of unavailable) {
      const logout = await s.call("/api/auth/logout", { method: "POST", headers }, env);
      expect(logout.status).toBe(503);
      expect(logout.headers.getSetCookie()).toEqual([]);
    }
    for (const env of unavailable.slice(0, 2)) {
      expect((await s.jobs(token, env)).status).toBe(503);
      expect((await s.call("/api/auth/me", { headers }, env)).status).toBe(503);
    }
    expect((await s.call("/api/auth/demo", { method: "POST", body: "{}" }, unavailable[0])).status).toBe(503);
    expect((await s.call("/api/auth/logout", { method: "POST", headers })).status).toBe(200);
    expect((await s.jobs(token)).status).toBe(401);
  });

  it("revokes sessions using the Cloudflare KV runtime", async () => {
    const mf = new Miniflare(
      convertV4MiniflareOptions({
        modules: true,
        script: "export default { fetch() { return new Response('ok'); } }",
        kvNamespaces: ["SESSION_DENYLIST"],
        compatibilityDate: "2025-04-01",
      })
    );
    try {
      const s = await setup();
      const kv = await mf.getKVNamespace("SESSION_DENYLIST");
      s.env.SESSION_DENYLIST = kv;
      const token = await s.login();
      const headers = { Authorization: "Bearer " + token };
      expect((await s.jobs(token)).status).toBe(200);
      expect((await s.call("/api/auth/logout", { method: "POST", headers })).status).toBe(200);
      expect((await s.jobs(token)).status).toBe(401);
      const list = await kv.list();
      expect(list.keys).toHaveLength(1);
      expect(list.keys[0].name).toBe("revoked:" + payload(token).jti);
      const expiration = list.keys[0].expiration ?? 0;
      expect(Math.abs(expiration - Math.ceil(payload(token).exp / 1000))).toBeLessThanOrEqual(2);
    } finally {
      await mf.dispose();
    }
  });

  it("reads KV exactly once for 10 requests in one session and refreshes after 60 seconds", async () => {
    const s = await setup();
    const token = await s.login();
    const reads = vi.spyOn(s.kv, "get");
    const now = Date.now();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);

    for (let i = 0; i < 10; i++) {
      const res = i % 2 === 0 ? await s.jobs(token) : await s.cookieJobs(token);
      expect(res.status).toBe(200);
    }
    expect(reads).toHaveBeenCalledTimes(1);
    expect(cachedSessions.size).toBe(1);
    const [cacheUrl, cached] = [...cachedSessions.entries()][0];
    expect(cacheUrl).not.toContain(token);
    expect(cached.headers.get("Cache-Control")).toBe("public, max-age=60");

    const other = await s.login();
    expect((await s.jobs(other)).status).toBe(200);
    expect(reads).toHaveBeenCalledTimes(2);

    vi.setSystemTime(now + 59_999);
    expect((await s.jobs(token)).status).toBe(200);
    expect(reads).toHaveBeenCalledTimes(2);

    vi.setSystemTime(now + 60_000);
    expect((await s.jobs(token)).status).toBe(200);
    expect((await s.jobs(token)).status).toBe(200);
    expect(reads).toHaveBeenCalledTimes(3);
  });

  it("writes to KV before deleting the cached session on logout", async () => {
    const s = await setup();
    const token = await s.login();
    const other = await s.login();
    expect((await s.jobs(token)).status).toBe(200);
    expect((await s.jobs(other)).status).toBe(200);

    const writtenBeforeDelete: boolean[] = [];
    const remove = vi.spyOn(memoryCache, "delete");
    remove.mockImplementation(async (request) => {
      writtenBeforeDelete.push(s.kv.entries.has("revoked:" + payload(token).jti));
      const key = typeof request === "string" ? request : request instanceof URL ? request.href : request.url;
      return cachedSessions.delete(key);
    });
    try {
      const logout = await s.call("/api/auth/logout", {
        method: "POST",
        headers: { Authorization: "Bearer " + token },
      });
      expect(logout.status).toBe(200);
      expect(writtenBeforeDelete).toEqual([true]);
      expect(cachedSessions.size).toBe(1);
      expect((await s.jobs(token)).status).toBe(401);
      expect((await s.jobs(other)).status).toBe(200);
      expect(cachedSessions.size).toBe(1);
    } finally {
      remove.mockRestore();
    }
  });

  it("allows logout to retry if deleting the cached session fails", async () => {
    const s = await setup();
    const token = await s.login();
    const headers = { Authorization: "Bearer " + token };
    expect((await s.jobs(token)).status).toBe(200);
    const remove = vi.spyOn(memoryCache, "delete").mockRejectedValueOnce(new Error("cache failed"));
    try {
      expect((await s.call("/api/auth/logout", { method: "POST", headers })).status).toBe(503);
    } finally {
      remove.mockRestore();
    }
    expect((await s.call("/api/auth/logout", { method: "POST", headers })).status).toBe(200);
    expect(cachedSessions.size).toBe(0);
    expect((await s.jobs(token)).status).toBe(401);
  });

  it("does not cache an active result when logout overlaps the KV read", async () => {
    const s = await setup();
    const token = await s.login();
    const original = s.kv.get.bind(s.kv);
    let release!: () => void;
    let started!: () => void;
    const waiting = new Promise<void>((resolve) => { started = resolve; });
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const read = vi.spyOn(s.kv, "get").mockImplementationOnce(async (key) => {
      const value = await original(key);
      started();
      await gate;
      return value;
    });
    try {
      const pending = s.jobs(token);
      await waiting;
      expect((await s.call("/api/auth/logout", {
        method: "POST",
        headers: { Authorization: "Bearer " + token },
      })).status).toBe(200);
      release();
      expect((await pending).status).toBe(401);
      expect(cachedSessions.size).toBe(0);
    } finally {
      release();
      read.mockRestore();
    }
  });

  it("uses caches.default in the Cloudflare Workers runtime", async () => {
    const bundle = await build({
      stdin: {
        contents: [
          'import { isSessionRevoked, revokeRequestSessions } from "./worker/sessionRevocation.ts";',
          'import { verifySessionToken } from "./worker/auth.ts";',
          "export default { async fetch(request, env) {",
          '  if (new URL(request.url).pathname === "/logout") {',
          "    await revokeRequestSessions(request, env, env.SESSION_SECRET);",
          "    return Response.json({ ok: true });",
          "  }",
          '  const token = request.headers.get("Authorization").slice(7);',
          "  const session = await verifySessionToken(token, env.SESSION_SECRET);",
          "  return Response.json({ revoked: await isSessionRevoked(env, token, session.jti) });",
          "} };",
        ].join("\n"),
        resolveDir: process.cwd(),
        loader: "ts",
      },
      bundle: true,
      write: false,
      format: "esm",
      platform: "browser",
    });
    const mf = new Miniflare(convertV4MiniflareOptions({
      modules: true,
      script: bundle.outputFiles[0].text,
      kvNamespaces: ["SESSION_DENYLIST"],
      bindings: { SESSION_SECRET: SECRET },
      compatibilityDate: "2025-04-01",
    }));
    try {
      const token = await createSessionToken({ id: "u1", piUid: "p1", username: "pioneer" }, SECRET);
      const headers = { Authorization: "Bearer " + token };
      const kv = await mf.getKVNamespace("SESSION_DENYLIST");
      const check = async () => (await (await mf.dispatchFetch("https://scopelock.test/", { headers })).json()) as { revoked: boolean };
      expect((await check()).revoked).toBe(false);
      await kv.put("revoked:" + payload(token).jti, "1");
      // The previous "not revoked" result is still cached.
      expect((await check()).revoked).toBe(false);
      expect((await mf.dispatchFetch("https://scopelock.test/logout", { method: "POST", headers })).status).toBe(200);
      expect((await check()).revoked).toBe(true);
    } finally {
      await mf.dispose();
    }
  });
});
