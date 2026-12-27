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
    return "Pi estimate unavailable (current PegPay Pi/USD rate is unavailable).";
  }
  return (
    "Pi amounts are estimates at the current PegPay rate (1 Pi = " +
    piUsdRate.toFixed(5) +
    " USD ref)."
  );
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
