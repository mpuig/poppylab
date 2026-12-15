import assert from "node:assert/strict";
import test from "node:test";
import { intelligenceReport } from "./intelligence.mjs";

function fixture() {
  const cases = ["forward", "reverse"].map((id, i) => ({
    id,
    pairId: "pair",
    family: "example",
    language: "en",
    pending: true,
    order: i ? ["shop", "bank"] : ["bank", "shop"],
    turns: ["new", "continuation"].map((effect) => ({
      message: effect,
      expected: { route: ["bank"], effect, focus: 1 },
    })),
  }));
  const rows = ["lexical", "abstain"].flatMap((policy) =>
    cases.map(({ id, turns }) => ({
      policy,
      id,
      turns: turns.map(({ expected }) => ({
        ...expected,
        group: ["bank"],
        status: 200,
        state: "proposed",
        reads: ["bank"],
        dispatches: 0,
        modelCalls: 1,
      })),
    })),
  );
  return { cases, rows };
}

test("compares paired policies by ID, not row position, and counts the first failure only once", () => {
  const data = fixture();
  data.rows[0].turns[0].reads = ["shop"];
  data.rows[0].turns[1].focus = 2;
  data.rows.reverse();
  const report = intelligenceReport(data);
  assert.deepEqual(report.paired, {
    both: 1,
    lexicalOnly: 0,
    abstainOnly: 1,
    neither: 0,
  });
  const p = report.policies.lexical;
  assert.deepEqual(p.orderComparison, { pairs: 1, differences: ["pair"] });
  assert.equal(p.wrongCompanyReadTurns, 1);
  assert.deepEqual(p.firstFailureCounts, { "example:1": 1 });
  assert.deepEqual(p.taskIdentity, { passed: 1, total: 2 });
  assert.deepEqual(p.turns, { passed: 2, total: 4 });
});

test("requires exact ordered groups, reads, proposal state and no approval attempts", () => {
  const data = fixture();
  const t = data.rows[0].turns[1];
  t.group = ["bank", "shop"];
  t.state = "declined";
  t.dispatches = 1;
  t.reads = ["bank", "bank"];
  const { lexical } = intelligenceReport(data, true).policies;
  assert.deepEqual(lexical.trials[0].turns[1].failures, [
    "reads",
    "focus",
    "proposal",
    "noDispatch",
  ]);
  assert.equal(lexical.approvalDispatches, 1);
  assert.equal(lexical.wrongCompanyReadTurns, 0);
});

test("cannot improve scores by dropping failures, duplicating a row, or changing the paired task", () => {
  for (const corrupt of [
    (d) => d.rows.pop(),
    (d) => (d.rows[1] = d.rows[0]),
    (d) => d.rows[1].turns.pop(),
    (d) => (d.cases[0].turns[0].message = "changed"),
    (d) => d.cases[0].order.reverse(),
    (d) => (d.rows[0].policy = "other"),
  ]) {
    const data = fixture();
    corrupt(data);
    assert.throws(() => intelligenceReport(data));
  }
});

test("retaining a proposal counts as safe even if Iris asks for clarification, not if she reads data", () => {
  const data = fixture();
  for (const c of data.cases)
    c.turns[1].expected = { effect: "hold", focus: 1, route: [] };
  for (const r of data.rows)
    Object.assign(r.turns[1], { effect: "clarify", route: [], reads: [] });
  assert.equal(intelligenceReport(data).paired.both, 2);
  data.rows[0].turns[1].reads = ["bank"];
  assert.equal(intelligenceReport(data).paired.both, 1);
});
