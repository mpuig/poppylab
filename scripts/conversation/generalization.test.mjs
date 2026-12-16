import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { execPath } from "node:process";
import { test } from "node:test";
import { fileURLToPath, URL } from "node:url";

const script = fileURLToPath(new URL("./generalization.mjs", import.meta.url));
const run = (...args) =>
  spawnSync(execPath, [script, ...args], { encoding: "utf8", timeout: 70_000 });

test("generalization emits a deterministic structural report", () => {
  const first = run();
  const second = run();
  for (const result of [first, second]) {
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.equal(result.stderr, "");
  }
  assert.equal(second.stdout, first.stdout);
  const report = JSON.parse(first.stdout);
  assert.equal(report.schemaVersion, 1);
  assert.equal(report.mode, "offline");
  assert.equal(report.passed, true);
  assert.equal(report.coverage.sectors.length, 11);
  assert.ok(report.coverage.languages.length >= 10);
  const turns = report.sessions.flat();
  const blocked = turns.find((turn) => turn.id === "block-stale-disclosure");
  assert.equal(blocked.status, 400);
  assert.deepEqual(blocked.contacts, []);
  assert.deepEqual(blocked.stages, []);
});

test("generalization rejects arguments without starting a replay", () => {
  const result = run("--live");
  assert.ifError(result.error);
  assert.equal(result.status, 1);
  assert.deepEqual(JSON.parse(result.stdout), {
    schemaVersion: 1,
    mode: "offline",
    passed: false,
    error: "unexpected-arguments",
  });
});
