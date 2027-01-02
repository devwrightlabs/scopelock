import { describe, expect, it } from "vitest";
import {
  piInputToUsdRef,
  preserveUnchangedPiInput,
  usdRefToPiEstimate,
  usdRefToPiInput,
} from "../shared/currencyDisplay.ts";
import { parseQuoteText } from "../shared/quoteParser.ts";

const RATE = 0.05698;

describe("Pi inputs over stored USD-reference amounts", () => {
  it("shows a stored USD-reference amount as Pi in the input", () => {
    expect(usdRefToPiInput(2500, RATE)).toBe(String(usdRefToPiEstimate(2500, RATE)));
    expect(usdRefToPiInput(2500, RATE)).toBe("43875.04");
    expect(usdRefToPiInput(2500, null)).toBe("");
  });

  it("converts a Pi input back to the stored USD-reference value", () => {
    expect(piInputToUsdRef("43875.04", RATE)).toBeCloseTo(2500, 1);
    expect(piInputToUsdRef("1000", 0.05)).toBe(50);
    expect(piInputToUsdRef("abc", RATE)).toBeNull();
    expect(piInputToUsdRef("1000", null)).toBeNull();
    expect(piInputToUsdRef("-5", RATE, { min: 0 })).toBe(0);
  });

  it("keeps the exact stored value when the Pi input was not edited", () => {
    const stored = 1234.567;
    const shown = usdRefToPiInput(stored, RATE);
    expect(preserveUnchangedPiInput(shown, shown, stored, RATE)).toBe(stored);
    expect(preserveUnchangedPiInput("2000", shown, stored, RATE)).toBeCloseTo(2000 * RATE, 2);
  });
});

describe("quote parser reads Pi amounts", () => {
  it("converts amounts written in Pi to stored USD-reference values", () => {
    const pi = parseQuoteText("Water heater parts: 19260.02 Pi\nInstallation labor: 11381.19 Pi\nTotal: 33092.63 Pi", "plumbing", RATE);
    
    expect(pi.totalAmount).toBeCloseTo(1885.62, 0);
    expect(pi.totalAmount).toBeGreaterThan(0);
  });

  it("still reads dollar amounts as USD-reference values", () => {
    const parsed = parseQuoteText("Parts: $1,420\nLabor: $620\nTotal: $2,500", "plumbing", RATE);
    expect(parsed.totalAmount).toBe(2500);
  });
});
