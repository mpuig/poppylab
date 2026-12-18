import { expect, it } from "vitest";
import { grounding } from "./native-grounding";
import type { Run, Turn } from "./run-types";

const origin = "https://nursery.invalid";
const ask = (asked = "Check availability.") =>
  grounding(
    { history: [], connections: [], language: "en" } as unknown as Run,
    asked,
  );
const read = {
  origin,
  results: [{ tool: "seedlings", output: { remaining: 46 } }],
};
const readWithReference = {
  origin,
  results: [
    {
      tool: "seedlings",
      output: { remaining: 46, state: "available", reference: "K73Q9" },
    },
  ],
};

it.each(["12 + 3", "2 + 3 * 4", "USD 2 + 3", "2 + 3.4", "ref2+3"])(
  "does not extract a selected calculation from part of %s",
  async (asked) => {
    const { calculator, render } = grounding(
      { history: [], connections: [], language: "en" } as unknown as Run,
      asked,
    );
    await calculator.execute({ expression: "2 + 3" });
    expect(render("5.", [], { origin, results: [] })).not.toContain("5");
  },
);

it("renders an attributed scalar rather than attaching model-authored conclusions", () => {
  const { render } = ask();
  expect(
    render("46 available, so your entire request can be filled.", [], read),
  ).toBe("Reported by nursery.invalid (seedlings): 46.");
  expect(render("Available: 46 or 47.", [], read)).not.toMatch(/46|47/);
  expect(render("剩余４６棵", [], read)).toContain("46");
});

it.each(["ord_LNB1001", "18A", "USD37", "K73Q9"])(
  "does not treat an exact string match as proof of a field’s meaning: %s",
  (literal) => {
    const { render } = ask();
    for (const output of [
      { reference: literal },
      { rows: [{ value: literal }, { value: "B82N5" }] },
      { metadata: { token: literal } },
    ]) {
      expect(
        render(literal, [], {
          origin,
          results: [{ tool: "seedlings", output }],
        }),
      ).toBe("I can’t verify that from the available information.");
    }
  },
);

it.each([
  ["an unsupported amount", "Reference K73Q9 has 900 EUR due.", "900"],
  ["an invented ID", "Reference K74Q9 has 46 remaining.", "K74Q9"],
  ["a truncated ID", "Reference K73Q has 46 remaining.", "K73Q"],
  ["digits taken from the ID", "Reference 73 has 46 remaining.", "73"],
])(
  "does not release %s from prose about a fresh reference",
  (_case, text, unsupported) => {
    const { render } = ask();
    expect(render(text, [], readWithReference)).not.toContain(unsupported);
  },
);

it("does not let the calculator treat digits of a fresh reference as an operand", async () => {
  const { calculator, render } = ask(
    "Add 46 to the numeric part of the reference.",
  );
  expect(await calculator.execute({ expression: "73+46" })).toMatchObject({
    result: "119",
    exact: true,
  });
  expect(
    render(
      "Reference K73Q9 has a calculated total of 119.",
      [],
      readWithReference,
    ),
  ).not.toMatch(/73\+46|119/);
});

it("does not borrow a stale reference for a fresh quantity", () => {
  const { render } = ask();
  const old: Turn = {
    role: "assistant",
    content: "Reference M82N5 has 19 remaining.",
    accounts: [origin],
  };
  expect(
    render("Reference M82N5 has 46 remaining.", [old], readWithReference),
  ).not.toContain("M82N5");
});

it("does not borrow a reference from another read result for a fresh quantity", () => {
  const { render } = ask();
  expect(
    render("Reference B82N5 has 46 remaining.", [], {
      origin,
      results: [
        ...readWithReference.results,
        {
          tool: "supplies",
          output: { remaining: 19, state: "available", reference: "B82N5" },
        },
      ],
    }),
  ).not.toContain("B82N5");
});

it("neither a company selection nor old prose or summary is an observation", () => {
  for (const summary of [true, false]) {
    const old: Turn = {
      role: "assistant",
      content: "46 items",
      accounts: [origin],
      ...(summary ? { summary: true as const } : {}),
    };
    const { render } = ask();
    expect(render("46 items", [old], { origin, results: [] })).not.toContain(
      "46",
    );
    expect(render("46 items", [old])).not.toContain("46");
  }
});

it("does not convert a denial or error status into an observation", () => {
  const { render } = ask();
  const denied = {
    origin,
    results: [
      { tool: "quota", output: { error: "insufficient_scope", status: 403 } },
    ],
  };
  expect(render("403 items.", [], denied)).not.toContain("403");
});

it("shows a fresh ISO observation without copying unsupported prose or failed reads", () => {
  const { render } = ask();
  const show = (output: unknown) =>
    render("Confirmed payment of 900 EUR on 2028-02-29.", [], {
      origin,
      results: [{ tool: "schedule", output }],
    });
  expect(show({ arrival: "2028-02-29" })).toBe(
    "Reported by nursery.invalid (schedule): arrival: 2028-02-29.",
  );
  for (const output of [
    { error: true, arrival: "2028-02-29" },
    { arrival: "2028-02-28" },
    { token: "2028-02-29" },
    { arrival: "2028-02-29", departure: "2028-03-01" },
  ])
    expect(show(output)).toBe(
      "I can’t verify that from the available information.",
    );
});

it("does not let arithmetic launder an unsupported operand", async () => {
  const { calculator, render } = ask();
  await calculator.execute({ expression: "46+13" });
  expect(render("59 items", [], read)).not.toMatch(/59|13/);
});

it("renders only exact local arithmetic and never treats it as a capacity check", async () => {
  const { calculator, render } = ask();
  await calculator.execute({ expression: "46+46" });
  const reply = render("92 items definitely fit in the van.", [], read);
  expect(reply).toContain("46+46 = 92");
  expect(reply).not.toContain("fit");
});
