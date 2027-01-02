import { verifySessionToken, type AuthEnv } from "./auth.ts";
import { sha256Hex } from "./shield.ts";

export interface SessionDenylist {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options: { expirationTtl: number }): Promise<void>;
}

export interface RevocationEnv extends AuthEnv {
  SESSION_DENYLIST?: SessionDenylist;
  SESSION_REVOCATION?: string;
}

// Cloudflare KV rejects expirations less than 60 seconds after the write.
const MIN_KV_TTL_SECONDS = 60;

export class SessionRevocationUnavailable extends Error {
  constructor() {
    super("Session verification is temporarily unavailable. Your data is safe. Please try again.");
  }
}

export function requireDenylist(env: RevocationEnv): SessionDenylist | null {
  if (env.SESSION_DENYLIST) return env.SESSION_DENYLIST;
  if (env.SESSION_REVOCATION === "off") return null;
  throw new SessionRevocationUnavailable();
}

export function sessionRevocationMode(env: RevocationEnv): "kv" | "off" | "kv-missing" {
  if (env.SESSION_DENYLIST) return "kv";
  return env.SESSION_REVOCATION === "off" ? "off" : "kv-missing";
}

export async function revocationKey(token: string, jti: string | null): Promise<string> {
  // Tokens issued before jti was introduced are identified by a hash, never by the raw token.
  return "revoked:" + (jti ? jti : "legacy-" + (await sha256Hex(token)));
}

const ACTIVE_CACHE_SECONDS = 60;

interface SessionCache {
  match(request: string): Promise<Response | undefined>;
  put(request: string, response: Response): Promise<void>;
  delete(request: string): Promise<boolean>;
}

function defaultCache(): SessionCache {
  return (caches as unknown as { default: SessionCache }).default;
}

// A fixed internal URL keeps the same session key across all hostnames.
function cacheKey(key: string): string {
  return "https://scopelock-session-cache.invalid/" + encodeURIComponent(key);
}

// Only checks in progress are tracked; no promises are shared between requests.
interface ActiveCheck {
  invalidated: boolean;
}
const activeChecks = new Map<string, Set<ActiveCheck>>();

export async function isSessionRevoked(env: RevocationEnv, token: string, jti: string | null): Promise<boolean> {
  const kv = requireDenylist(env);
  if (!kv) return false;
  const key = await revocationKey(token, jti);
  const cache = defaultCache();
  const url = cacheKey(key);
  try {
    const cached = await cache.match(url);
    if (cached) {
      const expiresAt = Number(await cached.text());
      if (Number.isFinite(expiresAt) && expiresAt > Date.now()) return false;
      await cache.delete(url);
    }
  } catch {
    // If the cache cannot be read, check the authoritative KV denylist.
  }

  const check: ActiveCheck = { invalidated: false };
  const checks = activeChecks.get(key) ?? new Set<ActiveCheck>();
  checks.add(check);
  activeChecks.set(key, checks);
  try {
    const checkedAt = Date.now();
    if ((await kv.get(key)) !== null) return true;
    if (check.invalidated) return (await kv.get(key)) !== null;
    try {
      await cache.put(
        url,
        new Response(String(checkedAt + ACTIVE_CACHE_SECONDS * 1000), {
          headers: { "Cache-Control": "public, max-age=" + ACTIVE_CACHE_SECONDS },
        }),
      );
      if (check.invalidated) await cache.delete(url);
    } catch {
      // The KV result is still authoritative for this request.
      if (check.invalidated) throw new SessionRevocationUnavailable();
    }
    if (check.invalidated) return (await kv.get(key)) !== null;
    return false;
  } catch {
    throw new SessionRevocationUnavailable();
  } finally {
    checks.delete(check);
    if (checks.size === 0) activeChecks.delete(key);
  }
}

export async function revokeRequestSessions(request: Request, env: RevocationEnv, secret: string): Promise<void> {
  const tokens = new Set<string>();
  const auth = request.headers.get("Authorization") || "";
  if (auth.startsWith("Bearer ")) {
    const bearer = auth.slice(7).trim();
    if (bearer) tokens.add(bearer);
  }
  // Include both Partitioned and legacy cookies: logout clears both from the browser.
  for (const part of (request.headers.get("Cookie") || "").split(";")) {
    const cookie = part.trim();
    if (!cookie.startsWith("scopelock_session=")) continue;
    const value = cookie.slice("scopelock_session=".length);
    if (!value) continue;
    try {
      tokens.add(decodeURIComponent(value));
    } catch {
      // A malformed cookie cannot be a signed session token.
    }
  }

  await Promise.all(
    [...tokens].map(async (token) => {
      const session = await verifySessionToken(token, secret);
      if (!session) return;
      const kv = requireDenylist(env);
      if (!kv) return;
      const key = await revocationKey(token, session.jti);
      try {
        if ((await kv.get(key)) === null) {
          const remainingSeconds = Math.ceil((session.exp - Date.now()) / 1000);
          if (remainingSeconds > 0) {
            await kv.put(key, "1", { expirationTtl: Math.max(MIN_KV_TTL_SECONDS, remainingSeconds) });
          }
        }
        // Also delete on a retry, in case the KV write succeeded but cache deletion failed.
        for (const check of activeChecks.get(key) ?? []) check.invalidated = true;
        await defaultCache().delete(cacheKey(key));
      } catch {
        throw new SessionRevocationUnavailable();
      }
    })
  );
}
