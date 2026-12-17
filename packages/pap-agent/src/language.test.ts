import { describe, expect, it } from "vitest";
import {
  HINT_LONGEST,
  hintFor,
  languageHint,
  languageNote,
  languageOf,
  localeOf,
  LANGUAGES,
  listIn,
  quoteIn,
  uiLanguageFor,
} from "./language";

describe("a conversation's language", () => {
  it("is the one kept with it, and English until there is one", () => {
    for (const language of LANGUAGES)
      expect(languageOf({ language })).toBe(language);
    expect(languageOf({})).toBe("en");
    expect(languageOf({ language: "xx" })).toBe("en");
    expect(languageOf(undefined)).toBe("en");
  });
});

describe("a request's language hint, read leniently", () => {
  it("takes the first part of any locale's spelling", () => {
    expect(languageHint("en_US")).toBe("en");
    expect(languageHint("en_US.UTF-8")).toBe("en");
    expect(languageHint("ca-ES-u-nu-latn")).toBe("ca");
    expect(languageHint(" ES ")).toBe("es");
    expect(languageHint("fr-CA-x-private")).toBe("fr");
  });

  it("ignores what it can't use, and never fails", () => {
    for (const value of [
      "de",
      "es_ES!",
      "x".repeat(HINT_LONGEST + 1),
      {},
      [],
      undefined,
      "",
    ])
      expect(() => languageHint(value)).not.toThrow();
    expect(languageHint("x".repeat(HINT_LONGEST + 1))).toBeUndefined();
  });

  it("is kept apart from the language of the User's words, as the lines' fallback", () => {
    type Kept = {
      language?: "en" | "es" | "ca" | "fr";
      hinted?: "en" | "es" | "ca" | "fr";
      locale?: string;
    };
    const run: Kept = {};
    hintFor(run, "FR_ca");
    expect(languageOf(run)).toBe("fr");
    expect(run).toEqual({ hinted: "fr", locale: "fr-CA" });
    // A request with no hint it can use keeps the one before.
    hintFor(run, undefined);
    expect(languageOf(run)).toBe("fr");
    // A language a reading found comes first.
    run.language = "ca";
    expect(languageOf(run)).toBe("ca");
    expect(localeOf(run)).toBe("fr-CA");
    hintFor(run, "ar-eg-u-nu-arab");
    expect(languageOf(run)).toBe("ca");
    expect(localeOf(run)).toBe("ar-EG-u-nu-arab");
    hintFor(run, "en_US.UTF-8");
    expect(run.hinted).toBe("en");
    expect(localeOf(run)).toBe("ar-EG-u-nu-arab");
    expect(languageOf({})).toBe("en");
  });
});

describe("a request's language hint", () => {
  it("is the first part of a language tag, for one of the four", () => {
    expect(languageHint("es")).toBe("es");
    expect(languageHint("ca-ES")).toBe("ca");
    expect(languageHint("FR-ca")).toBe("fr");
    expect(languageHint("en-GB-oxendict")).toBe("en");
  });

  it("is none for any other language, and for anything that isn't text", () => {
    for (const value of ["de", "pt-BR", "", "e", "español", 3, null])
      expect(languageHint(value), String(value)).toBeUndefined();
  });
});

describe("the language note the model reads", () => {
  it("tells the model to follow the User's latest message, in English, whatever the hint", () => {
    for (const hint of [undefined, null, "other", ...LANGUAGES] as const) {
      const note = languageNote(hint);
      expect(note).toMatch(
        /^Language note: answer in the language of the user's latest message,/,
      );
      expect(note).toContain(
        "whatever language earlier turns, Company content or tool results are in",
      );
      // A message with no words of a language goes on in the earlier one.
      expect(note).toContain("in the language of their earlier messages");
    }
  });

  it("gives the reading's language as a hint only, and no hint for another", () => {
    const NAMES = { en: "English", es: "Spanish", ca: "Catalan", fr: "French" };
    for (const language of LANGUAGES)
      expect(languageNote(language)).toMatch(
        new RegExp(` A first reading of it says ${NAMES[language]}\\.$`),
      );
    for (const hint of [undefined, null, "other"] as const)
      expect(languageNote(hint)).not.toContain("first reading");
  });
});

describe("lists and quotes in each language", () => {
  it("joins names as each language does", () => {
    const names = ["A", "B", "C"];
    expect(listIn("en", names, "or")).toBe("A, B or C");
    expect(listIn("es", names)).toBe("A, B y C");
    expect(listIn("ca", names)).toBe("A, B i C");
    expect(listIn("fr", names, "or")).toBe("A, B ou C");
    expect(listIn("es", ["A"])).toBe("A");
  });

  it("quotes the User's words as each language does, exactly", () => {
    expect(quoteIn("en", "my orders")).toBe("“my orders”");
    expect(quoteIn("es", "mis pedidos")).toBe("«mis pedidos»");
    expect(quoteIn("fr", "mes commandes")).toBe("« mes commandes »");
  });
});

describe("UI language selection", () => {
  it("selects the supported primary language or explicitly falls back to English", () => {
    expect(uiLanguageFor("es-MX")).toBe("es");
    expect(uiLanguageFor("fr-CA")).toBe("fr");
    for (const locale of ["ja-JP", "ar-EG", "zz-ZZ", "fr-!", undefined])
      expect(uiLanguageFor(locale)).toBe("en");
  });
});
