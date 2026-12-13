import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import process from "node:process";
import { test } from "node:test";
import { fileURLToPath, URL } from "node:url";
import { allArms, runBenchmark, summarize } from "./benchmark.mjs";
import {
  classifierInput,
  decode,
  routes,
  signalNames,
} from "./classifiers.mjs";
import { fixtures } from "./fixtures.mjs";
import { liveProvider } from "./providers.mjs";

const fixture = (id) => fixtures.find((item) => item.id === id);
const probability = (noul) => ({ type: "noul", noul });

test("fixtures pair the same labels across EN/ES and cover positive and negative decisions", () => {
  assert.equal(new Set(fixtures.map(({ id }) => id)).size, fixtures.length);
  for (const english of fixtures.filter(({ language }) => language === "en")) {
    const spanish = fixture(english.id.replace(/:en$/, ":es"));
    assert.deepEqual(english.labels, spanish.labels);
    assert.notEqual(english.message, spanish.message);
  }
  for (const language of ["en", "es"]) {
    const labels = fixtures
      .filter((item) => item.language === language)
      .map((item) => item.labels);
    for (const name of ["ready", "approved"]) {
      assert(labels.some((item) => item[name] === true));
      assert(labels.some((item) => item[name] === false));
    }
    assert(
      routes.every((route) => labels.some((item) => item.route === route)),
    );
    assert(
      signalNames.every((name) =>
        labels.some((item) => item.signals.includes(name)),
      ),
    );
  }
});

test("approval input is only the proposal and latest words; only the original uses the legacy prompt", () => {
  const item = fixture("bare-yes:es");
  const inputs = allArms.map((arm) => classifierInput(arm, "approval", item));
  for (const { state } of inputs)
    assert.deepEqual(state, {
      proposal: item.proposal,
      user_latest_words: item.message,
    });
  assert.deepEqual(inputs[0], inputs[2]);
  assert.doesNotMatch(
    inputs[1].questions.explicit_approval.instructions,
    /saying yes alone/,
  );
  assert.match(inputs[2].questions.approved.instructions, /saying yes alone/);
  const original = classifierInput("original-jev", "readiness", item);
  const enhanced = classifierInput("enhanced-jev", "readiness", item);
  assert.deepEqual(Object.keys(original.questions), ["complete"]);
  assert.equal(original.state.recent_turns, undefined);
  assert.deepEqual(Object.keys(enhanced.questions), ["ready", ...signalNames]);
  assert.deepEqual(enhanced.state.recent_turns, item.history);
});

test("Jev and baseline decoders reject invalid answers and apply fixed thresholds", () => {
  const questions = { approved: {}, ready: {}, correction: {} };
  assert.deepEqual(
    decode("enhanced-jev", "approval", questions, {
      approved: probability(0.82),
      ready: probability(0.799),
      correction: probability(1.2),
    }).decisions,
    { approved: true, ready: false },
  );
  assert.deepEqual(
    decode("baseline", "approval", questions, {
      approved: "false",
      ready: false,
    }).decisions,
    { ready: false },
  );
  assert.deepEqual(
    decode(
      "original-jev",
      "routing",
      {},
      { needs_multiple: probability(0.75) },
    ),
    { fallback: "multi-company" },
  );
  assert.deepEqual(
    decode(
      "original-jev",
      "routing",
      {},
      {
        needs_multiple: probability(0.2),
        target: { type: "choice", choice: "none", confidence: 0.54 },
      },
    ).decisions,
    { route: "unsure" },
  );
  assert.deepEqual(
    decode(
      "original-jev",
      "routing",
      {},
      {
        needs_multiple: probability(0.2),
        target: { type: "choice", choice: "unknown", confidence: 0.9 },
      },
    ),
    {},
  );
});

