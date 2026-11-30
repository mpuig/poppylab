import { describe, expect, it } from "vitest";
import {
  amountsIn,
  hundredths,
  unsourcedAmounts,
  writtenAmounts,
} from "./amounts";

describe("money amounts in an answer", () => {
  it("are read in the formats of the four languages, in hundredths", () => {
    expect(
      amountsIn(
        "You'd have $12,164.22 left; te quedarían 12.164,22 USD; il resterait 12 164,22 € ; and EUR 5.",
      ).map((a) => a.value),
    ).toEqual([1216422, 1216422, 1216422, 500]);
    expect(hundredths("1.234")).toBe(123400);
    expect(hundredths("1,5")).toBe(150);
  });

  it("say where each is, its currency and its sign", () => {
    const text =
      "Refund -$6.00, $-1.50, −6,00 € and 12.345,00 USD; $10-$12 or 45.80.";
    expect(
      writtenAmounts(text).map(({ index, end, currency, minus, value }) => [
        text.slice(index, end),
        currency,
        minus,
        value,
      ]),
    ).toEqual([
      ["-$6.00", "USD", true, 600],
      ["$-1.50", "USD", true, 150],
      ["−6,00 €", "EUR", true, 600],
      ["12.345,00 USD", "USD", false, 1234500],
      // A dash between two amounts is no minus.
      ["$10", "USD", false, 1000],
      ["$12", "USD", false, 1200],
      ["45.80", undefined, false, 4580],
    ]);
  });

  it("leave dates, times, percentages, counts and codes alone", () => {
    expect(
      amountsIn(
        "On 12.05.2026 at 18:30, or 12.30 h: 6 portions, 15.50%, 2,50 %, order ORD 123, version 2.1, 3 items, due 12.05.",
      ),
    ).toEqual([]);
    // A day and a month alone are a date; past them, two decimals are money.
    expect(amountsIn("due 31.12, or 45.80").map((a) => a.text)).toEqual([
      "45.80",
    ]);
  });

  it("take a sourced amount rounded to the precision it is stated in", () => {
    const sources = ['{"balance_cents":1198734}'];
    for (const said of [
      "about $12,000",
      "$12k",
      "nearly 12.0k USD",
      "$11,987",
      "$11,987.3",
    ])
      expect(unsourcedAmounts(`You have ${said}.`, sources), said).toEqual([]);
    // Stated to the cent, it has to be the cent; rounded wrong, it isn't.
    for (const said of ["$11,987.35", "about $13,000", "$12.5k"])
      expect(unsourcedAmounts(`You have ${said}.`, sources), said).toHaveLength(
        1,
      );
  });

  it("are unsourced when no source holds them, read leniently", () => {
    const sources = [
      '{"accounts":[{"type":"checking","balance_cents":1234500}]}',
      '{"bills":[{"amount_cents":18378}]}',
      "how much would I have left?",
    ];
    // The sum a model did in its head, and the one it was given.
    expect(unsourcedAmounts("That leaves $12,164.22.", sources)).toEqual([
      "$12,164.22",
    ]);
    expect(
      unsourcedAmounts("That leaves $12,161.22.", [
        ...sources,
        '{"result":"12161.22","exact":true}',
      ]),
    ).toEqual([]);
    // Restated amounts, in any format, and nothing to pay.
    expect(
      unsourcedAmounts(
        "Tienes 12.345,00 USD y la factura es de 183,78 $; nothing to pay: $0.00.",
        sources,
      ),
    ).toEqual([]);
    // The User's own figure, and a result rounded as it says.
    expect(
      unsourcedAmounts("A third of $100 is $33.33.", [
        "a third of 100 dollars?",
        '{"result":"33.333333333333","exact":false}',
      ]),
    ).toEqual([]);
  });
});
