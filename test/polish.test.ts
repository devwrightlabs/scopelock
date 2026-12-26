import { describe, expect, it } from "vitest";
import { handleFetch, isKnownSpaRoute } from "../worker/app.ts";
import type { WorkerEnv } from "../worker/routes.ts";

const INDEX_HTML = '<!doctype html><html><head><link rel="icon" href="/favicon.ico" sizes="any" /></head><body><div id="root"></div></body></html>';

/** Minimal Workers Assets mock: serves index.html, favicon.ico and built assets; 404 otherwise. */
function mockAssets(): NonNullable<WorkerEnv["ASSETS"]> {
  return {
    fetch: async (req: Request) => {
      const p = new URL(req.url).pathname;
      if (p === "/" || p === "/index.html") {
        return new Response(INDEX_HTML, { status: 200, headers: { "Content-Type": "text/html; charset=utf-8" } });
      }
      if (p === "/favicon.ico") {
        return new Response(new Uint8Array([0, 0, 1, 0, 1, 0]), {
          status: 200,
          headers: { "Content-Type": "image/vnd.microsoft.icon" },
        });
      }
      if (p === "/assets/index-abc123.js") {
        return new Response("export {}", { status: 200, headers: { "Content-Type": "text/javascript" } });
      }
      return new Response("not found", { status: 404 });
    },
  } as unknown as NonNullable<WorkerEnv["ASSETS"]>;
}

const env = (): WorkerEnv => ({ ASSETS: mockAssets(), ALLOW_LOCAL_SANDBOX_AUTH: "false" });
const get = (path: string) => handleFetch(new Request("https://scopelock.test" + path), env());

describe("Polish: favicon, legal routes, and unknown-route 404", () => {
  it("serves /favicon.ico with 200 and image/x-icon", async () => {
    const res = await get("/favicon.ico");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/image\/(x-icon|vnd\.microsoft\.icon)/);
    expect((await res.arrayBuffer()).byteLength).toBeGreaterThan(0);
  });

  it.each(["/", "/c/" + "a1b2c3d4e5f60718"])(
    "serves known SPA route %s with 200 and no noindex header",
    async (path) => {
      const res = await get(path);
      expect(res.status).toBe(200);
      expect(await res.text()).toContain('id="root"');
      expect(res.headers.get("x-robots-tag")).toBeNull();
    }
  );

  it("serves built assets under /assets/*", async () => {
    const res = await get("/assets/index-abc123.js");
    expect(res.status).toBe(200);
  });

  it.each(["/definitely-unknown-route", "/unknown-route", "/nonexistent-page-xyz", "/terms", "/privacy", "/refund", "/assets/missing.js"])(
    "returns 404 + X-Robots-Tag noindex, nofollow for %s",
    async (path) => {
      const res = await get(path);
      expect(res.status).toBe(404);
      expect(res.headers.get("x-robots-tag")).toBe("noindex, nofollow");
      const csp = res.headers.get("content-security-policy") || "";
      expect(csp).toContain("frame-ancestors 'self' https://*.pinet.com https://*.minepi.com");
      expect(res.headers.get("x-frame-options")).toBeNull();
      if (!path.startsWith("/assets/")) {
        expect(res.headers.get("content-type")).toContain("text/html");
        const html = await res.text();
        expect(html).toContain("ScopeLock");
        expect(html).toContain("404");
        expect(html).not.toContain('id="root"');
      }
    }
  );

  it("escapes the requested path in the branded 404 page", async () => {
    const res = await get("/%3Cscript%3Ealert(1)%3C/script%3E");
    expect(res.status).toBe(404);
    const html = await res.text();
    expect(html).not.toContain("<script>alert(1)</script>");
  });

  it("returns 404 for unknown routes even when assets are unbound", async () => {
    const res = await handleFetch(new Request("https://scopelock.test/definitely-unknown-route"), {});
    expect(res.status).toBe(404);
    expect(res.headers.get("x-robots-tag")).toBe("noindex, nofollow");
  });

  it("classifies known SPA routes, including trailing slashes", () => {
    expect(isKnownSpaRoute("/")).toBe(true);
    expect(isKnownSpaRoute("/terms")).toBe(false);
    expect(isKnownSpaRoute("/privacy")).toBe(false);
    expect(isKnownSpaRoute("/refund")).toBe(false);
    expect(isKnownSpaRoute("/c/0123456789abcdef")).toBe(true);
    expect(isKnownSpaRoute("/c/not-a-token")).toBe(false);
    expect(isKnownSpaRoute("/definitely-unknown-route")).toBe(false);
  });
});
