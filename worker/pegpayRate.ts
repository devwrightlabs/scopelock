import { DEFAULT_PI_USD_RATE } from "../shared/pegpay.ts";

export interface PegPayRateEnv {
  PEGPAY?: {
    fetch: (
      input: string,
      init?: { method?: string; headers?: Record<string, string>; signal?: AbortSignal }
    ) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;
  };
  PEGPAY_API_URL?: string;
  PEGPAY_PI_USD_RATE?: string;
}

const RATE_TTL_MS = 15 * 60 * 1000;
const FETCH_TIMEOUT_MS = 4500;
const DEFAULT_PEGPAY_API_URL = "https://pi-gateway-app.pages.dev";

let cached: { rate: number; at: number } | null = null;

export function resetPegPayRateCacheForTest(): void {
  cached = null;
}

function configuredFallback(env: PegPayRateEnv): number {
  const n = Number(env.PEGPAY_PI_USD_RATE || DEFAULT_PI_USD_RATE);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_PI_USD_RATE;
}

function readRate(data: unknown): number | null {
  if (!data || typeof data !== "object") return null;
  const obj = data as { piUsdRate?: unknown; priceUsd?: unknown };
  const candidate = Number(obj.piUsdRate ?? obj.priceUsd);
  return Number.isFinite(candidate) && candidate > 0 ? candidate : null;
}

export interface LiveRateResult {
  piUsdRate: number;
  source: "live-service" | "live-http" | "cache" | "stale-cache" | "fallback";
}

export async function resolveLivePiUsdRate(
  env: PegPayRateEnv,
  fetcher: typeof fetch = fetch
): Promise<LiveRateResult> {
  const now = Date.now();
  if (cached && now - cached.at < RATE_TTL_MS) {
    return { piUsdRate: cached.rate, source: "cache" };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    let res: { ok: boolean; status: number; json: () => Promise<unknown> };
    let source: LiveRateResult["source"];
    if (env.PEGPAY) {
      source = "live-service";
      res = await env.PEGPAY.fetch("https://pegpay.internal/v1/dashboard/price", {
        method: "GET",
        headers: { Accept: "application/json" },
        signal: controller.signal,
      });
    } else {
      source = "live-http";
      const base = (env.PEGPAY_API_URL || DEFAULT_PEGPAY_API_URL).replace(/\/+$/, "");
      res = await fetcher(base + "/v1/dashboard/price", {
        method: "GET",
        headers: { Accept: "application/json" },
        signal: controller.signal,
      });
    }
    if (!res.ok) throw new Error("PegPay price request failed (" + res.status + ")");
    const rate = readRate(await res.json().catch(() => null));
    if (rate === null) throw new Error("PegPay price response missing piUsdRate/priceUsd");
    cached = { rate, at: Date.now() };
    return { piUsdRate: rate, source };
  } catch {
    if (cached) return { piUsdRate: cached.rate, source: "stale-cache" };
    return { piUsdRate: configuredFallback(env), source: "fallback" };
  } finally {
    clearTimeout(timer);
  }
}
