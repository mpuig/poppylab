import { describe, expect, it } from "vitest";
import { amountCheck, LEFT_OUT, NAMED_MISSING, RECHECK } from "./amount-check";
import { say } from "./lines";
import type { Run } from "./runtime";

const run = { connections: [] } as unknown as Run;
const line =
  "I couldn't work out one of the figures reliably, so I've left it out. Ask me again and I'll calculate it.";

describe("an answer that still states an amount with no source", () => {
  it("keeps what had a source, and drops a lead-in left with nothing after it", () => {
    const check = amountCheck(run, [], ['{"balance_cents":1234500}']);
    // The agent's line comes after what is kept, so a client that heard
    // it as it was written hears only the line added.
    expect(
      check.final(
        "Your balance is $12,345.00.\n\nHere's what's left:\n- $12,164.22\n\nAnything else?",
        "en",
      ),
    ).toBe(`Your balance is $12,345.00.\n\nAnything else?\n\n${line}`);
    // A lead-in with something kept after it stays.
    expect(check.final("The figures:\n- $12,345.00\n- $12,164.22", "en")).toBe(
      `The figures:\n- $12,345.00\n\n${line}`,
    );
  });

  it("is left as it is when every amount has a source", () => {
    const check = amountCheck(run, [], ['{"balance_cents":1234500}']);
    expect(check.final("About $12,000 left.", "en")).toBe(
      "About $12,000 left.",
    );
  });

  describe("asked again, and answered without the figure", () => {
    /** The power bills at one Company and the checking account at another. */
    const read = [
      '{"bills":[{"total_cents":9995},{"total_cents":8383}],"due_cents":18378}',
      '{"accounts":[{"name":"Checking","balance_cents":1234500}]}',
    ];
    const turn = (
      asked = "how much do I owe for power and how much would I have left in checking",
    ) => {
      const trace: string[] = [];
      const check = amountCheck(run, trace, [asked], asked);
      check.sources.push(...read);
      return { check, trace };
    };

    it("asks the model to mark a figure the user asked for that it still can't work out", () => {
      const ask = turn().check.recheck(
        "You owe $183.78. You'd have $12,164.22 left.",
      );
      expect(ask?.instruction).toContain(LEFT_OUT);
      expect(ask?.instruction).toContain(
        "never for a figure they didn't ask for",
      );
    });

    it.each([
      [
        "en",
        "You owe $183.78 for power. Checking holds $12,345.00, so you'd have $12,164.22 left.",
        `You owe $183.78 for power. Checking holds $12,345.00.\n${LEFT_OUT}`,
        "You owe $183.78 for power. Checking holds $12,345.00.",
      ],
      [
        "es",
        "Debes 183,78 USD de luz. En la cuenta corriente tienes 12.345,00 USD; te quedarían 12.164,22 USD.",
        `${LEFT_OUT}\nDebes 183,78 USD de luz. En la cuenta corriente tienes 12.345,00 USD.`,
        "Debes 183,78 USD de luz. En la cuenta corriente tienes 12.345,00 USD.",
      ],
      [
        "fr",
        "Vous devez 183,78 $. Il reste 12 164,22 $ sur le compte courant de 12 345,00 $.",
        `Vous devez 183,78 $.\n\n${LEFT_OUT}\n\nLe compte courant a 12 345,00 $.`,
        "Vous devez 183,78 $.\n\nLe compte courant a 12 345,00 $.",
      ],
    ] as const)(
      "says it couldn't work out a figure the user asked for, after the answer, in their language: %s",
      (language, first, second, kept) => {
        const { check, trace } = turn();
        expect(check.recheck(first)).toMatchObject({ tools: ["calculate"] });
        expect(check.final(second, language)).toBe(
          `${kept}\n\n${say(language, "figureUnsure", { count: 1 })}`,
        );
        expect(trace.at(-1)).toMatch(
          /left out a figure the user asked for · said so$/,
        );
      },
    );

    it("says nothing more when the answer asked again states the figure now, with a source", () => {
      // $183.87 was a slip; asked again, the answer gives the bills' $183.78.
      const { check } = turn("how much do I owe for power?");
      expect(check.recheck("You owe $183.87 for power.")).toBeDefined();
      expect(check.final("You owe $183.78 for power.", "en")).toBe(
        "You owe $183.78 for power.",
      );
    });

    it("says nothing more when the figure left out was an aside the user never asked for", () => {
      const { check } = turn("how much do I owe for power?");
      expect(
        check.recheck("You owe $183.78 for power, about $6.13 a day."),
      ).toBeDefined();
      expect(check.final("You owe $183.78 for power.", "en")).toBe(
        "You owe $183.78 for power.",
      );
    });

    it("never shows the mark, and reads it only after being asked", () => {
      const { check } = turn();
      expect(check.final(`You owe $183.78.\n${LEFT_OUT}`, "en")).toBe(
        "You owe $183.78.",
      );
    });
  });

  it("takes the User's bare numbers as theirs, never the digits of their dates or times", () => {
    const said = "pay 125 to Lantern on 12.05 at 18:30";
    const check = amountCheck(run, [], [said], said);
    expect(check.recheck("I'll pay $125.00 on 12.05.")).toBeUndefined();
    expect(check.recheck("I'll pay $18.30.")).toMatchObject({
      tools: ["calculate"],
    });
  });
});

