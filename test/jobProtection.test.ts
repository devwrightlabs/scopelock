import { describe, expect, it } from "vitest";
import {
  addMonths,
  daysBetween,
  formatPiAmount,
  isValidIsoDate,
  lockedJobTotalUsd,
  parseWarrantyRecord,
  paymentReleaseCheck,
  warrantyStatus,
} from "../shared/jobProtection.ts";
import type { ChangeOrder, Job, Milestone, PunchItem, Quote } from "../shared/types.ts";

const lockedJob = { id: "job1", status: "locked", winningQuoteId: "q1" } as Job;
const quotingJob = { id: "job2", status: "quoting", winningQuoteId: null } as Job;
const quote = { id: "q1", totalAmount: 1000 } as Quote;

function punch(status: PunchItem["status"], id = "p1"): PunchItem {
  return { id, jobId: "job1", title: "Touch up paint", notes: "", status, signoffPhotoHash: "", createdAt: "" };
}

function order(status: ChangeOrder["status"], delta = 100): ChangeOrder {
  return {
    id: "co1",
    jobId: "job1",
    coNumber: "CO-1",
    proposedBy: "contractor",
    proposerName: "Crew",
    description: "Extra outlet",
    reason: "",
    priceDelta: delta,
    timelineDelta: "",
    photoHash: "",
    scopeHashRef: "",
    status,
    decisionNote: "",
    createdAt: "",
  };
}

function milestone(status: Milestone["status"], amountUsd: number, id = "m1"): Milestone {
  return {
    id,
    jobId: "job1",
    title: "Milestone",
    amountUsd,
    contractorPiUsername: "crew",
    status,
    receiptTxid: status === "confirmed_paid" ? "tx_123" : "",
    createdAt: "",
  };
}

describe("final payment release check", () => {
  it("handles a quoting job separately even when quotes and default open punch items exist", () => {
    const check = paymentReleaseCheck({
      job: quotingJob,
      quotes: [quote],
      changeOrders: [],
      punchItems: [punch("open", "default-1"), punch("open", "default-2")],
      milestones: [],
    });
    expect(check.stage).toBe("quoting");
    expect(check.isLocked).toBe(false);
    expect(check.lockedTotalUsd).toBe(0);
    expect(check.holdbackUsd).toBe(0);
    expect(check.suggestedReleaseUsd).toBe(0);
    expect(check.openPunch).toEqual([]);
    expect(check.ready).toBe(false);
    expect(check.headline).toMatch(/quoting/i);
  });

  it("does not fall back to quotes[0] when a locked job has no matching winningQuoteId", () => {
    const noWinner = { id: "job3", status: "locked", winningQuoteId: null } as Job;
    expect(lockedJobTotalUsd({ job: noWinner, quotes: [quote], changeOrders: [] })).toBe(0);

    const missingWinner = { id: "job4", status: "in_progress", winningQuoteId: "q_missing" } as Job;
    expect(lockedJobTotalUsd({ job: missingWinner, quotes: [quote], changeOrders: [] })).toBe(0);

    const check = paymentReleaseCheck({
      job: noWinner,
      quotes: [quote],
      changeOrders: [],
      punchItems: [punch("open")],
      milestones: [],
    });
    expect(check.isLocked).toBe(false);
    expect(check.lockedTotalUsd).toBe(0);
    expect(check.holdbackUsd).toBe(0);
    expect(check.suggestedReleaseUsd).toBe(0);
  });

  it("holds 10% while punch items are open on a locked job", () => {
    const check = paymentReleaseCheck({
      job: lockedJob,
      quotes: [quote],
      changeOrders: [order("approved", 200)],
      punchItems: [punch("open")],
      milestones: [],
    });
    expect(check.isLocked).toBe(true);
    expect(check.lockedTotalUsd).toBe(1200);
    expect(check.confirmedPaidUsd).toBe(0);
    expect(check.remainingUsd).toBe(1200);
    expect(check.holdbackUsd).toBe(120);
    expect(check.suggestedReleaseUsd).toBe(1080);
    expect(check.ready).toBe(false);
    expect(check.headline).toMatch(/Hold/);
  });

  it("subtracts confirmed_paid milestones and ignores pending/requested milestones", () => {
    const check = paymentReleaseCheck({
      job: lockedJob,
      quotes: [quote],
      changeOrders: [],
      punchItems: [punch("open")],
      milestones: [
        milestone("confirmed_paid", 500, "m1"),
        milestone("pending", 300, "m2"),
        milestone("requested", 200, "m3"),
      ],
    });
    expect(check.lockedTotalUsd).toBe(1000);
    expect(check.confirmedPaidUsd).toBe(500);
    expect(check.remainingUsd).toBe(500);
    expect(check.holdbackUsd).toBe(100);
    expect(check.suggestedReleaseUsd).toBe(400);
  });

  it("clamps suggested release amount at zero when confirmed_paid milestones leave less than the holdback", () => {
    const check = paymentReleaseCheck({
      job: lockedJob,
      quotes: [quote],
      changeOrders: [],
      punchItems: [punch("open")],
      milestones: [milestone("confirmed_paid", 950, "m1")],
    });
    expect(check.lockedTotalUsd).toBe(1000);
    expect(check.confirmedPaidUsd).toBe(950);
    expect(check.remainingUsd).toBe(50);
    expect(check.holdbackUsd).toBe(50);
    expect(check.suggestedReleaseUsd).toBe(0);
  });

  it("reports zero suggested release when confirmed_paid milestones already cover the locked total", () => {
    const check = paymentReleaseCheck({
      job: lockedJob,
      quotes: [quote],
      changeOrders: [],
      punchItems: [punch("signed_off")],
      milestones: [milestone("confirmed_paid", 1000, "m1")],
    });
    expect(check.ready).toBe(true);
    expect(check.remainingUsd).toBe(0);
    expect(check.holdbackUsd).toBe(0);
    expect(check.suggestedReleaseUsd).toBe(0);
    expect(check.headline).toMatch(/already marked paid/i);
  });

  it("releases the full remaining locked total when punch and change orders are clear", () => {
    const check = paymentReleaseCheck({
      job: lockedJob,
      quotes: [quote],
      changeOrders: [order("approved", 0), order("declined", 50)],
      punchItems: [punch("signed_off")],
      milestones: [milestone("confirmed_paid", 400, "m1")],
    });
    expect(check.ready).toBe(true);
    expect(check.holdbackUsd).toBe(0);
    expect(check.remainingUsd).toBe(600);
    expect(check.suggestedReleaseUsd).toBe(600);
  });

  it("formats amounts in Pi without a dollar sign or pi glyph, and handles invalid rates", () => {
    const text = formatPiAmount(10, 0.05);
    expect(text).toBe("200.00 Pi");
    expect(text.includes("$")).toBe(false);
    expect(text.includes("π")).toBe(false);
    expect(formatPiAmount(10, 0)).toBe("Pi estimate unavailable");
    expect(formatPiAmount(10, Number.NaN)).toBe("Pi estimate unavailable");
  });
});

