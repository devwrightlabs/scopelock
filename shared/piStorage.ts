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
