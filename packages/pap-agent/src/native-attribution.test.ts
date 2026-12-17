import { expect, it } from "vitest";
import { connected } from "./company-fixture";
import { rememberEvidence } from "./native-evidence";
import { grounding } from "./native-grounding";
import type { Run } from "./run-types";
import { modelTurns } from "./session-memory";
import { recordTurn } from "./transcript";

function scenario() {
  const run: Run = {
    visitor: "test-visitor",
    expires: Date.now() + 60_000,
    calls: 0,
    busy: false,
    connections: [],
    history: [],
  };
  function observe(
    name: string,
    output: Record<string, unknown>,
    text: string,
  ) {
    const origin = `https://${name}.invalid`;
    const at = {
      ...connected(origin, name, "poppy:read"),
      incarnation: `connection-${name}`,
      companyAccount: `account-${name}`,
      consentVersion: 1,
    };
    run.connections.push(at);
    const results = [{ tool: "observe", output }];
    const answer = grounding(run, "Read it").render(text, modelTurns(run), {
      origin,
      results,
    });
    recordTurn(run, at, "Read it", answer);
    rememberEvidence(run, at, results);
    return answer;
  }
  return { run, observe };
}

it("renders the actual origin, field and currency, not the proposed labels", () => {
  const { observe } = scenario();
  const answer = observe(
    "first",
    { available: 1200, currency: "EUR" },
    "Second owes 1200 USD.",
  );
  expect(answer).toContain("first.invalid");
  expect(answer).toContain("available");
  expect(answer).toContain("1200 EUR");
  expect(answer).not.toMatch(/Second|owes|USD/);
});

it("does not accept a permutation of two independently valid quantities after serialization", () => {
  const { run, observe } = scenario();
  observe("first", { available: 1200, currency: "EUR" }, "1200 EUR.");
  observe("second", { available: 850, currency: "USD" }, "850 USD.");
  const saved: Run = JSON.parse(JSON.stringify(run));
  const answer = grounding(saved, "Recall both").render(
    "First: 850 EUR. Second: 1200 USD.",
    modelTurns(saved),
  );
  expect(answer).not.toMatch(/850 EUR|1200 USD/);
  expect(answer).toMatch(/first\.invalid[^\n]*1200 EUR/);
  expect(answer).toMatch(/second\.invalid[^\n]*850 USD/);
});

it("cannot borrow a scalar from another Company for a selected calculation", async () => {
  const { run, observe } = scenario();
  observe("first", { quota: 42 }, "42");
  observe("second", { quota: 19 }, "19");
  const double = async (amount: number) => {
    const check = grounding(run, "Double the last quota here");
    await check.calculator.execute({ expression: `${amount}+${amount}` });
    return check.render(String(amount * 2), modelTurns(run), {
      origin: "https://second.invalid",
      results: [],
    });
  };
  expect(await double(42)).not.toMatch(/42|84/);
  expect(await double(19)).toContain("19+19 = 38");
});

it("does not flatten units from different services into arithmetic operands", async () => {
  const { run, observe } = scenario();
  observe("first", { mass: 42, unit: "kg" }, "42 kg.");
  observe("second", { duration: 19, unit: "min" }, "19 min.");
  const check = grounding(run, "Combine the readings");
  await check.calculator.execute({ expression: "42+19" });
  expect(check.render("61 kg.", modelTurns(run))).not.toContain("61");
});

it("refuses numbers from structured records without an unambiguous field mapping", () => {
  const { observe } = scenario();
  const answer = observe(
    "orchard",
    { harvested: 38, remaining: 12, unit: "kg" },
    "Harvested 12 kg, remaining 38 kg.",
  );
  expect(answer).not.toContain("Harvested 12 kg");
});
