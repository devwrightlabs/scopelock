import { useJobState } from "../lib/useJobState.ts";
import { useActions } from "./Actions.tsx";
import { useState } from "react";
import type { Job, Quote } from "../../shared/types.ts";
import { formatPiEstimate, formatStoredPi, piEstimateRateNotice } from "../../shared/currencyDisplay.ts";
import {
  SAMPLE_QUOTES_BY_DOMAIN,
  detectPartsMarkupOutliers,
  parseQuoteText,
} from "../../shared/quoteParser.ts";
import { readFileAsDataUrl } from "../lib/hash.ts";
import { EmptyState } from "./UiStates.tsx";
import { StickyCta } from "./StickyCta.tsx";

interface QuoteXRayProps {
  job: Job;
  quotes: Quote[];
  piUsdRate: number | null;
  onAddQuote: (payload: {
    contractorName: string;
    contractorPhone: string;
    contractorPiUsername: string;
    rawText: string;
    photoDataUrl?: string | null;
    verifiedPro?: boolean;
  }) => Promise<void>;
  onSelectWinner: (quoteId: string) => Promise<void>;
  onDeleteQuote: (quoteId: string) => Promise<void>;
  onGoToScope: () => void;
}

export function QuoteXRay({
  job,
  quotes,
  piUsdRate,
  onAddQuote,
  onSelectWinner,
  onDeleteQuote,
  onGoToScope,
}: QuoteXRayProps) {
  const actions = useActions();
  const [showAdd, setShowAdd] = useJobState(job.id, quotes.length === 0);
  const [contractorName, setContractorName] = useJobState(job.id, "");
  const [contractorPhone, setContractorPhone] = useJobState(job.id, "");
  const [contractorPi, setContractorPi] = useJobState(job.id, "");
  const [rawText, setRawText] = useJobState(job.id, "");
  const [photoDataUrl, setPhotoDataUrl] = useJobState<string | null>(job.id, null);
  const [saving, setSaving] = useJobState(job.id, false);
  const [err, setErr] = useJobState<string | null>(job.id, null);

  const outliers = detectPartsMarkupOutliers(quotes);
  const livePreview = rawText.trim() ? parseQuoteText(rawText, job.category, piUsdRate) : null;

  const handlePhotoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const dataUrl = await readFileAsDataUrl(file);
    setPhotoDataUrl(dataUrl);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!contractorName.trim()) {
      setErr("Enter the contractor or shop name.");
      return;
    }
    if (!rawText.trim() && !photoDataUrl) {
      setErr("Paste quote text, type line items, or attach a quote photo.");
      return;
    }
    setSaving(true);
    setErr(null);
    try {
      await onAddQuote({
        contractorName: contractorName.trim(),
        contractorPhone: contractorPhone.trim(),
        contractorPiUsername: contractorPi.trim(),
        rawText: rawText.trim(),
        photoDataUrl,
      });
      setContractorName("");
      setContractorPhone("");
      setContractorPi("");
      setRawText("");
      setPhotoDataUrl(null);
      setShowAdd(false);
    } finally {
      setSaving(false);
    }
  };

  const createSampleLoader = () => {
    const samples = SAMPLE_QUOTES_BY_DOMAIN[job.domain];
    let next = 0;
    return async () => {
      setSaving(true);
      setErr(null);
      try {
        while (next < samples.length) {
          await onAddQuote(samples[next]);
          next++;
        }
        setShowAdd(false);
      } finally {
        setSaving(false);
      }
    };
  };

  return (
    <div className="stack">
      <div className="card stack">
        <div className="row-between">
          <div>
            <div className="h2" style={{ margin: 0 }}>Multi-Quote X-Ray</div>
            <div className="tiny">Compare 2-5 bids side by side • Auto-flags missing basics &amp; parts markups</div>
            <div className="tiny" data-testid="currency-rate-notice">{piEstimateRateNotice(piUsdRate)}</div>
          </div>
          <button
            type="button"
            className="btn-quiet"
            onClick={() => setShowAdd((v) => !v)}
            data-testid="toggle-add-quote-btn"
          >
            {showAdd ? "Hide Form" : "+ Add Quote"}
          </button>
        </div>

        {quotes.length === 0 && (
          <button
            type="button"
            className="btn btn-secondary btn-full"
            onClick={actions.resumable("sample-quotes", "Could not save the sample quotes.", createSampleLoader)}
            disabled={saving}
            data-testid="load-sample-quotes-btn"
          >
            {saving ? "Loading Sample Quotes..." : "Load 2 Realistic Sample Quotes to Compare"}
          </button>
        )}
      </div>

      {showAdd && (
        <form id="add-quote-form" className="card stack" onSubmit={actions.submit("save-quote", "Could not save the quote.", handleSave)} data-testid="add-quote-form">
          <div className="h3">Paste, Type, or Snap a Quote</div>
          <div className="field">
            <label htmlFor="q-name">Contractor / Shop Name</label>
            <input
              id="q-name"
              className="input"
              placeholder="e.g., Harborline Mechanical"
              value={contractorName}
              onChange={(e) => setContractorName(e.target.value)}
              data-testid="quote-contractor-input"
            />
          </div>
          <div className="grid-2">
            <div className="field">
              <label htmlFor="q-phone">Phone (optional)</label>
              <input
                id="q-phone"
                className="input"
                placeholder="(555) 123-4567"
                value={contractorPhone}
                onChange={(e) => setContractorPhone(e.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="q-pi">Pi Username (optional)</label>
              <input
                id="q-pi"
                className="input"
                placeholder="@shop_handle"
                value={contractorPi}
                onChange={(e) => setContractorPi(e.target.value)}
              />
            </div>
          </div>

          <div className="field">
            <label htmlFor="q-raw">Paste Quote Text / Line Items</label>
              <div className="tiny">Enter reference amounts. Each amount is shown as a Pi estimate at the live rate.</div>
            <textarea
              id="q-raw"
              className="textarea"
              placeholder={"Water heater parts: 1,100\nInstallation labor: 650\nPermit: 140\nWarranty: 2-year labor\nTimeline: 1 day\nTotal: 1,890"}
              value={rawText}
              onChange={(e) => setRawText(e.target.value)}
              data-testid="quote-raw-input"
            />
          </div>

          <div className="field">
            <label htmlFor="q-photo">Or Attach Quote Photo (optional)</label>
            <input id="q-photo" type="file" accept="image/*" className="input" onChange={actions.bind("quote-photo", "Could not read the quote photo.", handlePhotoUpload)} />
          </div>

          {livePreview && (
            <div className="alert alert-info">
              <strong>Live X-Ray Preview:</strong>
              <span style={{ fontSize: 12.5 }}>
                Parts: {formatPiEstimate(livePreview.partsTotal, piUsdRate)} • Labor: {formatPiEstimate(livePreview.laborTotal, piUsdRate)} • Total: {formatPiEstimate(livePreview.totalAmount, piUsdRate, { withEstimateTag: true })} • {livePreview.flags.length} flag{livePreview.flags.length === 1 ? "" : "s"} detected
              </span>
            </div>
          )}

          {err && <div className="alert alert-high">{err}</div>}


        </form>
      )}

      {outliers.length > 0 && (
        <div className="alert alert-high" data-testid="parts-markup-alert">
          <strong>Parts Markup Outlier Detected</strong>
          {outliers.map((o, idx) => (
            <div key={idx} style={{ fontSize: 13 }}>
              {o.contractorName} quoted <strong>{formatStoredPi(quotes.find((q, idx) => q.id === o.quoteId)?.piAmounts?.parts, o.partsTotal, piUsdRate)}</strong> for parts —{" "}
              <strong>+{o.markupPercent}% ({formatPiEstimate(o.dollarDiff, piUsdRate, { signed: true })})</strong> above peer benchmark ({formatPiEstimate(o.benchmarkParts, piUsdRate, { withEstimateTag: true })}).
            </div>
          ))}
        </div>
      )}

      {quotes.length === 0 ? (
        <EmptyState
          title="No quotes added yet"
          description="Add 2 or more quotes (or load our sample quotes above) to see side-by-side Parts, Labor, Warranty, Timeline, and Missing-Basics flags."
        />
      ) : (
        <>
          <div className="card stack">
            <div className="h3">Side-by-Side Comparison Matrix ({quotes.length} Bids)</div>
            <div className="matrix-scroll">
              <table className="matrix-table" data-testid="quote-comparison-matrix">
                <thead>
                  <tr>
                    <th>Metric</th>
                    {quotes.map((q, idx) => (
                      <th key={idx}>
                        <div className="quote-card-price">{formatStoredPi(q.piAmounts?.total, q.totalAmount, piUsdRate)}</div>
                        {q.contractorName}
                        {q.id === job.winningQuoteId && (
                          <div style={{ marginTop: 8 }}>
                            <span className="badge badge-ok">Selected</span>
                          </div>
                        )}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td>Parts</td>
                    {quotes.map((q, idx) => {
                      const out = outliers.find((o) => o.quoteId === q.id);
                      return (
                        <td key={idx}>
                          {formatStoredPi(q.piAmounts?.parts, q.partsTotal, piUsdRate)}
                          {out && (
                            <div style={{ marginTop: 8 }}>
                              <span className="badge badge-high">+{out.markupPercent}% markup</span>
                            </div>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                  <tr>
                    <td>Labor</td>
                    {quotes.map((q, idx) => (
                      <td key={idx}>{formatStoredPi(q.piAmounts?.labor, q.laborTotal, piUsdRate)}</td>
                    ))}
                  </tr>
                  <tr>
                    <td>Warranty</td>
                    {quotes.map((q, idx) => (
                      <td key={idx}>{q.warrantyText}</td>
                    ))}
                  </tr>
                  <tr>
                    <td>Timeline</td>
                    {quotes.map((q, idx) => (
                      <td key={idx}>{q.timelineText}</td>
                    ))}
                  </tr>
                  <tr>
                    <td>Missing Basics</td>
                    {quotes.map((q, idx) => (
                      <td key={idx}>
                        <span className={"badge " + (q.flags.length === 0 ? "badge-ok" : "badge-high")}>
                          {q.flags.length} flag{q.flags.length === 1 ? "" : "s"}
                        </span>
                      </td>
                    ))}
                  </tr>
                </tbody>
              </table>
            </div>
          </div>

          {quotes.map((q, idx) => (
            <div key={idx} className="card stack">
              <div className="row-between">
                <div>
                  <div className="quote-card-price" data-testid={"quote-card-price-" + q.id}>
                    {formatStoredPi(q.piAmounts?.total, q.totalAmount, piUsdRate, { withEstimateTag: true })}
                  </div>
                  <div className="h3" style={{ margin: 0 }}>
                    {q.contractorName}{" "}
                    {q.verifiedPro && <span className="badge badge-ok">Verified Pro</span>}
                  </div>
                  <div className="tiny">
                    Parts {formatStoredPi(q.piAmounts?.parts, q.partsTotal, piUsdRate)} • Labor {formatStoredPi(q.piAmounts?.labor, q.laborTotal, piUsdRate)}
                  </div>
                </div>
                <div className="row">
                  {q.id === job.winningQuoteId ? (
                    <span className="badge badge-ok">Selected Bid</span>
                  ) : (
                    <button type="button" className="btn btn-secondary" onClick={actions.bind("select-winner-" + q.id, "Could not select the winning quote.", () => onSelectWinner(q.id))}>
                      Select Bid
                    </button>
                  )}
                </div>
              </div>

              {q.flags.length > 0 ? (
                <div className="stack" style={{ gap: 8 }}>
                  {q.flags.map((f, idx) => (
                    <div
                      key={idx}
                      className={"alert " + (f.severity === "high" ? "alert-high" : "alert-medium")}
                      style={{ padding: "8px 8px" }}
                    >
                      <strong style={{ fontSize: 12.5 }}>{f.title}</strong>
                      <span style={{ fontSize: 12 }}>{f.detail}</span>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="alert alert-ok" style={{ padding: "8px 8px" }}>
                  <strong>All category basics covered</strong>
                </div>
              )}

              <div className="row-between">
                <button type="button" className="btn-quiet" onClick={onGoToScope}>
                  Negotiate &amp; Lock Scope →
                </button>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={actions.bind("delete-quote-" + q.id, "Could not delete the quote.", () => onDeleteQuote(q.id))}
                  aria-label={"Remove quote from " + q.contractorName}
                >
                  Remove
                </button>
              </div>
            </div>
          ))}
        </>
      )}
    <StickyCta>
        {showAdd ? (
          <button type="submit" form="add-quote-form" className="btn btn-primary" disabled={saving} data-testid="save-quote-btn">
            {saving ? "Analyzing Quote..." : "Run X-Ray & Save Quote"}
          </button>
        ) : quotes.length === 0 ? (
          <button type="button" className="btn btn-primary" onClick={() => setShowAdd(true)} data-testid="sticky-add-quote-btn">
            + Add Quote
          </button>
        ) : (
          <button type="button" className="btn btn-primary" onClick={onGoToScope} data-testid="sticky-go-scope-btn">
            Negotiate &amp; Lock Scope →
          </button>
        )}
      </StickyCta>
      </div>
  );
}
