import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import process from "node:process";
import { test } from "node:test";
import { fileURLToPath, URL } from "node:url";
import { runBenchmark } from "./benchmark.mjs";
import {
  accountForComparison,
  comparisonStrategies,
  parsePricing,
  summarizeComparison,
} from "./comparison.mjs";
import { fixtures } from "./fixtures.mjs";
import { liveProvider } from "./providers.mjs";

const probability = (noul) => ({ type: "noul", noul });
test("comparison CLI emits a decision-only report with metering and no credentials", () => {
  const script = fileURLToPath(new URL("run.mjs", import.meta.url));
  const fakeFetch = `globalThis.fetch = async (url, { body }) => {
    const request = JSON.parse(body);
    const result = url.includes('openai')
      ? { choices: [{ message: { content: '{"approved":false}' } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }
      : { answers: {} };
    return { ok: true, json: async () => ({ model: request.model, ...result }) };
  };`;
  const result = spawnSync(
    process.execPath,
    [
      "--import",
      `data:text/javascript,${encodeURIComponent(fakeFetch)}`,
      script,
      "--live-compare",
    ],
    {
      encoding: "utf8",
      env: {
        OPENAI_API_KEY: "mock-key-openai",
        TYPESAFE_API_KEY: "mock-key-jev",
        OPENAI_SMALL_MODEL: "test-small",
        OPENAI_ADVANCED_MODEL: "test-advanced",
      },
    },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stdout, /mock-key/);
  const report = JSON.parse(result.stdout);
  assert.equal(report.measurementScope, "synthetic-decision-only");
  assert.equal(report.requestedModels.advanced, "test-advanced");
  assert.equal(report.requestedModels.small, "test-small");
  assert.deepEqual(report.arms, Object.keys(comparisonStrategies));
  assert.equal(report.rows.length, 264);
  const hybrid = report.comparison["selective-escalation"].all;
  assert.equal(hybrid.fallback.costs.attempts, 66);
  assert.equal(hybrid.fallback.costs.attemptsWithTokenUsage, 66);
  assert.equal(hybrid.costs.unknownCostAttempts, 132);
  assert.equal(hybrid.costs.totalEstimatedUsd, null);
});

const injectedUsage = {
  inputTokens: 100,
  outputTokens: 20,
  cachedInputTokens: 40,
};

test("comparison runs both generative models, Jev alone, and selective escalation on the same task inputs", async () => {
  const item = fixtures.find(({ id }) => id === "bare-yes:en");
  const calls = [];
  const rows = await runBenchmark({
    arms: Object.keys(comparisonStrategies),
    strategies: comparisonStrategies,
    repeats: 1,
    cases: [item],
    infer: async (arm, { state, questions }) => {
      calls.push({ arm, questions, state });
      if (questions.ready)
        return {
          answers: arm === "enhanced-jev" ? { ready: probability(0.99) } : {},
        };
      return {
        answers: { approved: arm === "enhanced-jev" ? probability(0.1) : true },
      };
    },
  });
  const approvals = calls.filter(({ questions }) => questions.approved);
  assert.deepEqual(
    approvals.map(({ arm }) => arm),
    ["small", "advanced", "enhanced-jev", "enhanced-jev"],
  );
  assert(
    approvals.every(
      ({ state, questions }) =>
        JSON.stringify({ state, questions }) ===
        JSON.stringify({
          state: approvals[0].state,
          questions: approvals[0].questions,
        }),
    ),
  );
  const hybrid = rows.filter((row) => row.arm === "selective-escalation");
  assert.equal(hybrid.find((row) => row.task === "approval").fallback, null);
  const readiness = hybrid.find((row) => row.task === "readiness");
  assert.equal(readiness.escalationReason, "partial-response");
  assert.equal(readiness.fallback.inferenceArm, "advanced");
  assert.equal(readiness.fallback.status, "invalid-response");
  assert(readiness.decisionLatencyMs >= readiness.fallback.latencyMs);
  assert(
    rows
      .filter((row) => row.arm !== "selective-escalation")
      .every((row) => !row.fallback),
  );
  const policy = comparisonStrategies["selective-escalation"].escalationReason;
  assert.equal(
    policy({ status: "ok", decisions: { route: "unsure" } }),
    "unsure-route",
  );
  assert.equal(
    policy({ status: "multi-company", decisions: {} }),
    "multi-company",
  );
  assert.equal(policy({ status: "timeout", decisions: {} }), "timeout");
  assert.equal(policy({ status: "ok", decisions: { route: "none" } }), null);
});

