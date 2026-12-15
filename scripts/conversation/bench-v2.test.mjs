import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { URL, fileURLToPath } from "node:url";
import process from "node:process";
import { benchmarkHashes, runBenchmark } from "./benchmark.mjs";
import { decisions } from "./decisions.mjs";
import { thresholds } from "./classifiers.mjs";
import { distribution, modes, plan, replay, voice } from "./paired.mjs";

const run = (...args) =>
  spawnSync(
    process.execPath,
    [fileURLToPath(new URL("./bench-v2.mjs", import.meta.url)), ...args],
    {
      encoding: "utf8",
      env: {
        PATH: process.env.PATH,
        OPENAI_API_KEY: "private",
        TYPESAFE_API_KEY: "private",
      },
    },
  );
const history = readFileSync(
  new URL("../audio-ab/parallel.ndjson", import.meta.url),
  "utf8",
);
const lines = history
  .trim()
  .split("\n")
  .map((s) => JSON.parse(s));
const ndjson = (rows) => rows.map((row) => JSON.stringify(row)).join("\n");

test("offline command drives the real controller, separating speech, tool timing and interruptions", () => {
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stdout, /private/);
  const { simulation, history } = JSON.parse(result.stdout);
  assert.equal(history.uniqueClips, 4);
  const {
    fast,
    slow,
    hold,
    timeout,
    unavailable,
    missingTranscript,
    pause,
    bargeIn,
    superseded,
  } = simulation.outcomes;
  assert.equal(fast.parallel.firstToolMs, 450);
  assert.equal(slow.parallel.firstToolMs, 900);
  assert.equal(slow.parallel.firstAudioMs, slow.vad.firstAudioMs);
  assert.equal(slow.jev.firstAudioMs, 1300);
  for (const c of [hold, timeout, unavailable, missingTranscript]) {
    assert.equal(c.parallel.toolsBlocked, true);
    assert.equal(c.parallel.toolCalls, 0);
    assert.equal(c.parallel.firstAudioMs, 400);
  }
  assert.equal(hold.jev.firstAudioMs, 1900);
  assert.equal(pause.jev.firstAudioMs, null);
  assert.equal(pause.parallel.interrupted, true);
  for (const mode of modes) {
    assert.equal(bargeIn[mode].mutedOnInterruption, true);
    assert.equal(bargeIn[mode].interrupted, true);
    assert.equal(superseded[mode].firstAudioMs, null);
    assert.equal(
      simulation.observability.metrics[`voice.${mode}.turn`].count,
      9,
    );
  }
});

test("replay pairs by block, not arm order or subtraction of aggregate medians", () => {
  const { all, byLanguage, byScenario } = replay(history);
  assert.equal(all.blocks, 4);
  assert.equal(byLanguage.es.blocks, 2);
  assert.equal(byScenario.gap_2400ms.blocks, 2);
  assert.deepEqual(
    modes.map((m) => all.byMode[m].firstAudioMs.median),
    [1375.5, 2052, 1394],
  );
  assert.equal(all.pairedAudioDeltaMs.parallelMinusVad.median, -14.5);
  assert.equal(all.pairedAudioDeltaMs.parallelMinusJev.median, -769);
  assert.equal(all.byMode.parallel.beforeVerdict.yes, 4);
  assert.equal(all.byMode.parallel.cost.totalUsd, null);
  assert.deepEqual(distribution([]), {
    n: 0,
    median: null,
    p50: null,
    p95: null,
    p99: null,
  });
  assert.equal(
    distribution(Array.from({ length: 100 }, (_, i) => i + 1)).p99,
    99,
  );
});

