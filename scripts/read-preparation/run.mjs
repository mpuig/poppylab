import console from "node:console";
import process from "node:process";

import { scenarios, trial } from "./experiment.mjs";

if (process.argv[2] !== "--run" || process.argv.length !== 3) {
  console.log(
    "Offline synthetic experiment: node scripts/read-preparation/run.mjs --run",
  );
} else {
  const repeats = 20;
  const percentile = (values, p) =>
    [...values].sort((a, b) => a - b)[Math.ceil(values.length * p) - 1];
  const summary = (rows) => ({
    disposition: rows[0].preparation,
    elapsedP50Ms: percentile(
      rows.map((r) => r.elapsedMs),
      0.5,
    ),
    elapsedP95Ms: percentile(
      rows.map((r) => r.elapsedMs),
      0.95,
    ),
    preparationP50Ms: percentile(
      rows.map((r) => r.preparationMs),
      0.5,
    ),
  });
  const results = [];
  for (const scenario of scenarios) {
    const control = [];
    const speculative = [];
    for (let i = 0; i < repeats; i++) {
      // Alternate which arm runs first; do not run the arms concurrently.
      const order = i % 2 ? [true, false] : [false, true];
      for (const speculate of order) {
        const row = await trial(scenario, speculate);
        (speculate ? speculative : control).push(row);
      }
      if (
        control[i].outcome !== speculative[i].outcome ||
        control[i].context !== speculative[i].context
      ) {
        throw new Error(`Preparation changed the result: ${scenario.name}`);
      }
    }
    results.push({
      scenario: scenario.name,
      outcome: control[0].outcome,
      control: summary(control),
      speculative: summary(speculative),
    });
  }
  console.log(
    JSON.stringify({ syntheticOnly: true, repeats, results }, null, 2),
  );
}
