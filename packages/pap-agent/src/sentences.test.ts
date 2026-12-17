import { describe, expect, it, vi } from "vitest";
import { LONGEST, sentenceSplitter, sentencesOf } from "./sentences";

describe("sentences", () => {
  it.each([
    [
      "one sentence",
      "Your order is on its way.",
      ["Your order is on its way."],
    ],
    [
      "two, with the space kept",
      "Your order is on its way. It arrives at 3 pm.",
      ["Your order is on its way. ", "It arrives at 3 pm."],
    ],
    [
      "a question and an exclamation",
      "Approve it? Done! Thanks.",
      ["Approve it? ", "Done! ", "Thanks."],
    ],
    [
      "an amount and an address are no stops",
      "It costs $12.50 at poppylab.dev today. Next.",
      ["It costs $12.50 at poppylab.dev today. ", "Next."],
    ],
    [
      "closing quotes stay with their sentence",
      "Lantern says: “Your noodles are ready.” Pick them up.",
      ["Lantern says: “Your noodles are ready.” ", "Pick them up."],
    ],
    [
      "an ellipsis ends one",
      "Let me look… Found it.",
      ["Let me look… ", "Found it."],
    ],
    [
      "an abbreviation goes on",
      "Fruit, e.g. apples, is fresh. Dr. Lee agrees.",
      ["Fruit, e.g. apples, is fresh. ", "Dr. Lee agrees."],
    ],
    [
      "a line is a sentence, and a list's number is no stop",
      "You have:\n1. Apples\n2. Pears\n\nAnything else?",
      ["You have:\n", "1. Apples\n", "2. Pears\n\n", "Anything else?"],
    ],
    [
      "a bullet list",
      "- Apples, 2\n- Pears, 1",
      ["- Apples, 2\n", "- Pears, 1"],
    ],
    [
      "a code block is one piece",
      'Send this:\n```json\n{ "a": 1. }\n```\nThen wait.',
      ["Send this:\n", '```json\n{ "a": 1. }\n```\n', "Then wait."],
    ],
    ["no stop at the end", "Apples and pears", ["Apples and pears"]],
    ["only space", "  \n ", []],
  ])("%s", (_name, text, expected) => {
    expect(sentencesOf(text)).toEqual(expected);
    expect(sentencesOf(text).join("")).toBe(text.trim() ? text : "");
  });

  it("cuts a sentence too long to say at once at its last clause, never in a word", () => {
    const long = `${"Your basket has apples, pears and plums from the market".repeat(5)}.`;
    const pieces = sentencesOf(long);
    expect(pieces.length).toBeGreaterThan(1);
    expect(pieces.join("")).toBe(long);
    for (const piece of pieces.slice(0, -1)) {
      expect(piece.length).toBeLessThanOrEqual(LONGEST + 1);
      expect(piece).toMatch(/[,\s]$/);
    }
    // No comma at all: at the last space.
    const words = `${"word ".repeat(80)}end.`;
    const cut = sentencesOf(words);
    expect(cut.join("")).toBe(words);
    for (const piece of cut.slice(0, -1)) expect(piece).toMatch(/word $/);
  });

  it("answers the same sentences however the text is cut on its way", () => {
    const text =
      "The total is $88.00. It was $73.00, so 15 more. Approve it?\n\nYes.";
    const whole = sentencesOf(text);
    for (const size of [1, 2, 3, 5, 8, 13]) {
      const splitter = sentenceSplitter();
      const pieces: string[] = [];
      for (let at = 0; at < text.length; at += size)
        pieces.push(...splitter.push(text.slice(at, at + size)));
      pieces.push(...splitter.end());
      // The same sentences; a space may go with the one after it.
      expect(pieces.map((p) => p.trim())).toEqual(whole.map((p) => p.trim()));
      expect(pieces.join("")).toBe(text);
    }
    expect(whole).toEqual([
      "The total is $88.00. ",
      "It was $73.00, so 15 more. ",
      "Approve it?\n\n",
      "Yes.",
    ]);
  });

  it("holds a stop until it sees the space after it", () => {
    const splitter = sentenceSplitter();
    expect(splitter.push("It costs $12.")).toEqual([]);
    expect(splitter.push("50. Next")).toEqual(["It costs $12.50. "]);
    expect(splitter.end()).toEqual(["Next"]);
  });

  it.each([
    "Te quedarían 12.161,22 USD y 12.345,00 € a las 12.30 del 12.05.2026. ",
    "Il reste 12 345,67 € et 1 234 567,89 USD. ",
    "You'd have $12,164.22 left, or 3.5 more. ",
  ])("never ends one at a separator between digits: %j", (sentence) => {
    expect(sentencesOf(`${sentence}Next.`)).toEqual([sentence, "Next."]);
  });

  it("never cuts a sentence too long to say at once inside a number", () => {
    for (let words = 40; words < 46; words++) {
      const text = `${"word ".repeat(words)}left 12 345 678 901 234,50 points and more words to end with.`;
      const pieces = sentencesOf(text);
      expect(pieces.join("")).toBe(text);
      expect(pieces.some((p) => p.includes("12 345 678 901 234,50"))).toBe(
        true,
      );
    }
  });
});