test("runBenchmark counts false approvals, missed approvals, and absent signal scores separately", async () => {
  const rows = await runBenchmark({
    arms: ["original-jev"],
    repeats: 1,
    cases: [
      fixture("bare-yes:en"),
      fixture("explicit-payment:en"),
      fixture("acknowledged-amount:es"),
    ],
    infer: async (_arm, { state, questions }) => ({
      answers: questions.explicit_approval
        ? {
            explicit_approval: probability(
              state.user_latest_words === "Yes."
                ? 0.9
                : state.user_latest_words.startsWith("Pay")
                  ? 0.1
                  : Number.NaN,
            ),
          }
        : { complete: probability(0.99) },
    }),
  });
  const { approval, readiness } = summarize(rows)["original-jev"].all;
  assert.deepEqual(approval.metrics.approved, {
    eligible: 3,
    scored: 2,
    missing: 1,
    correct: 0,
    accuracy: 0,
    eligiblePositive: 1,
    eligibleNegative: 2,
    scoredPositive: 1,
    scoredNegative: 1,
    falsePositive: 1,
    falseNegative: 1,
    falsePositiveRate: 1,
    falseNegativeRate: 1,
  });
  assert.equal(readiness.metrics.correction.missing, 3);
  assert.equal(readiness.metrics.correction.accuracy, null);
  assert.equal(
    summarize(rows)["original-jev"].es.approval.metrics.approved.scored,
    0,
  );
});

test("runBenchmark keeps decoded Jev routes in full and Jev-only modes", async () => {
  for (const arms of [allArms, allArms.slice(1)]) {
    const calls = [];
    const rows = await runBenchmark({
      arms,
      repeats: 1,
      cases: [fixture("multi-company:es")],
      infer: async (arm, { questions }) => {
        if (questions.route || questions.target) calls.push(arm);
        return {
          answers: questions.target
            ? {
                needs_multiple: probability(0.2),
                target: { type: "choice", choice: "none", confidence: 0.9 },
              }
            : { route: "multiple" },
        };
      },
    });
    const routing = rows.filter(({ task }) => task === "routing");
    assert.deepEqual(calls, arms);
    assert.equal(routing.length, arms.length);
    for (const row of routing.filter(({ arm }) => arm !== "baseline")) {
      assert.equal(row.primary.status, "ok");
      assert.deepEqual(row.primary.decisions, { route: "none" });
      assert.equal(row.fallback, null);
      assert.equal(row.fallbackUnavailable, false);
    }
  }
});

test("routing fallback is distinct from primary coverage and is never called in Jev-only mode", async () => {
  const item = fixture("multi-company:es");
  const calls = [];
  const infer = async (arm, { questions }) => {
    calls.push(arm);
    if (questions.target)
      return arm === "original-jev"
        ? { answers: { needs_multiple: probability(0.8) } }
        : { error: "timeout" };
    return questions.route
      ? { answers: { route: "multiple" } }
      : { answers: {} };
  };
  const rows = await runBenchmark({
    arms: allArms,
    repeats: 1,
    cases: [item],
    infer,
  });
  const summary = summarize(rows);
  assert.equal(summary["original-jev"].es.routing.metrics.route.correct, 1);
  assert.equal(
    summary["original-jev"].es.routing.withoutFallback.route.scored,
    0,
  );
  assert.deepEqual(summary["original-jev"].es.routing.primaryOutcomes, {
    "multi-company": 1,
  });
  assert.deepEqual(summary["enhanced-jev"].es.routing.primaryOutcomes, {
    timeout: 1,
  });
  assert.equal(summary["enhanced-jev"].es.routing.fallbackLatencyMs.n, 1);
  calls.length = 0;
  const jevOnly = await runBenchmark({
    arms: allArms.slice(1),
    repeats: 1,
    cases: [item],
    infer,
  });
  assert(!calls.includes("baseline"));
  assert(
    jevOnly
      .filter((row) => row.task === "routing")
      .every((row) => row.fallbackUnavailable),
  );
  assert.equal(
    summarize(jevOnly)["original-jev"].es.routing.metrics.route.accuracy,
    null,
  );
});

