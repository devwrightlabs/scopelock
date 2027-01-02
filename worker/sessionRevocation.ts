import { verifySessionToken, type AuthEnv } from "./auth.ts";
import { sha256Hex } from "./shield.ts";

export interface SessionDenylist {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options: { expirationTtl: number }): Promise<void>;
}

export interface RevocationEnv extends AuthEnv {
  SESSION_DENYLIST?: SessionDenylist;
}

// Cloudflare KV rejects expirations less than 60 seconds after the write.
const MIN_KV_TTL_SECONDS = 60;

export class SessionRevocationUnavailable extends Error {
  constructor() {
    super("Session verification is temporarily unavailable. Your data is safe. Please try again.");
  }
}

export function requireDenylist(env: RevocationEnv): SessionDenylist {
  if (!env.SESSION_DENYLIST) throw new SessionRevocationUnavailable();
  return env.SESSION_DENYLIST;
}

export async function revocationKey(token: string, jti: string | null): Promise<string> {
  // Tokens issued before jti was introduced are identified by a hash, never by the raw token.
  return "revoked:" + (jti ? jti : "legacy-" + (await sha256Hex(token)));
}

export async function isSessionRevoked(env: RevocationEnv, token: string, jti: string | null): Promise<boolean> {
  const kv = requireDenylist(env);
  const key = await revocationKey(token, jti);
  try {
    return (await kv.get(key)) !== null;
  } catch {
    throw new SessionRevocationUnavailable();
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
      const key = await revocationKey(token, session.jti);
      try {
        if ((await kv.get(key)) !== null) return;
        const remainingSeconds = Math.ceil((session.exp - Date.now()) / 1000);
        if (remainingSeconds <= 0) return;
        await kv.put(key, "1", { expirationTtl: Math.max(MIN_KV_TTL_SECONDS, remainingSeconds) });
      } catch {
        throw new SessionRevocationUnavailable();
      }
    })
  );
}
