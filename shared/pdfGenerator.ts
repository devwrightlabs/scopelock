import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import type { Job, JobBundle, Quote } from "./types.ts";
import { computeLockedTotal } from "./driftDetector.ts";
import { formatPiEstimate, formatPiValue, formatStoredPi, projectTotalPi, piEstimateRateNotice } from "./currencyDisplay.ts";

function sanitizePdfText(input: string): string {
  return String(input || "")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, "-")
    .replace(/\u2022/g, "*")
    .replace(/\u03C0/g, "PI")
    .replace(/[^\x20-\x7E\n]/g, " ");
}

function wrapText(text: string, maxChars: number): string[] {
  const safe = sanitizePdfText(text);
  const paragraphs = safe.split(/\n/);
  const out: string[] = [];
  for (const para of paragraphs) {
    const words = para.split(/\s+/).filter(Boolean);
    if (words.length === 0) {
      out.push("");
      continue;
    }
    let line = "";
    for (const w of words) {
      if ((line + " " + w).trim().length > maxChars) {
        if (line) out.push(line);
        line = w;
      } else {
        line = (line + " " + w).trim();
      }
    }
    if (line) out.push(line);
  }
  return out;
}

class PdfWriter {
  doc!: PDFDocument;
  page!: ReturnType<PDFDocument["addPage"]>;
  font!: Awaited<ReturnType<PDFDocument["embedFont"]>>;
  bold!: Awaited<ReturnType<PDFDocument["embedFont"]>>;
  y = 750;
  readonly margin = 44;
  readonly width = 612;
  readonly height = 792;

  async init() {
    this.doc = await PDFDocument.create();
    this.font = await this.doc.embedFont(StandardFonts.Helvetica);
    this.bold = await this.doc.embedFont(StandardFonts.HelveticaBold);
    this.newPage();
  }

  newPage() {
    this.page = this.doc.addPage([this.width, this.height]);
    this.y = this.height - this.margin;
  }

  ensureSpace(needed: number) {
    if (this.y - needed < this.margin + 24) {
      this.newPage();
    }
  }

  heading(text: string) {
    this.ensureSpace(28);
    this.y -= 6;
    this.page.drawText(sanitizePdfText(text), {
      x: this.margin,
      y: this.y,
      size: 13,
      font: this.bold,
      color: rgb(0.06, 0.09, 0.16),
    });
    this.y -= 6;
    this.page.drawLine({
      start: { x: this.margin, y: this.y },
      end: { x: this.width - this.margin, y: this.y },
      thickness: 0.8,
      color: rgb(0.8, 0.84, 0.88),
    });
    this.y -= 14;
  }

  line(text: string, opts?: { bold?: boolean; size?: number; indent?: number; muted?: boolean }) {
    const size = opts?.size ?? 10;
    const indent = opts?.indent ?? 0;
    const maxChars = Math.floor((this.width - this.margin * 2 - indent) / (size * 0.54));
    const lines = wrapText(text, maxChars);
    for (const l of lines) {
      this.ensureSpace(size + 5);
      this.page.drawText(l, {
        x: this.margin + indent,
        y: this.y,
        size,
        font: opts?.bold ? this.bold : this.font,
        color: opts?.muted ? rgb(0.35, 0.4, 0.47) : rgb(0.1, 0.13, 0.18),
      });
      this.y -= size + 4.5;
    }
  }

  spacer(px = 8) {
    this.y -= px;
  }

  async save(): Promise<Uint8Array> {
    const pages = this.doc.getPages();
    pages.forEach((p, idx) => {
      p.drawText(
        "ScopeLock Record of Approvals (Not Legal Advice)  |  Page " + (idx + 1) + " of " + pages.length,
        {
          x: this.margin,
          y: 22,
          size: 8,
          font: this.font,
          color: rgb(0.45, 0.5, 0.56),
        }
      );
    });
    return this.doc.save();
  }
}

