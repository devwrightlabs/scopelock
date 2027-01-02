import { useJobState } from "../lib/useJobState.ts";
import { StickyCta } from "./StickyCta.tsx";
import { useActions } from "./Actions.tsx";
import { useState } from "react";
import type { JobBundle, ProgressPhoto, PunchItem } from "../../shared/types.ts";
import { generateEvidencePackPdf } from "../../shared/pdfGenerator.ts";
import { createSamplePhotoDataUrl, readFileAsDataUrl, triggerPdfDownload } from "../lib/hash.ts";

interface ProgressPunchProps {
  bundle: JobBundle;
  piUsdRate: number | null;
  onAddPhoto: (payload: { stage: "before" | "during" | "after"; caption: string; photoDataUrl: string }) => Promise<void>;
  onAddPunchItem: (payload: { title: string; notes?: string }) => Promise<void>;
  onSignOffPunch: (itemId: string, payload: { signoffPhotoUrl: string; notes?: string }) => Promise<void>;
  onNotify: (msg: string) => void;
}

export function ProgressPunch({
  bundle,
  piUsdRate,
  onAddPhoto,
  onAddPunchItem,
  onSignOffPunch,
  onNotify,
}: ProgressPunchProps) {
  const actions = useActions();
  const { job, photos, punchItems } = bundle;
  const [stage, setStage] = useJobState<"before" | "during" | "after">(bundle.job.id, "before");
  const [caption, setCaption] = useJobState(bundle.job.id, "");
  const [photoData, setPhotoData] = useJobState<string | null>(bundle.job.id, null);
  const [newPunchTitle, setNewPunchTitle] = useJobState(bundle.job.id, "");
  const [busy, setBusy] = useJobState(bundle.job.id, false);

  const openCount = punchItems.filter((p) => p.status === "open").length;

  const handleFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (!f) return;
    setPhotoData(await readFileAsDataUrl(f));
  };

  const handleAddPhoto = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!caption.trim()) return;
    const data = photoData || createSamplePhotoDataUrl(stage.toUpperCase() + ": " + caption.trim());
    setBusy(true);
    try {
      await onAddPhoto({ stage, caption: caption.trim(), photoDataUrl: data });
      setCaption("");
      setPhotoData(null);
      onNotify("Dated progress photo saved with SHA-256 fingerprint.");
    } finally {
      setBusy(false);
    }
  };

  const handleAddPunch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newPunchTitle.trim()) return;
    setBusy(true);
    try {
      await onAddPunchItem({ title: newPunchTitle.trim() });
      setNewPunchTitle("");
    } finally {
      setBusy(false);
    }
  };

  const handleQuickSignOff = async (item: PunchItem) => {
    setBusy(true);
    try {
      const proof = createSamplePhotoDataUrl("Signed Off: " + item.title, "#047857");
      await onSignOffPunch(item.id, { signoffPhotoUrl: proof, notes: "Verified on walk-through" });
      onNotify("Punch-list snag signed off with photo hash.");
    } finally {
      setBusy(false);
    }
  };

  const handleExportEvidencePack = async () => {
    setBusy(true);
    try {
      const bytes = await generateEvidencePackPdf(bundle, piUsdRate);
      const slug = job.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 28) || "job";
      triggerPdfDownload(bytes, "scopelock-evidence-pack-" + slug + ".pdf");
      onNotify("Dispute / Small-Claims Evidence Pack PDF downloaded.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stack">
      {/* 1-Tap Dispute Evidence Pack */}
      <div className="card-dark stack" style={{ gap: 8 }}>
        <div className="h2" style={{ margin: 0, color: "#ffffff" }}>Dispute / Small-Claims Evidence Pack</div>
        <div style={{ fontSize: 13, color: "#cbd5e1" }}>
          Bundles original quote X-Ray, dual-signed Scope of Work (v{job.scopeVersion}), all {bundle.changeOrders.length} Change Orders, {photos.length} SHA-256 dated photos, and final Punch-List sign-offs into one PDF.
        </div>
        <button
          type="button"
          className="btn btn-secondary"
          onClick={actions.bind("export-evidence", "Could not export the evidence pack.", handleExportEvidencePack)}
          disabled={busy}
          data-testid="export-evidence-pdf-btn"
        >
          Export Evidence Pack PDF
        </button>
      </div>

      {/* Before / During / After Photo Log */}
      <form id="progress-photo-form" className="card stack" onSubmit={actions.submit("save-photo", "Could not save the progress photo.", handleAddPhoto)}>
        <div className="h2" style={{ margin: 0 }}>Job Progress Timeline (SHA-256 Photo Log)</div>
        <div className="grid-2" style={{ gridTemplateColumns: "1fr 1fr 1fr" }}>
          {(["before", "during", "after"] as const).map((st) => (
            <button
              key={st}
              type="button"
              className={"btn " + (stage === st ? "btn-secondary is-selected" : "btn-secondary")}
              onClick={() => setStage(st)}
            >
              {st.charAt(0).toUpperCase() + st.slice(1)}
            </button>
          ))}
        </div>
        <div className="field">
          <label htmlFor="photo-cap">Caption</label>
          <input
            id="photo-cap"
            className="input"
            placeholder="e.g., Old tank shutoff valve before removal"
            value={caption}
            onChange={(e) => setCaption(e.target.value)}
            data-testid="progress-photo-caption"
          />
        </div>
        <div className="field">
          <label htmlFor="photo-file">Attach Photo (or tap Save for timestamped proof)</label>
          <input id="photo-file" type="file" accept="image/*" className="input" onChange={actions.bind("progress-photo", "Could not read the photo.", handleFile)} />
        </div>


        {photos.length === 0 && (
          <div className="empty-inline" data-testid="photos-empty-state">
            <div className="h3" style={{ margin: 0 }}>No progress photos yet</div>
            <p className="muted" style={{ margin: 0 }}>Add a before photo to start the timeline.</p>
            <button
              type="button"
              className="btn-quiet"
              onClick={() => document.getElementById("photo-cap")?.focus()}
              data-testid="photos-empty-cta"
            >
              Add a Before Photo
            </button>
          </div>
        )}

        {photos.length > 0 && (
          <div className="stack" style={{ marginTop: 8 }}>
            {photos.map((p: ProgressPhoto, idx) => (
              <div key={idx} style={{ border: "1px solid #e2e8f0", borderRadius: 12, padding: 8 }} className="stack">
                <div className="row-between">
                  <span className="badge badge-info">{p.stage.toUpperCase()}</span>
                  <span className="tiny">{new Date(p.takenAt).toLocaleString()}</span>
                </div>
                <img src={p.photoDataUrl} alt={p.caption} className="photo-thumb" />
                <div style={{ fontSize: 13.5, fontWeight: 600 }}>{p.caption}</div>
                <div className="mono tiny">SHA-256: {p.sha256Hash.slice(0, 32)}...</div>
              </div>
            ))}
          </div>
        )}
      </form>

      {/* Final Snag / Punch List */}
      <div className="card stack">
        <div className="row-between">
          <div>
            <div className="h2" style={{ margin: 0 }}>Final Snag / Punch List</div>
            <div className="tiny">
              {openCount === 0
                ? "All snag items signed off — safe to release final payment!"
                : openCount + " snag item" + (openCount === 1 ? "" : "s") + " open before final payment"}
            </div>
          </div>
          <span className={"badge " + (openCount === 0 ? "badge-ok" : "badge-medium")}>
            {punchItems.length - openCount}/{punchItems.length} Done
          </span>
        </div>

        <form className="row" onSubmit={actions.submit("save-punch", "Could not save the punch-list item.", handleAddPunch)}>
          <input
            className="input"
            style={{ flex: 1 }}
            placeholder="Add final walk-through snag check..."
            value={newPunchTitle}
            onChange={(e) => setNewPunchTitle(e.target.value)}
          />
          <button type="submit" className="btn btn-secondary" disabled={busy || !newPunchTitle.trim()}>
            + Add
          </button>
        </form>

        <div className="stack">
          {punchItems.map((item, idx) => (
            <div
              key={idx}
              style={{ border: "1px solid #e2e8f0", borderRadius: 12, padding: 16 }}
              className="stack"
              data-testid={"punch-item-" + idx}
            >
              <div className="row-between">
                <strong style={{ fontSize: 13.5 }}>{item.title}</strong>
                <span className={"badge " + (item.status === "signed_off" ? "badge-ok" : "badge-medium")}>
                  {item.status === "signed_off" ? "Signed Off" : "Open"}
                </span>
              </div>
              {item.status === "open" ? (
                <button
                  type="button"
                  className="btn btn-success"
                  onClick={actions.bind("signoff-" + item.id, "Could not sign off the punch-list item.", () => handleQuickSignOff(item))}
                  disabled={busy}
                  data-testid={"signoff-punch-" + idx}
                >
                  Photo Sign-Off Complete
                </button>
              ) : (
                <div className="tiny" style={{ color: "#047857" }}>
                  Signed off {item.signedOffAt ? new Date(item.signedOffAt).toLocaleString() : ""} • Hash: {item.signoffPhotoHash.slice(0, 16)}...
                </div>
              )}
            </div>
          ))}
        </div>
      </div>
      <StickyCta>
        <button type="submit" form="progress-photo-form" className="btn btn-primary" disabled={busy || !caption.trim()} data-testid="save-progress-photo-btn">
          Log Dated {stage.toUpperCase()} Photo
        </button>
      </StickyCta>
    </div>
  );
}
