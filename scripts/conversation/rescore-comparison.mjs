import { readFile } from "node:fs/promises";
import process from "node:process";
import { summarize } from "./benchmark.mjs";
import { routes } from "./classifiers.mjs";
import {
  accountForComparison,
  comparisonStrategies,
  summarizeComparison,
} from "./comparison.mjs";

async function main([path, ...rest]) {
  if (!path || rest.length)
    throw new Error(
      "Usage: node scripts/conversation/rescore-comparison.mjs REPORT.json",
    );
  const report = JSON.parse(await readFile(path, "utf8"));
  if (
    report?.mode !== "live-compare" ||
    report.schemaVersion !== 2 ||
    report.status !== "run" ||
    report.rescore ||
    !Array.isArray(report.rows)
  )
    throw new Error(
      "Expected an original schema-version 2 live-compare report.",
    );

  let discardedFallbackAttempts = 0;
  const corrected = report.rows.map((row) => {
    if (
      row.task !== "routing" ||
      row.primary.inferenceArm !== "enhanced-jev" ||
      row.primary.status !== "partial-response" ||
      !routes.includes(row.primary.decisions.route)
    )
      return row;

    const primary = { ...row.primary, status: "ok" };
    const escalationReason =
      comparisonStrategies[row.arm]?.escalationReason?.(primary) ?? null;
    if (
      row.arm === "selective-escalation" &&
      row.fallback &&
      !escalationReason
    ) {
      discardedFallbackAttempts++;
      return {
        ...row,
        primary,
        escalationReason,
        fallback: null,
        decisionLatencyMs: primary.latencyMs,
      };
    }
    return { ...row, primary, escalationReason };
  });
  const rows = accountForComparison(corrected, report.pricing);
  process.stdout.write(
    `${JSON.stringify(
      {
        ...report,
        rescore: {
          discardedFallbackAttempts,
          discardedFallbackDecisionLatency: "primary-request-only",
        },
        rows,
        comparison: summarizeComparison(rows),
        summary: summarize(rows),
      },
      null,
      2,
    )}\n`,
  );
}

try {
  await main(process.argv.slice(2));
} catch (error) {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
}
