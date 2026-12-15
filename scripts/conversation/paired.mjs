import { report } from "./metrics.mjs";

// A block is one scenario run once in each mode. Never compare disjoint samples.
export const modes = ["vad", "jev", "parallel"];
export const languages = ["en", "es"];
const scenarios = [
  "pause",
  "complete",
  "interrupt",
  "follow_up",
  "switch",
  "multi_company",
];
const orders = modes.flatMap((first) => {
  const [a, b] = modes.filter((m) => m !== first);
  return [
    [first, a, b],
    [first, b, a],
  ];
});
const known = (v) => v !== null && v !== undefined;
const time = (n) => Number.isFinite(n) && n >= 0 && n <= 3_600_000;
const flag = (v) => typeof v === "boolean";
export function check(ok) {
  if (!ok) throw new Error("Invalid or incomplete benchmark input");
}

export function distribution(samples) {
  const xs = samples
    .filter(known)
    .map((n) => Math.round(n * 1000) / 1000)
    .sort((a, b) => a - b);
  const n = xs.length;
  const at = (p) => xs[Math.ceil(n * p) - 1] ?? null;
  return {
    n,
    median: n
      ? (xs[Math.floor((n - 1) / 2)] + xs[Math.floor(n / 2)]) / 2
      : null,
    p50: at(0.5),
    p95: at(0.95),
    p99: at(0.99),
  };
}

function binary(rows, field) {
  const eligible = rows.filter((row) => Object.hasOwn(row, field));
  const scored = eligible.filter((r) => flag(r[field]));
  const yes = scored.filter((r) => r[field]).length;
  return {
    eligible: eligible.length,
    scored: scored.length,
    yes,
    rate: scored.length ? yes / scored.length : null,
  };
}

const onTime = (r) => known(r.audio) && r.early === false;

function summarize(rows) {
  const answers = rows.filter(onTime);
  const usd = rows.every((r) => known(r.usd))
    ? rows.reduce((sum, r) => sum + r.usd, 0)
    : null;
  return {
    trials: rows.length,
    noAudio: rows.filter((r) => !known(r.audio)).length,
    firstAudioMs: distribution(answers.map((r) => r.audio)),
    firstTextMs: distribution(answers.map((r) => r.text)),
    gateMs: distribution(rows.map((r) => r.gate)),
    interruptionMs: distribution(rows.map((r) => r.interruption)),
    ...Object.fromEntries(
      [
        "early",
        "beforeVerdict",
        "interruptionCorrect",
        "continuityCorrect",
        "routeCorrect",
      ].map((field) => [field, binary(rows, field)]),
    ),
    cost: {
      priced: rows.filter((r) => known(r.usd)).length,
      totalUsd: usd,
      meanUsd: usd === null ? null : usd / rows.length,
    },
  };
}

function group(blocks) {
  const byMode = Object.fromEntries(
    modes.map((mode) => [mode, summarize(blocks.map((b) => b.arms[mode]))]),
  );
  const differences = (a, b) => {
    const deltas = [];
    for (const { arms } of blocks) {
      const left = arms[a],
        right = arms[b];
      if (onTime(left) && onTime(right)) deltas.push(left.audio - right.audio);
    }
    return {
      ...distribution(deltas),
      excluded: blocks.length - deltas.length,
      faster: deltas.filter((n) => n < 0).length,
    };
  };
  return {
    blocks: blocks.length,
    byMode,
    pairedAudioDeltaMs: {
      jevMinusVad: differences("jev", "vad"),
      parallelMinusVad: differences("parallel", "vad"),
      parallelMinusJev: differences("parallel", "jev"),
    },
  };
}

export function paired(blocks) {
  check(blocks.length > 0);
  const split = (key) =>
    Object.fromEntries(
      [...new Set(blocks.map((b) => b[key]))].map((value) => [
        value,
        group(blocks.filter((b) => b[key] === value)),
      ]),
    );
  return {
    all: group(blocks),
    byLanguage: split("language"),
    byScenario: split("scenario"),
  };
}

