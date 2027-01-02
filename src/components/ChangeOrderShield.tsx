import { useJobState } from "../lib/useJobState.ts";
import { StickyCta } from "./StickyCta.tsx";
import { useActions } from "./Actions.tsx";
import { useState } from "react";
import type { ChangeOrder, ContractorLink, DriftAlert, Job, Quote, ScopeVersionRecord } from "../../shared/types.ts";
import { ChangeRequestComparisonPanel } from "./ChangeRequestComparison.tsx";
import { computeLockedTotal } from "../../shared/driftDetector.ts";
import {
  CREDIT_EXCEEDS_TOTAL_MESSAGE,
  creditExceedsProjectTotal,
  currentProjectTotal,
  isScopeLockedForTotals,
  projectTotalSummaryLabel,
  selectedWinningQuote,
} from "../../shared/changeRequestComparison.ts";
import { formatPiEstimate, formatStoredPi, formatPiValue, projectTotalPi, piEstimateRateNotice } from "../../shared/currencyDisplay.ts";
import { createSamplePhotoDataUrl, readFileAsDataUrl } from "../lib/hash.ts";

interface ChangeOrderShieldProps {
  job: Job;
  winningQuote?: Quote;
  quotes: Quote[];
  links: ContractorLink[];
  changeOrders: ChangeOrder[];
  scopeVersions: ScopeVersionRecord[];
  driftAlerts: DriftAlert[];
  piUsdRate: number | null;
  latestShareUrl: string | null;
  onCreateLink: (label: string) => Promise<void>;
  onRevokeLink: (linkId: string) => Promise<void>;
  onCreateChangeOrder: (payload: {
    description: string;
    reason: string;
    priceDelta: number;
    timelineDelta: string;
    photoDataUrl?: string | null;
  }) => Promise<void>;
  onDecideChangeOrder: (coId: string, decision: "approved" | "declined", note: string) => Promise<void>;
  onOpenSharePath: (path: string) => void;
  onNotify: (msg: string) => void;
}

