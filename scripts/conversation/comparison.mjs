import { latency } from "./benchmark.mjs";

export const escalationPolicy = {
  nonOkPrimary: "escalate",
  unsureRoute: "escalate",
  otherwise: "keep-primary",
};

export const comparisonStrategies = {
  small: { inferenceArm: "small", classifier: "baseline" },
  advanced: { inferenceArm: "advanced", classifier: "baseline" },
  "enhanced-jev": { inferenceArm: "enhanced-jev", classifier: "enhanced-jev" },
  "selective-escalation": {
    inferenceArm: "enhanced-jev",
    classifier: "enhanced-jev",
    escalationReason: (primary) =>
      primary.status !== "ok"
        ? primary.status
        : primary.decisions.route === "unsure"
          ? "unsure-route"
          : null,
  },
};

const isObject = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const rate = (value) => Number.isFinite(value) && value >= 0;
export const priceError =
  "Invalid pricing file; no requests sent. See scripts/conversation/README.md.";

export function parsePricing(text) {
  let pricing;
  try {
    pricing = JSON.parse(text);
  } catch {
    throw new Error(priceError);
  }
  if (!isObject(pricing)) throw new Error(priceError);
  for (const [arm, rates] of Object.entries(pricing)) {
    if (
      !["small", "advanced", "enhanced-jev"].includes(arm) ||
      !isObject(rates)
    )
      throw new Error(priceError);
    if (Object.hasOwn(rates, "usdPerRequest")) {
      if (
        arm !== "enhanced-jev" ||
        Object.keys(rates).length !== 1 ||
        !rate(rates.usdPerRequest)
      )
        throw new Error(priceError);
    } else if (
      !rate(rates.inputUsdPerMillion) ||
      !rate(rates.outputUsdPerMillion) ||
      Object.keys(rates).some(
        (key) =>
          ![
            "inputUsdPerMillion",
            "outputUsdPerMillion",
            "cachedInputUsdPerMillion",
          ].includes(key),
      ) ||
      (Object.hasOwn(rates, "cachedInputUsdPerMillion") &&
        (arm === "enhanced-jev" || !rate(rates.cachedInputUsdPerMillion)))
    )
      throw new Error(priceError);
  }
  return pricing;
}

export function estimate(attempt, rates) {
  if (!rates) return null;
  if (Object.hasOwn(rates, "usdPerRequest"))
    return attempt.httpOk ? rates.usdPerRequest : null;
  const usage = attempt.usage;
  if (!usage) return null;
  const { inputTokens, outputTokens, cachedInputTokens } = usage;
  const cachedRate = rates.cachedInputUsdPerMillion;
  if (cachedRate !== undefined && cachedInputTokens === null && inputTokens > 0)
    return null;
  const cached = cachedRate === undefined ? 0 : (cachedInputTokens ?? 0);
  const usd =
    ((inputTokens - cached) / 1e6) * rates.inputUsdPerMillion +
    (outputTokens / 1e6) * rates.outputUsdPerMillion +
    (cached / 1e6) * (cachedRate ?? 0);
  return Number.isFinite(usd) ? usd : null;
}

export function accountForComparison(rows, pricing) {
  const priced = (attempt) => ({
    ...attempt,
    estimatedUsd: estimate(attempt, pricing[attempt.inferenceArm]),
  });
  return rows.map((row) => {
    const final = row.fallback ?? row.primary;
    const complete = Object.keys(row.expected).every((key) =>
      Object.hasOwn(final.decisions, key),
    );
    const correct =
      complete &&
      Object.entries(row.expected).every(
        ([key, truth]) => final.decisions[key] === truth,
      );
    return {
      ...row,
      primary: priced(row.primary),
      fallback: row.fallback ? priced(row.fallback) : null,
      outcome: !complete ? "failed" : correct ? "correct" : "incorrect",
    };
  });
}

export function ledger(attempts) {
  const knownCosts = attempts.flatMap(({ estimatedUsd }) =>
    estimatedUsd === null ? [] : [estimatedUsd],
  );
  const usd = knownCosts.reduce((sum, cost) => sum + cost, 0);
  const knownSubtotalUsd =
    knownCosts.length && Number.isFinite(usd) ? usd : null;
  const usage = attempts.flatMap(({ usage }) => (usage ? [usage] : []));
  return {
    attempts: attempts.length,
    attemptsWithTokenUsage: usage.length,
    reportedTokenTotals: usage.length
      ? {
          input: usage.reduce((sum, item) => sum + item.inputTokens, 0),
          output: usage.reduce((sum, item) => sum + item.outputTokens, 0),
        }
      : null,
    unknownCostAttempts: attempts.length - knownCosts.length,
    knownSubtotalUsd,
    totalEstimatedUsd:
      attempts.length === knownCosts.length
        ? attempts.length
          ? knownSubtotalUsd
          : 0
        : null,
  };
}

function summarizeGroup(rows) {
  const attempts = (group) =>
    group.flatMap(({ primary, fallback }) =>
      fallback ? [primary, fallback] : [primary],
    );
  const costs = ledger(attempts(rows));
  const outcomes = Object.fromEntries(
    ["correct", "incorrect", "failed"].map((outcome) => {
      const group = rows.filter((row) => row.outcome === outcome);
      return [
        outcome,
        {
          tasks: group.length,
          decisionLatencyMs: latency(group.map((row) => row.decisionLatencyMs)),
          costs: ledger(attempts(group)),
        },
      ];
    }),
  );
  const fallback = rows.flatMap((row) => (row.fallback ? [row.fallback] : []));
  return {
    tasks: rows.length,
    outcomes,
    exactTaskAccuracy: outcomes.correct.tasks / rows.length,
    decisionLatencyMs: latency(rows.map((row) => row.decisionLatencyMs)),
    costs,
    primary: {
      latencyMs: latency(rows.map((row) => row.primary.latencyMs)),
      costs: ledger(rows.map((row) => row.primary)),
    },
    fallback: {
      latencyMs: latency(fallback.map((item) => item.latencyMs)),
      costs: ledger(fallback),
    },
    estimatedUsdPerCorrectTask:
      costs.totalEstimatedUsd === null || !outcomes.correct.tasks
        ? null
        : costs.totalEstimatedUsd / outcomes.correct.tasks,
  };
}

export function summarizeComparison(rows) {
  return Object.fromEntries(
    [...new Set(rows.map((row) => row.arm))].map((arm) => {
      const group = rows.filter((row) => row.arm === arm);
      return [
        arm,
        {
          all: summarizeGroup(group),
          byTask: Object.fromEntries(
            [...new Set(group.map((row) => row.task))].map((task) => [
              task,
              summarizeGroup(group.filter((row) => row.task === task)),
            ]),
          ),
        },
      ];
    }),
  );
}
