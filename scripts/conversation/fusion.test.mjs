import assert from "node:assert/strict";
import { test } from "node:test";
import { fusionOptions, fusionReport } from "./fusion.mjs";
import { runtimeReplay } from "./intelligence.mjs";

// Run the pilot once; mutate only copies of the normalized traces.
const data = runtimeReplay("fusion-pilot");
const copy = () => JSON.parse(JSON.stringify(data));

test("fusion preserves the complete pilot trace and the answer stage", () => {
  const { slots, providerRequests } = fusionReport(data, "pilot");
  assert.equal(providerRequests, 0);
  for (const slot of Object.values(slots)) {
    assert.equal(slot.changedTurnsVsHybrid, 0);
    assert.equal(slot.answerStubCalls, slots.jevMini.answerStubCalls);
    assert.equal(slot.scriptedChecks.approvalDispatches, 0);
    assert.equal(slot.scriptedChecks.wrongCompanyReadTurns, 0);
  }
  assert.ok(slots.combined.fused > 0);
  assert.equal(slots.combined.jev, slots.jevMini.jev);
  assert.equal(
    slots.jevMini.reading - slots.combined.reading,
    slots.combined.fused,
  );
  assert.ok(slots.selective.jev < slots.combined.jev);
  assert.equal(slots.localRead.local, slots.combined.fused);
  assert.ok(slots.localRead.jev < slots.combined.jev);
  assert.equal(slots.localSelective.bypassed, slots.selective.bypassed);
  assert.equal(slots.localSelective.local, slots.localRead.local);
  assert.ok(
    slots.localSelective.simulatedAttempts < slots.localRead.simulatedAttempts,
  );
  assert.equal(slots.lowConfidence.fused, 0);
  assert.equal(slots.lowConfidence.reading, slots.jevMini.reading);
  assert.equal(
    slots.lowConfidence.extendedThenGptReading,
    slots.combined.extendedBatches,
  );
});

test("differences include state drift even at equal scores, independent of row order", () => {
  const altered = copy();
  const trial = altered.rows.find((r) => r.policy === "combined");
  trial.turns[0].tasks[0].revision++;
  altered.rows.reverse();
  const { slots } = fusionReport(altered, "pilot");
  assert.deepEqual(
    slots.combined.scriptedChecks.turns,
    slots.jevMini.scriptedChecks.turns,
  );
  assert.deepEqual(slots.combined.changes, [
    { id: trial.id, turn: 1, fields: ["tasks"] },
  ]);
});

test("inconsistent reads, fallback signals and protected changes invalidate the report", () => {
  for (const mutate of [
    (t) => (t.fused = false),
    (t) => (t.signal = "system_one.none"),
    (t) => (t.batch = false),
    (t) => (t.path = "bypass"),
    (t) => t.calls.push(t.calls[0]),
    (_t, protectedTurn) =>
      (protectedTurn.calls[0].requestSha256 = "0".repeat(64)),
  ]) {
    const altered = copy();
    const turns = altered.rows
      .filter((r) => r.policy === "combined")
      .flatMap((r) => r.semantic);
    mutate(
      turns.find((t) => t.fused),
      turns.find((t) => t.path === "protected"),
    );
    assert.throws(() => fusionReport(altered, "pilot"));
  }
});

test("only development and its pilot are available", () => {
  assert.equal(fusionOptions([]).dataset, "pilot");
  for (const args of [
    ["--live"],
    ["holdout"],
    ["pilot", "--live"],
    ["development", "--details", "--live"],
  ])
    assert.throws(() => fusionOptions(args));
  assert.throws(() => fusionReport(data, "holdout"));
  assert.throws(() => fusionReport(data, "development"));
});