export async function generateScopeOfWorkPdf(job: Job, winningQuote?: Quote, piUsdRate?: number | null): Promise<Uint8Array> {
  const w = new PdfWriter();
  await w.init();

  w.line("SCOPELOCK - DUAL-SIGNED SCOPE OF WORK", { bold: true, size: 16 });
  w.line(
    "Job: " + job.title + "  |  Category: " + job.domain.toUpperCase() + " / " + job.category.toUpperCase(),
    { bold: true, size: 11 }
  );
  if (job.propertyOrVehicle) {
    w.line("Property / Vehicle: " + job.propertyOrVehicle, { size: 10, muted: true });
  }
  w.line("Scope Version: v" + job.scopeVersion + "  |  Generated: " + new Date().toISOString(), { size: 9, muted: true });
  w.line(piEstimateRateNotice(piUsdRate), { size: 9, muted: true });
  w.line("SHA-256 Scope Fingerprint: " + (job.scopeHash || "pending-hash"), { size: 8.5, muted: true });
  w.spacer(6);

  if (winningQuote) {
    w.heading("1. Selected Quote & Line Items");
    w.line(
      "Contractor: " + winningQuote.contractorName + (winningQuote.contractorPhone ? " (" + winningQuote.contractorPhone + ")" : ""),
      { bold: true }
    );
    if (winningQuote.licenseNumber || winningQuote.insuranceExpiry) {
      w.line(
        "License #: " + (winningQuote.licenseNumber || "Pending") + "  |  Insurance Expiry: " + (winningQuote.insuranceExpiry || "Pending"),
        { size: 9.5, muted: true }
      );
    }
    w.line(
      "Parts: " + formatStoredPi(winningQuote.piAmounts?.parts, winningQuote.partsTotal, piUsdRate) +
        "  |  Labor: " + formatStoredPi(winningQuote.piAmounts?.labor, winningQuote.laborTotal, piUsdRate) +
        "  |  Other: " + formatStoredPi(winningQuote.piAmounts?.other, winningQuote.otherTotal, piUsdRate) +
        "  |  Total: " + formatStoredPi(winningQuote.piAmounts?.total, winningQuote.totalAmount, piUsdRate) + " (est.)",
      { bold: true }
    );
    for (const item of winningQuote.lineItems) {
      w.line("* [" + item.category.toUpperCase() + "] " + item.description + ": " + formatStoredPi(item.piAmount, item.amount, piUsdRate), { indent: 10 });
    }
    w.spacer(4);
  }

  w.heading("2. Included vs. Explicitly Excluded Matrix");
  w.line("INCLUDED IN THIS PRICE:", { bold: true });
  for (const inc of job.scope.included) {
    w.line("+ " + inc, { indent: 10 });
  }
  w.spacer(4);
  w.line("EXPLICITLY EXCLUDED (REQUIRES WRITTEN CHANGE ORDER):", { bold: true });
  for (const exc of job.scope.excluded) {
    w.line("- " + exc, { indent: 10 });
  }
  w.spacer(4);

  w.heading("3. Scope Guardrails, Warranty & Timeline");
  w.line("Warranty Terms: " + job.scope.warrantyTerms);
  w.line("Timeline: " + job.scope.timelineTerms);
  w.line("Cleanup & Disposal: " + job.scope.cleanupAndDisposal);
  w.line("Included Revisions: " + job.scope.maxRevisions + "  |  Allowance Cap: " + formatStoredPi(job.scope.piAllowances?.cap, job.scope.allowanceCapUsd, piUsdRate, { withEstimateTag: true }));
  w.line("Payment Terms: " + job.scope.paymentScheduleNote);
  w.spacer(6);

  w.heading("4. Dual Signatures & Timestamps");
  w.line(
    "Owner Sign-Off: " + (job.ownerSignedName ? job.ownerSignedName + " (Signed " + job.ownerSignedAt + ")" : "PENDING OWNER SIGNATURE"),
    { bold: true }
  );
  w.line(
    "Contractor Sign-Off: " + (job.contractorSignedName ? job.contractorSignedName + " (Signed " + job.contractorSignedAt + ")" : "PENDING CONTRACTOR SIGNATURE"),
    { bold: true }
  );
  w.spacer(6);
  w.line(
    "Notice: ScopeLock records timestamped agreements and approvals. ScopeLock is not a legal service and provides no legal advice.",
    { size: 8.5, muted: true }
  );

  return w.save();
}

