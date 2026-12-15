/** A2: seven paired semantic slots. There is deliberately no live transport. */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import process from "node:process";
import console from "node:console";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual as equal } from "node:util";
import { pairedRuns, runtimeReplay, summarize } from "./intelligence.mjs";
import { estimate, ledger, parsePricing } from "./comparison.mjs";

const digest = (v) =>
  createHash("sha256").update(JSON.stringify(v)).digest("hex");
const integer = (v) => Number.isSafeInteger(v) && v > 0;
const providers = ["small", "advanced", "enhanced-jev"];
const keys = (obj, list) =>
  obj &&
  typeof obj === "object" &&
  !Array.isArray(obj) &&
  equal(Object.keys(obj).sort(), [...list].sort());

/** Scenario pricing, not measured consumption. Require explicit model IDs and
 * nonzero token assumptions instead of inventing token counts from bytes. */
export function quote(config, experiment, dataset) {
  if (
    !keys(config, [
      "dataset",
      "models",
      "pricing",
      "tokens",
      "maxRequests",
      "maxUsd",
    ]) ||
    config.dataset !== dataset ||
    !equal(config.models, experiment.models) ||
    !keys(config.pricing, providers) ||
    !keys(config.tokens, providers) ||
    !integer(config.maxRequests) ||
    !Number.isFinite(config.maxUsd) ||
    config.maxUsd <= 0
  )
    throw Error("Invalid quote, model or split");
  const prices = parsePricing(JSON.stringify(config.pricing));
  const perAttempt = {};
  for (const p of providers) {
    const usage = config.tokens[p];
    if ("usdPerRequest" in prices[p]) {
      if (usage !== null)
        throw Error("Flat Jev rates require null token assumptions");
    } else if (
      !keys(usage, ["inputTokens", "outputTokens"]) ||
      !integer(usage.inputTokens) ||
      !integer(usage.outputTokens)
    )
      throw Error("Expected positive uncached token assumptions");
    const usd = estimate(
      { httpOk: true, usage: usage && { ...usage, cachedInputTokens: 0 } },
      prices[p],
    );
    if (!Number.isFinite(usd) || usd <= 0)
      throw Error("Invalid request estimate");
    perAttempt[p] = usd;
  }
  const plan = experiment[dataset];
  const projectedUsd = providers.reduce(
    (n, p) => n + perAttempt[p] * plan.maxAttempts[p],
    0,
  );
  if (
    !Number.isFinite(projectedUsd) ||
    plan.maxTotal > config.maxRequests ||
    projectedUsd > config.maxUsd
  )
    throw Error(
      "Scenario exceeds request or projected USD allowance; no replay started",
    );
  return {
    scenarioSha256: digest(config),
    perAttempt,
    projectedUsdAtMaxAttempts: projectedUsd,
    assumptions: config,
  };
}

export function profile(
  rows,
  strategy,
  maxBytes,
  scenario,
  requiresReading = () => strategy.gpt !== null,
) {
  const turns = rows.flatMap((row) => {
    if (row.turns.length !== row.semantic.length)
      throw Error("Missing semantic turns");
    return row.semantic;
  });
  for (const turn of turns) {
    const { calls, signal } = turn;
    const kinds = new Set(calls.map((c) => c.kind));
    if (
      kinds.size !== calls.length ||
      requiresReading(turn) !== kinds.has("reading") ||
      kinds.has("jev") !== Boolean(signal) ||
      (signal &&
        !["system_one.company", "system_one.none", "system_one.defer"].includes(
          signal,
        ))
    )
      throw Error("Invalid or repeated semantic decision");
    if (
      signal &&
      strategy.gpt &&
      kinds.has("route") !== (signal === "system_one.defer")
    )
      throw Error("Contradictory fallback");
    for (const c of calls) {
      const model =
        c.kind === "jev"
          ? strategy.jev
            ? "enhanced-jev"
            : null
          : strategy.gpt;
      if (
        !model ||
        model !== c.inferenceArm ||
        !["reading", "route", "jev"].includes(c.kind) ||
        !integer(c.bytes) ||
        c.bytes > maxBytes ||
        !integer(c.timeoutMs) ||
        (c.kind === "jev"
          ? c.maxOutputTokens !== null
          : !integer(c.maxOutputTokens)) ||
        !/^[0-9a-f]{64}$/.test(c.requestSha256)
      )
        throw Error("Invalid attempted call");
    }
  }
  const calls = turns.flatMap((t) => t.calls);
  const count = (kind) => calls.filter((c) => c.kind === kind).length;
  const projected = scenario
    ? ledger(
        calls.map((c) => ({
          estimatedUsd: scenario.perAttempt[c.inferenceArm],
        })),
      ).totalEstimatedUsd
    : null;
  return {
    simulatedAttempts: calls.length,
    reading: count("reading"),
    route: count("route"),
    jev: count("jev"),
    jevDirect: turns.filter(
      (t) =>
        t.signal === "system_one.company" || t.signal === "system_one.none",
    ).length,
    jevDeferred: turns.filter((t) => t.signal === "system_one.defer").length,
    gptAfterDefer: turns.filter(
      (t) =>
        t.signal === "system_one.defer" &&
        t.calls.some((c) => c.kind === "route"),
    ).length,
    gptReadingAlongsideDirect: turns.filter(
      (t) =>
        t.signal &&
        t.signal !== "system_one.defer" &&
        t.calls.some((c) => c.kind === "reading"),
    ).length,
    largestBodyBytes: Math.max(0, ...calls.map((c) => c.bytes)),
    projectedUsdAtRehearsalCounts: projected,
  };
}

