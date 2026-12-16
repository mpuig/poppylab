import { expect, it } from "vitest";
import { grounding } from "./native-grounding";
import type { Run, Turn } from "./run-types";

const origin = "https://nursery.invalid";
const ask = () =>
  grounding(
    { history: [], connections: [], language: "en" } as unknown as Run,
    "Check availability.",
  );
const read = {
  origin,
  results: [{ tool: "seedlings", output: { remaining: 46 } }],
};

it("renders an attributed scalar rather than attaching model-authored conclusions", () => {
  const { render } = ask();
  expect(
    render("46 available, so your entire request can be filled.", [], read),
  ).toBe("Reported by nursery.invalid (seedlings): 46.");
  expect(render("Available: 46 or 47.", [], read)).not.toMatch(/46|47/);
  expect(render("剩余４６棵", [], read)).toContain("46");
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
