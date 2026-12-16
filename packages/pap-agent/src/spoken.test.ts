import { describe, expect, it, vi } from "vitest";
import { spokenAmount, spokenText } from "./spoken";

describe("amounts said in the conversation's language", () => {
  it.each([
    ["es", 8800, "USD", "88 dólares"],
    ["es", 1250, "USD", "12 dólares con 50"],
    ["es", 100, "EUR", "1 euro"],
    ["ca", 8800, "USD", "88 dòlars"],
    ["ca", 1250, "EUR", "12 euros amb 50"],
    ["ca", 50, "EUR", "50 cèntims"],
    ["fr", 8800, "USD", "88 dollars"],
    ["fr", 50, "EUR", "50 centimes"],
    ["fr", -600, "USD", "moins 6 dollars"],
  ] as const)("in %s, %i %s is %j", (language, cents, currency, said) => {
    expect(spokenAmount(cents, currency, language)).toBe(said);
  });

  it("says a line's amounts in its language", () => {
    expect(spokenText("El total nuevo es de $88.00.", "es")).toBe(
      "El total nuevo es de 88 dólares.",
    );
    expect(spokenText("Le total est de $12.50.", "fr")).toBe(
      "Le total est de 12 dollars 50.",
    );
  });
});

describe("spokenAmount", () => {
  it.each([
    [8800, "USD", "88 dollars"],
    [1500, "USD", "15 dollars"],
    [100, "USD", "1 dollar"],
    [1250, "USD", "12 dollars 50"],
    [50, "USD", "50 cents"],
    [100000, "USD", "1,000 dollars"],
    [-600, "USD", "minus 6 dollars"],
    [500, "EUR", "5 euros"],
    [999, "GBP", "9 pounds 99"],
    [999, "CHF", "9.99 CHF"],
  ])("%i %s is %j", (cents, currency, said) => {
    expect(spokenAmount(cents, currency)).toBe(said);
  });
});