test("early speech and missing replies cannot win latency comparisons; later commits retire verdicts", () => {
  const [header, vad, jev, parallel] = lines;
  const r = replay(
    ndjson([
      header,
      { ...vad, firstAudioRelativeToEndMs: null, early: null },
      { ...jev, firstAudioRelativeToEndMs: -1, early: true },
      { ...parallel, events: [...parallel.events, { committedMs: 8000 }] },
    ]),
  ).all;
  assert.equal(r.byMode.vad.noAudio, 1);
  assert.equal(r.byMode.vad.early.rate, null);
  assert.equal(r.byMode.jev.early.rate, 1);
  assert.equal(r.byMode.jev.firstAudioMs.n, 0);
  assert.equal(r.byMode.parallel.beforeVerdict.rate, null);
  assert.equal(r.pairedAudioDeltaMs.parallelMinusJev.excluded, 1);
  const failed = {
    ...parallel,
    events: [
      parallel.events[0],
      { score: null },
      { ...parallel.events[2], reason: "blocked" },
    ],
  };
  assert.equal(
    replay(ndjson([header, vad, jev, failed])).all.byMode.parallel.beforeVerdict
      .rate,
    null,
  );
});

test("rejects mixed blocks, contradictory timing, private errors and live flags", () => {
  const [header, vad, jev, parallel] = lines;
  for (const rows of [
    [header, vad, jev],
    [header, vad, jev, jev],
    [header, vad, jev, { ...parallel, early: true }],
    [
      header,
      vad,
      jev,
      {
        ...parallel,
        events: [parallel.events[0], { score: 0.01 }, parallel.events[2]],
      },
    ],
    [
      header,
      vad,
      jev,
      {
        ...parallel,
        events: [
          parallel.events[0],
          { score: null },
          ...parallel.events.slice(1),
        ],
      },
    ],
    [
      header,
      vad,
      {
        ...jev,
        events: [
          jev.events[0],
          { score: 0.1 },
          { ...jev.events[2], reason: "blocked" },
        ],
      },
      parallel,
    ],
    [
      header,
      vad,
      jev,
      {
        ...parallel,
        events: [{ reason: "ready", gateMs: 1, checkRelativeToEndMs: 1 }],
      },
    ],
    [
      header,
      vad,
      jev,
      parallel,
      { ...header, language: "es" },
      vad,
      jev,
      parallel,
    ],
  ])
    assert.throws(() => replay(ndjson(rows)));
  const result = run("--live", "private");
  assert.equal(result.status, 1);
  assert.doesNotMatch(result.stderr, /private/);
});

test("plan balances all six orders per language and rotates each scenario", () => {
  const { blocks } = plan(6);
  for (const language of ["en", "es"]) {
    const group = blocks.filter((b) => b.language === language);
    const orders = (rows) =>
      new Set(rows.map((b) => b.trials.map((t) => t.mode).join(","))).size;
    assert.equal(orders(group.slice(0, 6)), 6);
    assert.equal(orders(group.filter((b) => b.scenario === "pause")), 6);
  }
  assert.throws(() => plan(7));
});

function labelled(scenario) {
  const block = plan().blocks.find((b) => b.scenario === scenario);
  const turns = [];
  for (const trial of block.trials) {
    const t = {
      mode: trial.mode,
      interrupted: false,
      responseMs: 250,
      gateMs: null,
      interruptionMs: null,
      transcript: "private",
    };
    if (scenario === "interrupt")
      trial.interruptedTurn = turns.push({
        ...t,
        interrupted: true,
        interruptionSource: "speech",
        interruptionMs: 45,
      });
    trial.turn = turns.push(t);
  }
  return [
    { version: 1, turns },
    { version: 2, blocks: [block] },
  ];
}

