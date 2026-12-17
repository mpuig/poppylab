import { describe, expect, it } from "vitest";
import { numericClaims, supportedClaims } from "./native-numbers";

describe("numericClaims", () => {
  it("returns every decimal quantity in order, including repeated values and zero", () => {
    expect(numericClaims("12, 4 and .25; then 4 and 0.")).toEqual([
      12, 4, 0.25, 4, 0,
    ]);
    expect(numericClaims("Total:12. 13 is next.")).toEqual([12, 13]);
    expect(numericClaims("six and a half")).toEqual([]);
  });

  it("reads Unicode decimal digits without needing whitespace around CJK", () => {
    expect(numericClaims("残り１２件、差は−３．５件、次は＋４件。")).toEqual([
      12, -3.5, 4,
    ]);
    expect(numericClaims("共有١٢件，差−۳٫۱۲۵，另有𝟚𝟛件及२件。")).toEqual([
      12, -3.125, 23, 2,
    ]);
    expect(numericClaims("총12건, 다음은３건입니다.")).toEqual([12, 3]);
  });

  it("preserves signs and checks the displayed magnitude of a percent", () => {
    expect(numericClaims("-$12.50, €−5,25, +20% and ０％.")).toEqual([
      -12.5, -5.25, 20, 0,
    ]);
    expect(numericClaims("−0")).toEqual([-0]);
  });

  it.each([
    "12 and 2026-05-26",
    "12 and ２０２６－０５－２６T12:34:56",
    "2026/05/26",
    "12.05.2026",
    "12:30",
    "4 and ABC-123",
    "ref１２AB",
    "#123",
    "000123",
    "1.2.3",
    "1e+3",
    "3⁄4",
    "3 ** 4",
    "2²",
    "1\u200b2",
    "1,234",
    "1.234",
    "1,234.56",
    "1.234,56",
    "1 234",
    "1\u202f234,56",
    "١٬٢٣٤",
    "1’234",
    "1.2 then 3 - 4",
    "1%-3%",
    "±12",
    "- $12",
    "($12.50)",
    "12−",
  ])("refuses ambiguous or partial readings of %j", (text) => {
    expect(numericClaims(text)).toBeNull();
    expect(supportedClaims(text, [0, 1, 2, 3, 4, 12, 123, 1234])).toBe(false);
  });

  it("rejects a value that would collapse onto a different JavaScript number", () => {
    expect(numericClaims("0.10000000000000001")).toBeNull();
    expect(numericClaims("9007199254740993")).toBeNull();
    expect(numericClaims("9007199254740991 and 0.0000001")).toEqual([
      9007199254740991, 0.0000001,
    ]);
    expect(numericClaims("12161.2200")).toEqual([12161.22]);
  });

  it("returns null rather than truncating when a text, token or claim limit is exceeded", () => {
    expect(numericClaims(`${"x".repeat(16_000)} 1`)).toBeNull();
    expect(numericClaims(`0.${"0".repeat(64)}1`)).toBeNull();
    expect(numericClaims("1; ".repeat(257))).toBeNull();
  });
});

describe("supportedClaims", () => {
  it("requires every whole value to have an exact finite match", () => {
    expect(supportedClaims("7 units and 12161.22 left.", [7, 12161.22])).toBe(
      true,
    );
    expect(supportedClaims("7 units and 12161.22 left.", [7, 12161.2])).toBe(
      false,
    );
    expect(supportedClaims("There are 112.", [12])).toBe(false);
    expect(supportedClaims("There are 12.", [112])).toBe(false);
    expect(supportedClaims("−12", [12])).toBe(false);
    expect(supportedClaims("−0", [0])).toBe(false);
    expect(supportedClaims("0", [Infinity, -Infinity, NaN])).toBe(false);
    expect(supportedClaims("20%", [0.2])).toBe(false);
    expect(supportedClaims("Nothing written in digits.", [])).toBe(true);
  });
});
