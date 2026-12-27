import type { ChangeOrder, Job, Quote } from "./types.ts";
import { computeLockedTotal } from "./driftDetector.ts";
import { isJobLocked } from "./jobProtection.ts";

/**
 * Change-request comparison (display only, no stored data changes).
 * For each pending change order, shows the client and freelancer what the locked
 * project total becomes if the request is approved versus declined, how much the
 * job has grown from the original winning quote, and whether the request touches
 * work the locked scope already includes or explicitly excludes.
 */

export type ScopeMatchKind = "included" | "excluded";

export interface ScopeMatch {
  kind: ScopeMatchKind;
  line: string;
  terms: string[];
}

export interface ChangeRequestComparison {
  id: string;
  coNumber: string;
  description: string;
  proposedBy: string;
  timelineDelta: string;
  priceDelta: number;
  currentLockedTotal: number;
  totalIfApproved: number;
  totalIfDeclined: number;
  baseTotal: number;
  growthIfApprovedPercent: number | null;
  hasWinningQuote: boolean;
  /** True only when the job passes the same locked-state check as Final Pay. */
  scopeLocked: boolean;
  /** True when approving this request would push the project total below zero. */
  creditExceedsTotal: boolean;
  scopeMatches: ScopeMatch[];
  scopeChangedSinceRequest: boolean;
  requestedScopeVersion: number | null;
  currentScopeVersion: number;
}

const STOP_WORDS = new Set([
  "about", "above", "after", "again", "against", "along", "around", "because", "before", "being",
  "below", "between", "could", "during", "every", "existing", "extra", "their", "there", "these",
  "those", "through", "under", "until", "where", "which", "while", "would", "other", "shall",
  "should", "including", "included", "exclude", "excluded", "includes", "please", "needed",
  "replace", "repair", "install", "remove", "provide", "labor", "parts", "material", "materials",
  "work", "works", "price", "cost", "costs", "total", "scope", "customer", "owner", "client",
]);

function terms(text: string): string[] {
  const out: string[] = [];
  for (const w of text.toLowerCase().split(/[^a-z0-9]+/)) {
    if (w.length >= 4 && !STOP_WORDS.has(w) && !out.includes(w)) out.push(w);
  }
  return out;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function findScopeMatches(job: Job, co: ChangeOrder): ScopeMatch[] {
  const requestTerms = terms((co.description || "") + " " + (co.reason || ""));
  if (requestTerms.length === 0) return [];
  const matches: ScopeMatch[] = [];
  const scan = (lines: string[] | undefined, kind: ScopeMatchKind) => {
    for (const line of lines || []) {
      const lineTerms = terms(line);
      const hit = requestTerms.filter((t) => lineTerms.includes(t));
      if (hit.length > 0) matches.push({ kind, line, terms: hit });
    }
  };
  scan(job.scope?.excluded, "excluded");
  scan(job.scope?.included, "included");
  return matches;
}

function round2b(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * The quote the project total is based on: only the quote recorded as the winning bid.
 * Never falls back to the first quote in the list.
 */
export function selectedWinningQuote(job: Pick<Job, "winningQuoteId">, quotes: Quote[]): Quote | undefined {
  if (!job.winningQuoteId) return undefined;
  return quotes.find((q) => q.id === job.winningQuoteId);
}

/**
 * Same locked-state check as Final Pay: the job status is locked/in progress/completed,
 * a winning quote is recorded, and the locked total is zero or above.
 */
export function isScopeLockedForTotals(
  job: Pick<Job, "status" | "winningQuoteId">,
  quotes: Quote[],
  changeOrders: ChangeOrder[],
): boolean {
  if (!isJobLocked(job)) return false;
  const winning = selectedWinningQuote(job, quotes);
  if (!winning) return false;
  return computeLockedTotal(winning, changeOrders).lockedTotal >= 0;
}

/**
 * Current project total used to decide whether a credit is too large:
 * the recorded winning quote plus approved change orders (0 when no winning bid is recorded).
 */

/** Summary-card label that matches the comparison panel for the same lock state. */
export function projectTotalSummaryLabel(scopeLocked: boolean, hasWinningQuote: boolean): string {
  if (scopeLocked) return "Locked total now";
  if (hasWinningQuote) return "Unlocked quote total now";
  return "Scope not locked yet";
}

export function currentProjectTotal(
  job: Pick<Job, "winningQuoteId">,
  quotes: Quote[],
  changeOrders: ChangeOrder[],
): number {
  return computeLockedTotal(selectedWinningQuote(job, quotes), changeOrders).lockedTotal;
}

/** A credit (negative price delta) larger than the current project total. */
export function creditExceedsProjectTotal(priceDelta: number, currentTotal: number): boolean {
  if (!Number.isFinite(priceDelta) || priceDelta >= 0) return false;
  return round2b(currentTotal + priceDelta) < 0;
}

export const CREDIT_EXCEEDS_TOTAL_MESSAGE =
  "This credit is larger than the current project total, so it cannot be approved. Decline it or log a smaller credit.";

export function buildChangeRequestComparisons(
  job: Job,
  winningQuote: Quote | undefined,
  changeOrders: ChangeOrder[],
  scopeVersions: { version: number; scopeHash: string }[] = [],
  quotes?: Quote[],
): ChangeRequestComparison[] {
  // Only trust the passed quote when it is the recorded winning bid.
  const baseQuote =
    winningQuote && job.winningQuoteId && winningQuote.id === job.winningQuoteId ? winningQuote : undefined;
  const totals = computeLockedTotal(baseQuote, changeOrders);
  const quoteList = quotes ?? (baseQuote ? [baseQuote] : []);
  const scopeLocked = isScopeLockedForTotals(job, quoteList, changeOrders);
  const pending = changeOrders.filter((c) => c.status === "pending");
  return pending.map((co) => {
    const delta = Number.isFinite(co.priceDelta) ? co.priceDelta : 0;
    const totalIfApproved = round2(totals.lockedTotal + delta);
    const growth =
      totals.baseTotal > 0
        ? Math.round(((totalIfApproved - totals.baseTotal) / totals.baseTotal) * 100)
        : null;
    const ref = co.scopeHashRef || "";
    const scopeChanged = Boolean(ref) && Boolean(job.scopeHash) && ref !== job.scopeHash;
    const requested = scopeChanged ? scopeVersions.find((v) => v.scopeHash === ref) : undefined;
    return {
      id: co.id,
      coNumber: co.coNumber,
      description: co.description,
      proposedBy: co.proposerName || co.proposedBy,
      timelineDelta: (co.timelineDelta || "").trim(),
      priceDelta: round2(delta),
      currentLockedTotal: totals.lockedTotal,
      totalIfApproved,
      totalIfDeclined: totals.lockedTotal,
      baseTotal: totals.baseTotal,
      growthIfApprovedPercent: growth,
      hasWinningQuote: Boolean(baseQuote),
      scopeLocked,
      creditExceedsTotal: creditExceedsProjectTotal(delta, totals.lockedTotal),
      scopeMatches: findScopeMatches(job, co),
      scopeChangedSinceRequest: scopeChanged,
      requestedScopeVersion: requested ? requested.version : null,
      currentScopeVersion: job.scopeVersion,
    };
  });
}
