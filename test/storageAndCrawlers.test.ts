import { readFileSync, readdirSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handleFetch, isKnownSpaRoute } from "../worker/app.ts";
import type { WorkerEnv } from "../worker/routes.ts";

const LIVE = "https://scopelock.devwrightlabs.workers.dev";

class MemoryStorage {
  data = new Map<string, string>();
  fail = new Set<"getItem" | "setItem" | "removeItem">();

  private check(op: "getItem" | "setItem" | "removeItem") {
    if (this.fail.has(op)) throw new DOMException("Storage unavailable", "SecurityError");
  }
  getItem(key: string): string | null {
    this.check("getItem");
    return this.data.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.check("setItem");
    this.data.set(key, value);
  }
  removeItem(key: string): void {
    this.check("removeItem");
    this.data.delete(key);
  }
}

let local: MemoryStorage;
let session: MemoryStorage;
let blocked: Set<string>;
let requests: { path: string; authorization: string | null }[];

beforeEach(() => {
  vi.resetModules();
  local = new MemoryStorage();
  session = new MemoryStorage();
  blocked = new Set();
  requests = [];
  const browser = {};
  Object.defineProperties(browser, {
    localStorage: {
      get() {
        if (blocked.has("localStorage")) throw new DOMException("Storage blocked", "SecurityError");
        return local;
      },
    },
    sessionStorage: {
      get() {
        if (blocked.has("sessionStorage")) throw new DOMException("Storage blocked", "SecurityError");
        return session;
      },
    },
  });
  vi.stubGlobal("window", browser);
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    requests.push({ path, authorization: headers.get("Authorization") });
    const user = { id: "user-1", username: "pioneer" };
    if (path === "/api/auth/demo" || path === "/api/auth/pi") {
      return Response.json({ user, sessionToken: "new-session" });
    }
    if (path === "/api/auth/logout") return Response.json({ ok: true });
    return Response.json({ user: null });
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("Session storage", () => {
  it("starts signed out when the localStorage getter throws", async () => {
    blocked.add("localStorage");
    const { api } = await import("../src/lib/api.ts");
    await api.me();
    expect(requests).toEqual([{ path: "/api/auth/me", authorization: null }]);
  });

  it("starts signed out when reading localStorage throws", async () => {
    local.data.set("scopelock_token", "persisted-session");
    local.fail.add("getItem");
    const { api } = await import("../src/lib/api.ts");
    await api.me();
    expect(requests[0].authorization).toBeNull();
  });

  it.each(["demo", "pi"] as const)("keeps %s sign-in in memory and signs out when storage is blocked", async (mode) => {
    blocked.add("localStorage");
    blocked.add("sessionStorage");
    const { api } = await import("../src/lib/api.ts");
    if (mode === "demo") await api.signInSandboxDemo();
    else await api.signInWithPi("test-access");
    await api.me();
    expect(requests.at(-1)?.authorization).toBe("Bearer new-session");
    await api.logout();
    await api.me();
    expect(requests.at(-1)?.authorization).toBeNull();
  });

  it("restores, persists, and removes a session when storage is available", async () => {
    local.data.set("scopelock_token", "persisted-session");
    const { api } = await import("../src/lib/api.ts");
    await api.me();
    expect(requests.at(-1)?.authorization).toBe("Bearer persisted-session");
    await api.signInSandboxDemo();
    expect(local.data.get("scopelock_token")).toBe("new-session");
    await api.logout();
    expect(local.data.has("scopelock_token")).toBe(false);
    await api.me();
    expect(requests.at(-1)?.authorization).toBeNull();
  });

  it("can sign out when storage becomes blocked after sign-in", async () => {
    local.data.set("scopelock_token", "persisted-session");
    const { api } = await import("../src/lib/api.ts");
    local.fail.add("removeItem");
    await api.logout();
    await api.me();
    expect(requests.at(-1)?.authorization).toBeNull();
  });
});

function assetEnv(): WorkerEnv {
  return {
    ASSETS: {
      fetch: async (request: Request) => {
        const path = new URL(request.url).pathname;
        if (path === "/" || path === "/index.html") {
          return new Response(readFileSync(new URL("../index.html", import.meta.url), "utf8"), {
            headers: { "Content-Type": "text/html; charset=utf-8" },
          });
        }
        if (path === "/robots.txt" || path === "/sitemap.xml") {
          try {
            return new Response(readFileSync(new URL("../public" + path, import.meta.url), "utf8"), {
              headers: { "Content-Type": path === "/robots.txt" ? "text/plain" : "application/xml" },
            });
          } catch {
            return new Response("not found", { status: 404 });
          }
        }
        return new Response("not found", { status: 404 });
      },
    },
  };
}

describe("Crawler files", () => {
  it("serves a sitemap containing only the public homepage on the live host", async () => {
    const env = assetEnv();
    const res = await handleFetch(new Request("http://127.0.0.1/sitemap.xml"), env);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/xml");
    expect(res.headers.get("x-robots-tag")).toBeNull();
    expect(res.headers.get("content-security-policy")).toContain("default-src 'self'");
    const xml = await res.text();
    expect(xml).toContain('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">');
    const locations = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
    expect(locations).toEqual([LIVE + "/"]);
    for (const location of locations) {
      const url = new URL(location);
      expect(isKnownSpaRoute(url.pathname)).toBe(true);
      expect((await handleFetch(new Request("http://127.0.0.1" + url.pathname), env)).status).toBe(200);
    }
  });

  it("serves robots.txt that references the live sitemap", async () => {
    const res = await handleFetch(new Request("http://127.0.0.1/robots.txt"), assetEnv());
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/plain");
    expect(res.headers.get("x-robots-tag")).toBeNull();
    const text = await res.text();
    expect(text.split("\n")).toContain("Sitemap: " + LIVE + "/sitemap.xml");
    expect(text.match(/https?:\/\/\S+/g)).toEqual([LIVE + "/sitemap.xml"]);
  });

  it("confines direct browser storage access to the shared helper", () => {
    const root = new URL("../", import.meta.url);
    const files: string[] = ["index.html", "shared", "src"].flatMap((entry) => {
      if (entry === "index.html") return [entry];
      return readdirSync(new URL(entry, root), { recursive: true, encoding: "utf8" })
        .filter((name) => /\.(ts|tsx|js|jsx)$/.test(name))
        .map((name) => entry + "/" + name);
    });
    const violations = files.filter((file) => {
      if (file === "src/lib/storage.ts") return false;
      const source = readFileSync(new URL(file, root), "utf8")
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/^\s*\/\/.*$/gm, "");
      return /\b(localStorage|sessionStorage)\b/.test(source);
    });
    expect(violations).toEqual([]);
  });
});

describe.each(["localStorage", "sessionStorage"] as const)("%s helper", (area) => {
  async function setup() {
    const { localStore, sessionStore } = await import("../src/lib/storage.ts");
    return area === "localStorage"
      ? { store: localStore, backing: local, other: sessionStore }
      : { store: sessionStore, backing: session, other: localStore };
  }

  it("persists reads, writes, and removals separately from the other storage area", async () => {
    const { store, backing, other } = await setup();
    expect(store.getItem("key")).toBeNull();
    expect(store.setItem("key", "value")).toBe(true);
    expect(backing.data.get("key")).toBe("value");
    expect(store.getItem("key")).toBe("value");
    expect(other.getItem("key")).toBeNull();
    backing.data.set("key", "updated by another page");
    expect(store.getItem("key")).toBe("updated by another page");
    expect(store.removeItem("key")).toBe(true);
    expect(backing.data.has("key")).toBe(false);
    expect(store.getItem("key")).toBeNull();
  });

  it("uses memory when accessing the storage object throws", async () => {
    blocked.add(area);
    const { store } = await setup();
    expect(store.getItem("key")).toBeNull();
    expect(store.setItem("key", "value")).toBe(false);
    expect(store.getItem("key")).toBe("value");
    expect(store.removeItem("key")).toBe(false);
    expect(store.getItem("key")).toBeNull();
  });

  it("does not restore stale persistent values after failed writes or removals", async () => {
    const { store, backing } = await setup();
    store.setItem("key", "old");
    backing.fail.add("setItem");
    expect(store.setItem("key", "new")).toBe(false);
    expect(store.getItem("key")).toBe("new");
    backing.fail.add("removeItem");
    expect(store.removeItem("key")).toBe(false);
    expect(store.getItem("key")).toBeNull();
    backing.fail.clear();
    expect(store.removeItem("key")).toBe(true);
    expect(backing.data.has("key")).toBe(false);
    expect(store.setItem("key", "persisted")).toBe(true);
    expect(backing.data.get("key")).toBe("persisted");
  });

  it("retains the last known value when a read fails", async () => {
    const { store, backing } = await setup();
    backing.data.set("key", "value");
    expect(store.getItem("key")).toBe("value");
    backing.fail.add("getItem");
    expect(store.getItem("key")).toBe("value");
    expect(store.getItem("unknown")).toBeNull();
  });
});


describe.each(["available", "blocked"] as const)("Local sign-out with storage %s", (mode) => {
  it.each(["success", "failure"] as const)("clears the local session before logout and keeps the retry token until a retry %s", async (retryResult) => {
    if (mode === "available") local.data.set("scopelock_token", "original-session");
    else blocked.add("localStorage");
    const { api, clearLocalSession, setSessionToken } = await import("../src/lib/api.ts");
    if (mode === "blocked") setSessionToken("original-session");
    const { localStore } = await import("../src/lib/storage.ts");
    const originalFetch = globalThis.fetch;
    const sent: { path: string; authorization: string | null; credentials: RequestCredentials | undefined }[] = [];
    let logoutCalls = 0;

    vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
      sent.push({
        path,
        authorization: new Headers(init?.headers).get("Authorization"),
        credentials: init?.credentials,
      });
      if (path === "/api/auth/logout") {
        logoutCalls++;
        expect(localStore.getItem("scopelock_token")).toBeNull();
        if (mode === "available") expect(local.data.has("scopelock_token")).toBe(false);
        if (logoutCalls === 1 || retryResult === "failure") throw new TypeError("Failed to fetch");
        return Response.json({ ok: true });
      }
      return originalFetch(path, init);
    });

    clearLocalSession();
    expect(localStore.getItem("scopelock_token")).toBeNull();
    await expect(api.logout()).rejects.toThrow("Failed to fetch");
    await api.me();
    expect(sent.at(-1)).toEqual({ path: "/api/auth/me", authorization: null, credentials: "omit" });

    const retry = api.retryLogout();
    if (retryResult === "success") await expect(retry).resolves.toBeUndefined();
    else await expect(retry).rejects.toThrow("Failed to fetch");

    expect(sent.filter((r) => r.path === "/api/auth/logout").map((r) => r.authorization)).toEqual([
      "Bearer original-session",
      "Bearer original-session",
    ]);
    if (retryResult === "failure") {
      // A failed retry keeps the in-memory token, so the next retry still authenticates.
      await expect(api.retryLogout()).rejects.toThrow("Failed to fetch");
      expect(sent.filter((r) => r.path === "/api/auth/logout").map((r) => r.authorization)).toEqual([
        "Bearer original-session",
        "Bearer original-session",
        "Bearer original-session",
      ]);
    }
    if (retryResult === "failure") {
      await expect(api.retryLogout()).rejects.toThrow("Failed to fetch");
      expect(logoutCalls).toBe(4);
    } else {
      await api.retryLogout();
      expect(logoutCalls).toBe(2);
    }
    expect(localStore.getItem("scopelock_token")).toBeNull();
    expect([...local.data.values(), ...session.data.values()]).not.toContain("original-session");
    await api.me();
    expect(sent.at(-1)?.authorization).toBeNull();

    if (mode === "available") {
      vi.resetModules();
      const reloaded = await import("../src/lib/api.ts");
      await reloaded.api.me();
      expect(sent.at(-1)).toEqual({ path: "/api/auth/me", authorization: null, credentials: "omit" });
      await reloaded.api.signInSandboxDemo();
      expect(local.data.get("scopelock_token")).toBe("new-session");
      await reloaded.api.me();
      expect(sent.at(-1)).toEqual({ path: "/api/auth/me", authorization: "Bearer new-session", credentials: "include" });
    } else {
      await api.signInSandboxDemo();
      await api.me();
      expect(sent.at(-1)?.authorization).toBe("Bearer new-session");
    }
  });
});
