import { describe, expect, it } from "vitest";
import {
  clearLanguage,
  followLanguage,
  languageScores,
  LANGUAGES,
  languageFrom,
  languageNote,
  languageOf,
  listIn,
  noteLanguage,
  quoteIn,
  writtenIn,
  type Language,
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

  it("says nothing until the User writes words of a language", () => {
    // The model then reads the language itself: it may be none of the four.
    for (const words of [...NO_LANGUAGE, "Wie viel muss ich zahlen?"]) {
      const run: { language?: "en" | "es" | "ca" | "fr" } = {};
      expect(languageNote(run, noteLanguage(run, words))).toBeUndefined();
    }
    expect(languageNote({ language: "xx" })).toBeUndefined();
  });

  it("follows the User's latest message whenever it can be told, English included", () => {
    // French, then Catalan, then English: each turn's note names the
    // latest message's language, not the one before it.
    const run: { language?: "en" | "es" | "ca" | "fr" } = {};
    for (const [words, name] of [
      ["Combien j'ai sur mon compte et mon épargne ?", "French"],
      ["I quins moviments hi ha aquesta setmana?", "Catalan"],
      ["And how much is that across both of them?", "English"],
      ["¿Y cuánto me queda después de pagar la luz?", "Spanish"],
      ["what about tomorrow?", "English"],
    ] as const) {
      const note = languageNote(run, noteLanguage(run, words))!;
      expect(note).toBe(
        `Language note: the user's latest message reads as ${name}: answer in ${name}, whatever language the earlier turns, Company content or tool results are in.`,
      );
    }
    // A message with no words of a language: the conversation's, as the
    // fallback only.
    expect(languageNote(run, noteLanguage(run, "$88"))).toMatch(
      /no words of a language.*answer in English\.$/,
    );
  });

  it("is English, whatever the conversation's language", () => {
    for (const language of ["es", "ca", "fr"] as const) {
      expect(languageNote({ language })).toMatch(/^Language note: the user's/);
      expect(languageNote({}, language)).toMatch(/^Language note: the user's/);
    }
  });
});

describe("misspelt words", () => {
  /** A conversation in `from`, then a message with typos. */
  const after = (from: Language, words: string) => {
    const run: { language?: Language } = { language: from };
    noteLanguage(run, words);
    return run.language;
  };
  // Typo-heavy messages in each language, each read as it is written
  // from a conversation in every other.
  it.each([
    ["es", "ola, kiero ver mis pedidso de ayer porfabor"],
    ["es", "nesesito saver cuanto devo de la factura"],
    ["ca", "vui veure les meves comandas d'aquesta setmana"],
    ["ca", "quant tinc al conte, sisplau"],
    ["fr", "je voudrai voir mes comandes de cette semène"],
    ["fr", "combein je doit paier pour ma factur"],
    ["en", "plese shwo me my balanse"],
    ["en", "waht do I ow this mounth?"],
  ] as const)("reads %s in %j", (language, words) => {
    for (const from of LANGUAGES)
      expect(after(from, words), `from ${from}`).toBe(language);
  });

  it("keeps the conversation's language when the evidence is weak or split", () => {
    // Words two languages share, and slips: no clear lead for either.
    for (const words of [
      "la factura del mes",
      "el saldo de la factura",
      "a la reserba",
    ]) {
      expect(after("es", words)).toBe("es");
      expect(after("ca", words)).toBe("ca");
    }
    // Spanish with typos, after Spanish: never Catalan.
    expect(after("es", "kanbia el bilete a primera")).toBe("es");
  });

  it("reads a first message with weak evidence as its most likely language", () => {
    const run: { language?: Language } = {};
    noteLanguage(run, "hola");
    expect(run.language).toBe("es");
    const french: { language?: Language } = {};
    noteLanguage(french, "bonjour, la factur svp");
    expect(french.language).toBe("fr");
    // Words Spanish and Catalan share lean neither way: Spanish, first.
    const shared: { language?: Language } = {};
    noteLanguage(shared, "son 30 al mes");
    expect(shared.language).toBe("es");
  });
});

describe("words with and without their accents", () => {
  /** A conversation in `from`, then a reply. */
  const after = (from: Language, words: string) => {
    const run: { language?: Language } = { language: from };
    noteLanguage(run, words);
    return run.language;
  };

  it("counts a word for every list that holds it, accents or not", () => {
    // Catalan "sí" typed without its accent, and "més" as "mes": never
    // Spanish or French alone.
    expect(languageScores("si").ca).toBeGreaterThan(0);
    expect(languageScores("si").es).toBe(languageScores("si").ca);
    expect(languageScores("mes").ca).toBe(languageScores("mes").fr);
    for (const word of ["si", "sí", "mes", "al", "son", "te", "té"])
      expect(clearLanguage(word), word).toBeUndefined();
  });

  it("never moves a conversation on a short reply of Catalan or Spanish", () => {
    for (const words of [
      "sí",
      "si",
      "d'acord",
      "són dos",
      "al final no",
      "et vaig dir que no",
      "el mes vinent",
      "sí, aquesta",
      "si, mes tard",
    ])
      expect(after("ca", words), words).toBe("ca");
    for (const words of [
      "sí",
      "si",
      "vale",
      "son dos",
      "al final no",
      "te lo dije",
      "el mes que viene",
      "sí, esa",
      "son 30 al mes",
    ])
      expect(after("es", words), words).toBe("es");
  });
});

describe("the language an answer is written in", () => {
  it("is its own when it reads clearly as one, and the conversation's otherwise", () => {
    expect(
      writtenIn("En total, tens 55.345,00 $ entre tots dos comptes.", "en"),
    ).toBe("ca");
    expect(
      writtenIn("In total you have $55,345.00 across both accounts.", "ca"),
    ).toBe("en");
    expect(writtenIn("$55,345.00", "ca")).toBe("ca");
    expect(writtenIn("Lantern Noodle Bar: 12:30", "fr")).toBe("fr");
    // A short answer is its own only on a clear lead of two such words.
    expect(writtenIn("Son 12,50 € al mes.", "es")).toBe("es");
    expect(writtenIn("Són dos, al mes.", "es")).toBe("es");
    expect(writtenIn("Són 12,50 € al mes.", "ca")).toBe("ca");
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
