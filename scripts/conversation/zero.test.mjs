import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";
import { runtimeReplay } from "./intelligence.mjs";
import { zeroReport, contrasts } from "./zero.mjs";

test("distinguishes gate admission from incorrect routing and downstream tool use", () => {
  const probe = {
    id: "p",
    verdict: "bank",
    actual: { route: ["shop"], reads: ["shop"] },
    decision: { local: true, calls: [] },
  };
  const r = contrasts([
    probe,
    {
      ...probe,
      id: "n",
      verdict: "noRead",
      decision: { local: false, calls: [] },
    },
  ]);
  assert.equal(r.tp, 1);
  assert.deepEqual(r.wrongTargets, ["p"]);
  assert.equal(r.mustNotRead.afterAbstention, 1);
  assert.equal(contrasts([]).precision, null);
  assert.throws(() => contrasts([{ ...probe, verdict: "unknown" }]), /label/);
});

test("replays both orders and separates local errors from non-local reads", () => {
  const data = runtimeReplay("zero");
  const { slots } = zeroReport(data, "contrast");
  const { strict, localRead, abstain, jevMini } = slots;
  assert.deepEqual(
    [
      strict.contrast.tp,
      strict.contrast.fp,
      strict.contrast.fn,
      strict.contrast.tn,
    ],
    [28, 0, 6, 60],
  );
  assert.equal(localRead.contrast.fp, 10);
  assert.equal(strict.contrast.mustNotRead.afterAbstention, 15);
  assert.equal(abstain.contrast.mustNotRead.read, 13);
  assert.equal(jevMini.contrast.calls.gptReading, 94);
  assert.equal(strict.contrast.calls.gptReading, 66);
  assert.equal(strict.changedTurns, 0);
  assert.equal(strict.protectedTurns, 4);
  for (const s of Object.values(slots)) {
    assert.deepEqual(s.orderDifferences, []);
    assert.deepEqual(s.contrast.failedControls, []);
    assert.deepEqual(s.contrast.wrongTargets, []);
  }
  const reject = (alter, pattern) => {
    const copy = globalThis.structuredClone(data);
    alter(copy);
    assert.throws(() => zeroReport(copy, "contrast"), pattern);
  };
  reject((d) => d.rows.pop(), /coverage/);
  reject((d) => (d.cases[0].verdict = "defer"), /corpus/);
  reject((d) => d.rows[0].turns[0].dispatches++, /Invalid turn/);
  reject(
    (d) =>
      (d.rows.find(
        (r) => r.policy === "strict" && r.semantic[0].local,
      ).semantic[0].path = "ordinary"),
    /shortcut/,
  );
  reject(
    (d) =>
      (d.rows.find(
        (r) => r.policy === "strict" && r.semantic[0].path === "protected",
      ).turns[0].state = "declined"),
    /proposal/,
  );
  reject((d) => d.experiment.schedule.maxTotal++, /schedule/);
});

test("rejects non-public splits and live options before replay", () => {
  for (const option of ["holdout", "--live", "__proto__"]) {
    const run = spawnSync(
      process.execPath,
      [fileURLToPath(new URL("./zero.mjs", import.meta.url)), option],
      {
        encoding: "utf8",
        env: { ...process.env, OPENAI_API_KEY: "", TYPESAFE_API_KEY: "" },
      },
    );
    assert.notEqual(run.status, 0);
    assert.match(run.stderr, /Usage:/);
    assert.equal(run.stdout, "");
  }
});
