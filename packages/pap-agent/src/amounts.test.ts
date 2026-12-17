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

  it("read a dollar sign with US beside it whole, as the US dollar, before or after the number", () => {
    const text =
      "Il reste 12 345,00 $ US, 5,00 $US et US$ 7.25; $ US 8, $US12.50 or US$-1.50, not $5 USA.";
    expect(
      writtenAmounts(text).map(({ index, end, currency, minus, value }) => [
        text.slice(index, end),
        currency,
        minus,
        value,
      ]),
    ).toEqual([
      ["12 345,00 $ US", "USD", false, 1234500],
      ["5,00 $US", "USD", false, 500],
      ["US$ 7.25", "USD", false, 725],
      ["$ US 8", "USD", false, 800],
      ["$US12.50", "USD", false, 1250],
      ["US$-1.50", "USD", true, 150],
      // Letters after "US" make another word: the sign alone.
      ["$5", "USD", false, 500],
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

  it("take a source's amounts from its typed numbers and the amounts it writes, never from digits inside a date, time, ID, revision or address", () => {
    const sources = [
      JSON.stringify({
        operation_id: "op_1001",
        order_id: "ord_LNB1001",
        account_number: 4321,
        revision: "1795610120-n19JJxSZnvGF54sY",
        expires_at: "2026-11-30T18:56:12.000Z",
        changed: 1764528972000,
        link: "https://bank.example/accounts/4500?page=7",
        summary: "Change order ord_1. New total USD 55.00 (was USD 49.00).",
        balance: 12345.0,
      }),
      "- Lantern Noodle Bar, operation op_1, last changed 2026-11-30 18:56 UTC: waiting.",
    ];
    // Invented amounts equal to a timestamp's minute, an ID's digits, a
    // revision's, an address's: all unsourced.
    for (const invented of [
      "$56.00",
      "$18.56",
      "$30.00",
      "$1,001.00",
      "$10.01",
      "$43.21",
      "$19.00",
      "$54.00",
      "$45.00",
      "$2,026.00",
      "$7.00",
    ])
      expect(
        unsourcedAmounts(`That comes to ${invented}.`, sources),
        invented,
      ).toEqual([invented]);
    // What the sources do hold: a typed number, as units, to the cent and
    // rounded to the precision stated, and the amounts a string writes.
    for (const held of [
      "$12,345.00",
      "12.345,00 USD",
      "about $12,000",
      "$55.00",
      "USD 49",
    ])
      expect(unsourcedAmounts(`You have ${held}.`, sources), held).toEqual([]);
    // A time of day holds only a bare amount that writes it.
    expect(unsourcedAmounts("Llega a las 18.56.", sources)).toEqual([]);
    // A JSON 12345.0, a number in a string, and a field in cents.
    for (const source of [
      '{"balance":12345.0}',
      '{"result":"12345.00"}',
      '{"available_cents":1234500}',
      '"{\\"balance\\": 12345.0}"',
    ])
      expect(
        unsourcedAmounts("You have $12,345.00.", [source]),
        source,
      ).toEqual([]);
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

it("does not adopt Intl display notation as numeric evidence", () => {
  expect(amountsIn("١٬٢٣٤٫٥٠ USD")).toEqual([]);
  expect(hundredths("١٢٣٤٫٥٠")).toBeUndefined();
  expect(hundredths("1’234.50")).toBeUndefined();
  expect(
    unsourcedAmounts("You have $1,234.50.", ['{"balance":"١٬٢٣٤٫٥٠ USD"}']),
  ).toEqual(["$1,234.50"]);
});