describe("an amount the User named that nothing holds", () => {
  /** A list of movements, as a Company's tool answered it. */
  const movements =
    '{"movements":[{"amount_cents":8642,"label":"Super"},{"amount_cents":18378,"label":"Power"},{"amount_cents":1250,"label":"Cafe"}]}';
  /** The check of a turn whose message is `asked`, after the list was read. */
  const after = (asked: string) => {
    const trace: string[] = [];
    const check = amountCheck(run, trace, [asked], asked);
    check.sources.push(movements);
    return { check, trace };
  };

  it.each([
    [
      "¿y el movimiento de 125 dólares?",
      "No hay ningún movimiento de 125 dólares; el más parecido es 86,42 USD.",
    ],
    [
      "and the one for 125 euros?",
      "There's none for 125 euros. The closest is €86.42.",
    ],
    [
      "et celui de 125,00 € ?",
      "Aucun mouvement de 125,00 €, le plus proche est de 86,42 €.",
    ],
    [
      "i el de 125 dolars?",
      "Cap moviment de 125 dòlars. El més semblant és de 86,42 USD.",
    ],
    // A bare number, which the answer states as an amount.
    [
      "¿y el de 125?",
      "No hay ninguno de 125,00 USD; el más parecido es 86,42 USD.",
    ],
  ])(
    "asks the model once more when the answer offers another in its place: %j",
    (asked, answer) => {
      const { check, trace } = after(asked);
      // Every amount in it is sourced: the amount check alone passes it.
      expect(check.recheck(answer)).toEqual({
        instruction: NAMED_MISSING,
        tools: [],
      });
      expect(NAMED_MISSING).toContain(
        "The user named an amount that nothing here holds. Say it isn't there; don't offer other amounts in its place unless the user asked for them.",
      );
      expect(trace.at(-1)).toBe(
        "Checked the answer's amounts: the user named one no source holds, and it states others · asked the model once more to say the one named isn't there",
      );
      // Never dropped: the answer the model gives after that stands.
      expect(check.final(answer, "es")).toBe(answer);
    },
  );

  it("asks nothing when the answer states no other amount, or the amount is there", () => {
    expect(
      after("¿y el de 125 dólares?").check.recheck(
        "No hay ningún movimiento de 125 dólares.",
      ),
    ).toBeUndefined();
    expect(
      after("¿y el de 125?").check.recheck(
        "No hay ninguno de 125. ¿Miro otro?",
      ),
    ).toBeUndefined();
    // The one named is in the list: comparing it with others is an answer.
    expect(
      after("¿y el de 86,42 €?").check.recheck(
        "El de 86,42 USD es del súper; el siguiente es de 183,78 USD.",
      ),
    ).toBeUndefined();
    // A count is no amount.
    expect(
      after("show my last 3 movements").check.recheck(
        "Your last 3: $86.42, $183.78 and $12.50.",
      ),
    ).toBeUndefined();
  });

  it("asks once with both instructions when an amount has no source too", () => {
    const { check } = after("¿me llega para 125 dólares?");
    const asked = check.recheck(
      "Tienes 86,42 USD; te faltarían 38,58 USD para los 125 dólares.",
    );
    expect(asked).toEqual({
      instruction: `${RECHECK(["38,58 USD"])}\n\n${NAMED_MISSING}`,
      tools: ["calculate"],
    });
  });

  it("asks nothing after a tool that changed something", async () => {
    const trace: string[] = [];
    const check = amountCheck(
      run,
      trace,
      ["¿y el de 125 €?"],
      "¿y el de 125 €?",
    );
    const tools = check.tools({
      record_outcome: { execute: async () => ({ ok: true }) },
    });
    await tools.record_outcome!.execute();
    check.sources.push(movements);
    expect(check.recheck("Ninguno de 125 €; el más cercano, 86,42 €.")).toBe(
      undefined,
    );
    expect(trace.at(-1)).toMatch(/not asked again after a change$/);
  });

  it("streams no sentence with an amount before the answer is checked", () => {
    const { check, trace } = after("¿y el movimiento de 125 dólares?");
    const sent: string[] = [];
    const stream = check.streamed((sentence) => sent.push(sentence));
    stream.push("He mirado tus movimientos. No hay ninguno de 125 dólares. ");
    stream.push("El más parecido es de 86,42 USD. Y otro de 12,50 USD.");
    stream.end();
    expect(sent).toEqual([
      "He mirado tus movimientos. ",
      "No hay ninguno de 125 dólares. ",
    ]);
    expect(trace).toContain(
      "Checked the answer's amounts as it was written: the user named one no source holds · stopped streaming it",
    );
    // With nothing named, every sourced sentence goes out as it is written.
    const plain = after("¿qué movimientos tengo?");
    const all: string[] = [];
    const flow = plain.check.streamed((sentence) => all.push(sentence));
    flow.push("Uno de 86,42 USD. Otro de 12,50 USD.");
    flow.end();
    expect(all).toEqual(["Uno de 86,42 USD. ", "Otro de 12,50 USD."]);
  });
});