test("voice keeps human labels, missing annotations and costs distinct from capture events", () => {
  const [capture, sheet] = labelled("follow_up");
  const [a, b] = sheet.blocks[0].trials;
  a.usd = 0;
  a.routeCorrect = true;
  a.continuityCorrect = false;
  const result = voice(capture, sheet);
  const scores = result.all.byMode;
  assert.equal(scores[a.mode].cost.meanUsd, 0);
  assert.equal(scores[b.mode].cost.totalUsd, null);
  assert.equal(scores[a.mode].continuityCorrect.rate, 0);
  assert.equal(scores[a.mode].routeCorrect.rate, 1);
  assert.equal(scores[b.mode].routeCorrect.rate, null);
  assert.equal(result.all.pairedAudioDeltaMs.parallelMinusJev.n, 0);
  for (const trial of sheet.blocks[0].trials) trial.early = false;
  assert.equal(
    voice(capture, sheet).all.pairedAudioDeltaMs.parallelMinusJev.n,
    1,
  );
  assert.equal(result.observability.metrics["voice.vad.turn"].count, 1);
  assert.doesNotMatch(JSON.stringify(result), /private/);
  b.turn = a.turn;
  assert.throws(() => voice(capture, sheet));
});

test("speech interruption measures the earlier reply; no automatic correctness or reuse", () => {
  const [capture, sheet] = labelled("interrupt");
  const r = voice(capture, sheet);
  assert.equal(r.all.byMode.vad.interruptionMs.p50, 45);
  assert.equal(r.all.byMode.vad.interruptionCorrect.rate, null);
  assert.equal(r.unreferencedTurns, 0);
  delete capture.turns[0].interruptionSource;
  assert.equal(
    voice(capture, sheet).all.byMode[capture.turns[0].mode].interruptionMs.n,
    0,
  );
  capture.turns[0].interruptionSource = "stop";
  assert.throws(() => voice(capture, sheet));
  assert.throws(() => voice(capture, plan()));
});

test("rejects shifted indices and interruption pairs spanning different trials", () => {
  const [capture, sheet] = labelled("interrupt");
  assert.throws(() => voice({ ...capture, droppedTurns: 3 }, sheet));
  const full = {
    ...capture,
    turns: [...capture.turns, ...Array(494).fill(capture.turns[0])],
  };
  assert.throws(() => voice(full, sheet));
  assert.equal(
    voice({ ...full, droppedTurns: 0 }, sheet).unreferencedTurns,
    494,
  );
  capture.turns = [0, 2, 4, 1, 3, 5].map((i) => capture.turns[i]);
  sheet.blocks[0].trials.forEach((t, i) => {
    t.interruptedTurn = i + 1;
    t.turn = i + 4;
  });
  assert.throws(() => voice(capture, sheet));
});

test("offline decision scoring requires matching fixtures, complete arms and unique task keys", async () => {
  const rows = await runBenchmark({
    arms: ["original-jev", "enhanced-jev"],
    repeats: 1,
    infer: async () => ({ error: "private" }),
  });
  const input = {
    ...benchmarkHashes(),
    mode: "live-jev-only",
    status: "run",
    schemaVersion: 1,
    repeats: 1,
    rows,
  };
  const row = rows.find(
    (r) =>
      r.fixture === "bank-balance:en" &&
      r.arm === "enhanced-jev" &&
      r.task === "routing",
  );
  row.primary.decisions.route = "none";
  row.expected.route = "none"; // Never accept self-reported labels.
  const summary = decisions(input);
  assert.equal(summary.policy, "unverified");
  assert.equal(decisions({ ...input, thresholds }).policy, "matched");
  assert.throws(() =>
    decisions({ ...input, thresholds: { ...thresholds, approved: 0 } }),
  );
  const routing = summary.byArm["enhanced-jev"].routing;
  assert.equal(routing.primary.missing, 13);
  assert.equal(routing.directPrimary.correct, 0);
  assert.equal(routing.directShare, 1 / 14);
  assert.doesNotMatch(JSON.stringify(summary), /private/);
  assert.throws(() => decisions({ ...input, rows: rows.slice(1) }));
  assert.throws(() => decisions({ ...input, rows: [...rows, row] }));
  assert.throws(() => decisions({ ...input, classifierSha256: "wrong" }));
});