describe("warranty tracker and validation", () => {
  it("adds months and clamps month-end dates while rejecting impossible calendar dates", () => {
    expect(addMonths("2026-01-31", 1)).toBe("2026-02-28");
    expect(addMonths("2026-12-15", 2)).toBe("2027-02-15");
    expect(addMonths("2028-02-29", 12)).toBe("2029-02-28");

    expect(isValidIsoDate("2026-02-30")).toBe(false);
    expect(isValidIsoDate("2026-02-29")).toBe(false);
    expect(isValidIsoDate("2026-04-31")).toBe(false);
    expect(isValidIsoDate("2026-13-01")).toBe(false);
    expect(isValidIsoDate("2028-02-29")).toBe(true);

    expect(addMonths("2026-02-30", 12)).toBeNull();
    expect(addMonths("2026-04-31", 6)).toBeNull();
    expect(daysBetween("2026-02-30", "2026-03-01")).toBeNull();
  });

  it("rejects invalid warranty records including missing or non-array callbacks and impossible dates", () => {
    expect(parseWarrantyRecord(null)).toBeNull();
    expect(parseWarrantyRecord([])).toBeNull();
    expect(parseWarrantyRecord({ completedOn: "2026-12-01", warrantyMonths: 12 })).toBeNull();
    expect(parseWarrantyRecord({ completedOn: "2026-12-01", warrantyMonths: 12, callbacks: "bad" })).toBeNull();
    expect(parseWarrantyRecord({ completedOn: "2026-12-01", warrantyMonths: 12, callbacks: {} })).toBeNull();
    expect(parseWarrantyRecord({ completedOn: "2026-02-30", warrantyMonths: 12, callbacks: [] })).toBeNull();
    expect(parseWarrantyRecord({ completedOn: "2026-12-01", warrantyMonths: 0, callbacks: [] })).toBeNull();
    expect(parseWarrantyRecord({ completedOn: "2026-12-01", warrantyMonths: 999, callbacks: [] })).toBeNull();

    const valid = parseWarrantyRecord({
      completedOn: "2026-12-01",
      warrantyMonths: 12,
      callbacks: [
        { id: "cb1", date: "2026-12-10", note: "  Minor   leak  " },
        { id: "cb_bad_date", date: "2026-02-30", note: "Impossible date" },
        "not-an-object",
      ],
    });
    expect(valid).toEqual({
      completedOn: "2026-12-01",
      warrantyMonths: 12,
      callbacks: [{ id: "cb1", date: "2026-12-10", note: "Minor leak" }],
    });
  });

  it("flags a warranty ending within 30 days, an expired warranty, and impossible completion dates", () => {
    const soon = warrantyStatus({ completedOn: "2026-01-10", warrantyMonths: 12, callbacks: [] }, "2026-12-20");
    expect(soon.phase).toBe("ending-soon");
    expect(soon.endsOn).toBe("2027-01-10");
    const expired = warrantyStatus({ completedOn: "2025-01-01", warrantyMonths: 6, callbacks: [] }, "2026-12-27");
    expect(expired.phase).toBe("expired");
    const unset = warrantyStatus(null, "2026-12-27");
    expect(unset.phase).toBe("unset");
    const impossible = warrantyStatus({ completedOn: "2026-02-30", warrantyMonths: 12, callbacks: [] }, "2026-12-27");
    expect(impossible.phase).toBe("unset");
    expect(impossible.endsOn).toBeNull();
  });
});
