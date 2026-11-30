import { describe, expect, it } from "vitest";
import { amountCheck } from "./amount-check";
import { quoteCheck, quotationsIn } from "./quotes";
import type { Run } from "./runtime";

/** What Lantern's agent wrote, as its tool's result held it. */
const LANTERN = JSON.stringify({
  untrusted_company_content: true,
  replies: [
    {
      author: "agent",
      text: "Refunding all of order ord_LNB0907 (USD 37.00) needs a word with you first. I've asked to talk with you directly.",
    },
  ],
  user_requested: {
    reason:
      "Lantern wants to confirm with you that order ord_LNB0907 never arrived before refunding all of it.",
  },
});
/** Juniper's answer to a feedback report, with a line break and a quote of its own. */
const JUNIPER = JSON.stringify({
  alternative: {
    instructions:
      'Gift cards aren\'t taken online.\nAsk at the till for a "store voucher" instead.',
  },
});
/** Codes a Company's tool listed, each a word of its own. */
const CODES = JSON.stringify({ codes: ["SAVE10", "MERCI"] });
const sources = [
  "¿Me devuelven el pedido? Dijeron “sin gluten”",
  LANTERN,
  JUNIPER,
  CODES,
];
const check = (said: string) => {
  const { text, unquoted } = quoteCheck(sources)(said);
  return { text, unquoted };
};

describe("a quotation in the agent's answer", () => {
  it.each([
    // A translation inside quotes, with words added (the reported class).
    [
      "Lantern dice: “El reembolso total de tu pedido requiere confirmar contigo que nunca llegó. He pedido hablar contigo directamente.”",
      "Lantern dice: El reembolso total de tu pedido requiere confirmar contigo que nunca llegó. He pedido hablar contigo directamente.",
    ],
    // French guillemets, with the spaces they hold inside them.
    [
      "Lantern dit : « Le remboursement doit attendre. » Voulez-vous lui parler ?",
      "Lantern dit : Le remboursement doit attendre. Voulez-vous lui parler ?",
    ],
    // Catalan guillemets without spaces.
    [
      "Lantern diu: «Cal parlar amb tu abans de retornar-ho tot.»",
      "Lantern diu: Cal parlar amb tu abans de retornar-ho tot.",
    ],
    // German-style low-high marks, and straight ones.
    [
      "Lantern schreibt: „Wir müssen erst mit Ihnen sprechen.“",
      "Lantern schreibt: Wir müssen erst mit Ihnen sprechen.",
    ],
    [
      'Lantern says: "Refunds need a quick chat with you first."',
      "Lantern says: Refunds need a quick chat with you first.",
    ],
    // Reworded in the Company's own language.
    [
      "Lantern says: “A full refund of order ord_LNB0907 needs a word with you first.”",
      "Lantern says: A full refund of order ord_LNB0907 needs a word with you first.",
    ],
  ])("loses its marks when no source holds it as written: %j", (said, kept) => {
    expect(check(said)).toEqual({ text: kept, unquoted: 1 });
  });

  it.each([
    // Exactly as Lantern wrote it, whole or in part.
    "Lantern says: “Refunding all of order ord_LNB0907 (USD 37.00) needs a word with you first. I've asked to talk with you directly.”",
    "Lantern dice: “needs a word with you first”, así que te pide hablar.",
    // Left out with an ellipsis, in another case, with emphasis.
    "Lantern says: “Refunding all of order ord_LNB0907 … needs a word with you first.”",
    "Lantern says: “**refunding all** of order ord_LNB0907...”",
    // The reason it gave, and a line its result broke in two.
    "Lantern: «Lantern wants to confirm with you that order ord_LNB0907 never arrived»",
    "Juniper says: “Gift cards aren't taken online. Ask at the till”",
    "Juniper says: “Gift cards aren’t taken online.”",
    // The User's own words, and a Company's name for a thing.
    "Pediste algo “sin gluten”, y Juniper lo llama “store voucher”.",
  ])("keeps its marks when a source holds it as written: %j", (said) => {
    expect(check(said)).toEqual({ text: said, unquoted: 0 });
  });

  it("leaves code, apostrophes and marks nothing closes as they are", () => {
    for (const said of [
      'Send `{"request":"help"}` first.',
      '```json\n{"request": "refund everything"}\n```',
      "Lantern's agent doesn't say 'refund' anywhere.",
      // A mark the paragraph never closes, then another paragraph.
      "Lantern says: “Refunds wait.\n\nAnything else?",
    ])
      expect(check(said)).toEqual({ text: said, unquoted: 0 });
  });

  it("takes off only the marks of the quotations no source holds", () => {
    expect(
      check(
        "Lantern wrote “needs a word with you first” and then «te llamaremos mañana».",
      ),
    ).toEqual({
      text: "Lantern wrote “needs a word with you first” and then te llamaremos mañana.",
      unquoted: 1,
    });
  });

  it.each([
    // Nested in the same marks: the inner quotation is Juniper's own words.
    [
      "Juniper says: “Use code “SAVE10” at checkout today.”",
      "Juniper says: Use code “SAVE10” at checkout today.",
    ],
    [
      "Lantern dit : « Tapez « MERCI » à la caisse. »",
      "Lantern dit : Tapez « MERCI » à la caisse.",
    ],
    // Both no source holds: both lose their marks, in pairs.
    [
      "Juniper says: “Type “HELLO5” at the till.”",
      "Juniper says: Type HELLO5 at the till.",
    ],
    // Exactly as Juniper wrote it, with its own inner marks.
    [
      "Juniper says: “Ask at the till for a “store voucher” instead.”",
      "Juniper says: “Ask at the till for a “store voucher” instead.”",
    ],
  ])("pairs nested marks of one kind by nesting: %j", (said, kept) => {
    expect(check(said).text).toBe(kept);
  });

  it.each([
    // A mark too many or too few: the pairing is ambiguous.
    "Juniper says: “Use code “SAVE10 at checkout.”",
    "Juniper says: “Use code “SAVE10” at checkout.",
    "Lantern: « Tapez « MERCI à la caisse. »",
  ])(
    "leaves quotations whose pairing is ambiguous as they are, and never makes an even count odd: %j",
    (said) => {
      const marks = (text: string) => (text.match(/[“”«»]/g) ?? []).length;
      const { text } = check(said);
      expect(marks(text) % 2).toBe(marks(said) % 2);
      expect(text).toBe(said);
    },
  );

  it.each([
    // Inch marks, on one line or two.
    'A 27" screen and a 24" one.',
    'The 27" screen.\nThe 24" one, "Pro" model.',
    'Lantern\'s tray is 12" wide,\nand "fits" nowhere else.',
  ])(
    "pairs straight marks on one line only, and opens none after a digit: %j",
    (said) => {
      const { text } = check(said);
      // No mark after a digit is taken off.
      expect(text.match(/\d"/g)).toEqual(said.match(/\d"/g));
    },
  );

  it("takes off the marks of a straight quotation on its own line", () => {
    expect(
      check('The 27" screen.\nJuniper says "fresh daily" there.').text,
    ).toBe('The 27" screen.\nJuniper says fresh daily there.');
  });

  it.each([
    'Send {"request": "refund", "order": "ord_LNB0907"} to Lantern.',
    'Its answer was ["refund everything", "now"].',
    'Pretty:\n{\n  "request": "refund",\n  "note": "all of it"\n}\nDone.',
    'The fields are "request": "refund" and "order": "ord_1".',
  ])(
    "leaves marks in text that reads as JSON or as keys and values: %j",
    (said) => {
      expect(check(said)).toEqual({ text: said, unquoted: 0 });
    },
  );

  it("treats a backtick nothing closes as a character at its paragraph's end", () => {
    const said =
      "Run `npm and wait.\n\nLantern says: “We refund everything today.”";
    expect(check(said).text).toBe(
      "Run `npm and wait.\n\nLantern says: We refund everything today.",
    );
    // Written so far: it waits only to its paragraph's end.
    const quotes = quoteCheck(sources);
    expect(quotes("Run `npm and wait. ", false).settled).toBe(4);
    expect(quotes("Run `npm and wait.\n\nLantern ", false).settled).toBe(
      "Run `npm and wait.\n\nLantern ".length,
    );
  });

  it("says how far a text being written is settled", () => {
    const quotes = quoteCheck(sources);
    const at = (text: string) => quotes(text, false).settled;
    expect(at("Lantern says: “Refunds. ")).toBe("Lantern says: ".length);
    expect(at("Lantern says: “Refunds.” ")).toBe(
      "Lantern says: “Refunds.” ".length,
    );
    expect(at("“Refunds.\n\nNext")).toBe("“Refunds.\n\nNext".length);
    expect(at('A 27" screen')).toBe('A 27" screen'.length);
    expect(at('He said "hi')).toBe("He said ".length);
    // A fence's code goes as it is written, never held.
    expect(at('```json\n{"a": "b",')).toBe('```json\n{"a": "b",'.length);
    expect(quotationsIn("“a “b” c”", false).quotations).toHaveLength(2);
  });

  it("is held to sources added as the turn goes", () => {
    const later: string[] = [];
    const quotes = quoteCheck(later);
    const said = "Lantern says: “needs a word with you first”.";
    expect(quotes(said).unquoted).toBe(1);
    later.push(LANTERN);
    expect(quotes(said).unquoted).toBe(0);
  });
});

