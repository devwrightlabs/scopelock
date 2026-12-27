import type { ChangeOrder, Job, Quote } from "./types.ts";
import { computeLockedTotal } from "./driftDetector.ts";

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

export function buildChangeRequestComparisons(
  job: Job,
  winningQuote: Quote | undefined,
  changeOrders: ChangeOrder[],
  scopeVersions: { version: number; scopeHash: string }[] = [],
): ChangeRequestComparison[] {
  const totals = computeLockedTotal(winningQuote, changeOrders);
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
      hasWinningQuote: Boolean(winningQuote),
      scopeMatches: findScopeMatches(job, co),
      scopeChangedSinceRequest: scopeChanged,
      requestedScopeVersion: requested ? requested.version : null,
      currentScopeVersion: job.scopeVersion,
    };
  });
}
