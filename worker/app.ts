import { D1ScopeLockRepo, MemoryScopeLockRepo, type ScopeLockRepo } from "./db.ts";
import { handleApiRequest, type WorkerEnv } from "./routes.ts";

export const PINET_CSP = [
  "default-src 'self'",
  "script-src 'self' https://sdk.minepi.com https://pi-gateway-app.pages.dev",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "connect-src 'self' https://api.minepi.com https://pi-gateway-app.pages.dev",
  "font-src 'self' data:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'self' https://*.pinet.com https://*.minepi.com",
].join("; ");

export function applySecurityHeaders(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set("Content-Security-Policy", PINET_CSP);
  headers.delete("X-Frame-Options");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  headers.set("Permissions-Policy", "camera=(self), microphone=(), geolocation=(), payment=()");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

let fallbackMemRepo: MemoryScopeLockRepo | null = null;

function resolveRepo(env: WorkerEnv, overrideRepo?: ScopeLockRepo): ScopeLockRepo {
  if (overrideRepo) return overrideRepo;
  if (env.DB) return new D1ScopeLockRepo(env.DB);
  if (!fallbackMemRepo) fallbackMemRepo = new MemoryScopeLockRepo();
  return fallbackMemRepo;
}

/** Client-side SPA page routes that are served index.html with 200 OK. */
export function isKnownSpaRoute(pathname: string): boolean {
  const clean = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  if (clean === "/") return true;
  // Zero-login contractor portal link (matches src/App.tsx token parsing)
  if (/^\/c\/[a-f0-9]{16,96}$/i.test(clean)) return true;
  return false;
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);
}

export function renderNotFoundPage(pathname: string): string {
  const shown = escapeHtml(pathname.length > 80 ? pathname.slice(0, 80) + "\u2026" : pathname);
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
    <meta name="robots" content="noindex, nofollow" />
    <meta name="theme-color" content="#0f172a" />
    <title>Page not found \u2014 ScopeLock</title>
    <link rel="icon" href="/favicon.ico" sizes="any" />
    <style>
      * { box-sizing: border-box; }
      body { margin: 0; min-height: 100vh; background: #f1f5f9; color: #0f172a; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; display: flex; justify-content: center; }
      main { width: 100%; max-width: 430px; padding: 28px 16px; }
      .card { background: #0f172a; color: #fff; border-radius: 18px; padding: 22px 18px; }
      .brand { display: flex; align-items: center; gap: 10px; font-weight: 800; font-size: 18px; }
      .code { margin-top: 18px; font-size: 12px; letter-spacing: .12em; color: #5eead4; font-weight: 700; }
      h1 { font-size: 24px; line-height: 1.2; margin: 6px 0 10px; letter-spacing: -0.02em; }
      p { margin: 0; color: #cbd5e1; font-size: 14.5px; line-height: 1.5; overflow-wrap: anywhere; }
      .btn { display: block; margin-top: 18px; text-align: center; background: #f59e0b; color: #0f172a; font-weight: 800; text-decoration: none; padding: 13px 16px; border-radius: 12px; }
    </style>
  </head>
  <body>
    <main>
      <div class="card">
        <div class="brand">
          <svg width="34" height="34" viewBox="0 0 40 40" fill="none" aria-hidden="true">
            <rect width="40" height="40" rx="10" fill="#0f766e" />
            <path d="M20 6L31 10.5V19.2C31 26.1 26.3 31.8 20 34C13.7 31.8 9 26.1 9 19.2V10.5L20 6Z" fill="#0f172a" stroke="#5eead4" stroke-width="1.8" />
            <rect x="15.5" y="18.5" width="9" height="7.5" rx="2" fill="#f59e0b" />
            <path d="M17.2 18.5V16.2C17.2 14.6 18.45 13.4 20 13.4C21.55 13.4 22.8 14.6 22.8 16.2V18.5" stroke="#f8fafc" stroke-width="2" stroke-linecap="round" />
            <circle cx="20" cy="22" r="1.2" fill="#0f172a" />
          </svg>
          <span>ScopeLock</span>
        </div>
        <div class="code">404 \u2022 PAGE NOT FOUND</div>
        <h1>This page isn't part of your job shield.</h1>
        <p>We couldn't find <strong>${shown}</strong>. The link may be mistyped, or a contractor link may have been revoked.</p>
        <a class="btn" href="/">Back to ScopeLock</a>
      </div>
    </main>
  </body>
</html>
`;
}

function notFoundResponse(request: Request, pathname: string): Response {
  const res = new Response(request.method === "HEAD" ? null : renderNotFoundPage(pathname), {
    status: 404,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Robots-Tag": "noindex, nofollow",
    },
  });
  return applySecurityHeaders(res);
}

function withFaviconType(pathname: string, res: Response): Response {
  if (pathname !== "/favicon.ico" || res.status !== 200) return res;
  const headers = new Headers(res.headers);
  headers.set("Content-Type", "image/x-icon");
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

export async function handleFetch(
  request: Request,
  env: WorkerEnv,
  opts?: { repo?: ScopeLockRepo; fetcher?: typeof fetch }
): Promise<Response> {
  const url = new URL(request.url);

  if (url.pathname.startsWith("/api/")) {
    const repo = resolveRepo(env, opts?.repo);
    const res = await handleApiRequest(request, env, repo, opts?.fetcher);
    return applySecurityHeaders(res);
  }

  const isRead = request.method === "GET" || request.method === "HEAD";

  if (env.ASSETS) {
    // Known SPA page routes -> index.html (200)
    if (isKnownSpaRoute(url.pathname) && isRead) {
      const indexReq = new Request(new URL("/index.html", url.origin), {
        method: request.method,
        headers: request.headers,
      });
      const indexRes = await env.ASSETS.fetch(indexReq);
      return applySecurityHeaders(indexRes);
    }

    // Real static files only (/assets/*, /favicon.ico, other files with an extension)
    const looksLikeFile = url.pathname.startsWith("/assets/") || /\.[a-z0-9]{2,8}$/i.test(url.pathname);
    if (looksLikeFile) {
      const assetRes = await env.ASSETS.fetch(request);
      if (assetRes.status !== 404) {
        return applySecurityHeaders(withFaviconType(url.pathname, assetRes));
      }
    }

    // Any unknown page route -> branded 404 (never SPA 200)
    return notFoundResponse(request, url.pathname);
  }

  if (isKnownSpaRoute(url.pathname) && isRead) {
    return applySecurityHeaders(
      new Response("ScopeLock Worker is running. Build frontend with npm run build to serve assets.", {
        status: 200,
        headers: { "Content-Type": "text/plain; charset=utf-8" },
      })
    );
  }

  return notFoundResponse(request, url.pathname);
}

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    return handleFetch(request, env);
  },
};