export async function generateEvidencePackPdf(bundle: JobBundle, piUsdRate?: number | null): Promise<Uint8Array> {
  const { job, quotes, scopeVersions, changeOrders, photos, punchItems, milestones } = bundle;
  const winningQuote = quotes.find((q) => q.id === job.winningQuoteId) || quotes[0];
  const totals = computeLockedTotal(winningQuote, changeOrders);

  const w = new PdfWriter();
  await w.init();

  w.line("SCOPELOCK - DISPUTE & SMALL-CLAIMS EVIDENCE PACK", { bold: true, size: 15 });
  w.line("Job: " + job.title + " (" + job.domain.toUpperCase() + " / " + job.category.toUpperCase() + ")", { bold: true, size: 11 });
  if (job.propertyOrVehicle) w.line("Property / Vehicle: " + job.propertyOrVehicle, { size: 10, muted: true });
  w.line("Exported At: " + new Date().toISOString() + "  |  Status: " + job.status.toUpperCase(), { size: 9, muted: true });
  w.spacer(4);

  w.heading("1. Financial & Hash Verification Summary");
  w.line(piEstimateRateNotice(piUsdRate), { size: 9, muted: true });
  w.line("Original Agreed Total: " + formatStoredPi(winningQuote?.piAmounts?.total, totals.baseTotal, piUsdRate, { withEstimateTag: true }), { bold: true });
  w.line("Approved Change Orders Delta: " + formatPiEstimate(totals.approvedDelta, piUsdRate, { signed: true, withEstimateTag: true }) + " (" + totals.growthPercent + "%)");
  w.line("Current Locked Project Total: " + (winningQuote?.piAmounts ? formatPiValue(projectTotalPi(winningQuote, [totals.approvedDelta], piUsdRate)) : formatPiEstimate(totals.lockedTotal, piUsdRate, { withEstimateTag: true })), { bold: true });
  w.line("Active Scope Version: v" + job.scopeVersion);
  w.line("Active SHA-256 Scope Hash: " + (job.scopeHash || "unhashed"), { size: 8.5 });
  w.line("Owner Signature: " + (job.ownerSignedName || "Pending") + (job.ownerSignedAt ? " @ " + job.ownerSignedAt : ""));
  w.line("Contractor Signature: " + (job.contractorSignedName || "Pending") + (job.contractorSignedAt ? " @ " + job.contractorSignedAt : ""));
  w.spacer(4);

  w.heading("2. Multi-Quote X-Ray Comparison (" + quotes.length + " Bids)");
  if (quotes.length === 0) {
    w.line("No quotes recorded.", { muted: true });
  } else {
    for (const q of quotes) {
      const tag = q.id === job.winningQuoteId ? " [SELECTED]" : "";
      w.line(
        "* " + q.contractorName + tag + " - Total: " + formatStoredPi(q.piAmounts?.total, q.totalAmount, piUsdRate) + " (Parts " + formatStoredPi(q.piAmounts?.parts, q.partsTotal, piUsdRate) + ", Labor " + formatStoredPi(q.piAmounts?.labor, q.laborTotal, piUsdRate) + ", est.)",
        { bold: q.id === job.winningQuoteId }
      );
      w.line("  Warranty: " + q.warrantyText + "  |  Timeline: " + q.timelineText + "  |  Flags: " + q.flags.length, { size: 9, muted: true });
    }
  }
  w.spacer(4);

  w.heading("3. Scope Version History (" + scopeVersions.length + " Version" + (scopeVersions.length === 1 ? "" : "s") + ")");
  for (const sv of scopeVersions) {
    w.line("v" + sv.version + " (" + sv.createdAt + ") - Hash: " + sv.scopeHash, { size: 8.5 });
  }
  w.line("Included: " + job.scope.included.join("; "), { size: 9 });
  w.line("Excluded: " + job.scope.excluded.join("; "), { size: 9 });
  w.spacer(4);

  w.heading("4. Mid-Job Change-Order Audit Log (" + changeOrders.length + " Total)");
  if (changeOrders.length === 0) {
    w.line("No change orders proposed.", { muted: true });
  } else {
    for (const co of changeOrders) {
      w.line(
        co.coNumber + " [" + co.status.toUpperCase() + "] " + formatPiEstimate(co.priceDelta, piUsdRate, { signed: true, withEstimateTag: true }) + " - " + co.description,
        { bold: true }
      );
      w.line(
        "  Proposed by: " + (co.proposerName || co.proposedBy) + " (" + co.createdAt + ") | Reason: " + (co.reason || "N/A") + " | Decided: " + (co.decidedAt || "Pending"),
        { size: 8.5, muted: true }
      );
      if (co.photoHash) {
        w.line("  Photo SHA-256: " + co.photoHash, { size: 8, muted: true });
      }
    }
  }
  w.spacer(4);

  w.heading("5. Dated Progress Photo Log (" + photos.length + " Photos)");
  if (photos.length === 0) {
    w.line("No progress photos logged.", { muted: true });
  } else {
    for (const p of photos) {
      w.line("[" + p.stage.toUpperCase() + "] " + p.takenAt + " - " + p.caption, { size: 9.5 });
      w.line("  SHA-256: " + p.sha256Hash, { size: 8, muted: true });
    }
  }
  w.spacer(4);

  w.heading("6. Final Snag / Punch-List Sign-Off (" + punchItems.length + " Items)");
  if (punchItems.length === 0) {
    w.line("No punch-list items recorded.", { muted: true });
  } else {
    for (const item of punchItems) {
      w.line(
        "[" + (item.status === "signed_off" ? "SIGNED OFF" : "OPEN") + "] " + item.title + (item.signedOffAt ? " (" + item.signedOffAt + ")" : ""),
        { size: 9.5 }
      );
      if (item.signoffPhotoHash) {
        w.line("  Sign-off Photo SHA-256: " + item.signoffPhotoHash, { size: 8, muted: true });
      }
    }
  }
  w.spacer(4);

  w.heading("7. Direct Non-Custodial Payment Receipt Log (" + milestones.length + " Milestones)");
  if (milestones.length === 0) {
    w.line("No milestones logged.", { muted: true });
  } else {
    for (const m of milestones) {
      w.line(
        "* " + m.title + " - " + formatPiEstimate(m.amountUsd, piUsdRate, { withEstimateTag: true }) + " to @" + (m.contractorPiUsername || "unassigned") + " [" + m.status.toUpperCase() + "]" + (m.receiptTxid ? " Tx: " + m.receiptTxid : ""),
        { size: 9 }
      );
    }
  }

  w.spacer(6);
  w.line(
    "Disclaimer: This dossier is an unaltered chronological record of quotes, hashed scopes, change orders, and photo fingerprints captured in ScopeLock. ScopeLock is not a law firm and does not provide legal advice.",
    { size: 8.5, muted: true }
  );

  return w.save();
}
