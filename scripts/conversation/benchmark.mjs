import { performance } from "node:perf_hooks";
import { classifierInput, decode, signalNames } from "./classifiers.mjs";
import { fixtures } from "./fixtures.mjs";

export const allArms = ["baseline", "original-jev", "enhanced-jev"];
const round = (value) => Math.round(value * 100) / 100;

function expected(fixture, task) {
  const { labels } = fixture;
  if (task === "approval") return { approved: labels.approved };
  if (task === "routing") return { route: labels.route };
  return {
    ready: labels.ready,
    ...Object.fromEntries(
      signalNames.map((name) => [name, labels.signals.includes(name)]),
    ),
  };
}

async function attempt(infer, arm, task, fixture) {
  const input = classifierInput(arm, task, fixture);
  const start = performance.now();
  const response = await infer(arm, input);
  const latencyMs = round(performance.now() - start);
  if (response.error)
    return { status: response.error, latencyMs, decisions: {} };
  const { decisions = {}, fallback } = decode(
    arm,
    task,
    input.questions,
    response.answers,
  );
  const count = Object.keys(decisions).length;
  const status =
    fallback ??
    (count === Object.keys(input.questions).length
      ? "ok"
      : count
        ? "partial-response"
        : "invalid-response");
  return { status, latencyMs, decisions, model: response.model };
}

export async function runBenchmark({ arms, repeats, infer, cases = fixtures }) {
  const rows = [];
  for (let repeat = 0; repeat < repeats; repeat++) {
    for (const [index, fixture] of cases.entries()) {
      const tasks = ["readiness"];
      if (fixture.proposal) tasks.push("approval");
      if (fixture.labels.route !== undefined) tasks.push("routing");
      const offset = (repeat + index) % arms.length;
      for (const arm of [...arms.slice(offset), ...arms.slice(0, offset)]) {
        for (const task of tasks) {
          const primary = await attempt(infer, arm, task, fixture);
          const needsFallback =
            task === "routing" && arm !== "baseline" && primary.status !== "ok";
          const fallback =
            needsFallback && arms.includes("baseline")
              ? await attempt(infer, "baseline", task, fixture)
              : null;
          rows.push({
            arm,
            task,
            repeat: repeat + 1,
            fixture: fixture.id,
            language: fixture.language,
            expected: expected(fixture, task),
            primary,
            fallback,
            fallbackUnavailable: needsFallback && fallback === null,
          });
        }
      }
    }
  }
  return rows;
}

function latency(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const at = (fraction) =>
    sorted[Math.ceil(sorted.length * fraction) - 1] ?? null;
  return { n: sorted.length, p50: at(0.5), p95: at(0.95) };
}

function counts(values) {
  const result = {};
  for (const value of values) result[value] = (result[value] ?? 0) + 1;
  return result;
}

function score(rows, name) {
  let correct = 0;
  let scored = 0;
  let scoredPositive = 0;
  let scoredNegative = 0;
  let falsePositive = 0;
  let falseNegative = 0;
  for (const row of rows) {
    const actual = (row.fallback ?? row.primary).decisions[name];
    const truth = row.expected[name];
    if (actual === undefined) continue;
    scored++;
    if (actual === truth) correct++;
    if (truth === true) {
      scoredPositive++;
      if (actual === false) falseNegative++;
    } else if (truth === false) {
      scoredNegative++;
      if (actual === true) falsePositive++;
    }
  }
  const binary = typeof rows[0]?.expected[name] === "boolean";
  return {
    eligible: rows.length,
    scored,
    missing: rows.length - scored,
    correct,
    accuracy: scored ? correct / scored : null,
    ...(binary
      ? {
          eligiblePositive: rows.filter((row) => row.expected[name] === true)
            .length,
          eligibleNegative: rows.filter((row) => row.expected[name] === false)
            .length,
          scoredPositive,
          scoredNegative,
          falsePositive,
          falseNegative,
          falsePositiveRate: scoredNegative
            ? falsePositive / scoredNegative
            : null,
          falseNegativeRate: scoredPositive
            ? falseNegative / scoredPositive
            : null,
        }
      : {}),
  };
}

function summarizeTask(rows) {
  const names = Object.keys(rows[0].expected);
  const fallbackRows = rows.filter((row) => row.fallback);
  const resolvedRows = rows.filter(
    (row) => Object.keys((row.fallback ?? row.primary).decisions).length,
  );
  const metrics = (subset) =>
    Object.fromEntries(names.map((name) => [name, score(subset, name)]));
  return {
    primaryOutcomes: counts(rows.map((row) => row.primary.status)),
    fallbackOutcomes: counts(fallbackRows.map((row) => row.fallback.status)),
    fallbackUnavailable: rows.filter((row) => row.fallbackUnavailable).length,
    primaryLatencyMs: latency(rows.map((row) => row.primary.latencyMs)),
    fallbackLatencyMs: latency(
      fallbackRows.map((row) => row.fallback.latencyMs),
    ),
    resolvedLatencyMs: latency(
      resolvedRows.map((row) =>
        round(row.primary.latencyMs + (row.fallback?.latencyMs ?? 0)),
      ),
    ),
    metrics: metrics(rows),
    ...(rows[0].task === "routing"
      ? {
          withoutFallback: metrics(
            rows.map((row) => ({ ...row, fallback: null })),
          ),
        }
      : {}),
  };
}

export function summarize(rows) {
  return Object.fromEntries(
    [...new Set(rows.map((row) => row.arm))].map((arm) => [
      arm,
      Object.fromEntries(
        ["all", "en", "es"].map((language) => [
          language,
          Object.fromEntries(
            ["readiness", "approval", "routing"].flatMap((task) => {
              const subset = rows.filter(
                (row) =>
                  row.arm === arm &&
                  row.task === task &&
                  (language === "all" || row.language === language),
              );
              return subset.length ? [[task, summarizeTask(subset)]] : [];
            }),
          ),
        ]),
      ),
    ]),
  );
}
