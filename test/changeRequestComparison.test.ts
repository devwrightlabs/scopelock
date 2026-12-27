import { describe, expect, it } from "vitest";
import {
  buildChangeRequestComparisons,
  creditExceedsProjectTotal,
  currentProjectTotal,
  findScopeMatches,
  isScopeLockedForTotals,
  projectTotalSummaryLabel,
} from "../shared/changeRequestComparison.ts";
import { createDefaultScope } from "../shared/quoteParser.ts";
import { formatPiEstimate } from "../shared/currencyDisplay.ts";
import type { ChangeOrder, Job, Quote } from "../shared/types.ts";

function makeJob(overrides: Partial<Job> = {}): Job {
  const scope = createDefaultScope("plumbing", "Water Heater");
  scope.included = ["Remove and replace existing 40 gallon water heater", "Haul away old tank"];
  scope.excluded = ["Drywall patching and painting", "Permit fees"];
  return {
    id: "j1",
    ownerId: "u1",
    title: "Water Heater",
    domain: "home",
    category: "plumbing",
    propertyOrVehicle: "Garage",
    status: "locked",
    winningQuoteId: "q1",
    scope,
    scopeVersion: 2,
    scopeHash: "hash-v2",
    shieldUnlocked: true,
    createdAt: "2026-12-27T00:00:00.000Z",
    updatedAt: "2026-12-27T00:00:00.000Z",
    ...overrides,
  };
}

const quote = { id: "q1", totalAmount: 1000 } as Quote;

function co(partial: Partial<ChangeOrder>): ChangeOrder {
  return {
    id: "co1",
    jobId: "j1",
    coNumber: "CO-01",
    proposedBy: "contractor",
    proposerName: "Bob",
    description: "Add expansion tank",
    reason: "Code requirement",
    priceDelta: 200,
    timelineDelta: "+1 day",
    photoHash: "",
    scopeHashRef: "hash-v2",
    status: "pending",
    decisionNote: "",
    createdAt: "2026-12-27T00:00:00.000Z",
    ...partial,
  };
}

