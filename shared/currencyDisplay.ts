import type { StoredPi } from "./piStorage.ts";
/**
 * Shared Pi-estimate currency display formatter for ScopeLock.
 * Stored job, quote, allowance, change-order, and milestone amounts are USD-reference values.
 * This module changes display only: it divides stored USD-reference values by the current
 * PegPay Pi/USD rate and labels them as estimates, without rewriting stored data.
 */

export const PI_ESTIMATE_UNAVAILABLE = "Pi estimate unavailable";

export function isValidPiUsdRate(piUsdRate: unknown): piUsdRate is number {
  return typeof piUsdRate === "number" && Number.isFinite(piUsdRate) && piUsdRate > 0;
}

export function usdRefToPiEstimate(
  usdRefAmount: number,
  piUsdRate: number | null | undefined,
): number | null {
  if (!isValidPiUsdRate(piUsdRate) || !Number.isFinite(usdRefAmount)) {
    return null;
  }
  return Math.round((usdRefAmount / piUsdRate) * 100) / 100;
}

export function formatPiEstimate(
  usdRefAmount: number,
  piUsdRate: number | null | undefined,
  options?: { signed?: boolean; withEstimateTag?: boolean },
): string {
  const pi = usdRefToPiEstimate(usdRefAmount, piUsdRate);
  if (pi === null) {
    return PI_ESTIMATE_UNAVAILABLE;
  }
  const abs = Math.abs(pi);
  const sign = options?.signed ? (pi < 0 ? "-" : "+") : pi < 0 ? "-" : "";
  const formatted = sign + abs.toFixed(2) + " Pi";
  return options?.withEstimateTag ? formatted + " (est. at current rate)" : formatted;
}

export function piEstimateRateNotice(piUsdRate: number | null | undefined): string {
  if (!isValidPiUsdRate(piUsdRate)) {
    return "Pi estimate unavailable (current PegPay rate is unavailable)";
  }
  return "Pi amounts are estimates at the current PegPay rate";
}

/**
 * When editing a record that contains an existing numeric USD-reference field,
 * preserve the exact original stored value if the user did not change that input,
 * preventing rounding drift.
 */
export function preserveUnchangedAmount(
  currentInput: string,
  initialInput: string,
  originalValue: number,
  options?: { min?: number },
): number {
  if (currentInput.trim() === initialInput.trim()) {
    return originalValue;
  }
  const parsed = Number(currentInput);
  if (!Number.isFinite(parsed)) {
    return originalValue;
  }
  if (options?.min !== undefined) {
    return Math.max(options.min, parsed);
  }
  return parsed;
}

/** Stored Pi when present; otherwise convert an older row at the current rate. */
export function storedOrConvertedPi(
  stored: StoredPi | undefined,
  referenceAmount: number,
  piUsdRate: number | null | undefined,
): number | null {
  return stored ? stored.pi : usdRefToPiEstimate(referenceAmount, piUsdRate);
}

export function formatPiValue(
  pi: number | null,
  options?: { signed?: boolean; withEstimateTag?: boolean },
): string {
  if (pi === null || !Number.isFinite(pi)) return PI_ESTIMATE_UNAVAILABLE;
  const abs = Math.abs(pi);
  const sign = options?.signed ? (pi < 0 ? "-" : "+") : pi < 0 ? "-" : "";
  return sign + abs.toFixed(2) + " Pi" + (options?.withEstimateTag ? " (est. at current rate)" : "");
}

export function formatStoredPi(
  stored: StoredPi | undefined,
  referenceAmount: number,
  piUsdRate: number | null | undefined,
  options?: { signed?: boolean; withEstimateTag?: boolean },
): string {
  if (stored) return formatPiValue(stored.pi, { signed: options?.signed });
  return formatPiEstimate(referenceAmount, piUsdRate, options);
}

export function projectTotalPi(
  winningQuote: { totalAmount: number; piAmounts?: { total: StoredPi } } | undefined,
  additionalReferenceAmounts: number[],
  piUsdRate: number | null | undefined,
): number | null {
  if (!winningQuote?.piAmounts) {
    const total = (winningQuote?.totalAmount ?? 0) + additionalReferenceAmounts.reduce((sum, n) => sum + n, 0);
    return usdRefToPiEstimate(Math.round(total * 100) / 100, piUsdRate);
  }
  let total = winningQuote.piAmounts.total.pi;
  for (const amount of additionalReferenceAmounts) {
    if (amount === 0) continue;
    const converted = usdRefToPiEstimate(amount, piUsdRate);
    if (converted === null) return null;
    total += converted;
  }
  return Math.round((total + Number.EPSILON) * 100) / 100;
}