/** Only three-arm replay files. A header binds the following three rows even on repeats. */
export function replay(text) {
  const lines = text
    .trim()
    .split(/\r?\n/)
    .map((s) => JSON.parse(s));
  check(lines.length % 4 === 0);
  const blocks = [],
    clips = new Map();
  for (let i = 0; i < lines.length; i += 4) {
    const { language, sha256, gapMs, speechEndMs } = lines[i];
    check(
      languages.includes(language) &&
        typeof sha256 === "string" &&
        /^[0-9a-f]{64}$/.test(sha256) &&
        Number.isInteger(gapMs) &&
        gapMs >= 0 &&
        gapMs <= 3000 &&
        Number.isInteger(speechEndMs) &&
        speechEndMs > gapMs &&
        speechEndMs <= 23300,
    );
    const identity = JSON.stringify([language, gapMs, speechEndMs]);
    check(!clips.has(sha256) || clips.get(sha256) === identity);
    clips.set(sha256, identity);
    const arms = {};
    for (const {
      mode,
      early,
      firstAudioRelativeToEndMs: audio,
      events,
    } of lines.slice(i + 1, i + 4)) {
      check(
        modes.includes(mode) &&
          !Object.hasOwn(arms, mode) &&
          Array.isArray(events),
      );
      check(
        audio === null
          ? early === null
          : Number.isSafeInteger(audio) &&
              audio >= -speechEndMs &&
              audio <= 60000 &&
              early === audio < 0,
      );
      // A verdict on a previous partial utterance is not evidence for the last commit.
      let gate = null,
        verdict = null,
        score,
        committed = null;
      for (const event of events) {
        check(
          ["committedMs", "score", "reason"].filter((field) =>
            Object.hasOwn(event, field),
          ).length === 1,
        );
        if (Object.hasOwn(event, "committedMs")) {
          check(
            time(event.committedMs) &&
              (committed === null || event.committedMs >= committed),
          );
          committed = event.committedMs;
          score = undefined;
          gate = null;
          verdict = null;
        } else if (Object.hasOwn(event, "reason")) {
          check(
            mode !== "vad" &&
              ["ready", "timeout", "blocked", "fallback"].includes(
                event.reason,
              ) &&
              time(event.gateMs) &&
              Number.isSafeInteger(event.checkRelativeToEndMs),
          );
          check(
            committed !== null &&
              gate === null &&
              Math.abs(
                event.checkRelativeToEndMs +
                  speechEndMs -
                  committed -
                  event.gateMs,
              ) <= 3,
          );
          // Mirror the PCM recorder. A sequential low score waits for timeout;
          // parallel blocks immediately, including on provider failure.
          const expectedReason =
            score === undefined
              ? "timeout"
              : score === null
                ? mode === "jev"
                  ? "fallback"
                  : "blocked"
                : score >= 0.8
                  ? "ready"
                  : mode === "parallel"
                    ? "blocked"
                    : "timeout";
          check(event.reason === expectedReason);
          gate = event.gateMs;
          if (known(score) && ["ready", "blocked"].includes(event.reason))
            verdict = event.checkRelativeToEndMs;
        } else {
          check(
            committed !== null &&
              mode !== "vad" &&
              gate === null &&
              score === undefined &&
              Object.hasOwn(event, "score") &&
              (event.score === null || (time(event.score) && event.score <= 1)),
          );
          score = event.score;
        }
      }
      arms[mode] = {
        audio,
        early,
        gate,
        ...(mode === "parallel"
          ? {
              beforeVerdict:
                known(audio) && known(verdict) ? audio < verdict : null,
            }
          : {}),
      };
    }
    blocks.push({ language, scenario: `gap_${gapMs}ms`, arms });
  }
  return {
    source: "realtime-pcm-replay",
    uniqueClips: clips.size,
    ...paired(blocks),
  };
}

