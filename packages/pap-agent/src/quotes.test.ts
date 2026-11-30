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
const sources = [
  "¿Me devuelven el pedido? Dijeron “sin gluten”",
  LANTERN,
  JUNIPER,
];
const check = (text: string) => quoteCheck(sources)(text);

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

  it("knows when a text ends inside a quotation or code", () => {
    expect(quotationsIn("Lantern says: “Refunds. ").open).toBe(true);
    expect(quotationsIn("Lantern says: “Refunds.” ").open).toBe(false);
    expect(quotationsIn("Run `npm ").open).toBe(true);
    expect(quotationsIn("“Refunds.\n\nNext").open).toBe(false);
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
      // A sentence inside a quotation not closed yet waits.
      expect(sent).toEqual([]);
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
