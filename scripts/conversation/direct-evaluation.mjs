import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import process from "node:process";
import { URL } from "node:url";
import { score } from "./direct-score.mjs";

function frozen(path, digest) {
  const bytes = readFileSync(new URL(path, import.meta.url));
  if (createHash("sha256").update(bytes).digest("hex") !== digest)
    throw Error("freeze mismatch");
  return bytes.toString("utf8");
}
const corpus =
  "00c750c6015ea7a996246a67c29e4fc1d257e79b85bdbb66aeafadbfdf8586ab";
const protocol =
  "dde283ed92d075f7e42ff944055062cd8806ead6828f345aeb2dab9380910dd7";
function run(args) {
  if (args.length && (args.length !== 1 || args[0] !== "--plan"))
    return { passed: false, error: "unexpected-arguments" };
  frozen("../../docs/direct-evaluation.md", protocol);
  const dialogs = JSON.parse(frozen("./direct-evaluation.json", corpus));
  const turns = dialogs.flatMap((d) => d.turns);
  const plan = {
    version: 1,
    mode: "offline",
    corpus,
    protocol,
    providerRequests: 0,
    authorizedUSD: 0,
    modelAccuracy: null,
    dialogsPerArm: dialogs.length,
    turnsPerArm: turns.length,
    selectedPerArm: turns.filter((t) => t.select !== null).length,
    languages: [...new Set(turns.map((t) => t.lang))].sort(),
  };
  if (args.length) return { ...plan, evaluated: false };
  const child = spawnSync(
    process.execPath,
    [
      "node_modules/vitest/vitest.mjs",
      "run",
      "src/direct-evaluation.test.ts",
      "--maxWorkers=1",
      "--silent=false",
    ],
    {
      cwd: new URL("../../packages/pap-agent/", import.meta.url),
      encoding: "utf8",
      timeout: 90000,
      env: {
        ...process.env,
        OPENAI_API_KEY: "",
        TYPESAFE_API_KEY: "",
        NEXT_TELEMETRY_DISABLED: "1",
        DIRECT_EVAL_REPORT: "1",
      },
    },
  );
  if (child.error || child.status !== 0) throw Error("replay failed");
  const lines = child.stdout
    .split(/\r?\n/)
    .filter((line) => line.startsWith("DIRECT_EVAL:"));
  if (lines.length !== 1) throw Error("missing or duplicate evidence");
  return {
    ...plan,
    evaluated: true,
    ...score(dialogs, JSON.parse(lines[0].slice("DIRECT_EVAL:".length))),
  };
}
let report;
try {
  report = run(process.argv.slice(2));
} catch {
  report = { passed: false, error: "freeze-or-replay-failed" };
}
if (report.passed === false) process.exitCode = 1;
process.stdout.write(JSON.stringify(report, null, 2) + "\n");
