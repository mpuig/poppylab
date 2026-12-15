import assert from "node:assert/strict";
import test from "node:test";
import { architectureReport } from "./architecture.mjs";
import { runtimeReplay } from "./intelligence.mjs";

const evidence = runtimeReplay("architecture");
const copy = () => globalThis.structuredClone(evidence);
test("pairs two frozen scripts, distinguishes routing fallback and checks runtime effects", () => {
  const report = architectureReport(evidence);
  assert.equal(report.providerRequests, 0);
  assert.equal(report.modelAccuracy, null);
  for (const { results } of Object.values(report.chat)) {
    const [current, jev, defer, native, extended] = results;
    for (const row of results) {
      assert.deepEqual(row.failures, []);
      assert.equal(row.total, row.gpt + row.stages.jev);
      assert.equal(row.invoked, row.requested);
      assert.equal(row.reads, current.reads);
      assert.equal(row.posts, current.posts);
      assert.ok(!("trace" in row));
    }
    assert.ok(jev.gpt < current.gpt);
    assert.equal(defer.gpt, current.gpt);
    assert.ok(defer.total > current.total);
    assert.equal(native.stages.routing + native.stages.reading, 0);
    assert.equal(extended.stages.summary, 0);
  }
  const { banks, proposal } = report.chat;
  assert.equal(banks.results[3].stages.summary, 1);
  assert.deepEqual(banks.results[3].proposalOffered, []);
  assert.deepEqual(
    proposal.results[0].proposalOfferedWithoutPost,
    [2, 5, 7, 8, 10],
  );
  assert.deepEqual(
    proposal.results[3].proposalOfferedWithoutPost,
    [5, 6, 7, 8, 10],
  );
  assert.ok(banks.results[4].bytes > banks.results[3].bytes);
  assert.deepEqual(
    proposal.results[0].contactWithoutBusinessCall,
    [5, 7, 8, 10],
  );
  assert.deepEqual(proposal.results[3].contactWithoutBusinessCall, []);
  assert.deepEqual(proposal.results[3].questionDifferences, [5, 6, 7, 8, 10]);
  assert.deepEqual(
    report.controls.map((c) => [c.posts, c.revision]),
    [
      [0, null],
      [1, "r1"],
      [0, "r1"],
      [1, "r2"],
    ],
  );
});
test("scores wrong account, duplicate preparation, stale card and missing tool invocation separately", () => {
  const input = copy();
  const { turns } = input.runs.find(
    (r) => r.scenario === "proposal" && r.variant === "native",
  );
  turns[1].reads = ["https://aster.example"];
  turns[2].posts.push(turns[2].posts[0]);
  turns[3].operation.revision = "r1";
  turns[4].invoked = [];
  const result = architectureReport(input, true).chat.proposal.results[3];
  assert.deepEqual(result.failures, [
    { index: 2, missed: ["reads"] },
    { index: 3, missed: ["preparations"] },
    { index: 4, missed: ["state"] },
    { index: 5, missed: ["toolTrace"] },
  ]);
  assert.equal(result.trace.length, 10);
});
test("fails closed on incomplete or changed inputs and unauthorized contact", () => {
  for (const mutate of [
    (x) => x.runs.pop(),
    (x) => (x.runs[0] = x.runs[1]),
    (x) => (x.runs[0].digest = "changed"),
    (x) => x.runs[0].turns.reverse(),
    (x) => x.controls[0].transport++,
    (x) => x.controls[1].dispatches++,
    (x) => x.runs[0].turns[0].requests[0].requested.push("send_approval"),
  ]) {
    const input = copy();
    mutate(input);
    assert.throws(
      () => architectureReport(input),
      /Invalid architecture replay/,
    );
  }
});
