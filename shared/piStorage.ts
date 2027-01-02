import type { Quote, QuoteLineItem } from "./types.ts";

/** Exact Pi amount recorded with the rate used when the amount was saved. */
export interface StoredPi {
  pi: number;
  /** ISO timestamp when the amount was recorded. */
  rateAt: string;
  /** PegPay rate (USD per Pi) used for this amount. */
  piUsdRate: number;
}

export interface QuotePiAmounts {
  parts: StoredPi;
  labor: StoredPi;
  other: StoredPi;
  total: StoredPi;
}

export function roundPi(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

export function recordPi(referenceAmount: number, piUsdRate: number, rateAt: string, exactPi?: number | null): StoredPi {
  return {
    pi: typeof exactPi === "number" ? exactPi : roundPi(referenceAmount / piUsdRate),
    rateAt,
    piUsdRate,
  };
}

function isStoredPi(value: unknown): value is StoredPi {
  if (!value || typeof value !== "object") return false;
  const v = value as Partial<StoredPi>;
  return (
    typeof v.pi === "number" &&
    Number.isFinite(v.pi) &&
    typeof v.rateAt === "string" &&
    typeof v.piUsdRate === "number" &&
    Number.isFinite(v.piUsdRate) &&
    v.piUsdRate > 0
  );
}

/** New quotes store an envelope in quotes.line_items_json; old rows are a plain array. */
export function encodeQuoteLines(quote: Pick<Quote, "lineItems" | "piAmounts">): string {
  if (!quote.piAmounts) return JSON.stringify(quote.lineItems);
  return JSON.stringify({ items: quote.lineItems, piAmounts: quote.piAmounts });
}

export function decodeQuoteLines(raw: unknown): { lineItems: QuoteLineItem[]; piAmounts?: QuotePiAmounts } {
  if (typeof raw !== "string" || !raw) return { lineItems: [] };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { lineItems: [] };
  }
  if (Array.isArray(parsed)) return { lineItems: parsed as QuoteLineItem[] };
  if (parsed && typeof parsed === "object") {
    const envelope = parsed as { items?: unknown; piAmounts?: Partial<QuotePiAmounts> };
    const lineItems = Array.isArray(envelope.items) ? (envelope.items as QuoteLineItem[]) : [];
    const p = envelope.piAmounts;
    if (p && isStoredPi(p.parts) && isStoredPi(p.labor) && isStoredPi(p.other) && isStoredPi(p.total)) {
      return { lineItems, piAmounts: { parts: p.parts, labor: p.labor, other: p.other, total: p.total } };
    }
    return { lineItems };
  }
  return { lineItems: [] };
}

// PegPay's maximum amount for a single Pi payment.
export const MAX_EXACT_PI = 1_000_000;

export function validateExactPi(value: unknown, usdRef: number, piUsdRate: number): string | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return "Pi amount must be a finite number greater than 0.";
  }
  if (value > MAX_EXACT_PI) {
    return "Pi amount cannot exceed 1,000,000 Pi.";
  }
  if (Number(value.toFixed(2)) !== value) {
    return "Pi amount can have at most 2 decimal places.";
  }
  if (!Number.isFinite(usdRef) || usdRef <= 0 || !Number.isFinite(piUsdRate) || piUsdRate <= 0) {
    return "Pi amount requires a positive reference amount and a valid rate.";
  }
  const difference = Math.abs(value * piUsdRate - usdRef) / usdRef;
  if (!Number.isFinite(difference) || difference > 0.01) {
    return "Pi amount must be within 1% of the reference amount at the current rate.";
  }
  return null;
}

/** Returns the first invalid Pi amount written directly in quote text. */
export function validateEnteredPiText(rawText: string): string | null {
  for (const line of rawText.split(/\r?\n/)) {
    // The quote parser gives an explicit dollar amount precedence on the same line.
    if (/\$\s*(?:[0-9]{1,3}(?:,[0-9]{3})*(?:\.[0-9]{1,2})?|[0-9]+(?:\.[0-9]{1,2})?)/.test(line)) continue;
    const matches = line.matchAll(/(?:^|[^\w.,])([+\-−]?\s*(?:(?:[0-9][0-9,]*\.?[0-9]*)|(?:\.[0-9]+))(?:e[+\-]?[0-9]+)?)\s*(?:pi\b|π)/gi);
    for (const match of matches) {
      let token = match[1].trim();
      // "Labor - 20 Pi" uses a dash as a separator; "Labor: -20 Pi" is negative.
      if (/^[+\-−]\s+/.test(token)) token = token.replace(/^[+\-−]\s+/, "");
      token = token.replace("−", "-");
      if (!/^-?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(token) && !/^\.\d+$/.test(token) && !/e/i.test(token)) {
        return "Pi amount is not a valid number.";
      }
      const value = Number(token.replace(/,/g, ""));
      if (!Number.isFinite(value) || value <= 0) return "Pi amount must be a finite number greater than 0.";
      if (value > MAX_EXACT_PI) return "Pi amount cannot exceed 1,000,000 Pi.";
      const fraction = token.split(".")[1] || "";
      if (/[1-9]/.test(fraction.slice(2)) || Number(value.toFixed(2)) !== value) {
        return "Pi amount can have at most 2 decimal places.";
      }
    }
    if (/(?:^|[^\w])[+\-−]?(?:infinity|nan)\s*(?:pi\b|π)/i.test(line)) {
      return "Pi amount must be a finite number greater than 0.";
    }
  }
  return null;
}
