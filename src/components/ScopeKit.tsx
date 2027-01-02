import { useJobState } from "../lib/useJobState.ts";
import { StickyCta } from "./StickyCta.tsx";
import { useActions } from "./Actions.tsx";
import { useEffect, useState } from "react";
import type { Job, Quote, ScopeDefinition, ScopeVersionRecord } from "../../shared/types.ts";
import { buildNegotiationScript, detectPartsMarkupOutliers } from "../../shared/quoteParser.ts";
import { generateScopeOfWorkPdf } from "../../shared/pdfGenerator.ts";
import { formatStoredPi, piEstimateRateNotice, preserveUnchangedAmount } from "../../shared/currencyDisplay.ts";
import { createSamplePhotoDataUrl, readFileAsDataUrl, triggerPdfDownload } from "../lib/hash.ts";

interface ScopeKitProps {
  job: Job;
  quotes: Quote[];
  scopeVersions: ScopeVersionRecord[];
  ownerUsername: string;
  piUsdRate: number | null;
  onUpdateQuote: (quoteId: string, patch: Partial<Quote>) => Promise<void>;
  onUpdateScope: (scope: ScopeDefinition) => Promise<void>;
  onSignScope: (role: "owner" | "contractor", signerName: string) => Promise<void>;
  onNotify: (msg: string) => void;
}

