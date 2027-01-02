import { StickyCta } from "./StickyCta.tsx";
import { ActionErrors, useActions } from "./Actions.tsx";
import { useEffect, useState } from "react";
import type { ChangeOrder, Job, Quote } from "../../shared/types.ts";
import { formatPiEstimate, formatStoredPi, piEstimateRateNotice } from "../../shared/currencyDisplay.ts";
import { api } from "../lib/api.ts";
import { createSamplePhotoDataUrl, readFileAsDataUrl } from "../lib/hash.ts";
import { ScopeLockLogo } from "./Logo.tsx";
import { ErrorBanner, LoadingSkeleton } from "./UiStates.tsx";

interface ContractorPortalProps {
  token: string;
  piUsdRate?: number | null;
  onBackToApp: () => void;
}

export function ContractorPortal({ token, piUsdRate: initialRate, onBackToApp }: ContractorPortalProps) {
  const actions = useActions();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [job, setJob] = useState<Job | null>(null);
  const [label, setLabel] = useState("");
  const [winningQuote, setWinningQuote] = useState<Quote | null>(null);
  const [changeOrders, setChangeOrders] = useState<ChangeOrder[]>([]);
  const [rate, setRate] = useState<number | null>(initialRate && initialRate > 0 ? initialRate : null);

  const [proposerName, setProposerName] = useState("");
  const [description, setDescription] = useState("");
  const [reason, setReason] = useState("");
  const [priceDelta, setPriceDelta] = useState("");
  const [timelineDelta, setTimelineDelta] = useState("+1 day");
  const [photoDataUrl, setPhotoDataUrl] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const [res, pp] = await Promise.all([
        api.getContractorPortal(token),
        initialRate && initialRate > 0 ? Promise.resolve({ piUsdRate: initialRate }) : api.getPegPayQuote().catch(() => null),
      ]);
      if (pp && typeof pp.piUsdRate === "number" && Number.isFinite(pp.piUsdRate) && pp.piUsdRate > 0) {
        setRate(pp.piUsdRate);
      }
      setJob(res.job);
      setLabel(res.contractorLabel);
      setProposerName(res.contractorLabel || res.winningQuote?.contractorName || "");
      setWinningQuote(res.winningQuote);
      setChangeOrders(res.changeOrders);
    } catch (e) {
      setError("Could not load the contractor portal. Your previously saved data is safe.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, [token]);

  const handleCoSign = async () => {
    if (!proposerName.trim()) return;
    setSubmitting(true);
    try {
      const res = await api.contractorSignScope(token, proposerName.trim(), {
        scopeVersion: job?.scopeVersion ?? 0,
        scopeHash: job?.scopeHash ?? "",
      });
      setJob(res.job);
      setNotice("Scope v" + res.job.scopeVersion + " co-signed and timestamped!");
    } catch (e) {
      // Reload so the contractor reviews the latest scope if it changed since this page was opened.
      try {
        const fresh = await api.getContractorPortal(token);
        setJob(fresh.job);
      } catch (refreshError) {
        setError("Could not reload the scope. Your previously saved data is safe.");
      }
      throw e;
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmitCO = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!description.trim()) return;
    setSubmitting(true);
    setError(null);
    try {
      const proof = photoDataUrl || createSamplePhotoDataUrl("Contractor CO Photo", "#d97706");
      const res = await api.contractorSubmitChangeOrder(token, {
        proposerName: proposerName.trim() || label,
        description: description.trim(),
        reason: reason.trim(),
        priceDelta: Number(priceDelta) || 0,
        timelineDelta: timelineDelta.trim(),
        photoDataUrl: proof,
      });
      setChangeOrders((prev) => [...prev, res.changeOrder]);
      setDescription("");
      setReason("");
      setPriceDelta("");
      setPhotoDataUrl(null);
      setNotice(res.changeOrder.coNumber + " sent to owner for 1-tap approval before extra work starts.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand-row">
          <ScopeLockLogo size={30} />
          <div>
            <span className="brand-title">ScopeLock</span>
            <span className="brand-sub">Zero-Login Contractor Link</span>
          </div>
        </div>
        <button type="button" className="btn btn-ghost" onClick={onBackToApp} data-testid="contractor-back-btn">
          Owner App
        </button>
      </header>

      <ActionErrors />
      <main className="main-pad">
        {loading && <LoadingSkeleton lines={4} />}
        {!loading && error && <ErrorBanner message={error} onRetry={load} />}
        {!loading && !error && notice && <div className="alert alert-ok" data-testid="contractor-portal-notice">{notice}</div>}

        {!loading && !error && job && (
          <>
            <div className="card-dark stack" style={{ gap: 8 }}>
              <span className="badge badge-info" style={{ alignSelf: "flex-start" }}>Zero-Login Portal</span>
              <div className="h2" style={{ margin: 0, color: "#fff" }}>{job.title}</div>
              <div style={{ fontSize: 12.5, color: "#cbd5e1" }}>
                Scope v{job.scopeVersion} • Agreed Base: {formatStoredPi(winningQuote?.piAmounts?.total, winningQuote?.totalAmount ?? 0, rate, { withEstimateTag: true })}
              </div>
              <div className="mono" style={{ color: "#94a3b8" }}>SHA-256: {job.scopeHash.slice(0, 28)}...</div>
            </div>

            {/* 15-Second Change Order Submission */}
            <form id="contractor-co-form" className="card stack" onSubmit={actions.submit("contractor-change-order", "Could not send the change order.", handleSubmitCO)} data-testid="contractor-co-form">
              <div className="h2" style={{ margin: 0 }}>Propose 15-Second Change Order</div>
              <div className="tiny">Log extra work with a photo &amp; fixed price before starting so you get paid cleanly.</div>

              <div className="field">
                <label htmlFor="c-name">Your Name / Shop</label>
                <input id="c-name" className="input" value={proposerName} onChange={(e) => setProposerName(e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="c-desc">Extra Work Needed</label>
                <input
                  id="c-desc"
                  className="input"
                  placeholder="e.g., Replace corroded copper shutoff valve + drywall cut"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  data-testid="contractor-co-desc"
                />
              </div>
              <div className="field">
                <label htmlFor="c-reason">Why it is outside original scope</label>
                <input
                  id="c-reason"
                  className="input"
                  placeholder="e.g., Hidden drywall water damage behind old tank"
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  data-testid="contractor-co-reason"
                />
              </div>
              <div className="grid-2">
                <div className="field">
                  <label htmlFor="c-price">Price Delta (reference amount)</label>
                  <input
                    id="c-price"
                    className="input"
                    type="number"
                    step="0.01"
                    placeholder="240"
                    value={priceDelta}
                    onChange={(e) => setPriceDelta(e.target.value)}
                    data-testid="contractor-co-price"
                  />
                  <div className="tiny">{priceDelta.trim() ? "Pi estimate at the live rate: " + formatPiEstimate(Number(priceDelta), rate, { signed: true }) : "Shown as a Pi estimate at the live rate."}</div>
                </div>
                <div className="field">
                  <label htmlFor="c-time">Timeline Impact</label>
                  <input id="c-time" className="input" value={timelineDelta} onChange={(e) => setTimelineDelta(e.target.value)} />
                </div>
              </div>
              <div className="field">
                <label htmlFor="c-photo">Photo Proof (optional)</label>
                <input
                  id="c-photo"
                  type="file"
                  accept="image/*"
                  className="input"
                  onChange={actions.bind("contractor-photo", "Could not read the photo.", async (e: React.ChangeEvent<HTMLInputElement>) => {
                    const f = e.target.files?.[0];
                    if (f) setPhotoDataUrl(await readFileAsDataUrl(f));
                  })}
                />
              </div>

            </form>

            {/* Scope Co-Sign */}
            <div className="card stack">
              <div className="row-between">
                <div className="h3" style={{ margin: 0 }}>Scope Co-Sign (v{job.scopeVersion})</div>
                <span className={"badge " + (job.contractorSignedName ? "badge-ok" : "badge-medium")}>
                  {job.contractorSignedName ? "Co-Signed" : "Pending"}
                </span>
              </div>
              <div className="tiny">
                <strong>Included:</strong> {job.scope.included.join(" • ")}
              </div>
              <div className="tiny">
                <strong>Excluded:</strong> {job.scope.excluded.join(" • ")}
              </div>
              {!job.contractorSignedName && (
                <button type="button" className="btn btn-secondary btn-full" onClick={actions.bind("contractor-sign", "Could not sign the scope.", handleCoSign)} disabled={submitting}>
                  Co-Sign Scope of Work v{job.scopeVersion}
                </button>
              )}
            </div>

            {changeOrders.length > 0 && (
              <div className="card stack">
                <div className="h3" style={{ margin: 0 }}>Submitted Change Orders ({changeOrders.length})</div>
                {changeOrders.map((co) => (
                  <div key={co.id} className="row-between" style={{ padding: "8px 0", borderTop: "1px solid #e2e8f0" }}>
                    <div>
                      <strong>{co.coNumber}</strong>: {co.description} ({formatPiEstimate(co.priceDelta, rate, { signed: true, withEstimateTag: true })})
                    </div>
                    <span className={"badge " + (co.status === "approved" ? "badge-ok" : co.status === "declined" ? "badge-high" : "badge-medium")}>
                      {co.status}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </main>
      {job && !error && !loading && (
        <StickyCta>
          <button
            type="submit"
            form="contractor-co-form"
            className="btn btn-primary"
            disabled={submitting || !description.trim()}
            data-testid="contractor-co-submit"
          >
            {submitting ? "Sending..." : "Send Change Order to Owner"}
          </button>
        </StickyCta>
      )}
    </div>
  );
}
