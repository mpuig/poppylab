import { describe, expect, it, vi } from "vitest";
import { HINT_LONGEST, localeHint, localeOf, supportsLocale } from "./locale";

describe("localeHint", () => {
  it("canonicalizes dialects, scripts and Intl extensions without checking for a UI translation", () => {
    expect(localeHint(" ES_mx ")).toBe("es-MX");
    expect(localeHint("zh-hant-tw")).toBe("zh-Hant-TW");
    expect(localeHint("ar-eg-u-nu-arab")).toBe("ar-EG-u-nu-arab");
    expect(localeHint("zz-ZZ")).toBe("zz-ZZ");
  });

  it("ignores malformed, non-string and oversized hints", () => {
    for (const input of [
      "",
      "fr--CA",
      "en_US.UTF-8",
      "ar-EG!",
      [],
      1,
      "x".repeat(HINT_LONGEST + 1),
    ])
      expect(localeHint(input)).toBeUndefined();
  });

  it("keeps the conversation locale ahead of a device hint", () => {
    expect(localeOf({ language: "ko-KR", hinted: "fr-CA" })).toBe("ko-KR");
    expect(localeOf({ language: "!", hinted: "fr-CA" })).toBe("fr-CA");
    expect(localeOf()).toBeUndefined();
  });
});

describe("supportsLocale", () => {
  it("does not treat a formatter's ability to use the host default as locale support", () => {
    const supportedLocalesOf = vi.fn(() => []);
    expect(supportsLocale({ supportedLocalesOf }, "zz-ZZ")).toBe(false);
    expect(supportedLocalesOf).toHaveBeenCalledWith("zz-ZZ");
    expect(supportsLocale(undefined, "en")).toBe(false);
  });
});
