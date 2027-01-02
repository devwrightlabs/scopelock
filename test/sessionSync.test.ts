import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handleFetch } from "../worker/app.ts";
import { MemoryScopeLockRepo } from "../worker/db.ts";
import type { WorkerEnv } from "../worker/routes.ts";

function cookieJar() {
  const jar = new Map<string, string>();
  return {
    jar,
    document: {
      get cookie() {
        return [...jar].map(([k, v]) => k + "=" + v).join("; ");
      },
      set cookie(value: string) {
        const [pair, ...attrs] = value.split(";").map((s) => s.trim());
        const [name, v] = pair.split("=");
        if (attrs.some((a) => a.toLowerCase() === "max-age=0")) jar.delete(name);
        else jar.set(name, v ?? "");
      },
    },
  };
}

let cookies: ReturnType<typeof cookieJar>;

beforeEach(() => {
  vi.resetModules();
  cookies = cookieJar();
  const browser = {};
  for (const area of ["localStorage", "sessionStorage"]) {
    Object.defineProperty(browser, area, {
      get() {
        throw new DOMException("Storage blocked", "SecurityError");
      },
    });
  }
  vi.stubGlobal("window", browser);
  vi.stubGlobal("document", cookies.document);
  vi.stubGlobal("location", { protocol: "https:" });
  vi.stubGlobal("fetch", async (path: string) => {
    if (path === "/api/auth/demo") return Response.json({ user: { id: "u1", username: "pioneer" }, sessionToken: "session-1" });
    if (path === "/api/auth/logout") throw new TypeError("Failed to fetch");
    return Response.json({ user: { id: "u1", username: "pioneer" } });
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("Signed-out marker cookie with blocked storage", () => {
  it("keeps a failed sign-out in force after a reload", async () => {
    const first = await import("../src/lib/api.ts");
    await first.api.signInSandboxDemo();
    first.clearLocalSession();
    await expect(first.api.logout()).rejects.toThrow("Failed to fetch");
    expect(cookies.jar.get("scopelock_signed_out")).toBe("1");

    vi.resetModules();
    const reloaded = await import("../src/lib/api.ts");
    expect(reloaded.isLocallySignedOut()).toBe(true);
    const credentials: (RequestCredentials | undefined)[] = [];
    vi.stubGlobal("fetch", async (_path: string, init?: RequestInit) => {
      credentials.push(init?.credentials);
      return Response.json({ user: { id: "u1" }, sessionToken: "session-2" });
    });
    await reloaded.api.me();
    expect(credentials).toEqual(["omit"]);

    await reloaded.api.signInSandboxDemo();
    expect(cookies.jar.has("scopelock_signed_out")).toBe(false);
    vi.resetModules();
    const again = await import("../src/lib/api.ts");
    expect(again.isLocallySignedOut()).toBe(false);
  });

  it("never writes the retry token to the cookie or storage", async () => {
    const api = await import("../src/lib/api.ts");
    await api.api.signInSandboxDemo();
    api.clearLocalSession();
    await expect(api.api.logout()).rejects.toThrow("Failed to fetch");
    await expect(api.api.retryLogout()).rejects.toThrow("Failed to fetch");
    expect([...cookies.jar.values()]).not.toContain("session-1");
  });
});

describe("Server logout cookie", () => {
  it.each([
    ["https://scopelock.devwrightlabs.workers.dev", "samesite=none", "secure"],
    ["http://127.0.0.1:8788", "samesite=lax", null],
  ])("expires the session cookie on %s with the sign-in attributes", async (origin, sameSite, secure) => {
    const repo = new MemoryScopeLockRepo();
    const env: WorkerEnv = { ALLOW_LOCAL_SANDBOX_AUTH: "true", SESSION_SECRET: "test-secret" };
    const login = await handleFetch(
      new Request(origin + "/api/auth/demo", { method: "POST", body: JSON.stringify({}) }),
      env,
      { repo }
    );
    const logout = await handleFetch(new Request(origin + "/api/auth/logout", { method: "POST" }), env, { repo });
    const attrs = (value: string | null) =>
      (value || "").split(";").slice(1).map((s) => s.trim().toLowerCase()).filter((s) => !s.startsWith("max-age")).sort();
    const setCookie = login.headers.get("set-cookie");
    const cleared = logout.headers.get("set-cookie");
    expect(attrs(cleared)).toEqual(attrs(setCookie));
    expect((cleared || "").toLowerCase()).toContain(sameSite);
    if (secure) expect((cleared || "").toLowerCase()).toContain(secure);
    expect((cleared || "").toLowerCase()).toContain("max-age=0");
    expect((cleared || "").toLowerCase()).toContain("httponly");
  });
});