export function ScopeKit({
  job,
  quotes,
  scopeVersions,
  ownerUsername,
  piUsdRate,
  onUpdateQuote,
  onUpdateScope,
  onSignScope,
  onNotify,
}: ScopeKitProps) {
  const actions = useActions();
  const winningQuote = quotes.find((q) => q.id === job.winningQuoteId) || quotes[0];
  const outliers = detectPartsMarkupOutliers(quotes);

  const [includedText, setIncludedText] = useJobState(job.id, job.scope.included.join("\n"));
  const [excludedText, setExcludedText] = useJobState(job.id, job.scope.excluded.join("\n"));
  const [maxRevisions, setMaxRevisions] = useJobState(job.id, String(job.scope.maxRevisions));
  const [revisionsUsed, setRevisionsUsed] = useJobState(job.id, String(job.scope.revisionsUsed));
  const initialAllowanceCap = String(job.scope.allowanceCapUsd);
  const initialAllowanceUsed = String(job.scope.allowanceUsedUsd);
  const [allowanceCap, setAllowanceCap] = useJobState(job.id, initialAllowanceCap);
  const [allowanceUsed, setAllowanceUsed] = useJobState(job.id, initialAllowanceUsed);

  useEffect(() => {
    setAllowanceCap(String(job.scope.allowanceCapUsd));
    setAllowanceUsed(String(job.scope.allowanceUsedUsd));
  }, [job.id, job.scopeVersion, job.scope.allowanceCapUsd, job.scope.allowanceUsedUsd]);
  const [warrantyTerms, setWarrantyTerms] = useJobState(job.id, job.scope.warrantyTerms);
  const [timelineTerms, setTimelineTerms] = useJobState(job.id, job.scope.timelineTerms);

  const [licenseNumber, setLicenseNumber] = useJobState(job.id, winningQuote?.licenseNumber || "");
  const [insuranceExpiry, setInsuranceExpiry] = useJobState(job.id, winningQuote?.insuranceExpiry || "");

  const [ownerSigner, setOwnerSigner] = useJobState(job.id, job.ownerSignedName || ownerUsername);
  const [contractorSigner, setContractorSigner] = useJobState(job.id,
    job.contractorSignedName || winningQuote?.contractorName || ""
  );
  const [busy, setBusy] = useJobState(job.id, false);

  const handleCopyScript = async (text: string, name: string) => {
    try {
      await navigator.clipboard.writeText(text);
      onNotify("Copied clarifying questions for " + name);
    } catch {
      onNotify("Questions ready to copy for " + name);
    }
  };

  const handleSaveCredentials = async () => {
    if (!winningQuote) return;
    setBusy(true);
    try {
      await onUpdateQuote(winningQuote.id, {
        licenseNumber,
        insuranceExpiry,
      });
      onNotify("License & insurance checklist saved.");
    } finally {
      setBusy(false);
    }
  };

  const handleCredPhoto = async (field: "licensePhotoUrl" | "insurancePhotoUrl", file?: File) => {
    if (!winningQuote) return;
    const url = file
      ? await readFileAsDataUrl(file)
      : createSamplePhotoDataUrl(field === "licensePhotoUrl" ? "License Proof" : "Insurance COI", "#0f766e");
    await onUpdateQuote(winningQuote.id, { [field]: url });
    onNotify(field === "licensePhotoUrl" ? "License photo attached." : "Insurance photo attached.");
  };

  const handleSaveScopeVersion = async () => {
    setBusy(true);
    try {
      const next: ScopeDefinition = {
        ...job.scope,
        included: includedText.split(/\r?\n/).map((s) => s.trim()).filter(Boolean),
        excluded: excludedText.split(/\r?\n/).map((s) => s.trim()).filter(Boolean),
        maxRevisions: Math.max(0, Number(maxRevisions) || 0),
        revisionsUsed: Math.max(0, Number(revisionsUsed) || 0),
        allowanceCapUsd: preserveUnchangedAmount(allowanceCap, initialAllowanceCap, job.scope.allowanceCapUsd, { min: 0 }),
        allowanceUsedUsd: preserveUnchangedAmount(allowanceUsed, initialAllowanceUsed, job.scope.allowanceUsedUsd, { min: 0 }),
        warrantyTerms: warrantyTerms.trim(),
        timelineTerms: timelineTerms.trim(),
      };
      await onUpdateScope(next);
      onNotify("Saved Scope v" + (job.scopeVersion + 1) + " with fresh SHA-256 hash.");
    } finally {
      setBusy(false);
    }
  };

  const handleExportPdf = async () => {
    setBusy(true);
    try {
      const bytes = await generateScopeOfWorkPdf(job, winningQuote, piUsdRate);
      const slug = job.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 32) || "scopelock";
      triggerPdfDownload(bytes, "scopelock-scope-v" + job.scopeVersion + "-" + slug + ".pdf");
      onNotify("Dual-Signed Scope of Work PDF downloaded.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stack">
      {/* 1. Ready-to-Text Clarifying Questions */}
      <div className="card stack">
        <div className="h2" style={{ margin: 0 }}>Negotiation Questions to Text</div>
        <div className="tiny">Tailored to each bid&apos;s exact missing basics and markup outliers</div>
        {quotes.length === 0 ? (
          <div className="muted">Add at least one quote in X-Ray to auto-generate tailored clarifying questions.</div>
        ) : (
          quotes.map((q, idx) => {
            const outlier = outliers.find((o) => o.quoteId === q.id);
            const script = buildNegotiationScript(q.contractorName, job.title, q.flags, outlier, piUsdRate);
            return (
              <div key={idx} className="stack" style={{ background: "#f8fafc", padding: 16, borderRadius: 10, border: "1px solid #e2e8f0" }}>
                <div className="row-between">
                  <strong style={{ fontSize: 13.5 }}>{q.contractorName}</strong>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => handleCopyScript(script, q.contractorName)}
                    data-testid={"copy-questions-" + q.id}
                  >
                    Copy Text
                  </button>
                </div>
                <pre style={{ margin: 0, whiteSpace: "pre-wrap", fontFamily: "inherit", fontSize: 12.5, color: "#334155" }}>
                  {script}
                </pre>
              </div>
            );
          })
        )}
      </div>

      {/* 2. License & Insurance Photo Checklist */}
      {winningQuote && (
        <div className="card stack">
          <div className="h2" style={{ margin: 0 }}>License &amp; Insurance Checklist</div>
          <div className="tiny">Selected contractor: {winningQuote.contractorName}</div>
          <div className="grid-2">
            <div className="field">
              <label htmlFor="lic-num">License #</label>
              <input
                id="lic-num"
                className="input"
                placeholder="e.g., PLB-90421"
                value={licenseNumber}
                onChange={(e) => setLicenseNumber(e.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="ins-exp">Insurance Expiry</label>
              <input
                id="ins-exp"
                className="input"
                type="date"
                value={insuranceExpiry}
                onChange={(e) => setInsuranceExpiry(e.target.value)}
              />
            </div>
          </div>
          <div className="grid-2">
            <button
              type="button"
              className={"btn " + (winningQuote.licensePhotoUrl ? "btn-success" : "btn-secondary")}
              onClick={actions.bind("license-photo", "Could not save the license photo.", () => handleCredPhoto("licensePhotoUrl"))}
            >
              {winningQuote.licensePhotoUrl ? "License Photo OK" : "+ Attach License Photo"}
            </button>
            <button
              type="button"
              className={"btn " + (winningQuote.insurancePhotoUrl ? "btn-success" : "btn-secondary")}
              onClick={actions.bind("insurance-photo", "Could not save the insurance photo.", () => handleCredPhoto("insurancePhotoUrl"))}
            >
              {winningQuote.insurancePhotoUrl ? "COI Photo OK" : "+ Attach Insurance COI"}
            </button>
          </div>
          <button type="button" className="btn btn-secondary" onClick={actions.bind("save-credentials", "Could not save the verification details.", handleSaveCredentials)} disabled={busy}>
            Save Verification Details
          </button>
        </div>
      )}

      {/* 3. Included vs. Explicitly Excluded Matrix + Versioned SHA-256 Scope */}
      <div className="card stack">
        <div className="row-between">
          <div>
            <div className="h2" style={{ margin: 0 }}>Included vs. Excluded Matrix</div>
            <div className="tiny">Editing bumps Scope Version &amp; SHA-256 hash and requires fresh sign-off</div>
          </div>
          <span className="badge badge-info">v{job.scopeVersion}</span>
        </div>

        <div className="alert alert-info" style={{ padding: "8px 8px" }}>
          <strong style={{ fontSize: 12 }}>Active SHA-256 Scope Fingerprint:</strong>
          <span className="mono" data-testid="scope-hash-display">{job.scopeHash}</span>
        </div>

        <div className="field">
          <label htmlFor="scope-inc">Included in Price (one item per line)</label>
          <textarea
            id="scope-inc"
            className="textarea"
            value={includedText}
            onChange={(e) => setIncludedText(e.target.value)}
          />
        </div>

        <div className="field">
          <label htmlFor="scope-exc">Explicitly Excluded (requires Change Order)</label>
          <textarea
            id="scope-exc"
            className="textarea"
            value={excludedText}
            onChange={(e) => setExcludedText(e.target.value)}
          />
        </div>

        <div className="grid-2">
          <div className="field">
            <label htmlFor="rev-max">Max Free Revisions</label>
            <input id="rev-max" className="input" type="number" min="0" value={maxRevisions} onChange={(e) => setMaxRevisions(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="rev-used">Revisions Used</label>
            <input id="rev-used" className="input" type="number" min="0" value={revisionsUsed} onChange={(e) => setRevisionsUsed(e.target.value)} />
          </div>
        </div>

        <div className="grid-2">
          <div className="field">
            <label htmlFor="all-cap">Allowance Cap (reference amount)</label>
            <input id="all-cap" className="input" type="number" min="0" value={allowanceCap} onChange={(e) => setAllowanceCap(e.target.value)} />
            <div className="tiny">{preserveUnchangedAmount(allowanceCap, initialAllowanceCap, job.scope.allowanceCapUsd, { min: 0 }) === job.scope.allowanceCapUsd && job.scope.piAllowances?.cap ? "Saved Pi: " : "Pi estimate at the live rate: "}{formatStoredPi(preserveUnchangedAmount(allowanceCap, initialAllowanceCap, job.scope.allowanceCapUsd, { min: 0 }) === job.scope.allowanceCapUsd ? job.scope.piAllowances?.cap : undefined, preserveUnchangedAmount(allowanceCap, initialAllowanceCap, job.scope.allowanceCapUsd, { min: 0 }), piUsdRate, { withEstimateTag: true })}</div>
          </div>
          <div className="field">
            <label htmlFor="all-used">Allowance Used (reference amount)</label>
            <input id="all-used" className="input" type="number" min="0" value={allowanceUsed} onChange={(e) => setAllowanceUsed(e.target.value)} />
            <div className="tiny">{preserveUnchangedAmount(allowanceUsed, initialAllowanceUsed, job.scope.allowanceUsedUsd, { min: 0 }) === job.scope.allowanceUsedUsd && job.scope.piAllowances?.used ? "Saved Pi: " : "Pi estimate at the live rate: "}{formatStoredPi(preserveUnchangedAmount(allowanceUsed, initialAllowanceUsed, job.scope.allowanceUsedUsd, { min: 0 }) === job.scope.allowanceUsedUsd ? job.scope.piAllowances?.used : undefined, preserveUnchangedAmount(allowanceUsed, initialAllowanceUsed, job.scope.allowanceUsedUsd, { min: 0 }), piUsdRate, { withEstimateTag: true })} • {piEstimateRateNotice(piUsdRate)}</div>
          </div>
        </div>

        <div className="field">
          <label htmlFor="scope-war">Warranty Terms</label>
          <input id="scope-war" className="input" value={warrantyTerms} onChange={(e) => setWarrantyTerms(e.target.value)} />
        </div>

        <div className="field">
          <label htmlFor="scope-time">Timeline Terms</label>
          <input id="scope-time" className="input" value={timelineTerms} onChange={(e) => setTimelineTerms(e.target.value)} />
        </div>

        <button
          type="button"
          className="btn btn-secondary btn-full"
          onClick={actions.bind("save-scope", "Could not save the scope.", handleSaveScopeVersion)}
          disabled={busy}
          data-testid="save-scope-version-btn"
        >
          Save Scope Matrix (Creates v{job.scopeVersion + 1})
        </button>

        {scopeVersions.length > 1 && (
          <div className="tiny">
            Version history: {scopeVersions.map((v) => "v" + v.version).join(" → ")}
          </div>
        )}
      </div>

      {/* 4. Dual Sign-Off & PDF Export */}
      <div className="card stack">
        <div className="h2" style={{ margin: 0 }}>Dual-Signed Scope of Work</div>
        <div className="stack">
          <div className="field">
            <label htmlFor="owner-sign-input">Owner Signature</label>
            <div className="row">
              <input
                id="owner-sign-input"
                className="input"
                style={{ flex: 1 }}
                value={ownerSigner}
                onChange={(e) => setOwnerSigner(e.target.value)}
                placeholder="Type your full name"
              />
              <button
                type="button"
                className="btn btn-secondary"
                onClick={actions.bind("sign-owner", "Could not sign the scope.", () => onSignScope("owner", ownerSigner))}
                disabled={!ownerSigner.trim()}
                data-testid="owner-sign-scope-btn"
              >
                {job.ownerSignedName ? "Re-Sign" : "Sign"}
              </button>
            </div>
            {job.ownerSignedAt && (
              <div className="tiny" style={{ color: "#047857" }}>
                Signed by {job.ownerSignedName} at {new Date(job.ownerSignedAt).toLocaleString()}
              </div>
            )}
          </div>

          <div className="field">
            <label htmlFor="contractor-sign-input">Contractor Signature (or let them sign via zero-login link)</label>
            <div className="row">
              <input
                id="contractor-sign-input"
                className="input"
                style={{ flex: 1 }}
                value={contractorSigner}
                onChange={(e) => setContractorSigner(e.target.value)}
                placeholder="Contractor name"
              />
              <button
                type="button"
                className="btn btn-secondary"
                onClick={actions.bind("sign-contractor", "Could not sign the scope.", () => onSignScope("contractor", contractorSigner))}
                disabled={!contractorSigner.trim()}
                data-testid="contractor-sign-scope-btn"
              >
                {job.contractorSignedName ? "Re-Sign" : "Sign"}
              </button>
            </div>
            {job.contractorSignedAt && (
              <div className="tiny" style={{ color: "#047857" }}>
                Signed by {job.contractorSignedName} at {new Date(job.contractorSignedAt).toLocaleString()}
              </div>
            )}
          </div>
        </div>

        <button
          type="button"
          className="btn btn-secondary btn-full"
          onClick={actions.bind("export-scope", "Could not export the scope PDF.", handleExportPdf)}
          disabled={busy}
          data-testid="export-scope-pdf-btn"
        >
          Export Dual-Signed Scope of Work PDF
        </button>
        <div className="tiny" style={{ textAlign: "center" }}>
          ScopeLock records timestamped agreements. It is not a legal service and provides no legal advice.
        </div>
      </div>
      <StickyCta>
        {!job.ownerSignedName ? (
          <button
            type="button"
            className="btn btn-primary"
            onClick={actions.bind("sign-owner", "Could not sign the scope.", () => onSignScope("owner", ownerSigner))}
            disabled={!ownerSigner.trim()}
            data-testid="sticky-owner-sign-btn"
          >
            Sign Scope as Owner
          </button>
        ) : (
          <button
            type="button"
            className="btn btn-primary"
            onClick={actions.bind("export-scope", "Could not export the scope PDF.", handleExportPdf)}
            disabled={busy}
            data-testid="sticky-export-scope-btn"
          >
            Export Scope PDF
          </button>
        )}
      </StickyCta>
    </div>
  );
}