describe("change-request comparison", () => {
  it("does not treat a quoting job as locked, even when App would fall back to quotes[0]", () => {
    const firstQuote = { id: "q-first", totalAmount: 1000 } as Quote;
    const job = makeJob({ status: "quoting", winningQuoteId: null });
    expect(isScopeLockedForTotals(job, [firstQuote], [])).toBe(false);
    // Caller passes quotes[0] as the fallback winning quote, as App.tsx does.
    const result = buildChangeRequestComparisons(job, firstQuote, [co({ priceDelta: 200 })], [], [firstQuote]);
    expect(result[0].scopeLocked).toBe(false);
    expect(result[0].hasWinningQuote).toBe(false);
    expect(result[0].currentLockedTotal).toBe(0);

    // A selected but not yet locked winning bid is still unlocked.
    const selected = makeJob({ status: "quoting", winningQuoteId: "q1" });
    const sel = buildChangeRequestComparisons(selected, quote, [co({ priceDelta: 200 })], [], [quote]);
    expect(sel[0].scopeLocked).toBe(false);
    expect(sel[0].hasWinningQuote).toBe(true);
    expect(sel[0].currentLockedTotal).toBe(1000);

    const locked = buildChangeRequestComparisons(makeJob(), quote, [co({ priceDelta: 200 })], [], [quote]);
    expect(locked[0].scopeLocked).toBe(true);
  });

  it("flags a pending credit larger than the current total instead of showing a negative total as approvable", () => {
    const big = buildChangeRequestComparisons(makeJob(), quote, [co({ priceDelta: -1500 })], [], [quote]);
    expect(big[0].currentLockedTotal).toBe(1000);
    expect(big[0].totalIfApproved).toBe(-500);
    expect(big[0].creditExceedsTotal).toBe(true);

    const exact = buildChangeRequestComparisons(makeJob(), quote, [co({ priceDelta: -1000 })], [], [quote]);
    expect(exact[0].creditExceedsTotal).toBe(false);
    expect(exact[0].totalIfApproved).toBe(0);

    const orders = [
      co({ id: "a", status: "approved", priceDelta: -400 }),
      co({ id: "p", coNumber: "CO-02", status: "pending", priceDelta: -700 }),
    ];
    expect(currentProjectTotal(makeJob(), [quote], orders)).toBe(600);
    expect(creditExceedsProjectTotal(-700, 600)).toBe(true);
    expect(creditExceedsProjectTotal(700, 600)).toBe(false);
    // No recorded winning bid: any credit exceeds a total of 0.
    expect(currentProjectTotal(makeJob({ winningQuoteId: null }), [quote], [])).toBe(0);
  });

  it("compares the locked total if a pending request is approved versus declined", () => {
    const orders = [
      co({ id: "a", coNumber: "CO-01", status: "approved", priceDelta: 100 }),
      co({ id: "p", coNumber: "CO-02", status: "pending", priceDelta: 200 }),
      co({ id: "d", coNumber: "CO-03", status: "declined", priceDelta: 500 }),
    ];
    const result = buildChangeRequestComparisons(makeJob(), quote, orders);
    expect(result).toHaveLength(1);
    expect(result[0].coNumber).toBe("CO-02");
    expect(result[0].currentLockedTotal).toBe(1100);
    expect(result[0].totalIfApproved).toBe(1300);
    expect(result[0].totalIfDeclined).toBe(1100);
    expect(result[0].growthIfApprovedPercent).toBe(30);
    expect(result[0].scopeChangedSinceRequest).toBe(false);
  });

  it("handles a credit (negative price delta) and a missing winning quote", () => {
    const credit = buildChangeRequestComparisons(makeJob(), quote, [co({ priceDelta: -150 })]);
    expect(credit[0].totalIfApproved).toBe(850);
    expect(credit[0].growthIfApprovedPercent).toBe(-15);

    const noQuote = buildChangeRequestComparisons(makeJob({ winningQuoteId: null }), undefined, [co({ priceDelta: 50 })]);
    expect(noQuote[0].hasWinningQuote).toBe(false);
    expect(noQuote[0].currentLockedTotal).toBe(0);
    expect(noQuote[0].totalIfApproved).toBe(50);
    expect(noQuote[0].growthIfApprovedPercent).toBeNull();
  });

  it("returns an empty list when nothing is pending", () => {
    expect(buildChangeRequestComparisons(makeJob(), quote, [co({ status: "approved" })])).toEqual([]);
    expect(buildChangeRequestComparisons(makeJob(), quote, [])).toEqual([]);
  });

  it("flags requests that touch excluded or already-included scope lines", () => {
    const job = makeJob();
    const excluded = findScopeMatches(job, co({ description: "Drywall patching after valve swap", reason: "" }));
    expect(excluded.some((m) => m.kind === "excluded" && m.terms.includes("drywall"))).toBe(true);

    const included = findScopeMatches(job, co({ description: "Haul away old tank", reason: "" }));
    expect(included.some((m) => m.kind === "included")).toBe(true);

    const unrelated = findScopeMatches(job, co({ description: "Add shutoff valve", reason: "Code requirement" }));
    expect(unrelated).toEqual([]);
  });

  it("flags a request written against an earlier scope version", () => {
    const versions = [
      { version: 1, scopeHash: "hash-v1" },
      { version: 2, scopeHash: "hash-v2" },
    ];
    const result = buildChangeRequestComparisons(makeJob(), quote, [co({ scopeHashRef: "hash-v1" })], versions);
    expect(result[0].scopeChangedSinceRequest).toBe(true);
    expect(result[0].requestedScopeVersion).toBe(1);
    expect(result[0].currentScopeVersion).toBe(2);

    const unknown = buildChangeRequestComparisons(makeJob(), quote, [co({ scopeHashRef: "hash-old" })], versions);
    expect(unknown[0].scopeChangedSinceRequest).toBe(true);
    expect(unknown[0].requestedScopeVersion).toBeNull();
  });

  it("shows Pi estimates only, including when the PegPay rate is unavailable", () => {
    const c = buildChangeRequestComparisons(makeJob(), quote, [co({ priceDelta: 200 })])[0];
    const withRate = formatPiEstimate(c.totalIfApproved, 0.05);
    expect(withRate).toBe("24000.00 Pi");
    expect(withRate).not.toContain("$");
    expect(formatPiEstimate(c.totalIfApproved, null)).toBe("Pi estimate unavailable");
  });

  it("treats a locked job whose total is exactly 0 as locked", () => {
    const zeroQuote = { id: "q1", totalAmount: 0 } as Quote;
    expect(isScopeLockedForTotals(makeJob(), [zeroQuote], [])).toBe(true);
    const creditedToZero = [co({ id: "a", status: "approved", priceDelta: -1000 })];
    expect(isScopeLockedForTotals(makeJob(), [quote], creditedToZero)).toBe(true);
    const negative = [co({ id: "a", status: "approved", priceDelta: -1001 })];
    expect(isScopeLockedForTotals(makeJob(), [quote], negative)).toBe(false);
  });

  it("labels the summary total the same way as the comparison panel", () => {
    expect(projectTotalSummaryLabel(true, true)).toBe("Locked total now");
    expect(projectTotalSummaryLabel(false, true)).toBe("Unlocked quote total now");
    expect(projectTotalSummaryLabel(false, false)).toBe("Scope not locked yet");
  });
});