/** Compare actual call counts, not the number of confident Jev classifications.
 * A changed task state can change the questions on subsequent turns. */
function hybridDelta(reference, hybrid) {
  const gptDelta =
    hybrid.reading + hybrid.route - reference.reading - reference.route;
  return {
    readingDelta: hybrid.reading - reference.reading,
    routingDelta: hybrid.route - reference.route,
    gptDelta,
    jevDelta: hybrid.jev,
    totalDelta: hybrid.simulatedAttempts - reference.simulatedAttempts,
    // Equal average price per GPT call. Not a measured cost or saving.
    breakEvenJevToGptRatio:
      gptDelta < 0 && hybrid.jev > 0 ? -gptDelta / hybrid.jev : null,
  };
}

function compare(a, b) {
  const result = { both: 0, firstOnly: 0, secondOnly: 0, neither: 0 };
  a.forEach((row, i) => {
    if (row.id !== b[i]?.id) throw Error("Unpaired conversation");
    result[
      row.pass
        ? b[i].pass
          ? "both"
          : "firstOnly"
        : b[i].pass
          ? "secondOnly"
          : "neither"
    ]++;
  });
  return result;
}

export function rehearsalReport(
  { cases, rows, experiment },
  dataset,
  scenario = null,
  details = false,
) {
  if (!["pilot", "development"].includes(dataset))
    throw Error("Evaluation split is sealed");
  const plan = experiment[dataset];
  if (
    scenario &&
    !equal(scenario, quote(scenario.assumptions, experiment, dataset))
  )
    throw Error("Pricing drift");
  if (digest(cases) !== plan.corpusSha256 || plan.trialsPerArm !== cases.length)
    throw Error("Corpus drift");
  const arms = Object.keys(experiment.strategies);
  const { runs } = pairedRuns({ cases, rows }, arms);
  const slots = {};
  for (const arm of arms) {
    const selected = rows.filter((r) => r.policy === arm);
    const profileData = profile(
      selected,
      experiment.strategies[arm],
      experiment.maxBodyBytes,
      scenario,
    );
    slots[arm] = {
      ...profileData,
      scriptedChecks: summarize(runs[arm], details),
    };
  }
  const actual = Object.fromEntries(providers.map((p) => [p, 0]));
  for (const row of rows)
    for (const turn of row.semantic)
      for (const call of turn.calls) actual[call.inferenceArm]++;
  if (providers.some((p) => actual[p] > plan.maxAttempts[p]))
    throw Error("Attempt ceiling exceeded");
  // Keep costs and timings separate from order invariance of behavioral traces.
  const pairings = [
    ["abstain", "lexical"],
    ["abstain", "jev"],
    ["mini", "advanced"],
    ["mini", "jevMini"],
    ["advanced", "jevAdvanced"],
    ["jevMini", "jevAdvanced"],
  ];
  const result = {
    schema: "poppy.semantic.rehearsal.v1",
    mode: "offline-scripted",
    dataset,
    plan,
    experimentSha256: digest(experiment),
    models: experiment.models,
    providerRequests: 0,
    measuredLatencyMs: null,
    providerUsage: null,
    simulatedAttempts: actual,
    projectedUsdAtRehearsalCounts: scenario
      ? providers.reduce(
          (total, p) => total + actual[p] * scenario.perAttempt[p],
          0,
        )
      : null,
    hybridMinusGpt: {
      mini: hybridDelta(slots.mini, slots.jevMini),
      advanced: hybridDelta(slots.advanced, slots.jevAdvanced),
    },
    scenario,
    pairedScripts: pairings.map(([first, second]) => ({
      first,
      second,
      ...compare(runs[first], runs[second]),
    })),
    slots,
    traceSha256: digest(rows),
  };
  if (details)
    result.requestTraces = rows.map(({ policy, id, semantic }) => ({
      policy,
      id,
      semantic,
    }));
  return result;
}

export function options(args) {
  if (args.length === 0 || equal(args, ["--plan"])) return { mode: "plan" };
  const [mode, dataset, ...rest] = args;
  if (mode === "--rehearse" && ["pilot", "development"].includes(dataset)) {
    const details = rest[0] === "--details";
    if (details) rest.shift();
    if (!rest.length) return { mode, dataset, details };
    if (
      rest.length === 2 &&
      rest[0] === "--quote" &&
      rest[1] &&
      !rest[1].startsWith("-")
    )
      return { mode, dataset, details, file: rest[1] };
  }
  throw Error(
    "Usage: pnpm -s bench:semantic [--plan | --rehearse pilot|development [--details] [--quote FILE]]",
  );
}
function main(args) {
  const { mode, dataset, details, file } = options(args);
  const { experiment } = runtimeReplay("plan");
  if (mode === "plan")
    return {
      schema: "poppy.semantic.plan.v1",
      mode: "offline-plan",
      providerRequests: 0,
      experimentSha256: digest(experiment),
      ...experiment,
    };
  const scenario = file
    ? quote(JSON.parse(readFileSync(file, "utf8")), experiment, dataset)
    : null;
  const data = runtimeReplay(dataset);
  if (!equal(data.experiment, experiment))
    throw Error("Experiment changed after preflight");
  return rehearsalReport(data, dataset, scenario, details);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  console.log(JSON.stringify(main(process.argv.slice(2)), null, 2));