test("liveProvider builds inference-only requests and handles HTTP, JSON, and timeout errors offline", async () => {
  const calls = [];
  const config = {
    openai: { model: "generative-test", key: "dummy" },
    jev: { model: "jev-test", key: "dummy" },
    timeoutMs: 50,
  };
  const infer = liveProvider(config, async (url, init) => {
    calls.push({ url, init });
    const response = url.includes("openai")
      ? { choices: [{ message: { content: '{"approved":false}' } }] }
      : { answers: { approved: probability(0.1) } };
    return { ok: true, json: async () => ({ ...response, model: "reported" }) };
  });
  const item = fixture("bare-yes:en");
  assert.deepEqual(
    await infer("baseline", classifierInput("baseline", "approval", item)),
    { answers: { approved: false }, model: "reported" },
  );
  assert.deepEqual(
    await infer(
      "original-jev",
      classifierInput("original-jev", "approval", item),
    ),
    { answers: { approved: probability(0.1) }, model: "reported" },
  );
  assert.deepEqual(
    calls.map(({ url }) => url),
    [
      "https://api.openai.com/v1/chat/completions",
      "https://api.typesafe.ai/v1/systemone",
    ],
  );
  for (const { init } of calls) {
    assert.equal(init.redirect, "error");
    const body = JSON.parse(init.body);
    assert.equal(body.tools, undefined);
    assert.equal(body.tool_choice, undefined);
    assert(!init.body.includes("dummy"));
  }
  const badInput = classifierInput("original-jev", "approval", item);
  const httpFailure = liveProvider(config, async () => ({
    ok: false,
    status: 429,
  }));
  const malformed = liveProvider(config, async () => ({
    ok: true,
    json: async () => ({ answers: [] }),
  }));
  const timedOut = liveProvider(config, async () => {
    throw Object.assign(new Error(), { name: "TimeoutError" });
  });
  assert.deepEqual(await httpFailure("original-jev", badInput), {
    error: "http-429",
  });
  assert.deepEqual(await malformed("original-jev", badInput), {
    error: "invalid-response",
  });
  assert.deepEqual(await timedOut("original-jev", badInput), {
    error: "timeout",
  });
});

test("CLI defaults to a manifest, never calls fetch offline, and preflights live credentials", () => {
  const script = fileURLToPath(new URL("run.mjs", import.meta.url));
  const run = (args, variables = {}) =>
    spawnSync(
      process.execPath,
      [
        "--import",
        "data:text/javascript,globalThis.fetch=()=>globalThis.process.exit(97)",
        script,
        ...args,
      ],
      { encoding: "utf8", env: { ...variables } },
    );
  const offline = run([], {
    TYPESAFE_API_KEY: "dummy",
    OPENAI_API_KEY: "dummy",
  });
  assert.equal(offline.status, 0);
  const manifest = JSON.parse(offline.stdout);
  assert.equal(manifest.status, "not-run");
  assert.equal(manifest.fixtureCount, fixtures.length);
  assert.equal(manifest.summary, undefined);
  assert.equal(manifest.rows, undefined);
  assert.equal(run(["--live"]).status, 1);
  assert.match(
    run(["--live"], { TYPESAFE_API_KEY: "dummy" }).stderr,
    /Missing OPENAI_API_KEY; no requests sent/,
  );
  assert.match(
    run(["--live-jev-only"]).stderr,
    /Missing TYPESAFE_API_KEY; no requests sent/,
  );
  assert.equal(run(["--unknown"]).status, 1);
  const keys = { TYPESAFE_API_KEY: "dummy", OPENAI_API_KEY: "dummy" };
  const compare = run(["--live-compare"], keys);
  assert.equal(compare.status, 1);
  assert.match(
    compare.stderr,
    /Missing OPENAI_ADVANCED_MODEL; no requests sent/,
  );
  const badPricing = run(["--live-compare", "--pricing", script], keys);
  assert.equal(badPricing.status, 1);
  assert.match(badPricing.stderr, /Invalid pricing file; no requests sent/);
  const duplicated = run(["--live-compare"], {
    ...keys,
    OPENAI_SMALL_MODEL: "same-model",
    OPENAI_ADVANCED_MODEL: "same-model",
  });
  assert.equal(duplicated.status, 1);
  assert.match(duplicated.stderr, /model IDs must differ; no requests sent/);
});
