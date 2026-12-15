import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { options, quote, rehearsalReport } from "./semantic.mjs";

const models = {
  small: "mini",
  advanced: "full",
  "enhanced-jev": "classifier",
};
const plans = {
  models,
  pilot: {
    maxAttempts: { small: 8, advanced: 8, "enhanced-jev": 6 },
    maxTotal: 22,
  },
};
function example() {
  const price = { inputUsdPerMillion: 1, outputUsdPerMillion: 2 };
  const tokens = { inputTokens: 800, outputTokens: 100 };
  return {
    dataset: "pilot",
    models: { ...models },
    maxRequests: 22,
    maxUsd: 1,
    pricing: {
      small: { ...price },
      advanced: { ...price },
      "enhanced-jev": { usdPerRequest: 0.001 },
    },
    tokens: {
      small: { ...tokens },
      advanced: { ...tokens },
      "enhanced-jev": null,
    },
  };
}
test("no live switch, evaluation split, unknown option or implicit target", () => {
  assert.equal(options([]).mode, "plan");
  assert.deepEqual(options(["--rehearse", "pilot", "--details"]), {
    mode: "--rehearse",
    dataset: "pilot",
    details: true,
  });
  for (const args of [
    ["--live"],
    ["--rehearse"],
    ["--rehearse", "holdout"],
    ["--plan", "--quote", "rates"],
    ["--rehearse", "development", "--live"],
    ["--rehearse", "pilot", "--details", "--details"],
  ])
    assert.throws(() => options(args));
});

test("scenario ceiling requires a matching split, exact models, every rate and explicit allowances", () => {
  assert.equal(
    quote(example(), plans, "pilot").projectedUsdAtMaxAttempts,
    0.022,
  );
  for (const corrupt of [
    (c) => (c.dataset = "holdout"),
    (c) => (c.models.small = "alias"),
    (c) => (c.maxRequests = 21),
    (c) => (c.maxUsd = 0.021),
    (c) => (c.maxUsd = Infinity),
    (c) => delete c.pricing.small,
    (c) => (c.pricing.small.inputUsdPerMillion = -1),
    (c) => (c.tokens.small.inputTokens = null),
    (c) => (c.tokens.advanced.outputTokens = 1.5),
    (c) => (c.tokens["enhanced-jev"] = {}),
    (c) => (c.pricing["enhanced-jev"].usdPerRequest = 0),
    (c) => (c.extra = true),
  ]) {
    const data = example();
    corrupt(data);
    assert.throws(() => quote(data, plans, "pilot"));
  }
});

function sample() {
  const cases = ["a", "b"].map((id, i) => ({
    id,
    order: i ? ["shop", "bank"] : ["bank", "shop"],
    family: "probe",
    pairId: "probe",
    language: "en",
    pending: false,
    turns: [
      {
        message: "sample",
        expected: { route: ["shop"], focus: 1, effect: "new" },
      },
    ],
  }));
  const strategies = {
    abstain: { jev: false, gpt: null },
    lexical: { jev: false, gpt: null },
    jev: { jev: true, gpt: null },
    mini: { jev: false, gpt: "small" },
    advanced: { jev: false, gpt: "advanced" },
    jevMini: { jev: true, gpt: "small" },
    jevAdvanced: { jev: true, gpt: "advanced" },
  };
  const experiment = {
    ...plans,
    maxBodyBytes: 1024,
    strategies,
    pilot: {
      ...plans.pilot,
      trialsPerArm: 2,
      corpusSha256: createHash("sha256")
        .update(JSON.stringify(cases))
        .digest("hex"),
    },
  };
  const rows = Object.entries(strategies).flatMap(([policy, { jev, gpt }]) =>
    cases.map(({ id }) => {
      const turn = {
        status: 200,
        effect: "new",
        route: ["shop"],
        reads: ["shop"],
        group: ["shop"],
        focus: 1,
        dispatches: 0,
        state: null,
      };
      const calls = [];
      function add(kind, inferenceArm) {
        calls.push({
          kind,
          inferenceArm,
          bytes: 10,
          requestSha256: "1".repeat(64),
          timeoutMs: 3000,
          maxOutputTokens: kind === "jev" ? null : 200,
        });
      }
      if (gpt) add("reading", gpt);
      if (jev) add("jev", "enhanced-jev");
      if (gpt && (!jev || id === "b")) add("route", gpt);
      return {
        id,
        policy,
        turns: [turn],
        semantic: [
          {
            calls,
            signal: jev
              ? id === "a"
                ? "system_one.company"
                : "system_one.defer"
              : null,
          },
        ],
      };
    }),
  );
  return { cases, rows, experiment };
}

test("tracks the independent GPT reading, direct Jev choices, fallback and uncached estimates", () => {
  const data = sample();
  data.rows.reverse();
  const out = rehearsalReport(data, "pilot", quote(example(), plans, "pilot"));
  assert.deepEqual(out.hybridMinusGpt.mini, {
    readingDelta: 0,
    routingDelta: -1,
    gptDelta: -1,
    jevDelta: 2,
    totalDelta: 1,
    breakEvenJevToGptRatio: 0.5,
  });
  assert.equal(out.providerRequests, 0);
  assert.equal(out.providerUsage, null);
  assert.equal(out.measuredLatencyMs, null);
  assert.deepEqual(out.simulatedAttempts, {
    small: 7,
    advanced: 7,
    "enhanced-jev": 6,
  });
  const hybrid = out.slots.jevMini;
  assert.equal(hybrid.jevDirect, 1);
  assert.equal(hybrid.gptAfterDefer, 1);
  assert.equal(hybrid.gptReadingAlongsideDirect, 1);
  assert.equal(hybrid.projectedUsdAtRehearsalCounts, 0.005);
  assert.equal(
    out.pairedScripts.every((p) => p.both === 2),
    true,
  );
  assert.equal(
    rehearsalReport(data, "pilot").slots.mini.projectedUsdAtRehearsalCounts,
    null,
  );
});

test("rejects partial, duplicate, mismatched, over-budget or contradictory rehearsals", () => {
  for (const corrupt of [
    (d) => d.rows.pop(),
    (d) => (d.cases[1].turns[0].message = "different"),
    (d) => d.rows[0].semantic.pop(),
    (d) => (d.experiment.pilot.maxAttempts.small = 6),
    (_d, t) => (t.signal = "system_one.defer"),
    (_d, t) => t.calls.push(t.calls[0]),
    (_d, t) => (t.calls[0].inferenceArm = "advanced"),
    (_d, t) => (t.calls[0].bytes = 1025),
    (_d, t) => (t.calls[0].requestSha256 = "bad"),
  ]) {
    const d = sample();
    corrupt(d, d.rows.find((r) => r.policy === "jevMini").semantic[0]);
    assert.throws(() => rehearsalReport(d, "pilot"));
  }
  const badQuote = quote(example(), plans, "pilot");
  badQuote.perAttempt.small = 0;
  assert.throws(
    () => rehearsalReport(sample(), "pilot", badQuote),
    /Pricing drift/,
  );
  assert.throws(() => rehearsalReport(sample(), "holdout"));
});
