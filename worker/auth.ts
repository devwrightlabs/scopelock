import type { User } from "../shared/types.ts";

export interface AuthEnv {
  SESSION_SECRET?: string;
  PI_PLATFORM_ME_URL?: string;
  ALLOW_LOCAL_SANDBOX_AUTH?: string;
}

const DEFAULT_PI_PLATFORM_ME_URL = "https://api.minepi.com/v2/me";

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlDecode(str: string): Uint8Array {
  const padded = str.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((str.length + 3) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

async function hmacSign(payload: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload));
  return base64UrlEncode(new Uint8Array(sig));
}

export async function createSessionToken(user: { id: string; piUid: string; username: string }, secret: string): Promise<string> {
  const payloadObj = {
    sub: user.id,
    piUid: user.piUid,
    username: user.username,
    jti: crypto.randomUUID(),
    exp: Date.now() + 1000 * 60 * 60 * 24 * 7,
  };
  const payload = base64UrlEncode(new TextEncoder().encode(JSON.stringify(payloadObj)));
  const sig = await hmacSign(payload, secret);
  return payload + "." + sig;
}

export async function verifySessionToken(
  token: string,
  secret: string
): Promise<{ userId: string; piUid: string; username: string; jti: string | null; exp: number } | null> {
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  const expected = await hmacSign(payload, secret);
  if (sig !== expected) return null;
  try {
    const decoded = JSON.parse(new TextDecoder().decode(base64UrlDecode(payload))) as {
      sub?: string;
      piUid?: string;
      username?: string;
      exp?: number;
      jti?: unknown;
    };
    if (!decoded.sub || !decoded.exp || decoded.exp < Date.now()) return null;
    if (decoded.jti !== undefined && (typeof decoded.jti !== "string" || !decoded.jti)) return null;
    return {
      userId: decoded.sub,
      piUid: decoded.piUid || "",
      username: decoded.username || "",
      jti: decoded.jti ?? null,
      exp: decoded.exp,
    };
  } catch {
    return null;
  }
}

export function extractTokenFromRequest(request: Request): string | null {
  const authHeader = request.headers.get("Authorization") || "";
  if (authHeader.startsWith("Bearer ")) {
    const t = authHeader.slice(7).trim();
    if (t) return t;
  }
  const cookie = request.headers.get("Cookie") || "";
  const match = cookie.match(/(?:^|;\s*)scopelock_session=([^;]+)/);
  if (match && match[1]) {
    return decodeURIComponent(match[1]);
  }
  return null;
}

export function buildSessionCookie(token: string, requestUrl: string): string {
  const isHttps = requestUrl.startsWith("https://");
  const base = "scopelock_session=" + encodeURIComponent(token) + "; Path=/; HttpOnly; Max-Age=604800";
  return isHttps ? base + "; SameSite=None; Secure; Partitioned" : base + "; SameSite=Lax";
}

export function clearSessionCookie(requestUrl: string): string {
  const isHttps = requestUrl.startsWith("https://");
  const base = "scopelock_session=; Path=/; HttpOnly; Max-Age=0";
  return isHttps ? base + "; SameSite=None; Secure; Partitioned" : base + "; SameSite=Lax";
}

// Sessions issued before the cookie became Partitioned are stored unpartitioned.
// Sign-in and sign-out expire that legacy cookie so it cannot coexist or survive logout.
export function clearLegacySessionCookie(requestUrl: string): string | null {
  if (!requestUrl.startsWith("https://")) return null;
  return "scopelock_session=; Path=/; HttpOnly; Max-Age=0; SameSite=None; Secure";
}

export async function verifyPiAccessToken(
  accessToken: string,
  env: AuthEnv,
  fetcher: typeof fetch = fetch
): Promise<{ piUid: string; username: string }> {
  const token = (accessToken || "").trim();
  if (!token) {
    throw new Error("Pi sign-in requires a valid Pi accessToken.");
  }
  const meUrl = env.PI_PLATFORM_ME_URL || DEFAULT_PI_PLATFORM_ME_URL;
  let res: Response;
  try {
    res = await fetcher(meUrl, {
      method: "GET",
      headers: {
        Authorization: "Bearer " + token,
        Accept: "application/json",
      },
    });
  } catch {
    throw new Error("Pi authentication service is unreachable.");
  }

  if (res.status !== 200) {
    throw new Error("Pi authentication failed (" + res.status + ").");
  }

  const data = (await res.json().catch(() => null)) as { uid?: unknown; username?: unknown } | null;
  const uid = typeof data?.uid === "string" ? data.uid.trim() : "";
  const username = typeof data?.username === "string" ? data.username.trim() : "";
  if (!uid || !username) {
    throw new Error("Pi authentication returned an invalid user identity.");
  }
  return { piUid: uid, username };
}

// Per-isolate CSPRNG fallback used only when SESSION_SECRET is unset.
// Never a predictable literal; sessions signed with it do not survive isolate restarts.
let isolateFallbackSecret: string | null = null;

function getIsolateFallbackSecret(): string {
  if (!isolateFallbackSecret) {
    const bytes = new Uint8Array(32);
    crypto.getRandomValues(bytes);
    isolateFallbackSecret = Array.from(bytes)
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  }
  return isolateFallbackSecret;
}

export function sessionSecret(env: AuthEnv): string {
  const configured = (env.SESSION_SECRET || "").trim();
  if (configured) return configured;
  return getIsolateFallbackSecret();
}

export function sanitizeUser(u: User): User {
  return {
    id: u.id,
    piUid: u.piUid,
    username: u.username,
    tier: u.tier,
    createdAt: u.createdAt,
  };
}
