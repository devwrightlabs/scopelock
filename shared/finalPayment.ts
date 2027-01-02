import type { ChangeOrder, Job, Milestone, Quote } from "./types.ts";
import { buildDirectPaymentRequestCard, usdToPi, type DirectPaymentRequestCard } from "./pegpay.ts";
import { isValidPiUsdRate, usdRefToPiEstimate } from "./currencyDisplay.ts";
import { roundPi } from "./piStorage.ts";

export interface FinalPayment {
  quoteId: string;
  basePi: number;
  baseSource: "stored" | "current-rate";
  changeOrders: { id: string; coNumber: string; label: string; pi: number }[];
  paidPi: number;
  paidLabel: string | null;
  piAmount: number;
  card: DirectPaymentRequestCard | null;
}

export function approvedChangeOrders(changeOrders: ChangeOrder[]): ChangeOrder[] {
  return changeOrders.filter((co) => co.status === "approved" && co.priceDelta !== 0);
}

export function milestonePaymentPi(
  quote: Quote | undefined,
  changeOrders: ChangeOrder[],
  milestone: Pick<Milestone, "amountUsd">,
  currentRate: number | null,
): { pi: number | null; stored: boolean; changesPi: number | null } {
  const stored = quote?.piAmounts?.total;
  const approved = approvedChangeOrders(changeOrders);
  const delta = approved.reduce((sum, co) => sum + co.priceDelta, 0);
  if (
    quote &&
    stored &&
    approved.length > 0 &&
    milestone.amountUsd !== quote.totalAmount &&
    milestone.amountUsd === Math.round((quote.totalAmount + delta) * 100) / 100
  ) {
    let changes = 0;
    for (const co of approved) {
      const converted = usdRefToPiEstimate(co.priceDelta, currentRate);
      if (converted === null) return { pi: null, stored: true, changesPi: null };
      changes += converted;
    }
    changes = roundPi(changes);
    return { pi: roundPi(stored.pi + changes), stored: true, changesPi: changes };
  }
  const pi = milestonePi(quote, milestone, currentRate);
  const usesStored = Boolean(stored && (milestone.amountUsd <= quote!.totalAmount ||
    milestone.amountUsd === Math.round(quote!.totalAmount * 100) / 100));
  return { pi, stored: usesStored, changesPi: null };
}

export function calculateFinalPayment(
  job: Job,
  quote: Quote,
  changeOrders: ChangeOrder[],
  milestones: Milestone[],
  currentRate: number | null,
): FinalPayment | null {
  const stored = quote.piAmounts?.total;
  if (!stored && !isValidPiUsdRate(currentRate)) return null;
  const basePi = stored ? stored.pi : usdToPi(quote.totalAmount, currentRate!);
  const changes: FinalPayment["changeOrders"] = [];
  for (const co of approvedChangeOrders(changeOrders)) {
    const pi = usdRefToPiEstimate(co.priceDelta, currentRate);
    if (pi === null) return null;
    changes.push({
      id: co.id,
      coNumber: co.coNumber,
      label: "Change order " + co.coNumber + " (estimated at current rate)",
      pi,
    });
  }

  let paidPi = 0;
  const paid = milestones.filter((m) => m.status === "confirmed_paid" && m.amountUsd > 0);
  for (const milestone of paid) {
    const amount = milestonePaymentPi(quote, changeOrders, milestone, currentRate).pi;
    if (amount === null) return null;
    paidPi += amount;
  }
  paidPi = roundPi(paidPi);
  const piAmount = Math.max(
    0,
    roundPi(basePi + changes.reduce((sum, change) => sum + change.pi, 0) - paidPi),
  );
  const card =
    piAmount > 0 && quote.contractorPiUsername.trim()
      ? buildDirectPaymentRequestCard({
          contractorPiUsername: quote.contractorPiUsername,
          amountUsd: quote.totalAmount,
          jobTitle: job.title,
          milestoneTitle: "Final payment",
          exactPi: piAmount,
        })
      : null;
  return {
    quoteId: quote.id,
    basePi,
    baseSource: stored ? "stored" : "current-rate",
    changeOrders: changes,
    paidPi,
    paidLabel: paid.length
      ? stored
        ? "Previously paid milestones (calculated at the rate saved with the quote)"
        : "Previously paid milestones (estimated at current rate)"
      : null,
    piAmount,
    card,
  };
}

/** Milestones have no stored Pi column. Attribute them to the saved quote's rate when available. */
export function milestonePi(
  quote: Quote | undefined,
  milestone: Pick<Milestone, "amountUsd">,
  currentRate: number | null,
): number | null {
  const stored = quote?.piAmounts?.total;
  if (stored) {
    if (milestone.amountUsd === quote!.totalAmount || milestone.amountUsd === Math.round(quote!.totalAmount * 100) / 100) {
      return stored.pi;
    }
    // A partial milestone is a share of the agreed quote, valued at the rate saved with it.
    if (quote!.totalAmount > 0 && milestone.amountUsd < quote!.totalAmount) {
      return roundPi((stored.pi * milestone.amountUsd) / quote!.totalAmount);
    }
  }
  return isValidPiUsdRate(currentRate) ? usdToPi(milestone.amountUsd, currentRate) : null;
}
