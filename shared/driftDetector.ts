import type { ChangeOrder, DriftAlert, Job, PunchItem, Quote } from "./types.ts";
import { formatPiEstimate, formatStoredPi, formatPiValue, projectTotalPi } from "./currencyDisplay.ts";

export function computeLockedTotal(winningQuote: Quote | undefined, changeOrders: ChangeOrder[]): {
  baseTotal: number;
  approvedDelta: number;
  pendingDelta: number;
  lockedTotal: number;
  growthPercent: number;
} {
  const baseTotal = winningQuote?.totalAmount ?? 0;
  let approvedDelta = 0;
  let pendingDelta = 0;
  for (const co of changeOrders) {
    if (co.status === "approved") approvedDelta += co.priceDelta;
    if (co.status === "pending") pendingDelta += co.priceDelta;
  }
  const lockedTotal = Math.round((baseTotal + approvedDelta) * 100) / 100;
  const growthPercent = baseTotal > 0 ? Math.round((approvedDelta / baseTotal) * 100) : 0;
  return {
    baseTotal: Math.round(baseTotal * 100) / 100,
    approvedDelta: Math.round(approvedDelta * 100) / 100,
    pendingDelta: Math.round(pendingDelta * 100) / 100,
    lockedTotal,
    growthPercent,
  };
}

export function detectScopeDrift(
  job: Job,
  winningQuote: Quote | undefined,
  changeOrders: ChangeOrder[],
  punchItems: PunchItem[],
  piUsdRate?: number | null
): DriftAlert[] {
  const alerts: DriftAlert[] = [];
  const totals = computeLockedTotal(winningQuote, changeOrders);

  const pendingCos = changeOrders.filter((c) => c.status === "pending");
  if (pendingCos.length > 0) {
    const first = pendingCos[0];
    const deltaLabel = formatPiEstimate(first.priceDelta, piUsdRate, {
      signed: true,
      withEstimateTag: true,
    });
    alerts.push({
      id: "pending_co",
      severity: "high",
      title: pendingCos.length + " Change Order" + (pendingCos.length > 1 ? "s" : "") + " waiting for approval",
      message: first.coNumber + " (" + deltaLabel + '): "' + first.description + '". Approve or decline before extra work begins.',
      actionLabel: "Review Change Order",
      actionType: "review_co",
    });
  }

  const excludedTerms = (job.scope.excluded || []).flatMap((line) =>
    line
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 5)
  );
  for (const co of pendingCos) {
    const coText = (co.description + " " + co.reason).toLowerCase();
    const matched = excludedTerms.find((term) => coText.includes(term));
    if (matched) {
      alerts.push({
        id: "excluded_hit_" + co.id,
        severity: "high",
        title: co.coNumber + ' touches an Excluded item ("' + matched + '")',
        message: "This request matches your Explicitly Excluded list. Confirm the fixed price before approving.",
        actionLabel: "Review Scope Matrix",
        actionType: "review_co",
      });
      break;
    }
  }

  if (job.scope.maxRevisions > 0 && job.scope.revisionsUsed >= job.scope.maxRevisions) {
    alerts.push({
      id: "revision_cap_hit",
      severity: "medium",
      title: "Revision cap reached (" + job.scope.revisionsUsed + "/" + job.scope.maxRevisions + ")",
      message: "Included revisions are used up. Log any additional changes as a formal Change Order so scope stays locked.",
      actionLabel: "Send Change Order",
      actionType: "draft_co",
    });
  }

  if (job.scope.allowanceCapUsd > 0 && job.scope.allowanceUsedUsd >= job.scope.allowanceCapUsd) {
    const usedLabel = formatStoredPi(job.scope.piAllowances?.used, job.scope.allowanceUsedUsd, piUsdRate);
    const capLabel = formatStoredPi(job.scope.piAllowances?.cap, job.scope.allowanceCapUsd, piUsdRate);
    const summary =
      usedLabel === capLabel && usedLabel.includes("unavailable")
        ? usedLabel
        : usedLabel + " / " + capLabel + " est. at current rate";
    alerts.push({
      id: "allowance_cap_hit",
      severity: "high",
      title: "Allowance cap reached (" + summary + ")",
      message: "Materials allowance is maxed out. Require a signed Change Order before any additional allowance spend.",
      actionLabel: "Send Change Order",
      actionType: "draft_co",
    });
  }

  if (totals.growthPercent >= 15) {
    const baseLabel = formatStoredPi(winningQuote?.piAmounts?.total, totals.baseTotal, piUsdRate);
    const lockedLabel = winningQuote?.piAmounts ? formatPiValue(projectTotalPi(winningQuote, [totals.approvedDelta], piUsdRate)) : formatPiEstimate(totals.lockedTotal, piUsdRate);
    const summary =
      baseLabel === lockedLabel && baseLabel.includes("unavailable")
        ? "Pi estimate unavailable"
        : "Original " + baseLabel + " -> Locked " + lockedLabel + " (est. at current rate)";
    alerts.push({
      id: "total_growth",
      severity: "medium",
      title: "Locked total grew +" + totals.growthPercent + "% via Change Orders",
      message: summary + ". Export an updated Scope & Evidence PDF for both parties.",
      actionLabel: "Export Evidence Pack",
      actionType: "export_pdf",
    });
  }

  const openPunch = punchItems.filter((p) => p.status === "open");
  if (openPunch.length > 0 && (job.status === "in_progress" || job.status === "locked")) {
    alerts.push({
      id: "open_punch_items",
      severity: "info",
      title: openPunch.length + " punch-list snag" + (openPunch.length > 1 ? "s" : "") + " open before final payment",
      message: "Require photo sign-off on every final snag item before releasing your final milestone payment.",
      actionLabel: "Open Punch List",
      actionType: "open_punch",
    });
  }

  return alerts;
}
