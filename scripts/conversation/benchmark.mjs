import { performance } from "node:perf_hooks";
import { createHash } from "node:crypto";
import { classifierInput, decode, signalNames } from "./classifiers.mjs";
import { fixtures } from "./fixtures.mjs";

export const allArms = ["baseline", "original-jev", "enhanced-jev"];
const round = (value) => Math.round(value * 100) / 100;

export function benchmarkHashes() {
  const hash = (value) =>
    createHash("sha256").update(JSON.stringify(value)).digest("hex");
  return {
    fixtureSha256: hash(fixtures),
    classifierSha256: hash(
      allArms.map((arm) =>
        fixtures.map((fixture) =>
          ["readiness", "approval", "routing"].map((task) =>
            classifierInput(arm, task, fixture),
          ),
        ),
      ),
    ),
  };
}

export function expected(fixture, task) {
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

async function attempt(
  infer,
  arm,
  task,
  fixture,
  classifier = arm,
  captureUsage = false,
) {
  const input = classifierInput(classifier, task, fixture);
  const start = performance.now();
  const response = await infer(arm, input);
  const latencyMs = round(performance.now() - start);
  const metadata = captureUsage
    ? {
        inferenceArm: arm,
        model: response.model ?? null,
        usage: response.usage ?? null,
        httpOk: response.httpOk ?? null,
      }
    : {};
  if (response.error)
    return { ...metadata, status: response.error, latencyMs, decisions: {} };
  const { decisions = {}, fallback } = decode(
    classifier,
    task,
    input.questions,
    response.answers,
  );
  const count = Object.keys(decisions).length;
  // Routing can combine several provider answers into a single decision.
  const complete =
    task === "routing"
      ? Object.hasOwn(decisions, "route")
      : count === Object.keys(input.questions).length;
  const status =
    fallback ??
    (complete ? "ok" : count ? "partial-response" : "invalid-response");
  return { status, latencyMs, decisions, model: response.model, ...metadata };
}

export async function runBenchmark({
  arms,
  repeats,
  infer,
  cases = fixtures,
  strategies,
}) {
  const rows = [];
  for (let repeat = 0; repeat < repeats; repeat++) {
    for (const [index, fixture] of cases.entries()) {
      const tasks = ["readiness"];
      if (fixture.proposal) tasks.push("approval");
      if (fixture.labels.route !== undefined) tasks.push("routing");
      const offset = (repeat + index) % arms.length;
      for (const arm of [...arms.slice(offset), ...arms.slice(0, offset)]) {
        for (const task of tasks) {
          const strategy = strategies?.[arm];
          const start = performance.now();
          const primary = strategy
            ? await attempt(
                infer,
                strategy.inferenceArm,
                task,
                fixture,
                strategy.classifier,
                true,
              )
            : await attempt(infer, arm, task, fixture);
          const escalationReason =
            strategy?.escalationReason?.(primary) ?? null;
          const needsFallback =
            !strategy &&
            task === "routing" &&
            arm !== "baseline" &&
            primary.status !== "ok";
          const fallback = escalationReason
            ? await attempt(infer, "advanced", task, fixture, "baseline", true)
            : needsFallback && arms.includes("baseline")
              ? await attempt(infer, "baseline", task, fixture)
              : null;
          rows.push({
            ...(strategy
              ? {
                  decisionLatencyMs: round(performance.now() - start),
                  escalationReason,
                }
              : {}),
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

export function latency(values) {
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

export function score(rows, name) {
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
