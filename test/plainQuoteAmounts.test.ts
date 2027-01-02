import { describe, expect, it } from "vitest";
import { parseQuoteText } from "../shared/quoteParser.ts";

describe("quote amounts without a currency symbol", () => {
  it("reads plain colon-separated amounts as the same reference values", () => {
    const plain = parseQuoteText("Water heater parts: 1,100\nInstallation labor: 650\nPermit: 140\nWarranty: 2-year labor\nTimeline: 1 day\nTotal: 1,890", "plumbing");
    const prefixed = parseQuoteText("Water heater parts: $1,100\nInstallation labor: $650\nPermit: $140\nWarranty: 2-year labor\nTimeline: 1 day\nTotal: $1,890", "plumbing");
    expect(plain.totalAmount).toBe(1890);
    expect(plain).toEqual(prefixed);
    expect(plain.lineItems.map((item) => item.description)).toEqual(["Water heater parts", "Installation labor", "Permit"]);
  });

  it("does not read warranty or timeline text as amounts", () => {
    const parsed = parseQuoteText("Warranty: 2-year labor\nTimeline: 1 day", "plumbing");
    expect(parsed.lineItems).toEqual([]);
    expect(parsed.totalAmount).toBe(0);
  });
});