const isRoute = (scenario) =>
  ["follow_up", "switch", "multi_company"].includes(scenario);
const isContinuity = (scenario) => ["follow_up", "switch"].includes(scenario);

/** Balanced per language. Each block is a fresh conversation in each arm. */
export function plan(repeats = 1) {
  check(Number.isInteger(repeats) && repeats > 0 && repeats <= 6);
  const blocks = [];
  for (let repeat = 0; repeat < repeats; repeat++)
    for (const [index, scenario] of scenarios.entries())
      for (const [lang, language] of languages.entries()) {
        const order = orders[(repeat + index + 3 * lang) % orders.length];
        blocks.push({
          language,
          scenario,
          trials: order.map((mode) => ({
            mode,
            turn: null,
            early: null,
            usd: null,
            ...(scenario === "interrupt"
              ? { interruptedTurn: null, interruptionCorrect: null }
              : {}),
            ...(isRoute(scenario) ? { routeCorrect: null } : {}),
            ...(isContinuity(scenario) ? { continuityCorrect: null } : {}),
          })),
        });
      }
  return { version: 2, blocks };
}

/** Resolve explicit 1-based indices. A null capture timing is not a missing trial. */
export function voice(capture, sheet) {
  check(
    capture.version === 1 &&
      Array.isArray(capture.turns) &&
      capture.turns.length <= 500 &&
      (capture.droppedTurns === 0 ||
        (capture.turns.length < 500 && capture.droppedTurns === undefined)) &&
      sheet.version === 2 &&
      Array.isArray(sheet.blocks),
  );
  const used = new Set();
  const measurements = report();
  function take(index, mode) {
    check(
      Number.isInteger(index) &&
        index >= 1 &&
        index <= capture.turns.length &&
        !used.has(index),
    );
    used.add(index);
    const t = capture.turns[index - 1];
    check(
      t.mode === mode &&
        flag(t.interrupted) &&
        [t.responseMs, t.interruptionMs, t.gateMs].every(
          (ms) => ms === null || time(ms),
        ) &&
        (!known(t.firstTextMs) || time(t.firstTextMs)),
    );
    return t;
  }
  const blocks = sheet.blocks.map(({ scenario, language, trials }) => {
    check(
      scenarios.includes(scenario) &&
        languages.includes(language) &&
        Array.isArray(trials) &&
        trials.length === 3,
    );
    const arms = {};
    for (const trial of trials) {
      const { turn, mode, early, usd } = trial;
      check(modes.includes(mode) && !Object.hasOwn(arms, mode));
      const record = take(turn, mode);
      check(
        (usd === null || (Number.isFinite(usd) && usd >= 0 && usd <= 1e6)) &&
          (early === null || flag(early)),
      );
      const arm = {
        audio: record.responseMs,
        text: record.firstTextMs,
        gate: record.gateMs,
        early,
        usd,
      };
      for (const [field, eligible] of [
        ["interruptionCorrect", scenario === "interrupt"],
        ["continuityCorrect", isContinuity(scenario)],
        ["routeCorrect", isRoute(scenario)],
      ]) {
        if (!eligible) continue;
        check(trial[field] === null || flag(trial[field]));
        arm[field] = trial[field];
      }
      if (scenario === "interrupt") {
        // Do not pair a reply with a correction from another conversation.
        check(trial.interruptedTurn === turn - 1);
        const prior = take(trial.interruptedTurn, mode);
        check(prior.interruptionSource !== "stop");
        arm.interruption =
          prior.interrupted && prior.interruptionSource === "speech"
            ? prior.interruptionMs
            : null;
      }
      arms[mode] = arm;
    }
    return { language, scenario, arms };
  });
  measurements.line(
    JSON.stringify({
      version: 1,
      turns: [...used].map((index) => capture.turns[index - 1]),
    }),
  );
  return {
    source: "webrtc-labelled",
    unreferencedTurns: capture.turns.length - used.size,
    observability: measurements.summary(),
    ...paired(blocks),
  };
}
