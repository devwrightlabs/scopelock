import { describe, expect, it } from "vitest";
import {
  SAMPLE_QUOTES_BY_DOMAIN,
  buildNegotiationScript,
  createDefaultScope,
  detectPartsMarkupOutliers,
  parseQuoteText,
} from "../shared/quoteParser.ts";
import { computeLockedTotal, detectScopeDrift } from "../shared/driftDetector.ts";
import { buildDirectPaymentRequestCard, formatPiOnly, usdToPi } from "../shared/pegpay.ts";
import { generateEvidencePackPdf, generateScopeOfWorkPdf } from "../shared/pdfGenerator.ts";
import type { ChangeOrder, Job, JobBundle, Quote } from "../shared/types.ts";

describe("Quote Parser & Missing-Basics Flagger", () => {
  it("parses home plumbing quote line items and flags missing permit, disposal, warranty, cleanup, and TBD allowance", () => {
    const sample = SAMPLE_QUOTES_BY_DOMAIN.home[0];
    const parsed = parseQuoteText(sample.rawText, "plumbing");
    expect(parsed.partsTotal).toBe(1700);
    expect(parsed.laborTotal).toBe(620);
    expect(parsed.totalAmount).toBe(2500);

    const codes = parsed.flags.map((f) => f.code);
    expect(codes).toContain("missing_permit");
    expect(codes).toContain("missing_disposal");
    expect(codes).toContain("missing_warranty");
    expect(codes).toContain("vague_allowance");
    expect(codes).toContain("missing_timeline");
  });

  it("clears missing-basics flags on a complete quote", () => {
    const complete = SAMPLE_QUOTES_BY_DOMAIN.home[1];
    const parsed = parseQuoteText(complete.rawText, "plumbing");
    expect(parsed.totalAmount).toBe(2090);
    expect(parsed.warrantyText).toContain("6-year");
    expect(parsed.timelineText).toContain("1 business day");
    expect(parsed.flags.length).toBe(0);
  });

  it("detects parts markup outlier across 2+ quotes and includes it in negotiation script", () => {
    const q1Parsed = parseQuoteText(SAMPLE_QUOTES_BY_DOMAIN.home[0].rawText, "plumbing");
    const q2Parsed = parseQuoteText(SAMPLE_QUOTES_BY_DOMAIN.home[1].rawText, "plumbing");
    const quotes: Quote[] = [
      {
        id: "q1",
        jobId: "j1",
        contractorName: "RapidFlow Plumbing Co.",
        contractorPhone: "",
        contractorPiUsername: "rapidflow",
        rawText: SAMPLE_QUOTES_BY_DOMAIN.home[0].rawText,
        ...q1Parsed,
        licenseNumber: "",
        insuranceExpiry: "",
        verifiedPro: false,
        createdAt: new Date().toISOString(),
      },
      {
        id: "q2",
        jobId: "j1",
        contractorName: "Harborline Mechanical",
        contractorPhone: "",
        contractorPiUsername: "harborline",
        rawText: SAMPLE_QUOTES_BY_DOMAIN.home[1].rawText,
        ...q2Parsed,
        licenseNumber: "",
        insuranceExpiry: "",
        verifiedPro: true,
        createdAt: new Date().toISOString(),
      },
    ];

    const outliers = detectPartsMarkupOutliers(quotes);
    expect(outliers.length).toBe(1);
    expect(outliers[0].quoteId).toBe("q1");
    expect(outliers[0].markupPercent).toBeGreaterThanOrEqual(40);

    const script = buildNegotiationScript(quotes[0].contractorName, "Water Heater Replacement", quotes[0].flags, outliers[0]);
    expect(script).toContain("RapidFlow Plumbing Co.");
    expect(script).toContain("municipal permits");
    expect(script).toContain("% above another quote");
  });
});

