import { describe, expect, it } from "vitest";
import { parseFirstColumnCsv, parseManualPhoneNumbers } from "./broadcast-import";

describe("broadcast phone number import", () => {
  it("reads a BOM-prefixed CSV with headers, quoted numbers, and other columns", () => {
    expect(
      parseFirstColumnCsv('\uFEFFPhone Number,Name\r\n"+91 98765 43210","Asha, Rao"\r\n+14155550123,Ravi'),
    ).toEqual(["+91 98765 43210", "+14155550123"]);
  });

  it("rejects malformed quoted CSV values", () => {
    expect(() => parseFirstColumnCsv('"Phone\n+14155550123')).toThrow("unclosed quoted value");
  });

  it("accepts manual numbers on separate lines or comma-separated", () => {
    expect(parseManualPhoneNumbers("+91 98765 43210, +14155550123\n\n+442071838750"))
      .toEqual(["+91 98765 43210", "+14155550123", "+442071838750"]);
  });
});
