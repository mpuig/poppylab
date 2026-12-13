import assert from "node:assert/strict";
import { test } from "node:test";
import { prepareReadContext, scenarios, trial } from "./experiment.mjs";

for (const scenario of scenarios) {
  test(`${scenario.name}: speculative preparation preserves the control result`, async () => {
    const control = await trial(scenario, false);
    const speculative = await trial(scenario, true);
    assert.equal(control.outcome, scenario.outcome);
    assert.equal(speculative.outcome, scenario.outcome);
    assert.equal(speculative.context, control.context);
    if (scenario.outcome === "fallback") {
      assert.equal(speculative.preparation, "reused");
      assert.equal(control.preparation, "on-demand");
      assert.ok(speculative.context);
    } else {
      assert.equal(speculative.preparation, "discarded");
      assert.equal(control.preparation, "skipped");
      assert.equal(speculative.context, undefined);
    }
  });
}

test("prepareReadContext caps work and copies only allowed fields", () => {
  const text = "x".repeat(10_000);
  const entry = {
    origin: text,
    name: text,
    kind: text,
    connected: false,
    topics: Array(100).fill(text),
    capabilities: Array(100).fill(text),
    ignored: "private",
  };
  const prepared = JSON.parse(prepareReadContext(text, Array(100).fill(entry)));
  assert.equal(prepared.message.length, 512);
  assert.equal(prepared.companies.length, 16);
  const first = prepared.companies[0];
  assert.equal(first.origin.length, 128);
  assert.equal(first.name.length, 80);
  assert.equal(first.kind.length, 40);
  assert.deepEqual(first.topics, Array(12).fill(text.slice(0, 80)));
  assert.deepEqual(first.capabilities, first.topics);
  assert.ok(!Object.hasOwn(first, "ignored"));
});
