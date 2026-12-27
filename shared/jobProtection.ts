/**
 * ScopeLock final-payment release check and warranty callback tracker.
 * Amounts in job records are stored as USD-reference numbers; the UI shows Pi estimates only.
 * Warranty dates and callback notes stay on this device (localStorage).
 */

import type { ChangeOrder, Job, JobBundle, Milestone, PunchItem, Quote } from "./types.ts";
import { usdToPi } from "./pegpay.ts";

export interface PaymentReleaseCheck {
  stage: "quoting" | "unlocked_quote" | "locked";
  isLocked: boolean;
  openPunch: PunchItem[];
  pendingOrders: ChangeOrder[];
  lockedTotalUsd: number;
  confirmedPaidUsd: number;
  remainingUsd: number;
  holdbackUsd: number;
  suggestedReleaseUsd: number;
  ready: boolean;
  headline: string;
  detail: string;
}

export function isJobLocked(job: Pick<Job, "status">): boolean {
  return job.status === "locked" || job.status === "in_progress" || job.status === "completed";
}

export function lockedJobTotalUsd(bundle: Pick<JobBundle, "job" | "quotes" | "changeOrders">): number {
  if (!isJobLocked(bundle.job) || !bundle.job.winningQuoteId) {
    return 0;
  }
  const winning: Quote | undefined = bundle.quotes.find((q) => q.id === bundle.job.winningQuoteId);
  if (!winning) {
    return 0;
  }
  const base = Number.isFinite(winning.totalAmount) ? winning.totalAmount : 0;
  const approved = bundle.changeOrders
    .filter((co) => co.status === "approved")
    .reduce((sum, co) => sum + (Number.isFinite(co.priceDelta) ? co.priceDelta : 0), 0);
  return Math.max(0, Math.round((base + approved) * 100) / 100);
}

/**
 * Suggest holding 10% of the locked total while punch items are open or
 * change orders are still waiting on a decision. Subtracts confirmed_paid
 * milestones and clamps the suggested release amount at zero.
 * Jobs still in the quoting stage are handled separately before any holdback check.
 */
export function paymentReleaseCheck(
  bundle: Pick<JobBundle, "job" | "quotes" | "changeOrders" | "punchItems"> & {
    milestones?: Milestone[];
  },
  holdbackPercent = 10,
): PaymentReleaseCheck {
  if (bundle.job.status === "quoting") {
    return {
      stage: "quoting",
      isLocked: false,
      openPunch: [],
      pendingOrders: [],
      lockedTotalUsd: 0,
      confirmedPaidUsd: 0,
      remainingUsd: 0,
      holdbackUsd: 0,
      suggestedReleaseUsd: 0,
      ready: false,
      headline: "Job is still in quoting",
      detail:
        "Compare quotes and lock a winning bid before using the final-payment release check. Default punch items apply once the job is locked.",
    };
  }

  const openPunch = bundle.punchItems.filter((p) => p.status === "open");
  const pendingOrders = bundle.changeOrders.filter((co) => co.status === "pending");
  const lockedTotalUsd = lockedJobTotalUsd(bundle);

  if (!isJobLocked(bundle.job) || lockedTotalUsd <= 0) {
    return {
      stage: "unlocked_quote",
      isLocked: false,
      openPunch,
      pendingOrders,
      lockedTotalUsd: 0,
      confirmedPaidUsd: 0,
      remainingUsd: 0,
      holdbackUsd: 0,
      suggestedReleaseUsd: 0,
      ready: false,
      headline: "No locked quote yet",
      detail: "Lock a winning quote before deciding what to pay at the end of the job.",
    };
  }

  const confirmedPaidUsd =
    Math.round(
      (bundle.milestones ?? [])
        .filter((m) => m.status === "confirmed_paid" && Number.isFinite(m.amountUsd) && m.amountUsd > 0)
        .reduce((sum, m) => sum + m.amountUsd, 0) * 100,
    ) / 100;

  const remainingUsd = Math.max(0, Math.round((lockedTotalUsd - confirmedPaidUsd) * 100) / 100);
  const blocked = openPunch.length > 0 || pendingOrders.length > 0;
  const pct = Math.min(50, Math.max(0, holdbackPercent));
  const rawHoldbackUsd = blocked ? Math.round(lockedTotalUsd * (pct / 100) * 100) / 100 : 0;
  const holdbackUsd = Math.min(remainingUsd, rawHoldbackUsd);
  const suggestedReleaseUsd = Math.max(
    0,
    Math.round((lockedTotalUsd - rawHoldbackUsd - confirmedPaidUsd) * 100) / 100,
  );
  const ready = !blocked && lockedTotalUsd > 0;

  const bits: string[] = [];
  if (openPunch.length) bits.push(openPunch.length + " open punch item" + (openPunch.length === 1 ? "" : "s"));
  if (pendingOrders.length) {
    bits.push(pendingOrders.length + " pending change order" + (pendingOrders.length === 1 ? "" : "s"));
  }

  let headline: string;
  let detail: string;
  if (remainingUsd <= 0 && !blocked) {
    headline = "Locked total already marked paid";
    detail =
      "Confirmed paid milestones already cover the locked total, and no punch items or change orders remain open.";
  } else if (remainingUsd <= 0 && blocked) {
    headline = "Resolve open items before any extra payment";
    detail =
      bits.join(" and ") +
      " still open, and confirmed paid milestones already cover the locked total. Suggested release amount is 0.";
  } else if (ready) {
    headline = "Clear to release the remaining balance";
    detail =
      confirmedPaidUsd > 0
        ? "No open punch items and no pending change orders. Confirmed paid milestones have been subtracted."
        : "No open punch items and no change orders waiting on a decision.";
  } else {
    headline = "Hold part of the final payment";
    detail =
      bits.join(" and ") +
      " still open. A " +
      pct +
      "% holdback keeps leverage until they are closed.";
  }

  return {
    stage: "locked",
    isLocked: true,
    openPunch,
    pendingOrders,
    lockedTotalUsd,
    confirmedPaidUsd,
    remainingUsd,
    holdbackUsd,
    suggestedReleaseUsd,
    ready,
    headline,
    detail,
  };
}