describe("Proactive Scope-Drift Alerts & Locked Totals", () => {
  it("flags pending CO, excluded keyword hit, revision cap, allowance cap, and total growth", () => {
    const scope = createDefaultScope("plumbing", "Water Heater");
    scope.revisionsUsed = 2;
    scope.maxRevisions = 2;
    scope.allowanceUsedUsd = 250;
    scope.allowanceCapUsd = 250;

    const job: Job = {
      id: "j1",
      ownerId: "u1",
      title: "Water Heater",
      domain: "home",
      category: "plumbing",
      propertyOrVehicle: "Garage",
      status: "in_progress",
      winningQuoteId: "q1",
      scope,
      scopeVersion: 1,
      scopeHash: "abc123",
      shieldUnlocked: true,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    const quote = { id: "q1", totalAmount: 1000 } as Quote;
    const cos: ChangeOrder[] = [
      {
        id: "co1",
        jobId: "j1",
        coNumber: "CO-01",
        proposedBy: "contractor",
        proposerName: "Bob",
        description: "Extra copper manifold",
        reason: "Corroded",
        priceDelta: 200,
        timelineDelta: "+1 day",
        photoHash: "",
        scopeHashRef: "abc123",
        status: "approved",
        decisionNote: "",
        decidedAt: new Date().toISOString(),
        createdAt: new Date().toISOString(),
      },
      {
        id: "co2",
        jobId: "j1",
        coNumber: "CO-02",
        proposedBy: "contractor",
        proposerName: "Bob",
        description: "Drywall painting and texture repair",
        reason: "Access hole",
        priceDelta: 150,
        timelineDelta: "+1 day",
        photoHash: "",
        scopeHashRef: "abc123",
        status: "pending",
        decisionNote: "",
        createdAt: new Date().toISOString(),
      },
    ];

    const totals = computeLockedTotal(quote, cos);
    expect(totals.lockedTotal).toBe(1200);
    expect(totals.growthPercent).toBe(20);

    const alerts = detectScopeDrift(job, quote, cos, []);
    const ids = alerts.map((a) => a.id);
    expect(ids).toContain("pending_co");
    expect(ids.some((id) => id.startsWith("excluded_hit_"))).toBe(true);
    expect(ids).toContain("revision_cap_hit");
    expect(ids).toContain("allowance_cap_hit");
    expect(ids).toContain("total_growth");
  });
});

describe("PegPay Non-Custodial Helpers", () => {
  it("converts USD to Pi-only display and builds zero-custody direct payment-request cards", () => {
    expect(usdToPi(2.99, 0.05711)).toBeCloseTo(52.36, 1);
    expect(formatPiOnly(2.99, 0.05711)).toBe("52.36 Pi");
    expect(formatPiOnly(0)).toBe("0 Pi");

    const card = buildDirectPaymentRequestCard({
      contractorPiUsername: "@harborline_mech",
      amountUsd: 500,
      jobTitle: "Water Heater",
      milestoneTitle: "Final Payment",
      piUsdRate: 0.05,
    });
    expect(card.contractorPiUsername).toBe("@harborline_mech");
    expect(card.piAmount).toBe(10000);
    expect(card.piPayUri).toContain("pi://pay?to=harborline_mech");
    expect(card.custodyNotice.toLowerCase()).toContain("never holds escrow");
  });
});

describe("PDF Generators (Scope of Work & Evidence Pack)", () => {
  it("generates valid PDF bytes for both Scope of Work PDF and Evidence Pack PDF", async () => {
    const scope = createDefaultScope("auto" as never, "Brake Job");
    const job: Job = {
      id: "job_pdf_1",
      ownerId: "u1",
      title: "2021 Honda CR-V Front & Rear Brakes",
      domain: "auto",
      category: "brakes",
      propertyOrVehicle: "2021 Honda CR-V",
      status: "locked",
      winningQuoteId: "qt_1",
      scope,
      scopeVersion: 2,
      scopeHash: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      ownerSignedName: "Brenden",
      ownerSignedAt: "2026-12-25T19:00:00.000Z",
      contractorSignedName: "Apex Auto",
      contractorSignedAt: "2026-12-25T19:05:00.000Z",
      shieldUnlocked: true,
      createdAt: "2026-12-25T18:00:00.000Z",
      updatedAt: "2026-12-25T19:05:00.000Z",
    };

    const quote: Quote = {
      id: "qt_1",
      jobId: job.id,
      contractorName: "Apex Independent Auto",
      contractorPhone: "(555) 612-9033",
      contractorPiUsername: "apex_auto_pro",
      rawText: "OEM pads: $440\nLabor: $360\nTotal: $800",
      partsTotal: 440,
      laborTotal: 360,
      otherTotal: 0,
      totalAmount: 800,
      warrantyText: "24mo / 24k miles",
      timelineText: "3 hours",
      lineItems: [{ description: "OEM pads", category: "parts", amount: 440 }],
      flags: [],
      licenseNumber: "AUTO-5512",
      insuranceExpiry: "2027-06-01",
      verifiedPro: true,
      createdAt: "2026-12-25T18:05:00.000Z",
    };

    const scopePdf = await generateScopeOfWorkPdf(job, quote);
    expect(scopePdf.byteLength).toBeGreaterThan(1000);
    expect(new TextDecoder().decode(scopePdf.slice(0, 5))).toBe("%PDF-");

    const bundle: JobBundle = {
      job,
      quotes: [quote],
      scopeVersions: [
        {
          id: "sv1",
          jobId: job.id,
          version: 2,
          scope,
          scopeHash: job.scopeHash,
          ownerSignedName: job.ownerSignedName,
          ownerSignedAt: job.ownerSignedAt,
          contractorSignedName: job.contractorSignedName,
          contractorSignedAt: job.contractorSignedAt,
          createdAt: job.createdAt,
        },
      ],
      contractorLinks: [],
      changeOrders: [
        {
          id: "co1",
          jobId: job.id,
          coNumber: "CO-01",
          proposedBy: "contractor",
          proposerName: "Apex Auto",
          description: "Replace seized rear caliper",
          reason: "Piston seized on inspection",
          priceDelta: 195,
          timelineDelta: "+1 hr",
          photoHash: "deadbeef1234",
          scopeHashRef: job.scopeHash,
          status: "approved",
          decisionNote: "Approved",
          decidedAt: "2026-12-25T19:10:00.000Z",
          createdAt: "2026-12-25T19:08:00.000Z",
        },
      ],
      photos: [
        {
          id: "ph1",
          jobId: job.id,
          stage: "before",
          caption: "Worn front rotor",
          photoDataUrl: "data:image/png;base64,iVBORw0KGgo=",
          sha256Hash: "abcdef0123456789",
          takenAt: "2026-12-25T18:30:00.000Z",
          createdAt: "2026-12-25T18:30:00.000Z",
        },
      ],
      punchItems: [
        {
          id: "pn1",
          jobId: job.id,
          title: "Road test zero squeal",
          notes: "Passed",
          status: "signed_off",
          signoffPhotoHash: "1234567890abcdef",
          signedOffAt: "2026-12-25T19:30:00.000Z",
          createdAt: "2026-12-25T18:00:00.000Z",
        },
      ],
      milestones: [
        {
          id: "ms1",
          jobId: job.id,
          title: "Final payment",
          amountUsd: 995,
          contractorPiUsername: "apex_auto_pro",
          status: "confirmed_paid",
          receiptTxid: "pi_tx_999",
          confirmedAt: "2026-12-25T19:35:00.000Z",
          createdAt: "2026-12-25T19:20:00.000Z",
        },
      ],
    };

    const evidencePdf = await generateEvidencePackPdf(bundle);
    expect(evidencePdf.byteLength).toBeGreaterThan(1500);
    expect(new TextDecoder().decode(evidencePdf.slice(0, 5))).toBe("%PDF-");
  });
});