export function ChangeOrderShield({
  job,
  winningQuote,
  quotes,
  links,
  changeOrders,
  scopeVersions,
  driftAlerts,
  piUsdRate,
  latestShareUrl,
  onCreateLink,
  onRevokeLink,
  onCreateChangeOrder,
  onDecideChangeOrder,
  onOpenSharePath,
  onNotify,
}: ChangeOrderShieldProps) {
  const actions = useActions();
  const creditCheckTotal = currentProjectTotal(job, quotes, changeOrders);
  const scopeLocked = isScopeLockedForTotals(job, quotes, changeOrders);
  const recordedWinningQuote = selectedWinningQuote(job, quotes);
  // Summary amount uses only the recorded winning quote, never the first quote as a fallback.
  const totals = computeLockedTotal(recordedWinningQuote, changeOrders);
  const totalSummaryLabel = projectTotalSummaryLabel(scopeLocked, Boolean(recordedWinningQuote));
  const [linkLabel, setLinkLabel] = useJobState(job.id, winningQuote?.contractorName || "Contractor");
  const [showDraft, setShowDraft] = useJobState(job.id, false);
  const [desc, setDesc] = useJobState(job.id, "");
  const [reason, setReason] = useJobState(job.id, "");
  const [delta, setDelta] = useJobState(job.id, "");
  const [timeDelta, setTimeDelta] = useJobState(job.id, "+1 day");
  const [photoUrl, setPhotoUrl] = useJobState<string | null>(job.id, null);
  const [busy, setBusy] = useJobState(job.id, false);

  const handleCopyUrl = async (fullUrl: string) => {
    try {
      await navigator.clipboard.writeText(fullUrl);
      onNotify("Zero-login contractor link copied!");
    } catch {
      onNotify("Share link ready: " + fullUrl);
    }
  };

  const handleSubmitDraft = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!desc.trim()) return;
    setBusy(true);
    try {
      await onCreateChangeOrder({
        description: desc.trim(),
        reason: reason.trim(),
        priceDelta: Number(delta) || 0,
        timelineDelta: timeDelta.trim(),
        photoDataUrl: photoUrl,
      });
      setDesc("");
      setReason("");
      setDelta("");
      setPhotoUrl(null);
      setShowDraft(false);
    } finally {
      setBusy(false);
    }
  };

  const handlePhotoFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (!f) return;
    setPhotoUrl(await readFileAsDataUrl(f));
  };

  return (
    <div className="stack">
      {/* Locked Total Summary */}
      <div className="card-dark stack" style={{ gap: 8 }}>
        <div className="row-between">
          <span style={{ fontSize: 12, color: "#94a3b8", textTransform: "uppercase", fontWeight: 700 }}>
            {totalSummaryLabel} ({recordedWinningQuote?.piAmounts ? (totals.approvedDelta ? "saved Pi quote + live estimate for changes" : "Pi recorded with quote") : "est. at current rate"})
          </span>
          <span className="badge badge-ok">Scope v{job.scopeVersion}</span>
        </div>
        <div style={{ fontSize: 28, fontWeight: 800 }} data-testid="locked-project-total">
          {recordedWinningQuote?.piAmounts ? formatPiValue(projectTotalPi(recordedWinningQuote, [totals.approvedDelta], piUsdRate)) : formatPiEstimate(totals.lockedTotal, piUsdRate)}
        </div>
        <div className="row" style={{ gap: 16, fontSize: 12.5, color: "#cbd5e1" }}>
          <span>Base: {formatStoredPi(recordedWinningQuote?.piAmounts?.total, totals.baseTotal, piUsdRate)}</span>
          <span>Approved COs: {formatPiEstimate(totals.approvedDelta, piUsdRate, { signed: true })}</span>
          {totals.pendingDelta !== 0 && (
            <span style={{ color: "#fbbf24" }}>
              Pending: {formatPiEstimate(totals.pendingDelta, piUsdRate, { signed: true })}
            </span>
          )}
        </div>
      </div>

      {/* Proactive Scope-Drift Alerts */}
      {driftAlerts.length > 0 && (
        <div className="stack" data-testid="drift-alerts-list">
          {driftAlerts.map((a, idx) => (
            <div
              key={idx}
              className={"alert " + (a.severity === "high" ? "alert-high" : a.severity === "medium" ? "alert-medium" : "alert-info")}
            >
              <strong>{a.title}</strong>
              <span style={{ fontSize: 13 }}>{a.message}</span>
              {a.actionType === "draft_co" && (
                <div>
                  <button type="button" className="btn-quiet" onClick={() => setShowDraft(true)}>
                    {a.actionLabel || "Send Change Order"}
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Zero-Login Shareable Contractor Link */}
      <div className="card stack">
        <div className="h2" style={{ margin: 0 }}>Zero-Login Contractor Link</div>
        <div className="tiny">
          Send this hashed, revocable link to your contractor. Zero login required for them to propose a 15-second photo Change Order or co-sign Scope.
        </div>
        <div className="row">
          <input
            className="input"
            style={{ flex: 1 }}
            value={linkLabel}
            onChange={(e) => setLinkLabel(e.target.value)}
            placeholder="Contractor name"
          />
          <button
            type="button"
            className="btn btn-secondary"
            onClick={actions.bind("create-contractor-link", "Could not create the contractor link.", () => onCreateLink(linkLabel))}
            data-testid="create-contractor-link-btn"
          >
            Generate Link
          </button>
        </div>

        {latestShareUrl && (
          <div className="alert alert-ok" data-testid="active-contractor-share-box">
            <strong>Active Contractor Link Ready:</strong>
            <span className="mono">{window.location.origin + latestShareUrl}</span>
            <div className="row">
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => handleCopyUrl(window.location.origin + latestShareUrl)}
              >
                Copy Link
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => onOpenSharePath(latestShareUrl)}
                data-testid="open-contractor-portal-btn"
              >
                Open Contractor View
              </button>
            </div>
          </div>
        )}

        {links.length > 0 && (
          <div className="stack" style={{ gap: 8 }}>
            {links.map((l, idx) => (
              <div key={idx} className="row-between" style={{ padding: "8px 0", borderTop: "1px solid #e2e8f0" }}>
                <div>
                  <div style={{ fontSize: 13, fontWeight: 700 }}>
                    {l.contractorLabel} <span className="mono">({l.tokenPreview})</span>
                  </div>
                  <div className="tiny">
                    {l.revoked ? "Revoked" : "Active • " + l.views + " view" + (l.views === 1 ? "" : "s")}
                  </div>
                </div>
                {!l.revoked && (
                  <button type="button" className="btn btn-secondary" onClick={actions.bind("revoke-link-" + l.id, "Could not revoke the contractor link.", () => onRevokeLink(l.id))}>
                    Revoke
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      <ChangeRequestComparisonPanel
        job={job}
        quotes={quotes}
        changeOrders={changeOrders}
        scopeVersions={scopeVersions}
        piUsdRate={piUsdRate}
      />

      {/* Change Orders List & Owner Approve/Decline */}
      <div className="card stack">
        <div className="row-between">
          <div className="h2" style={{ margin: 0 }}>Change-Order Shield ({changeOrders.length})</div>
          <button type="button" className="btn btn-secondary" onClick={() => setShowDraft((v) => !v)}>
            {showDraft ? "Close" : "+ Log Extra"}
          </button>
        </div>

        {showDraft && (
          <form id="change-order-form" className="stack" style={{ background: "#f8fafc", padding: 16, borderRadius: 10 }} onSubmit={actions.submit("save-change-order", "Could not save the change order.", handleSubmitDraft)}>
            <div className="field">
              <label htmlFor="co-desc">Extra Work Description</label>
              <input id="co-desc" className="input" value={desc} onChange={(e) => setDesc(e.target.value)} placeholder="e.g., Replace corroded shutoff manifold" />
            </div>
            <div className="field">
              <label htmlFor="co-reason">Reason</label>
              <input id="co-reason" className="input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g., Discovered leak behind wall" />
            </div>
            <div className="grid-2">
              <div className="field">
                <label htmlFor="co-price">Price Delta (reference amount)</label>
                <input id="co-price" className="input" type="number" step="0.01" value={delta} onChange={(e) => setDelta(e.target.value)} placeholder="185" />
                <div className="tiny">{delta.trim() ? "Pi estimate at the live rate: " + formatPiEstimate(Number(delta), piUsdRate, { signed: true }) : "Shown as a Pi estimate at the live rate."}</div>
              </div>
              <div className="field">
                <label htmlFor="co-time">Timeline Impact</label>
                <input id="co-time" className="input" value={timeDelta} onChange={(e) => setTimeDelta(e.target.value)} />
              </div>
            </div>
            <div className="row">
              <input type="file" accept="image/*" className="input" style={{ flex: 1 }} onChange={actions.bind("change-order-photo", "Could not read the change-order photo.", handlePhotoFile)} />
              <button type="button" className="btn btn-secondary" onClick={() => setPhotoUrl(createSamplePhotoDataUrl("CO Photo Proof", "#d97706"))}>
                Quick Proof
              </button>
            </div>

          </form>
        )}

        {changeOrders.length === 0 ? (
          <div className="muted">
            No mid-job extras yet. Share the zero-login link above so any unexpected work gets photographed and priced before it starts.
          </div>
        ) : (
          changeOrders.map((co, idx) => (
            <div
              key={idx}
              className="stack"
              style={{ border: "1px solid #e2e8f0", borderRadius: 12, padding: 16 }}
              data-testid={"co-card-" + co.coNumber}
            >
              <div className="row-between">
                <strong>
                  {co.coNumber} • {formatPiEstimate(co.priceDelta, piUsdRate, { signed: true, withEstimateTag: true })}
                </strong>
                <span
                  className={
                    "badge " +
                    (co.status === "approved" ? "badge-ok" : co.status === "declined" ? "badge-high" : "badge-medium")
                  }
                >
                  {co.status.toUpperCase()}
                </span>
              </div>
              <div style={{ fontSize: 14, fontWeight: 600 }}>{co.description}</div>
              {co.reason && <div className="muted">Reason: {co.reason}</div>}
              <div className="tiny">
                Proposed by {co.proposerName || co.proposedBy} • {co.timelineDelta || "No delay"} • {new Date(co.createdAt).toLocaleString()}
              </div>
              {co.photoDataUrl && <img src={co.photoDataUrl} alt={co.coNumber + " proof"} className="photo-thumb" />}
              {co.photoHash && <div className="mono tiny">Photo SHA-256: {co.photoHash.slice(0, 24)}...</div>}

              {co.status === "pending" && creditExceedsProjectTotal(co.priceDelta, creditCheckTotal) && (
                <div className="alert alert-high" role="alert" data-testid={"credit-exceeds-" + co.coNumber}>
                  <strong>Credit exceeds the current total</strong>
                  <span style={{ fontSize: 13 }}>{CREDIT_EXCEEDS_TOTAL_MESSAGE}</span>
                </div>
              )}
              {co.status === "pending" ? (
                <div className="grid-2" style={{ marginTop: 8 }}>
                  <button
                    type="button"
                    className="btn btn-success"
                    disabled={creditExceedsProjectTotal(co.priceDelta, creditCheckTotal)}
                    onClick={actions.bind("decision-" + co.id, "Could not save the change-order decision.", () => onDecideChangeOrder(co.id, "approved", "Approved before extra work started"))}
                    data-testid={"approve-co-" + co.coNumber}
                  >
                    Approve Extra
                  </button>
                  <button
                    type="button"
                    className="btn btn-danger"
                    onClick={actions.bind("decision-" + co.id, "Could not save the change-order decision.", () => onDecideChangeOrder(co.id, "declined", "Declined — stay within original scope"))}
                    data-testid={"decline-co-" + co.coNumber}
                  >
                    Decline
                  </button>
                </div>
              ) : (
                <div className="tiny">
                  Decided {co.decidedAt ? new Date(co.decidedAt).toLocaleString() : ""} {co.decisionNote ? "• " + co.decisionNote : ""}
                </div>
              )}
            </div>
          ))
        )}
      </div>
      <StickyCta>
        {showDraft ? (
          <button type="submit" form="change-order-form" className="btn btn-primary" disabled={busy} data-testid="sticky-save-change-order-btn">
            Save Change Order
          </button>
        ) : latestShareUrl ? (
          <button type="button" className="btn btn-primary" onClick={() => onOpenSharePath(latestShareUrl)} data-testid="sticky-open-contractor-portal-btn">
            Open Contractor Portal
          </button>
        ) : (
          <button
            type="button"
            className="btn btn-primary"
            onClick={actions.bind("create-contractor-link", "Could not create the contractor link.", () => onCreateLink(linkLabel))}
            data-testid="sticky-create-contractor-link-btn"
          >
            Create Contractor Link
          </button>
        )}
      </StickyCta>
    </div>
  );
}