test("liveProvider retains reported usage even when an answer fails to decode, never inventing usage", async () => {
  const calls = [];
  const responses = [
    {
      ok: true,
      data: {
        model: "reported-small",
        usage: {
          prompt_tokens: 100,
          completion_tokens: 20,
          prompt_tokens_details: { cached_tokens: 40 },
        },
      },
    },
    {
      ok: true,
      data: {
        choices: [{ message: { content: '{"approved":false}' } }],
        usage: { prompt_tokens: -1, completion_tokens: 20 },
      },
    },
    {
      ok: true,
      data: {
        answers: { approved: probability(0) },
        usage: { input_tokens: 7, output_tokens: 2 },
      },
    },
    { ok: false, status: 429, data: {} },
  ];
  const infer = liveProvider(
    {
      small: { model: "requested-small", key: "dummy" },
      advanced: { model: "requested-advanced", key: "dummy" },
      jev: { model: "requested-jev", key: "dummy" },
      timeoutMs: 50,
      captureUsage: true,
    },
    async (_url, { body }) => {
      calls.push(JSON.parse(body).model);
      const { data, ...response } = responses.shift();
      return { ...response, json: async () => data };
    },
  );
  const input = { state: {}, questions: {} };
  assert.deepEqual(await infer("small", input), {
    usage: injectedUsage,
    model: "reported-small",
    httpOk: true,
    error: "invalid-response",
  });
  assert.equal((await infer("advanced", input)).usage, null);
  assert.deepEqual((await infer("enhanced-jev", input)).usage, {
    inputTokens: 7,
    outputTokens: 2,
    cachedInputTokens: null,
  });
  assert.deepEqual(await infer("advanced", input), {
    error: "http-429",
    model: null,
    usage: null,
    httpOk: false,
  });
  assert.deepEqual(calls, [
    "requested-small",
    "requested-advanced",
    "requested-jev",
    "requested-advanced",
  ]);
});

test("comparison includes both escalation attempts in cost, and separates exact, incorrect, and failed tasks", () => {
  const attempt = (inferenceArm, decisions, detail = {}) => ({
    inferenceArm,
    decisions,
    httpOk: true,
    latencyMs: 2,
    ...detail,
  });
  const makeRow = (primary, fallback = null) => ({
    arm: "selective-escalation",
    task: "routing",
    expected: { route: "none" },
    primary,
    fallback,
    decisionLatencyMs: fallback ? 5 : 3,
  });
  const pricing = parsePricing(
    JSON.stringify({
      "enhanced-jev": { usdPerRequest: 2 },
      advanced: {
        inputUsdPerMillion: 1e6,
        outputUsdPerMillion: 1e6,
        cachedInputUsdPerMillion: 0,
      },
    }),
  );
  const rows = accountForComparison(
    [
      makeRow(
        attempt("enhanced-jev", {}),
        attempt("advanced", { route: "none" }, { usage: injectedUsage }),
      ),
      makeRow(
        attempt("enhanced-jev", { route: "unsure" }),
        attempt("advanced", { route: "multiple" }, { usage: injectedUsage }),
      ),
      makeRow(
        attempt("enhanced-jev", {}),
        attempt("advanced", {}, { usage: injectedUsage }),
      ),
    ],
    pricing,
  );
  assert.deepEqual(
    rows.map(({ outcome }) => outcome),
    ["correct", "incorrect", "failed"],
  );
  const { all } = summarizeComparison(rows)["selective-escalation"];
  assert.equal(all.exactTaskAccuracy, 1 / 3);
  assert.equal(all.costs.totalEstimatedUsd, 246);
  assert.equal(all.estimatedUsdPerCorrectTask, 246);
  assert.equal(all.outcomes.failed.costs.totalEstimatedUsd, 82);
  assert.equal(all.primary.costs.totalEstimatedUsd, 6);
  assert.equal(all.fallback.costs.totalEstimatedUsd, 240);
  assert.deepEqual(all.costs.reportedTokenTotals, { input: 300, output: 60 });
  assert.equal(all.decisionLatencyMs.n, 3);
  assert.equal(all.outcomes.correct.decisionLatencyMs.p50, 5);

  const incomplete = accountForComparison(
    [
      makeRow(
        attempt("enhanced-jev", {}, { httpOk: null }),
        attempt(
          "advanced",
          { route: "none" },
          { usage: { ...injectedUsage, cachedInputTokens: null } },
        ),
      ),
      makeRow(attempt("enhanced-jev", {}, { httpOk: true })),
    ],
    pricing,
  );
  const unknown = summarizeComparison(incomplete)["selective-escalation"].all;
  assert.equal(unknown.costs.knownSubtotalUsd, 2);
  assert.equal(unknown.costs.unknownCostAttempts, 2);
  assert.equal(unknown.costs.totalEstimatedUsd, null);
  assert.equal(unknown.estimatedUsdPerCorrectTask, null);
});

test("pricing is opt-in and rejects unknown rates or unsupported meters", () => {
  assert.deepEqual(parsePricing("{}"), {});
  for (const invalid of [
    "null",
    "{",
    '{"baseline":{}}',
    '{"small":{"usdPerRequest":0}}',
    '{"advanced":{"inputUsdPerMillion":-1,"outputUsdPerMillion":0}}',
    '{"enhanced-jev":{"usdPerRequest":"0"}}',
  ]) {
    assert.throws(
      () => parsePricing(invalid),
      /Invalid pricing file; no requests sent/,
    );
  }
});
