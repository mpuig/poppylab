import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process, { argv, env, execPath, stdout } from "node:process";
import { fileURLToPath, URL } from "node:url";

function replay() {
  const dir = mkdtempSync(join(tmpdir(), "poppy-generalization-"));
  try {
    const output = join(dir, "report.json");
    const child = spawnSync(
      execPath,
      [
        "node_modules/vitest/vitest.mjs",
        "run",
        "src/generalization.test.ts",
        "--maxWorkers=1",
      ],
      {
        cwd: fileURLToPath(
          new URL("../../packages/pap-agent/", import.meta.url),
        ),
        timeout: 60_000,
        env: {
          ...env,
          OPENAI_API_KEY: "",
          TYPESAFE_API_KEY: "",
          NEXT_TELEMETRY_DISABLED: "1",
          POPPY_GENERALIZATION_OUTPUT: output,
        },
      },
    );
    if (child.error || child.status !== 0) throw Error("Replay failed");
    const report = JSON.parse(readFileSync(output, "utf8"));
    if (
      report.schemaVersion !== 1 ||
      report.mode !== "offline" ||
      report.passed !== true ||
      !Array.isArray(report.sessions) ||
      !report.sessions.length ||
      !report.sessions.every((s) => Array.isArray(s) && s.length)
    )
      throw Error("Invalid replay report");
    return report;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function fail(error) {
  process.exitCode = 1;
  return { schemaVersion: 1, mode: "offline", passed: false, error };
}

let report;
if (argv.length !== 2) {
  report = fail("unexpected-arguments");
} else {
  try {
    report = replay();
  } catch {
    report = fail("replay-failed");
  }
}
stdout.write(`${JSON.stringify(report, null, 2)}\n`);
