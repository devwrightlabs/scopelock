import type { Job, Quote, ChangeOrder, ScopeVersionRecord } from "../../shared/types.ts";
import { buildChangeRequestComparisons } from "../../shared/changeRequestComparison.ts";
import { formatPiEstimate, piEstimateRateNotice } from "../../shared/currencyDisplay.ts";

interface ChangeRequestComparisonProps {
  job: Job;
  winningQuote?: Quote;
  changeOrders: ChangeOrder[];
  scopeVersions: ScopeVersionRecord[];
  piUsdRate: number | null;
}

export function ChangeRequestComparisonPanel({
  job,
  winningQuote,
  changeOrders,
  scopeVersions,
  piUsdRate,
}: ChangeRequestComparisonProps) {
  const comparisons = buildChangeRequestComparisons(job, winningQuote, changeOrders, scopeVersions);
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
        See what each waiting change request does to the locked project total before you approve or decline it.
      </p>
      <div className="tiny">{piEstimateRateNotice(piUsdRate)}</div>

      {comparisons.length === 0 ? (
        <div className="alert alert-ok" role="status" data-testid="co-compare-empty">
          <strong>No change requests waiting</strong>
          <span style={{ fontSize: 13 }}>
            {decidedCount > 0
              ? decidedCount + " earlier change request" + (decidedCount === 1 ? " is" : "s are") + " already decided. New requests will be compared here before you decide."
              : "When a contractor or client proposes extra work, this panel shows the locked total if you approve it and if you decline it."}
          </span>
        </div>
      ) : (
        comparisons.map((c) => {
          const excluded = c.scopeMatches.filter((m) => m.kind === "excluded");
          const included = c.scopeMatches.filter((m) => m.kind === "included");
          return (
            <article
              key={c.id}
              className="stack"
              style={{ border: "1px solid #e2e8f0", borderRadius: 12, padding: 12, gap: 8 }}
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

              {!c.hasWinningQuote && (
                <div className="alert alert-medium" role="status">
                  <span style={{ fontSize: 13 }}>
                    No winning quote is selected yet, so these totals start from 0. Pick the winning bid in Quote X-Ray first.
                  </span>
                </div>
              )}

              <div className="stack" style={{ gap: 6 }}>
                <div className="row-between" style={{ background: "#f8fafc", borderRadius: 10, padding: "10px 12px" }}>
                  <span style={{ fontSize: 13, fontWeight: 700 }}>Locked total now</span>
                  <span style={{ fontSize: 15, fontWeight: 800 }} data-testid={"co-compare-now-" + c.coNumber}>
                    {formatPiEstimate(c.currentLockedTotal, piUsdRate)}
                  </span>
                </div>
                <div className="row-between" style={{ background: "#ecfdf5", borderRadius: 10, padding: "10px 12px" }}>
                  <span style={{ fontSize: 13, fontWeight: 700 }}>If approved</span>
                  <span style={{ fontSize: 15, fontWeight: 800 }} data-testid={"co-compare-approve-" + c.coNumber}>
                    {formatPiEstimate(c.totalIfApproved, piUsdRate)}
                  </span>
                </div>
                <div className="row-between" style={{ background: "#fef2f2", borderRadius: 10, padding: "10px 12px" }}>
                  <span style={{ fontSize: 13, fontWeight: 700 }}>If declined</span>
                  <span style={{ fontSize: 15, fontWeight: 800 }} data-testid={"co-compare-decline-" + c.coNumber}>
                    {formatPiEstimate(c.totalIfDeclined, piUsdRate)}
                  </span>
                </div>
              </div>

              {c.growthIfApprovedPercent !== null && c.hasWinningQuote && (
                <div className="tiny">
                  Approving makes the job {c.growthIfApprovedPercent >= 0 ? "+" : ""}
                  {c.growthIfApprovedPercent}% versus the original winning quote of {formatPiEstimate(c.baseTotal, piUsdRate)}.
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
