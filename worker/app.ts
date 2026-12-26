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

  // Static asset / SPA fallback via Workers Assets
  if (env.ASSETS) {
    let assetRes = await env.ASSETS.fetch(request);
    if (assetRes.status === 404 && !url.pathname.includes(".")) {
      const indexReq = new Request(new URL("/index.html", url.origin), {
        method: "GET",
        headers: request.headers,
      });
      assetRes = await env.ASSETS.fetch(indexReq);
    }
    return applySecurityHeaders(assetRes);
  }

  return applySecurityHeaders(
    new Response("ScopeLock Worker is running. Build frontend with npm run build to serve assets.", {
      status: 200,
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    })
  );
}

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    return handleFetch(request, env);
  },
};
