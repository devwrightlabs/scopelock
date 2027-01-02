import type { Job, Quote, ChangeOrder, ScopeVersionRecord } from "../../shared/types.ts";
import {
  buildChangeRequestComparisons,
  CREDIT_EXCEEDS_TOTAL_MESSAGE,
  selectedWinningQuote,
} from "../../shared/changeRequestComparison.ts";
import { formatPiEstimate, formatPiValue, formatStoredPi, piEstimateRateNotice, projectTotalPi } from "../../shared/currencyDisplay.ts";
import { computeLockedTotal } from "../../shared/driftDetector.ts";

interface ChangeRequestComparisonProps {
  job: Job;
  quotes: Quote[];
  changeOrders: ChangeOrder[];
  scopeVersions: ScopeVersionRecord[];
  piUsdRate: number | null;
}

export function ChangeRequestComparisonPanel({
  job,
  quotes,
  changeOrders,
  scopeVersions,
  piUsdRate,
}: ChangeRequestComparisonProps) {
  const winningQuote = selectedWinningQuote(job, quotes);
  const comparisons = buildChangeRequestComparisons(job, winningQuote, changeOrders, scopeVersions, quotes);
  const scopeLocked = comparisons.length > 0 ? comparisons[0].scopeLocked : false;
  const quoting = job.status === "quoting";
  const approvedDelta = computeLockedTotal(winningQuote, changeOrders).approvedDelta;
  const projectPi = (legacyValue: number, extraDelta = 0): string =>
    winningQuote?.piAmounts
      ? formatPiValue(projectTotalPi(winningQuote, [approvedDelta, extraDelta], piUsdRate))
      : formatPiEstimate(legacyValue, piUsdRate);
  const decidedCount = changeOrders.filter((c) => c.status !== "pending").length;

  return (
    <section className="card stack" aria-labelledby="co-compare-title" data-testid="change-request-comparison">
      <div className="row-between">
        <div className="h2" id="co-compare-title" style={{ margin: 0 }}>Compare Before You Decide</div>
        {comparisons.length > 0 && (
          <span className="badge badge-medium">{comparisons.length} waiting</span>
        )}
      </div>
      <p className="muted" style={{ margin: 0 }}>
        {scopeLocked || comparisons.length === 0
          ? "See what each waiting change request does to the locked project total before you approve or decline it."
          : "Scope not locked yet. Each card shows what the project total would be if that one request is approved or declined, before the scope is locked."}
      </p>
      <div className="tiny">{piEstimateRateNotice(piUsdRate)}</div>

      {comparisons.length === 0 ? (
        <div className="alert alert-ok" role="status" data-testid="co-compare-empty">
          <strong>No change requests waiting</strong>
          <span style={{ fontSize: 13 }}>
            {decidedCount > 0
              ? decidedCount + " earlier change request" + (decidedCount === 1 ? " is" : "s are") + " already decided. New requests will be compared here before you decide."
              : "When a contractor or client proposes extra work, this panel shows the project total if you approve it and if you decline it."}
          </span>
        </div>
      ) : (
        comparisons.map((c, idx) => {
          const excluded = c.scopeMatches.filter((m) => m.kind === "excluded");
          const included = c.scopeMatches.filter((m) => m.kind === "included");
          return (
            <article
              key={idx}
              className="stack"
              style={{ border: "1px solid #e2e8f0", borderRadius: 12, padding: 16, gap: 8 }}
              data-testid={"co-compare-" + c.coNumber}
            >
              <div className="row-between">
                <strong>{c.coNumber}</strong>
                <span className="badge badge-medium">
                  {formatPiEstimate(c.priceDelta, piUsdRate, { signed: true, withEstimateTag: true })}
                </span>
              </div>
              <div style={{ fontSize: 14, fontWeight: 600, overflowWrap: "anywhere" }}>{c.description}</div>
              <div className="tiny">
                Proposed by {c.proposedBy} • Timeline: {c.timelineDelta || "No change stated"}
              </div>

              {!c.scopeLocked && (
                <div className="alert alert-medium" role="status" data-testid={"co-compare-unlocked-" + c.coNumber}>
                  <strong>Scope not locked yet</strong>
                  <span style={{ fontSize: 13 }}>
                    {quoting
                      ? "This job is still in quoting. "
                      : "No locked winning quote yet. "}
                    {c.hasWinningQuote
                      ? "Amounts below are based on the unlocked quote, not a locked total."
                      : "No winning bid is recorded, so amounts below start from 0."}
                  </span>
                </div>
              )}

              {c.scopeLocked && !c.hasWinningQuote && (
                <div className="alert alert-medium" role="status">
                  <span style={{ fontSize: 13 }}>
                    No winning quote is selected yet, so these totals start from 0. Pick the winning bid in Quote X-Ray first.
                  </span>
                </div>
              )}

              <div className="stack" style={{ gap: 8 }}>
                <div className="row-between" style={{ background: "#f8fafc", borderRadius: 10, padding: "8px 16px" }}>
                  <span style={{ fontSize: 13, fontWeight: 700 }} data-testid={"co-compare-now-label-" + c.coNumber}>
                    {c.scopeLocked ? "Locked total now" : c.hasWinningQuote ? "Unlocked quote total now" : "Scope not locked yet"}
                  </span>
                  <span style={{ fontSize: 15, fontWeight: 800 }} data-testid={"co-compare-now-" + c.coNumber}>
                    {projectPi(c.currentLockedTotal)}
                  </span>
                </div>
                <div className="row-between" style={{ background: "#ecfdf5", borderRadius: 10, padding: "8px 16px" }}>
                  <span style={{ fontSize: 13, fontWeight: 700 }}>If this request is approved</span>
                  <span style={{ fontSize: 15, fontWeight: 800 }} data-testid={"co-compare-approve-" + c.coNumber}>
                    {c.creditExceedsTotal ? "Cannot approve" : projectPi(c.totalIfApproved, Number.isFinite(c.priceDelta) ? c.priceDelta : 0)}
                  </span>
                </div>
                <div className="row-between" style={{ background: "#fef2f2", borderRadius: 10, padding: "8px 16px" }}>
                  <span style={{ fontSize: 13, fontWeight: 700 }}>If this request is declined</span>
                  <span style={{ fontSize: 15, fontWeight: 800 }} data-testid={"co-compare-decline-" + c.coNumber}>
                    {projectPi(c.totalIfDeclined)}
                  </span>
                </div>
              </div>

              {c.creditExceedsTotal && (
                <div className="alert alert-high" role="alert" data-testid={"co-compare-credit-warning-" + c.coNumber}>
                  <strong>Credit exceeds the current total</strong>
                  <span style={{ fontSize: 13 }}>{CREDIT_EXCEEDS_TOTAL_MESSAGE}</span>
                </div>
              )}

              {c.growthIfApprovedPercent !== null && c.hasWinningQuote && !c.creditExceedsTotal && (
                <div className="tiny">
                  Approving makes the job {c.growthIfApprovedPercent >= 0 ? "+" : ""}
                  {c.growthIfApprovedPercent}% versus the original winning quote of {formatStoredPi(winningQuote?.piAmounts?.total, c.baseTotal, piUsdRate)}.
                </div>
              )}

              {c.scopeChangedSinceRequest && (
                <div className="alert alert-medium" role="status">
                  <strong>Scope changed after this request</strong>
                  <span style={{ fontSize: 13 }}>
                    {c.coNumber} was written against{" "}
                    {c.requestedScopeVersion !== null ? "scope v" + c.requestedScopeVersion : "an earlier scope"}
                    , and the job is now on scope v{c.currentScopeVersion}. Re-check it against the current scope before deciding.
                  </span>
                </div>
              )}

              {excluded.map((m) => (
                <div key={"ex-" + m.line} className="alert alert-high" role="status">
                  <strong>Touches excluded work</strong>
                  <span style={{ fontSize: 13, overflowWrap: "anywhere" }}>
                    Matches "{m.line}" on the Explicitly Excluded list ({m.terms.join(", ")}). Confirm it is really extra before approving.
                  </span>
                </div>
              ))}
              {included.map((m) => (
                <div key={"in-" + m.line} className="alert alert-info" role="status">
                  <strong>May already be included</strong>
                  <span style={{ fontSize: 13, overflowWrap: "anywhere" }}>
                    Matches "{m.line}" on the Included list ({m.terms.join(", ")}). Check whether this was already agreed before paying extra.
                  </span>
                </div>
              ))}
            </article>
          );
        })
      )}
    </section>
  );
}