describe("spokenText", () => {
  it("says amounts as they are said, and leaves identifiers out", () => {
    expect(
      spokenText(
        "Your order ord_LNB1001 now comes to $88.00, $15.00 more than before.",
        "en",
      ),
    ).toBe("Your order now comes to 88 dollars, 15 dollars more than before.");
  });

  it("keeps the first two sentences, without the demo's label", () => {
    expect(
      spokenText(
        "Protocol demo (no LLM). The company answered: you have 2 orders. One is on Sunday. The other on Friday.",
      ),
    ).toBe("The company answered: you have 2 orders. One is on Sunday.");
  });

  it("reads markdown, lists and tables as plain sentences", () => {
    const said = spokenText(
      [
        "## Balances",
        "**Checking** holds $1,204.50",
        "| Account | Balance |",
        "| --- | --- |",
        "| Checking | $1,204.50 |",
        "- Savings: $300",
      ].join("\n"),
      "en",
    );
    expect(said).toBe("Balances. Checking holds 1,204 dollars 50.");
    expect(said).not.toMatch(/[|*#`]/);
  });

  it("leaves out addresses, codes and keys a voice would only spell", () => {
    const said = spokenText(
      "Moved `delivery_001` to sun-1300 (revision 1795610120-n19JJxSZnvGF54sY). See https://grocery-demo.poppylab.dev/orders.",
    );
    expect(said).not.toMatch(/delivery_001|sun-1300|n19JJ|https?:/);
    expect(said).toMatch(/^Moved to/);
  });

  it("keeps flight numbers, dates and plain numbers, which are words", () => {
    expect(spokenText("Your flight NA 118 leaves on 18 May with 2 bags.")).toBe(
      "Your flight NA 118 leaves on 18 May with 2 bags.",
    );
  });

  it("keeps a long sentence within what a voice says at once", () => {
    const said = spokenText(`${"word ".repeat(100)}end.`);
    expect(said.length).toBeLessThanOrEqual(281);
    expect(said.endsWith("…")).toBe(true);
  });
});

describe("amounts in every language's format", () => {
  /** A number of hundredths, written with these separators. */
  const written = (cents: number, group: string, decimal: string) =>
    `${String(Math.floor(cents / 100)).replace(/\B(?=(?:\d{3})+$)/g, group)}${decimal}${String(cents % 100).padStart(2, "0")}`;
  const values = [5, 99, 100, 1205, 18378, 123456, 1234500, 1216122, 987654321];
  const formats = [
    ["en", (c: number) => `$${written(c, ",", ".")}`, "USD"],
    ["en", (c: number) => `USD ${written(c, ",", ".")}`, "USD"],
    ["es", (c: number) => `${written(c, ".", ",")} USD`, "USD"],
    ["es", (c: number) => `${written(c, ".", ",")} €`, "EUR"],
    ["ca", (c: number) => `${written(c, ".", ",")} €`, "EUR"],
    ["ca", (c: number) => `€${written(c, ".", ",")}`, "EUR"],
    ["fr", (c: number) => `${written(c, " ", ",")} €`, "EUR"],
    ["fr", (c: number) => `${written(c, " ", ",")} €`, "EUR"],
    ["fr", (c: number) => `${written(c, " ", ",")} £`, "GBP"],
  ] as const;

  it.each(formats)(
    "says each amount whole in %s, and never ends a sentence inside it (%#)",
    (language, format, currency) => {
      for (const cents of values) {
        // Words of no language: the conversation's says the amount.
        const text = `Total ${format(cents)}. Fin. Ok.`;
        expect(spokenText(text, language), text).toBe(
          `Total ${spokenAmount(cents, currency, language)}. Fin.`,
        );
      }
    },
  );

  it("says an answer's amounts in the language it is known to be in, and leaves them as written with none", () => {
    // The language the text is in, as its caller knows it: each
    // language's words for its own numbers.
    expect(
      spokenText("En total, tens 55.345,00 $ entre tots dos comptes.", "ca"),
    ).toBe("En total, tens 55.345 dòlars entre tots dos comptes.");
    expect(
      spokenText("You still have $12,345.50 in your checking account.", "en"),
    ).toBe("You still have 12,345 dollars 50 in your checking account.");
    expect(
      spokenText("Il vous reste 1 250,00 € sur votre compte courant.", "fr"),
    ).toBe(
      `Il vous reste ${spokenAmount(125000, "EUR", "fr")} sur votre compte courant.`,
    );
    // None known (a language not one of the four, or no reading): the
    // amounts as written, never another language's words for them.
    for (const text of [
      "En total, tens 55.345,00 $ entre tots dos comptes.",
      "Sie haben noch 12.345,50 $ auf Ihrem Konto.",
      "Total: 1.250,00 €.",
    ])
      expect(spokenText(text)).toBe(text);
  });

  it.each([
    ["es", "Son 12,50 € al mes.", "Son", "al mes."],
    ["es", "Te quedan 12,50 € este mes.", "Te quedan", "este mes."],
    [
      "es",
      "Son 12,50 € al mes, te lo cargan el 5.",
      "Son",
      "al mes, te lo cargan el 5.",
    ],
    ["ca", "Són 12,50 € al mes.", "Són", "al mes."],
    ["ca", "Et queden 12,50 € aquest mes.", "Et queden", "aquest mes."],
    ["fr", "C'est 12,50 € par mois.", "C'est", "par mois."],
    ["en", "That's €12.50 a month.", "That's", "a month."],
  ] as const)(
    "keeps a short %s answer's spoken amounts in its own language: %j",
    (language, text, before, after) => {
      expect(spokenText(text, language)).toBe(
        `${before} ${spokenAmount(1250, "EUR", language)} ${after}`,
      );
    },
  );

  it("says the retest's amounts, which a thousands dot cut short", () => {
    expect(
      spokenText(
        "Tienes un saldo disponible de 12.345,00 USD en la cuenta corriente.",
        "es",
      ),
    ).toBe(
      "Tienes un saldo disponible de 12.345 dólares en la cuenta corriente.",
    );
    expect(
      spokenText(
        "Después del pago te quedarían 12.161,22 USD. ¿Quieres que lo pague?",
        "es",
      ),
    ).toBe(
      "Después del pago te quedarían 12.161 dólares con 22. ¿Quieres que lo pague?",
    );
  });

  it("says a sign before or after, and a minus wherever it is written", () => {
    expect(spokenText("Refund: -$6.00, or $-6.00.", "en")).toBe(
      "Refund: minus 6 dollars, or minus 6 dollars.",
    );
    expect(spokenText("Un cargo de −6,00 € y otro de -1.250,50 €.", "es")).toBe(
      "Un cargo de menos 6 euros y otro de menos 1.250 euros con 50.",
    );
    expect(spokenText("Il reste 12 345,67 € et EUR 5.", "fr")).toBe(
      "Il reste 12 345 euros 67 et 5 euros.",
    );
  });

  it.each([
    // A sign before, and a code after.
    [
      "en",
      "Together they hold $55,345.00 USD.",
      "Together they hold 55,345 dollars.",
    ],
    ["es", "Juntas suman 55.345,00 $ USD.", "Juntas suman 55.345 dólares."],
    ["ca", "En total, 1.250,50 € EUR.", "En total, 1.250 euros amb 50."],
    ["fr", "Au total, £12.50 GBP.", "Au total, 12 livres 50."],
    // A code before, and a sign after it.
    ["en", "You have USD $1,204.50 left.", "You have 1,204 dollars 50 left."],
    ["es", "Te quedan USD 88,00 $.", "Te quedan 88 dólares."],
    ["ca", "Queden EUR 5 €.", "Queden 5 euros."],
    // French groups thousands with a narrow no-break space.
    ["fr", "Il reste EUR 12 345,67 €.", "Il reste 12 345 euros 67."],
    // A currency's name after a sign or a code, in any of the languages.
    ["en", "It's $88.00 dollars.", "It's 88 dollars."],
    ["es", "Son 15,00 € euros y USD 5 dólares.", "Son 15 euros y 5 dólares."],
    ["ca", "Són $3 dòlars.", "Són 3 dòlars."],
    ["fr", "C'est 20 € euros.", "C'est 20 euros."],
  ] as const)(
    "says the currency once when the amount writes it twice (%s: %s)",
    (language, written, said) => {
      expect(spokenText(written, language)).toBe(said);
    },
  );

  it.each(["en", "es", "ca", "fr"] as const)(
    "says the US dollar once however a dollar sign with US writes it, before or after the amount (%s)",
    (language) => {
      const once = spokenAmount(1234550, "USD", language);
      for (const amount of [
        "12 345,50 $ US",
        "12.345,50 $US",
        "12,345.50 US$",
        "$ US 12 345,50",
        "$US 12.345,50",
        "$US12.345,50",
        "US$ 12,345.50",
        "US$12,345.50",
      ])
        expect(spokenText(`Total ${amount}. Fin.`, language), amount).toBe(
          `Total ${once}. Fin.`,
        );
      // A minus wherever it is written.
      expect(spokenText("Total -6,00 $ US.", language)).toBe(
        `Total ${spokenAmount(-600, "USD", language)}.`,
      );
      expect(spokenText("Total US$-6.00.", language)).toBe(
        `Total ${spokenAmount(-600, "USD", language)}.`,
      );
    },
  );

  it("says a code that names another currency than the sign, and nothing twice", () => {
    expect(spokenText("It costs $5 CAD.", "en")).toBe("It costs 5 CAD.");
    // Two amounts, side by side, each with its own currency.
    expect(spokenText("From $5 to USD 10.", "en")).toBe(
      "From 5 dollars to 10 dollars.",
    );
  });

  it.each([
    ["es", "Llega a las 12.30 del 12.05.2026.", "Pesa 3,5 kg."],
    ["en", "It leaves at 12.30 on 12.05.2026.", "It weighs 3.5 kg."],
    ["fr", "Il reste 12.164,22 au total.", "Soit 1 234,5 points."],
    ["ca", "Queden 12.164,22 i 0,75 de marge.", "Res més."],
  ] as const)(
    "leaves times, dates and numbers with no currency whole, in their sentence (%s)",
    (language, first, second) => {
      expect(spokenText(`${first} ${second} Y nada más.`, language)).toBe(
        `${first} ${second}`,
      );
    },
  );

  it.each([30, 31, 32, 33, 34])(
    "never cuts a long sentence inside a number (%i words before it)",
    (words) => {
      const said = spokenText(
        `${"palabra ".repeat(words)}y quedan 12 345 678 901 234,50 puntos.`,
        "es",
      );
      // The number whole, or none of it.
      expect(said.length).toBeLessThanOrEqual(281);
      if (said.includes("12")) expect(said).toContain("12 345 678 901 234,50");
    },
  );
});

describe("spoken locales without deterministic amount reading", () => {
  it("formats typed hundredths with locale digits, grouping and exact precision", () => {
    expect(spokenAmount(123450, "USD", "es-MX")).toBe("1,234.50 USD");
    expect(spokenAmount(123450, "INR", "ar-EG-u-nu-arab")).toBe("١٬٢٣٤٫٥٠ INR");
    expect(spokenAmount(123456789, "INR", "hi-IN")).toBe("12,34,567.89 INR");
    expect(spokenAmount(Number.MAX_SAFE_INTEGER, "EUR", "de-DE")).toBe(
      "90.071.992.547.409,91 EUR",
    );
    expect(spokenAmount(-50, "JPY", "zz-ZZ")).toBe("-0.50 JPY");
    expect(spokenAmount(-50, "JPY", "en-!")).toBe("-0.50 JPY");
  });

  it("keeps unfamiliar or ambiguous written amounts unchanged", () => {
    expect(spokenText("El total es de $1,234.50.", "es-MX")).toBe(
      "El total es de $1,234.50.",
    );
    expect(spokenText("المجموع ١٬٢٣٤٫٥٠ USD؟نعم。ثم الباقي。", "ar-EG")).toBe(
      "المجموع ١٬٢٣٤٫٥٠ USD؟نعم。",
    );
    expect(
      spokenText("合計は￥1,234.50です。確認しますか？有難う。", "ja-JP"),
    ).toBe("合計は￥1,234.50です。確認しますか？");
    for (const text of [
      "Total: $1’234.50.",
      "Total: $12٫50.",
      "Total: 12٫50 EUR.",
      "Total: $12٣.",
      "Total: R$12.50.",
    ])
      expect(spokenText(text, "en")).toBe(text);
  });

  it("truncates unbreakable amounts without saying a numeric fragment", () => {
    expect(spokenText(`$${"١".repeat(300)}`, "ar-EG")).toBe("…");
  });
});

it("keeps a grapheme-safe excerpt when a number comes after an oversized word", () => {
  expect(spokenText(`${"A".repeat(290)} 42 more.`)).toBe(`${"A".repeat(280)}…`);
  const prefix = "A".repeat(279);
  expect(spokenText(`${prefix}e\u0301${"A".repeat(20)} 42 more.`)).toBe(
    `${prefix}…`,
  );
});

it("does not say a fragment when the hard cut lands at a numeric separator", () => {
  for (const [digit, separator] of [
    ["1", "."],
    ["1", "-"],
    ["١", "٫"],
    ["١", "٬"],
  ] as const) {
    const left = digit.repeat(280);
    expect(spokenText(`${left}${separator}${digit.repeat(5)} points.`)).toBe(
      "…",
    );
    expect(spokenText(`${left} ${digit.repeat(5)} points.`)).toBe("…");
    expect(spokenText(`${left} items later.`)).toBe(`${left}…`);
  }
});

it("uses the formatting locale for spoken cuts without treating it as the answer language", () => {
  const segmenter = vi.spyOn(Intl, "Segmenter");
  try {
    const tag = "ar-EG-u-nu-arab";
    expect(spokenText(`${"A".repeat(290)} 42 more.`, undefined, tag)).toBe(
      `${"A".repeat(280)}…`,
    );
    expect(segmenter).toHaveBeenCalledWith(tag, { granularity: "grapheme" });
    expect(spokenText("Total $12.50.", undefined, tag)).toBe("Total $12.50.");
    expect(spokenText("Total $12.50.", "en", tag)).toBe("Total 12 dollars 50.");
  } finally {
    segmenter.mockRestore();
  }
});