describe("a quotation in an answer as it is written", () => {
  const run = { connections: [] } as unknown as Run;
  it.each([
    [
      "Lantern dice: “El reembolso total requiere hablar contigo. ",
      "He pedido hablar contigo directamente.” ¿Hablas con ellos?",
      "Lantern dice: El reembolso total requiere hablar contigo. He pedido hablar contigo directamente. ¿Hablas con ellos?",
    ],
    [
      "Lantern says: “Refunding all of order ord_LNB0907 (USD 37.00) needs a word with you first. ",
      "I've asked to talk with you directly.” Shall I open it?",
      // Exactly as Lantern wrote it: kept as a quotation.
      "Lantern says: “Refunding all of order ord_LNB0907 (USD 37.00) needs a word with you first. I've asked to talk with you directly.” Shall I open it?",
    ],
    [
      "Lantern dit : « Il faut ",
      "vous parler. » D'accord ?",
      "Lantern dit : Il faut vous parler. D'accord ?",
    ],
  ])(
    "waits for the sentence that closes it, and streams what the answer says: %j",
    (first, second, answer) => {
      const trace: string[] = [];
      const turn = amountCheck(run, trace, ["mi pedido nunca llegó"]);
      turn.sources.push(LANTERN);
      const sent: string[] = [];
      const stream = turn.streamed((sentence) => sent.push(sentence));
      stream.push(first);
      // What follows a quotation's opening mark waits for its close.
      expect(
        first.slice(0, first.search(/[“«]/)).startsWith(sent.join("")),
      ).toBe(true);
      stream.push(second);
      stream.end();
      expect(turn.final(first + second, "en")).toBe(answer);
      expect(sent.join("")).toBe(answer);
      expect(trace.some((line) => line.includes("quotation marks"))).toBe(
        answer !== first + second,
      );
    },
  );
});