export function formatPiAmount(usdAmount: number, piUsdRate: number): string {
  if (!Number.isFinite(piUsdRate) || piUsdRate <= 0 || !Number.isFinite(usdAmount)) {
    return "Pi estimate unavailable";
  }
  if (usdAmount <= 0) return "0.00 Pi";
  const pi = usdToPi(usdAmount, piUsdRate);
  return pi.toFixed(2) + " Pi";
}

export interface WarrantyCallback {
  id: string;
  date: string;
  note: string;
}

export interface WarrantyRecord {
  completedOn: string;
  warrantyMonths: number;
  callbacks: WarrantyCallback[];
}

export function isValidIsoDate(isoDate: unknown): isoDate is string {
  if (typeof isoDate !== "string") return false;
  const m = isoDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const check = new Date(Date.UTC(year, month - 1, day));
  return (
    check.getUTCFullYear() === year &&
    check.getUTCMonth() === month - 1 &&
    check.getUTCDate() === day
  );
}

export function addMonths(isoDate: string, months: number): string | null {
  if (!isValidIsoDate(isoDate) || !Number.isFinite(months)) return null;
  const [year, month, day] = isoDate.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1 + Math.round(months), 1));
  const lastDay = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
  date.setUTCDate(Math.min(day, lastDay));
  return date.toISOString().slice(0, 10);
}

export function daysBetween(fromIso: string, toIso: string): number | null {
  if (!isValidIsoDate(fromIso) || !isValidIsoDate(toIso)) return null;
  const a = Date.parse(fromIso + "T00:00:00Z");
  const b = Date.parse(toIso + "T00:00:00Z");
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.round((b - a) / 86400000);
}

export function sanitizeCallbackNote(note: string): string {
  return note.replace(/\s+/g, " ").trim().slice(0, 180);
}

export function parseWarrantyRecord(raw: unknown): WarrantyRecord | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (!isValidIsoDate(obj.completedOn)) return null;
  const warrantyMonths = Number(obj.warrantyMonths);
  if (!Number.isFinite(warrantyMonths) || warrantyMonths < 1 || warrantyMonths > 120) return null;
  if (!Array.isArray(obj.callbacks)) return null;

  const callbacks: WarrantyCallback[] = [];
  for (const item of obj.callbacks) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const cb = item as Record<string, unknown>;
    if (typeof cb.id !== "string" || !cb.id.trim()) continue;
    if (!isValidIsoDate(cb.date)) continue;
    if (typeof cb.note !== "string") continue;
    const cleanNote = sanitizeCallbackNote(cb.note);
    if (!cleanNote) continue;
    callbacks.push({ id: cb.id.trim(), date: cb.date, note: cleanNote });
    if (callbacks.length >= 30) break;
  }

  return {
    completedOn: obj.completedOn,
    warrantyMonths: Math.round(warrantyMonths),
    callbacks,
  };
}

export interface WarrantyStatus {
  endsOn: string | null;
  daysLeft: number | null;
  phase: "unset" | "active" | "ending-soon" | "expired";
  headline: string;
  detail: string;
}

export function warrantyStatus(record: WarrantyRecord | null, todayIso: string): WarrantyStatus {
  if (
    !record ||
    !record.completedOn ||
    !Number.isFinite(record.warrantyMonths) ||
    record.warrantyMonths < 1 ||
    record.warrantyMonths > 120
  ) {
    return {
      endsOn: null,
      daysLeft: null,
      phase: "unset",
      headline: "Warranty clock not started",
      detail:
        "Add the completion date and warranty length so you know how long you can still call the contractor back.",
    };
  }
  const endsOn = addMonths(record.completedOn, Math.round(record.warrantyMonths));
  if (!endsOn) {
    return {
      endsOn: null,
      daysLeft: null,
      phase: "unset",
      headline: "Completion date looks invalid",
      detail: "Use a valid calendar date like 2026-12-27.",
    };
  }
  const daysLeft = daysBetween(todayIso, endsOn);
  if (daysLeft === null) {
    return { endsOn, daysLeft: null, phase: "unset", headline: "Could not read today", detail: "" };
  }
  if (daysLeft < 0) {
    return {
      endsOn,
      daysLeft,
      phase: "expired",
      headline: "Warranty ended " + endsOn,
      detail: "The written warranty window is over. Keep your photos and signed scope if you still need a record.",
    };
  }
  if (daysLeft <= 30) {
    return {
      endsOn,
      daysLeft,
      phase: "ending-soon",
      headline: "Warranty ends in " + daysLeft + " day" + (daysLeft === 1 ? "" : "s"),
      detail: "Walk the job before " + endsOn + " and log any callback while the warranty still covers it.",
    };
  }
  return {
    endsOn,
    daysLeft,
    phase: "active",
    headline: "Warranty active until " + endsOn,
    detail: daysLeft + " days left to report defects covered by the warranty.",
  };
}