describe("locale-aware presentation boundaries", () => {
  it.each([
    [
      "zh-Hant-TW",
      "「共 USD 12.50。」下一句！還有一句。",
      ["「共 USD 12.50。」", "下一句！", "還有一句。"],
    ],
    [
      "ar-EG",
      "المجموع ١٬٢٣٤٫٥٠؟نعم۔ثم الباقي.",
      ["المجموع ١٬٢٣٤٫٥٠؟", "نعم۔", "ثم الباقي."],
    ],
    ["zz-ZZ", "価格は10.50円。次です。", ["価格は10.50円。", "次です。"]],
  ])(
    "keeps punctuation, closers and decimals whole in %s",
    (locale, text, expected) => {
      expect(sentencesOf(text, locale)).toEqual(expected);
      for (let split = 0; split <= text.length; split++) {
        const stream = sentenceSplitter(locale);
        expect([
          ...stream.push(text.slice(0, split)),
          ...stream.push(text.slice(split)),
          ...stream.end(),
        ]).toEqual(expected);
      }
    },
  );

  it("uses word boundaries in long unspaced text without depending on chunk size", () => {
    const text = `${"東京都で配達を確認します".repeat(50)}。次です。`;
    const whole = sentencesOf(text, "ja-JP");
    expect(whole.length).toBeGreaterThan(2);
    expect(whole[0]!.length).toBeLessThanOrEqual(LONGEST);
    const stream = sentenceSplitter("ja-JP");
    expect([
      ...text.split("").flatMap((char) => stream.push(char)),
      ...stream.end(),
    ]).toEqual(whole);
    expect(whole.join("")).toBe(text);
  });

  it("does not cut a currency code from its number or a Unicode grouped number", () => {
    for (const amount of [
      "USD 12 345,67",
      "12 345,67 EUR",
      "١٢ ٣٤٥٫٦٧",
      "US$ 12.50",
      "$ US 12.50",
      "12.3 k USD",
    ]) {
      for (let start = LONGEST - amount.length; start < LONGEST; start++) {
        const text = `${"word ".repeat(30)}${"x".repeat(start - 151)} ${amount} ${"extra ".repeat(30)}end.`;
        const pieces = sentencesOf(text, "ar-EG");
        expect(pieces.join("")).toBe(text);
        expect(
          pieces.some((piece) => piece.includes(amount)),
          amount,
        ).toBe(true);
      }
    }
  });
});

it("falls back to explicit punctuation when Intl.Segmenter is missing", () => {
  vi.stubGlobal(
    "Intl",
    Object.create(Intl, { Segmenter: { value: undefined } }),
  );
  try {
    const long = `${"配達の確認".repeat(80)}。`;
    expect(sentencesOf(`${long}次です。`, "ja-JP")).toEqual([long, "次です。"]);
  } finally {
    vi.unstubAllGlobals();
  }
});
