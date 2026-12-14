import { allArms, benchmarkHashes, expected, score } from "./benchmark.mjs";
import { isDeepStrictEqual } from "node:util";
import { routes, thresholds } from "./classifiers.mjs";
import { comparisonStrategies, escalationPolicy } from "./comparison.mjs";
import { fixtures } from "./fixtures.mjs";
import { check, distribution } from "./paired.mjs";

// Rescore recorded decisions, never stored totals or caller-supplied labels.
function group(rows) {
  const subset = (task) => rows.filter((r) => r.task === task);
  const routing = subset("routing");
  const primary = routing.map((r) => ({ ...r, fallback: null }));
  // Only a concrete target or a definite general-chat decision. This is not a
  // simulation of authorization or evidence that no answer model was needed.
  const direct = primary.filter(
    ({
      primary: {
        decisions: { route },
      },
    }) => route !== undefined && route !== "unsure" && route !== "multiple",
  );
  const readiness = subset("readiness");
  return {
    readiness: score(readiness, "ready"),
    approval: score(subset("approval"), "approved"),
    continuation: score(readiness, "continuation"),
    interruption: score(readiness, "interruption"),
    routing: {
      primary: score(primary, "route"),
      final: score(routing, "route"),
      directPrimary: score(direct, "route"),
      directShare: direct.length / routing.length,
      recordedFallbacks: routing.filter((r) => r.fallback).length,
      contextual: score(
        routing.filter((r) => r.contextual),
        "route",
      ),
      primaryMs: distribution(primary.map((r) => r.primary.latencyMs)),
      recordedRequestSumMs: distribution(
        routing.map((r) => r.primary.latencyMs + (r.fallback?.latencyMs ?? 0)),
      ),
    },
  };
}

export function decisions(input) {
  const hashes = benchmarkHashes();
  const { mode, repeats, rows, schemaVersion } = input;
  check(
    input.status === "run" &&
      input.fixtureSha256 === hashes.fixtureSha256 &&
      input.classifierSha256 === hashes.classifierSha256,
  );
  check(
    Number.isInteger(repeats) &&
      repeats > 0 &&
      repeats <= 99 &&
      Array.isArray(rows),
  );
  const arms =
    mode === "live-compare" && schemaVersion === 2
      ? Object.keys(comparisonStrategies)
      : mode === "live" && schemaVersion === 1
        ? allArms
        : mode === "live-jev-only" && schemaVersion === 1
          ? allArms.slice(1)
          : [];
  check(arms.length > 0);
  // Historical hashes cover prompts, not the policy used to decode answers.
  // We cannot re-threshold boolean decisions without the original scores.
  if (input.thresholds !== undefined)
    check(isDeepStrictEqual(input.thresholds, thresholds));
  if (mode === "live-compare" && input.escalationPolicy !== undefined)
    check(isDeepStrictEqual(input.escalationPolicy, escalationPolicy));
  const result = {};
  let read = 0;
  for (const arm of arms) {
    const index = new Map();
    for (const row of rows)
      if (row.arm === arm) {
        const key = JSON.stringify([row.repeat, row.fixture, row.task]);
        check(!index.has(key));
        index.set(key, row);
      }
    const checked = [];
    for (let repeat = 1; repeat <= repeats; repeat++)
      for (const fixture of fixtures) {
        const tasks = ["readiness"];
        if (fixture.proposal) tasks.push("approval");
        if (fixture.labels.route !== undefined) tasks.push("routing");
        for (const task of tasks) {
          const row = index.get(JSON.stringify([repeat, fixture.id, task]));
          check(row?.language === fixture.language);
          const truth = expected(fixture, task);
          for (const attempt of row.fallback === null
            ? [row.primary]
            : [row.primary, row.fallback]) {
            check(
              Number.isFinite(attempt.latencyMs) &&
                attempt.latencyMs >= 0 &&
                attempt.latencyMs <= 3600000,
            );
            check(
              attempt.decisions &&
                typeof attempt.decisions === "object" &&
                !Array.isArray(attempt.decisions),
            );
            for (const [name, value] of Object.entries(attempt.decisions))
              check(
                Object.hasOwn(truth, name) &&
                  (name === "route"
                    ? routes.includes(value)
                    : typeof value === "boolean"),
              );
          }
          checked.push({
            task,
            expected: truth,
            primary: row.primary,
            fallback: row.fallback,
            contextual: fixture.labels.signals.includes("continuation"),
          });
          read++;
        }
      }
    result[arm] = group(checked);
  }
  check(read === rows.length);
  return {
    source: "recorded-classification-only",
    policy:
      input.thresholds === undefined ||
      (mode === "live-compare" && input.escalationPolicy === undefined)
        ? "unverified"
        : "matched",
    repeats,
    rows: read,
    byArm: result,
  };
}
