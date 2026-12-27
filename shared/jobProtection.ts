/**
 * ScopeLock final-payment release check and warranty callback tracker.
 * Amounts in job records are stored as USD-pegged numbers; the UI shows Pi only.
 * Warranty dates and callback notes stay on this device (localStorage).
 */

import type { ChangeOrder, JobBundle, PunchItem, Quote } from "./types.ts";
import { usdToPi } from "./pegpay.ts";

export interface PaymentReleaseCheck {
  openPunch: PunchItem[];
  pendingOrders: ChangeOrder[];
  lockedTotalUsd: number;
  holdbackUsd: number;
  releasableUsd: number;
  ready: boolean;
  headline: string;
  detail: string;
}

export function lockedJobTotalUsd(bundle: Pick<JobBundle, "job" | "quotes" | "changeOrders">): number {
  const winning: Quote | undefined =
    bundle.quotes.find((q) => q.id === bundle.job.winningQuoteId) || bundle.quotes[0];
  const base = winning?.totalAmount ?? 0;
  const approved = bundle.changeOrders
    .filter((co) => co.status === "approved")
    .reduce((sum, co) => sum + co.priceDelta, 0);
  return Math.round((base + approved) * 100) / 100;
}

/**
 * Suggest holding 10% of the locked total while punch items are open or
 * change orders are still waiting on a decision. Once both are clear, release all.
 */
export function paymentReleaseCheck(
  bundle: Pick<JobBundle, "job" | "quotes" | "changeOrders" | "punchItems">,
  holdbackPercent = 10,
): PaymentReleaseCheck {
  const openPunch = bundle.punchItems.filter((p) => p.status === "open");
  const pendingOrders = bundle.changeOrders.filter((co) => co.status === "pending");
  const lockedTotalUsd = lockedJobTotalUsd(bundle);
  const blocked = openPunch.length > 0 || pendingOrders.length > 0;
  const pct = Math.min(50, Math.max(0, holdbackPercent));
  const holdbackUsd = blocked ? Math.round(lockedTotalUsd * (pct / 100) * 100) / 100 : 0;
  const releasableUsd = Math.round((lockedTotalUsd - holdbackUsd) * 100) / 100;
  const ready = !blocked && lockedTotalUsd > 0;
  let headline: string;
  let detail: string;
  if (lockedTotalUsd <= 0) {
    headline = "No locked quote yet";
    detail = "Lock a winning quote before deciding what to pay at the end of the job.";
  } else if (ready) {
    headline = "Clear to release the final payment";
    detail = "No open punch items and no change orders waiting on a decision.";
  } else {
    const bits: string[] = [];
    if (openPunch.length) bits.push(openPunch.length + " open punch item" + (openPunch.length === 1 ? "" : "s"));
    if (pendingOrders.length) bits.push(pendingOrders.length + " pending change order" + (pendingOrders.length === 1 ? "" : "s"));
    headline = "Hold part of the final payment";
    detail = bits.join(" and ") + " still open. A " + pct + "% holdback keeps leverage until they are closed.";
  }
  return { openPunch, pendingOrders, lockedTotalUsd, holdbackUsd, releasableUsd, ready, headline, detail };
}

export function formatPiAmount(usdAmount: number, piUsdRate: number): string {
  const pi = usdToPi(usdAmount, piUsdRate);
  return pi.toFixed(2) + " Pi";
}

export interface WarrantyRecord {
  completedOn: string;
  warrantyMonths: number;
  callbacks: { id: string; date: string; note: string }[];
}

export function addMonths(isoDate: string, months: number): string | null {
  const m = isoDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const date = new Date(Date.UTC(year, month - 1 + months, 1));
  const lastDay = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
  date.setUTCDate(Math.min(day, lastDay));
  return date.toISOString().slice(0, 10);
}

export function daysBetween(fromIso: string, toIso: string): number | null {
  const a = Date.parse(fromIso + "T00:00:00Z");
  const b = Date.parse(toIso + "T00:00:00Z");
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.round((b - a) / 86400000);
}

export interface WarrantyStatus {
  endsOn: string | null;
  daysLeft: number | null;
  phase: "unset" | "active" | "ending-soon" | "expired";
  headline: string;
  detail: string;
}

export function warrantyStatus(record: WarrantyRecord | null, todayIso: string): WarrantyStatus {
  if (!record || !record.completedOn || !Number.isFinite(record.warrantyMonths) || record.warrantyMonths <= 0) {
    return {
      endsOn: null,
      daysLeft: null,
      phase: "unset",
      headline: "Warranty clock not started",
      detail: "Add the completion date and warranty length so you know how long you can still call the contractor back.",
    };
  }
  const endsOn = addMonths(record.completedOn, Math.round(record.warrantyMonths));
  if (!endsOn) {
    return {
      endsOn: null,
      daysLeft: null,
      phase: "unset",
      headline: "Completion date looks invalid",
      detail: "Use a date like 2026-12-27.",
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

export function sanitizeCallbackNote(note: string): string {
  return note.replace(/\s+/g, " ").trim().slice(0, 180);
}
