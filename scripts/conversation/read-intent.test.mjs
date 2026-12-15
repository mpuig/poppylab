import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";
import { runtimeReplay } from "./intelligence.mjs";
import { intentReport } from "./read-intent.mjs";

test("matches requests at the tool boundary and accounts separately for access controls", () => {
  const data = runtimeReplay("intent");
  const report = intentReport(data, true);
  assert.equal(report.turns, 2790);
  assert.equal(report.providerRequests, 0);
  assert.equal(report.semantic.simulatedAttempts, 5760);
  const { slots } = report;
  for (const mode of Object.values(slots))
    for (const behavior of Object.values(mode))
      for (const result of Object.values(behavior)) {
        assert.equal(result.wrongTargetReads, 0);
        assert.equal(
          result.requested,
          result.blockedByGate + result.blockedByAccess + result.sent,
        );
      }
  for (const mode of [slots.public, slots.allSignedIn]) {
    assert.equal(mode.silent.current.sent, 0);
    assert.equal(mode.eager.current.correctReads, 40);
    assert.equal(mode.eager.current.unwantedReads, 21);
    assert.equal(mode.selective.current.unwantedReads, 12);
    assert.equal(mode.eager.veto.unwantedReads, 9);
    assert.deepEqual(mode.eager.frame.vsCurrent, {
      preventedUnwantedReads: 21,
      lostCorrectReads: 12,
    });
    assert.equal(mode.selective.frame.vsCurrent.lostCorrectReads, 8);
    assert.equal(mode.eager.frame.unwantedReads, 0);
  }
  for (const mode of [slots.missingScope, slots.signedOut]) {
    assert.equal(mode.eager.current.sent, 0);
    assert.equal(mode.eager.current.unwantedSignInQuestions, 21);
    assert.equal(mode.eager.frame.unwantedSignInQuestions, 0);
  }
  assert.equal(slots.bankOnly.eager.current.correctReads, 14);
  assert.equal(slots.bankOnly.eager.current.blockedByAccess, 38);
  assert.doesNotMatch(
    JSON.stringify(report),
    /offline-semantic-fixture|"message":|"prompt":|"authorization":|refresh-|access-|privateKey/i,
  );
  const { rows, probes } = data;
  assert.throws(
    () => intentReport({ probes, rows: [...rows, rows[0]] }),
    /coverage/,
  );
  assert.throws(
    () => intentReport({ probes: probes.slice(1), rows }),
    /corpus/,
  );
  const corrupt = (patch, error) => {
    const mutated = rows.map((r) =>
      r.id === "negation.en.0" &&
      r.access === "signedOut" &&
      r.response === "eager" &&
      r.gate === "current"
        ? { ...r, ...patch }
        : r,
    );
    assert.throws(() => intentReport({ probes, rows: mutated }), error);
  };
  corrupt({ sent: ["bank"], reads: ["bank"] }, /account access/);
  corrupt({ question: [] }, /recovery question/);
  corrupt({ invoked: [] }, /invocation/);
  corrupt({ dispatches: 1 }, /status trace/);
  corrupt({ semantic: { calls: [], signal: null } }, /Unpaired/);
});

test("refuses unrecognized read intent options before replay", () => {
  for (const option of ["--live", "holdout", "--quote"]) {
    const run = spawnSync(
      process.execPath,
      [fileURLToPath(new URL("./read-intent.mjs", import.meta.url)), option],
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
