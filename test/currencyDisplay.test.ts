import { describe, expect, it } from "vitest";
import {
  PI_ESTIMATE_UNAVAILABLE,
  formatPiEstimate,
  isValidPiUsdRate,
  piEstimateRateNotice,
  preserveUnchangedAmount,
  usdRefToPiEstimate,
} from "../shared/currencyDisplay.ts";
import { detectScopeDrift } from "../shared/driftDetector.ts";
import { generateEvidencePackPdf, generateScopeOfWorkPdf } from "../shared/pdfGenerator.ts";
import { buildNegotiationScript, createDefaultScope } from "../shared/quoteParser.ts";
import type { ChangeOrder, Job, JobBundle, Quote } from "../shared/types.ts";

describe("shared currency display formatter", () => {
  it("converts USD-reference amounts to Pi estimates at the given PegPay rate", () => {
    expect(isValidPiUsdRate(0.05698)).toBe(true);
    expect(usdRefToPiEstimate(2500, 0.05698)).toBe(43875.04);
    expect(formatPiEstimate(2500, 0.05698)).toBe("43875.04 Pi");
    expect(formatPiEstimate(2500, 0.05698, { withEstimateTag: true })).toBe(
      "43875.04 Pi (est. at current rate)"
    );
    expect(formatPiEstimate(200, 0.05, { signed: true })).toBe("+4000.00 Pi");
    expect(formatPiEstimate(-50, 0.05, { signed: true })).toBe("-1000.00 Pi");
    expect(piEstimateRateNotice(0.05698)).toBe("Pi amounts are estimates at the current PegPay rate");
    expect(piEstimateRateNotice(0.05698)).not.toContain("$");
    expect(piEstimateRateNotice(0.05698)).not.toContain("USD");
  });

  it("returns Pi estimate unavailable when rate is missing, zero, negative, or non-finite", () => {
    for (const bad of [null, undefined, 0, -0.05, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(isValidPiUsdRate(bad)).toBe(false);
      expect(formatPiEstimate(100, bad)).toBe(PI_ESTIMATE_UNAVAILABLE);
      expect(formatPiEstimate(100, bad, { signed: true, withEstimateTag: true })).toBe(
        PI_ESTIMATE_UNAVAILABLE
      );
      expect(piEstimateRateNotice(bad)).toContain("Pi estimate unavailable");
      expect(piEstimateRateNotice(bad)).toBe("Pi estimate unavailable (current PegPay rate is unavailable)");
      expect(piEstimateRateNotice(bad)).not.toContain("USD");
      expect(piEstimateRateNotice(bad)).not.toContain("$");
    }
  });

  it("preserves original stored numeric value when user does not edit the input", () => {
    expect(preserveUnchangedAmount("250.555", "250.555", 250.555, { min: 0 })).toBe(250.555);
    expect(preserveUnchangedAmount(" 250.555 ", "250.555", 250.555, { min: 0 })).toBe(250.555);
    expect(preserveUnchangedAmount("300", "250.555", 250.555, { min: 0 })).toBe(300);
    expect(preserveUnchangedAmount("-10", "250", 250, { min: 0 })).toBe(0);
    expect(preserveUnchangedAmount("not-a-number", "250", 250, { min: 0 })).toBe(250);
  });

  it("formats drift alerts and negotiation scripts in Pi estimates without $ or pi glyph", () => {
    const scope = createDefaultScope("plumbing", "Water Heater");
    scope.allowanceCapUsd = 200;
    scope.allowanceUsedUsd = 200;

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
        description: "Extra valve",
        reason: "Corroded",
        priceDelta: 200,
        timelineDelta: "+1 day",
        photoHash: "",
        scopeHashRef: "abc123",
        status: "approved",
        decisionNote: "",
        createdAt: new Date().toISOString(),
      },
      {
        id: "co2",
        jobId: "j1",
        coNumber: "CO-02",
        proposedBy: "contractor",
        proposerName: "Bob",
        description: "Extra pipe",
        reason: "Leak",
        priceDelta: 100,
        timelineDelta: "+1 day",
        photoHash: "",
        scopeHashRef: "abc123",
        status: "pending",
        decisionNote: "",
        createdAt: new Date().toISOString(),
      },
    ];

    const alertsWithRate = detectScopeDrift(job, quote, cos, [], 0.05);
    for (const a of alertsWithRate) {
      expect(a.title).not.toContain("$");
      expect(a.message).not.toContain("$");
      expect(a.title).not.toContain("π");
      expect(a.message).not.toContain("π");
    }
    expect(alertsWithRate.find((a) => a.id === "pending_co")?.message).toContain("+2000.00 Pi");
    expect(alertsWithRate.find((a) => a.id === "allowance_cap_hit")?.title).toContain("4000.00 Pi");
    expect(alertsWithRate.find((a) => a.id === "total_growth")?.message).toContain("24000.00 Pi");

    const alertsNoRate = detectScopeDrift(job, quote, cos, [], null);
    expect(alertsNoRate.find((a) => a.id === "pending_co")?.message).toContain(PI_ESTIMATE_UNAVAILABLE);
    expect(alertsNoRate.find((a) => a.id === "allowance_cap_hit")?.title).toContain(PI_ESTIMATE_UNAVAILABLE);
    expect(alertsNoRate.find((a) => a.id === "total_growth")?.message).toContain(PI_ESTIMATE_UNAVAILABLE);

    const script = buildNegotiationScript(
      "RapidFlow",
      "Water Heater",
      [],
      {
        quoteId: "q1",
        contractorName: "RapidFlow",
        partsTotal: 1000,
        benchmarkParts: 600,
        markupPercent: 67,
        dollarDiff: 400,
      },
      0.05
    );
    expect(script).toContain("20000.00 Pi (est. at current rate)");
    expect(script).not.toContain("$");
  });

  it("generates Scope and Evidence PDFs with Pi estimates and handles unavailable rates", async () => {
    const scope = createDefaultScope("plumbing", "Water Heater");
    const job: Job = {
      id: "job_pdf_curr",
      ownerId: "u1",
      title: "Water Heater",
      domain: "home",
      category: "plumbing",
      propertyOrVehicle: "Garage",
      status: "locked",
      winningQuoteId: "qt_1",
      scope,
      scopeVersion: 1,
      scopeHash: "hash123",
      shieldUnlocked: true,
      createdAt: "2026-12-27T00:00:00.000Z",
      updatedAt: "2026-12-27T00:00:00.000Z",
    };
    const quote: Quote = {
      id: "qt_1",
      jobId: job.id,
      contractorName: "Harborline",
      contractorPhone: "",
      contractorPiUsername: "harborline",
      rawText: "Total: $1000",
      partsTotal: 600,
      laborTotal: 400,
      otherTotal: 0,
      totalAmount: 1000,
      warrantyText: "1 year",
      timelineText: "1 day",
      lineItems: [{ description: "Heater", category: "parts", amount: 600 }],
      flags: [],
      licenseNumber: "LIC-1",
      insuranceExpiry: "2027-01-01",
      verifiedPro: true,
      createdAt: "2026-12-27T00:00:00.000Z",
    };
    const bundle: JobBundle = {
      job,
      quotes: [quote],
      scopeVersions: [],
      contractorLinks: [],
      changeOrders: [],
      photos: [],
      punchItems: [],
      milestones: [
        {
          id: "m1",
          jobId: job.id,
          title: "Final",
          amountUsd: 1000,
          contractorPiUsername: "harborline",
          status: "pending",
          receiptTxid: "",
          createdAt: "2026-12-27T00:00:00.000Z",
        },
      ],
    };

    const scopePdfWithRate = await generateScopeOfWorkPdf(job, quote, 0.05);
    expect(scopePdfWithRate.byteLength).toBeGreaterThan(1000);
    const scopePdfNoRate = await generateScopeOfWorkPdf(job, quote, null);
    expect(scopePdfNoRate.byteLength).toBeGreaterThan(1000);
    const evidencePdfWithRate = await generateEvidencePackPdf(bundle, 0.05);
    expect(evidencePdfWithRate.byteLength).toBeGreaterThan(1000);
    const evidencePdfNoRate = await generateEvidencePackPdf(bundle, null);
    expect(evidencePdfNoRate.byteLength).toBeGreaterThan(1000);
  });
});
