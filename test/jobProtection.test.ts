import { describe, expect, it } from "vitest";
import {
  addMonths,
  formatPiAmount,
  paymentReleaseCheck,
  warrantyStatus,
} from "../shared/jobProtection.ts";
import type { ChangeOrder, Job, PunchItem, Quote } from "../shared/types.ts";

const job = { id: "job1", winningQuoteId: "q1" } as Job;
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

describe("final payment release check", () => {
  it("holds 10% while punch items are open", () => {
    const check = paymentReleaseCheck({
      job,
      quotes: [quote],
      changeOrders: [order("approved", 200)],
      punchItems: [punch("open")],
    });
    expect(check.lockedTotalUsd).toBe(1200);
    expect(check.holdbackUsd).toBe(120);
    expect(check.releasableUsd).toBe(1080);
    expect(check.ready).toBe(false);
    expect(check.headline).toMatch(/Hold/);
  });

  it("releases the full locked total when punch and change orders are clear", () => {
    const check = paymentReleaseCheck({
      job,
      quotes: [quote],
      changeOrders: [order("approved", 0), order("declined", 50)],
      punchItems: [punch("signed_off")],
    });
    expect(check.ready).toBe(true);
    expect(check.holdbackUsd).toBe(0);
    expect(check.releasableUsd).toBe(1000);
  });

  it("formats amounts in Pi without a dollar sign or pi glyph", () => {
    const text = formatPiAmount(10, 0.05);
    expect(text).toBe("200.00 Pi");
    expect(text.includes("$")).toBe(false);
    expect(text.includes("π")).toBe(false);
  });
});

describe("warranty tracker", () => {
  it("adds months and clamps month-end dates", () => {
    expect(addMonths("2026-01-31", 1)).toBe("2026-02-28");
    expect(addMonths("2026-12-15", 2)).toBe("2027-02-15");
  });

  it("flags a warranty ending within 30 days and an expired warranty", () => {
    const soon = warrantyStatus({ completedOn: "2026-01-10", warrantyMonths: 12, callbacks: [] }, "2026-12-20");
    expect(soon.phase).toBe("ending-soon");
    expect(soon.endsOn).toBe("2027-01-10");
    const expired = warrantyStatus({ completedOn: "2025-01-01", warrantyMonths: 6, callbacks: [] }, "2026-12-27");
    expect(expired.phase).toBe("expired");
    const unset = warrantyStatus(null, "2026-12-27");
    expect(unset.phase).toBe("unset");
  });
});
