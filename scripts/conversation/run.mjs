import process from "node:process";
import { createHash } from "node:crypto";
import { allArms, runBenchmark, summarize } from "./benchmark.mjs";
import { classifierInput, thresholds } from "./classifiers.mjs";
import { fixtures } from "./fixtures.mjs";
import { liveProvider } from "./providers.mjs";

const usage =
  "Usage: node scripts/conversation/run.mjs [--live | --live-jev-only] [--repeats N]";

function options(args) {
  let mode = "offline";
  let repeats = 1;
  for (let i = 0; i < args.length; i++) {
    if (["--live", "--live-jev-only"].includes(args[i]) && mode === "offline")
      mode = args[i].slice(2);
    else if (args[i] === "--repeats" && /^[1-9]\d?$/.test(args[i + 1] ?? ""))
      repeats = Number(args[++i]);
    else throw new Error(usage);
  }
  return { mode, repeats };
}

function readModel(modelVar, defaultModel, keyVar) {
  const key = process.env[keyVar]?.trim();
  if (!key) throw new Error(`Missing ${keyVar}; no requests sent.`);
  return {
    model: process.env[modelVar]?.trim() || defaultModel,
    key,
  };
}

async function main(args) {
  if (args.length === 1 && args[0] === "--help") {
    process.stdout.write(`${usage}\n`);
    return;
  }
  const { mode, repeats } = options(args);
  const fixtureSha256 = createHash("sha256")
    .update(JSON.stringify(fixtures))
    .digest("hex");
  const classifierSha256 = createHash("sha256")
    .update(
      JSON.stringify(
        allArms.map((arm) =>
          fixtures.map((fixture) =>
            ["readiness", "approval", "routing"].map((task) =>
              classifierInput(arm, task, fixture),
            ),
          ),
        ),
      ),
    )
    .digest("hex");
  const manifest = {
    schemaVersion: 1,
    mode,
    fixtureSha256,
    classifierSha256,
    fixtureCount: fixtures.length,
    thresholds,
  };
  if (mode === "offline") {
    process.stdout.write(
      `${JSON.stringify({ ...manifest, status: "not-run", reason: "Offline: no provider requests and no measured scores" }, null, 2)}\n`,
    );
    return;
  }
  const arms =
    mode === "live" ? allArms : allArms.filter((arm) => arm !== "baseline");
  const jev = readModel("TYPESAFE_MODEL", "jev-latest", "TYPESAFE_API_KEY");
  const openai =
    mode === "live"
      ? readModel("OPENAI_MODEL", "gpt-4.1-mini-2025-04-14", "OPENAI_API_KEY")
      : null;
  const timeoutMs = 10_000;
  const rows = await runBenchmark({
    arms,
    repeats,
    infer: liveProvider({ jev, openai, timeoutMs }),
  });
  const report = {
    ...manifest,
    status: "run",
    repeats,
    timeoutMs,
    requestedModels: {
      jev: jev.model,
      ...(openai ? { openai: openai.model } : {}),
    },
    summary: summarize(rows),
    rows,
  };
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  if (
    !rows.some(
      (row) => Object.keys((row.fallback ?? row.primary).decisions).length,
    )
  )
    process.exitCode = 1;
}

try {
  await main(process.argv.slice(2));
} catch (error) {
  process.stderr.write(
    `${error.message === usage || /^Missing (TYPESAFE|OPENAI)_API_KEY; no requests sent\.$/.test(error.message) ? error.message : "Benchmark failed unexpectedly."}\n`,
  );
  process.exitCode = 1;
}
