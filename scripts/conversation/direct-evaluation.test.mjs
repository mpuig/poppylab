import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import process from "node:process";
import { test } from "node:test";
import { fileURLToPath, URL } from "node:url";
function invoke(...args) {
  const child = spawnSync(
    process.execPath,
    [
      fileURLToPath(new URL("./direct-evaluation.mjs", import.meta.url)),
      ...args,
    ],
    { encoding: "utf8", timeout: 5000 },
  );
  return { status: child.status, report: JSON.parse(child.stdout) };
}
test("the paired preregistration is intact and plan mode makes no accuracy claim", () => {
  const { status, report } = invoke("--plan");
  assert.equal(status, 0);
  assert.equal(report.evaluated, false);
  assert.equal(report.authorizedUSD, 0);
  assert.equal(report.modelAccuracy, null);
  assert.equal(report.turnsPerArm, 36);
  assert.equal(report.selectedPerArm, 18);
  assert.equal(report.dialogsPerArm, 6);
  assert.equal(report.languages.length, 12);
});
test("the paired CLI rejects live and extra arguments before replay", () => {
  for (const args of [["--live"], ["--plan", "--live"], ["--plan", "--plan"]]) {
    assert.deepEqual(invoke(...args), {
      status: 1,
      report: { passed: false, error: "unexpected-arguments" },
    });
  }
});
