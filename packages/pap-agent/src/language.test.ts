import { describe, expect, it } from "vitest";
import {
  followLanguage,
  languageFrom,
  languageNote,
  languageOf,
  listIn,
  noteLanguage,
  quoteIn,
} from "./language";

describe("the language the User writes in", () => {
  it.each([
    ["Show me my balance", "en"],
    ["What did I order from Lantern?", "en"],
    ["Muéstrame el saldo de mi cuenta", "es"],
    ["¿Cuándo llega mi pedido?", "es"],
    ["mueve mi pedido al domingo", "es"],
    ["Mostra'm el saldo del meu compte", "ca"],
    ["Vull moure la comanda a diumenge", "ca"],
    ["Quant he de pagar aquest mes?", "ca"],
    ["Montre-moi le solde de mon compte", "fr"],
    ["Quand arrive ma commande ?", "fr"],
    ["connecte-toi à Lantern Noodle Bar", "fr"],
  ] as const)("reads %j as %s", (text, language) => {
    expect(followLanguage(undefined, text)).toBe(language);
  });

  it("stays as it is on words that say no language", () => {
    for (const text of [
      "ok",
      "Lantern",
      "$88",
      "Harborline Bank",
      "no",
      "👍",
    ]) {
      expect(followLanguage("es", text)).toBe("es");
      expect(followLanguage("ca", text)).toBe("ca");
      expect(followLanguage(undefined, text)).toBe("en");
    }
  });

  it("reads a short answer in the language it is in, and keeps a shared word", () => {
    expect(followLanguage(undefined, "sí")).toBe("es");
    expect(followLanguage("en", "vale")).toBe("es");
    expect(followLanguage("en", "d'acord")).toBe("ca");
    expect(followLanguage("en", "oui")).toBe("fr");
    expect(followLanguage("en", "d'accord")).toBe("fr");
    // "sí" is Catalan too: a Catalan conversation stays Catalan.
    expect(followLanguage("ca", "sí")).toBe("ca");
    expect(followLanguage("es", "hola")).toBe("es");
    expect(followLanguage("ca", "hola")).toBe("ca");
  });

  it("is stable through a conversation, and changes when the User switches", () => {
    expect(
      languageFrom(["Hola, muéstrame mis pedidos", "sí", "ok", "Lantern"]),
    ).toBe("es");
    expect(
      languageFrom([
        "Hola, muéstrame mis pedidos",
        "Show me my balance please",
      ]),
    ).toBe("en");
    expect(languageFrom([])).toBe("en");
  });

  it("is kept with the conversation, and English until another", () => {
    const run: { language?: "en" | "es" | "ca" | "fr" } = {};
    noteLanguage(run, "ok");
    expect(run.language).toBeUndefined();
    expect(languageOf(run)).toBe("en");
    noteLanguage(run, "¿Qué tengo en la cesta?");
    expect(run.language).toBe("es");
    noteLanguage(run, "vale");
    expect(run.language).toBe("es");
    expect(languageOf({ language: "xx" })).toBe("en");
    expect(languageOf(undefined)).toBe("en");
  });
});

/** A few ways to say something in each language, and words of none. */
const SAID: Record<"en" | "es" | "ca" | "fr", string[]> = {
  en: ["Show me my balance", "what do I owe this month?", "thanks, that's all"],
  es: ["¿Qué hay en mi cesta?", "muéstrame el saldo", "gracias, nada más"],
  ca: ["Quant he de pagar?", "mostra'm el saldo", "gràcies, això és tot"],
  fr: ["Montre-moi mon solde", "combien je dois ?", "merci, c'est tout"],
};
const NO_LANGUAGE = ["ok", "$88", "12:30", "Lantern", "NW 214", "👍"];

describe("the User's latest own words win", () => {
  const languages = Object.keys(SAID) as Array<keyof typeof SAID>;

  it("for every language, after any other, and hold through words of none", () => {
    for (const from of languages)
      for (const to of languages)
        SAID[to].forEach((words, i) => {
          const run: { language?: "en" | "es" | "ca" | "fr" } = {};
          noteLanguage(run, SAID[from][i]!);
          noteLanguage(run, words);
          expect(languageOf(run)).toBe(to);
          for (const none of NO_LANGUAGE) {
            noteLanguage(run, none);
            expect(languageOf(run)).toBe(to);
          }
        });
  });
});

describe("the language note the model reads", () => {
  const NAMES = { en: "English", es: "Spanish", ca: "Catalan", fr: "French" };

  it("names the language of the User's own words, as the fallback only", () => {
    for (const [language, said] of Object.entries(SAID) as Array<
      [keyof typeof SAID, string[]]
    >)
      for (const words of said) {
        // English after another, so English is a language the User chose.
        const run: { language?: "en" | "es" | "ca" | "fr" } =
          language === "en" ? { language: "es" } : {};
        noteLanguage(run, words);
        const note = languageNote(run)!;
        expect(note).toContain(`read as ${NAMES[language]}`);
        expect(note).toContain(
          "Answer in the language of the user's latest message",
        );
        expect(note).toMatch(
          new RegExp(
            `no words of a language.*answer in ${NAMES[language]}\\.$`,
          ),
        );
      }
  });

  it("says nothing until the User writes in a language other than English", () => {
    // The model then reads the language itself: it may be none of the four.
    for (const words of [
      ...SAID.en,
      ...NO_LANGUAGE,
      "Wie viel muss ich zahlen?",
    ]) {
      const run: { language?: "en" | "es" | "ca" | "fr" } = {};
      noteLanguage(run, words);
      expect(languageNote(run)).toBeUndefined();
    }
    expect(languageNote({ language: "xx" })).toBeUndefined();
  });

  it("is English, whatever the conversation's language", () => {
    for (const language of ["es", "ca", "fr"] as const)
      expect(languageNote({ language })).toMatch(/^Language note: the user's/);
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
