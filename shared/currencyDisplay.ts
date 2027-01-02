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
 * Pi value shown in an input for a stored USD-reference amount, at the current rate.
 */
export function usdRefToPiInput(usdRefAmount: number, piUsdRate: number | null | undefined): string {
  const pi = usdRefToPiEstimate(usdRefAmount, piUsdRate);
  return pi === null ? "" : String(pi);
}

/**
 * Converts a Pi amount typed by the user back to the stored USD-reference value.
 * Returns null when the input is not a finite number or the rate is unavailable.
 */
export function piInputToUsdRef(
  piInput: string,
  piUsdRate: number | null | undefined,
  options?: { min?: number },
): number | null {
  if (!isValidPiUsdRate(piUsdRate)) return null;
  const trimmed = piInput.trim();
  if (!trimmed) return options?.min !== undefined ? options.min : 0;
  const pi = Number(trimmed);
  if (!Number.isFinite(pi)) return null;
  const usd = Math.round(pi * piUsdRate * 100) / 100;
  return options?.min !== undefined ? Math.max(options.min, usd) : usd;
}

/**
 * Like preserveUnchangedAmount, but the input holds Pi: an unchanged Pi input keeps
 * the exact stored USD-reference value, and a changed input is converted from Pi.
 */
export function preserveUnchangedPiInput(
  currentInput: string,
  initialInput: string,
  originalValue: number,
  piUsdRate: number | null | undefined,
  options?: { min?: number },
): number {
  if (currentInput.trim() === initialInput.trim()) return originalValue;
  const converted = piInputToUsdRef(currentInput, piUsdRate, options);
  return converted === null ? originalValue : converted;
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
