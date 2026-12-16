import { describe, expect, it } from "vitest";
import { dateIn, monthIn, valueIn } from "./words";

const now = Date.UTC(2026, 2, 4);

describe("date and delivery slot presentation", () => {
  it("keeps deterministic dates and phrasing for the four UI languages", () => {
    expect(dateIn("en", "2026-12-01", now)).toBe("1 December");
    expect(dateIn("es", "2025-12-01", now)).toBe("1 de diciembre de 2025");
    expect(dateIn("ca", "2025-04-01", now)).toBe("1 d'abril de 2025");
    expect(dateIn("fr", "2026-12-01", now)).toBe("1er décembre");
    expect(valueIn("fr", "sat-0030")).toBe("le samedi à 00h30");
  });

  it("formats known Gregorian dates and wall-clock slots in the requested locale", () => {
    expect(monthIn("ja-JP", 12)).toBe("12月");
    expect(dateIn("ja-JP-u-ca-japanese", "2025-12-01", now)).toBe(
      "2025年12月1日",
    );
    expect(dateIn("ja-JP", "2026-12-01", now)).toBe("12月1日");
    expect(valueIn("ja-JP", "saturday")).toBe("土曜日");
    const slot = valueIn("ja-JP", "sat-0030");
    expect(slot).toContain("土曜日");
    expect(slot).toContain("00:30");
    expect(valueIn("ar-EG-u-nu-arab", "sat-0030")).toContain("٠٠:٣٠");
  });

  it("does not localize unknown codes, invalid Gregorian dates or unsupported locales", () => {
    for (const locale of ["ja-JP", "zz-ZZ", "en-!"]) {
      expect(valueIn(locale, "sat-2460")).toBe("sat-2460");
      expect(valueIn(locale, "unknown")).toBe("unknown");
      expect(monthIn(locale, 13)).toBeUndefined();
      expect(dateIn(locale, "2026-02-31", now)).toBeUndefined();
    }
    expect(valueIn("zz-ZZ", "sat-0030")).toBe("sat-0030");
    expect(monthIn("zz-ZZ", 12)).toBeUndefined();
    expect(dateIn("zz-ZZ", "2026-12-01", now)).toBeUndefined();
  });
});
