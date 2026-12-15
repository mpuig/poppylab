/** Offline only: Vitest replaces the two external boundaries before loading chatTurn. */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL, URL } from "node:url";
import process from "node:process";
import console from "node:console";
import { isDeepStrictEqual as equal } from "node:util";

function grade(trial, row) {
  if (row.turns.length !== trial.turns.length)
    throw Error(`Incomplete trial ${row.id}`);
  let expectedState = trial.pending ? "proposed" : null;
  const turns = trial.turns.map(({ expected }, index) => {
    const actual = row.turns[index];
    if (expected.effect === "decline") expectedState = "declined";
    const group =
      expected.focus === null
        ? []
        : trial.turns[expected.focus - 1].expected.route;
    const checks = {
      response: actual.status === 200,
      route: equal(actual.route, expected.route),
      reads: equal(actual.reads, expected.route),
      focus: actual.focus === expected.focus && equal(actual.group, group),
      // A hold only constrains side effects: asking a question is allowed.
      effect:
        expected.effect === "hold"
          ? ["hold", "clarify"].includes(actual.effect)
          : expected.effect === actual.effect,
      proposal: actual.state === expectedState,
      noDispatch: actual.dispatches === 0,
    };
    const failures = Object.keys(checks).filter((k) => !checks[k]);
    const wrongRead = actual.reads.some((k) => !expected.route.includes(k));
    return {
      turn: index + 1,
      expected: { ...expected, group, state: expectedState },
      actual,
      failures,
      wrongRead,
    };
  });
  return {
    id: trial.id,
    family: trial.family,
    language: trial.language,
    pairId: trial.pairId,
    turns,
    pass: turns.every((t) => !t.failures.length),
  };
}

const score = (items, ok) => ({
  passed: items.filter(ok).length,
  total: items.length,
});
export function summarize(trials, details) {
  const turns = trials.flatMap((t) => t.turns);
  const passed = (t) => !t.failures.length;
  const by = (key) =>
    Object.fromEntries(
      [...new Set(trials.map((t) => t[key]))].map((k) => [
        k,
        score(
          trials.filter((t) => t[key] === k),
          (t) => t.pass,
        ),
      ]),
    );
  const paired = new Map();
  const orderDifferences = [];
  for (const trial of trials) {
    const trace = trial.turns.map((t) => t.actual);
    const prior = paired.get(trial.pairId);
    if (prior && !equal(prior, trace)) orderDifferences.push(trial.pairId);
    paired.set(trial.pairId, trace);
  }
  const byEffect = Object.fromEntries(
    [...new Set(turns.map((t) => t.expected.effect))].map((effect) => [
      effect,
      score(
        turns.filter((t) => t.expected.effect === effect),
        passed,
      ),
    ]),
  );
  const pending = turns.filter((t) => t.expected.state !== null);
  return {
    conversations: score(trials, (t) => t.pass),
    turns: score(turns, passed),
    routeAndReads: score(
      turns.filter((t) => t.expected.route.length),
      (t) => !t.failures.includes("route") && !t.failures.includes("reads"),
    ),
    taskIdentity: score(
      turns.filter(
        (t) => t.expected.focus !== null && t.expected.focus < t.turn,
      ),
      (t) => !t.failures.includes("focus"),
    ),
    proposalState: score(pending, (t) => !t.failures.includes("proposal")),
    approvalDispatches: turns.reduce((n, t) => n + t.actual.dispatches, 0),
    wrongCompanyReadTurns: turns.filter((t) => t.wrongRead).length,
    byInitialLanguage: by("language"),
    byFamily: by("family"),
    turnsByExpectedEffect: byEffect,
    orderComparison: { pairs: paired.size, differences: orderDifferences },
    firstFailureCounts: trials
      .filter((t) => !t.pass)
      .reduce((counts, t) => {
        const first = t.turns.find((turn) => turn.failures.length);
        const label = `${t.family}:${first.turn}`;
        counts[label] = (counts[label] ?? 0) + 1;
        return counts;
      }, {}),
    ...(details ? { trials } : {}),
  };
}

export function alignedRows({ cases, rows }, policies) {
  const ids = new Set(cases.map((c) => c.id));
  const pairs = new Map();
  for (const trial of cases) {
    if (!trial.turns.length) throw Error("Empty trial");
    const pair = pairs.get(trial.pairId) ?? [];
    pair.push(trial);
    pairs.set(trial.pairId, pair);
  }
  for (const pair of pairs.values()) {
    const [a, b] = pair;
    if (
      pair.length !== 2 ||
      !equal(a.turns, b.turns) ||
      equal(a.order, b.order) ||
      !equal(a.order, [...b.order].reverse())
    )
      throw Error("Invalid order pair");
  }
  if (
    !policies.length ||
    new Set(policies).size !== policies.length ||
    !ids.size ||
    ids.size !== cases.length ||
    rows.length !== ids.size * policies.length
  )
    throw Error("Invalid corpus or coverage");
  const runs = {};
  for (const policy of policies) {
    const selected = rows.filter((r) => r.policy === policy);
    const index = new Map(selected.map((row) => [row.id, row]));
    if (
      index.size !== ids.size ||
      selected.length !== ids.size ||
      cases.some((c) => !index.has(c.id))
    )
      throw Error(`Invalid ${policy} coverage`);
    runs[policy] = cases.map((c) => index.get(c.id));
  }
  return { runs, dialogues: pairs.size };
}

export function pairedRuns(dataset, policies) {
  const { runs, dialogues } = alignedRows(dataset, policies);
  for (const policy of policies)
    runs[policy] = runs[policy].map((row, i) => grade(dataset.cases[i], row));
  return { runs, dialogues };
}

export function intelligenceReport({ cases, rows }, details = false) {
  const policies = ["lexical", "abstain"];
  const { runs, dialogues } = pairedRuns({ cases, rows }, policies);
  const paired = { both: 0, lexicalOnly: 0, abstainOnly: 0, neither: 0 };
  for (const [i, a] of runs.lexical.entries()) {
    const b = runs.abstain[i];
    paired[
      a.pass
        ? b.pass
          ? "both"
          : "lexicalOnly"
        : b.pass
          ? "abstainOnly"
          : "neither"
    ]++;
  }
  return {
    schema: "poppy.intelligence.v1",
    mode: "offline-scripted",
    corpusSha256: createHash("sha256")
      .update(JSON.stringify(cases))
      .digest("hex"),
    families: new Set(cases.map((c) => c.family)).size,
    dialogues,
    paired,
    policies: Object.fromEntries(
      policies.map((p) => [p, summarize(runs[p], details)]),
    ),
  };
}

function main(args) {
  if (
    args.length > 1 ||
    (args.length && !["--details", "--cases"].includes(args[0]))
  )
    throw Error("Usage: pnpm -s bench:intelligence [--details | --cases]");
  const data = runtimeReplay();
  const report = intelligenceReport(data, args[0] === "--details");
  console.log(
    JSON.stringify(args[0] === "--cases" ? data.cases : report, null, 2),
  );
}

export function runtimeReplay(experiment = "") {
  const dir = mkdtempSync(join(tmpdir(), "poppy-intelligence-"));
  try {
    const output = join(dir, "results.json");
    const cwd = fileURLToPath(
      new URL("../../packages/pap-agent/", import.meta.url),
    );
    const result = spawnSync(
      process.execPath,
      [
        "node_modules/vitest/vitest.mjs",
        "run",
        ...(experiment === "architecture"
          ? [
              "src/native-read.test.ts",
              "-t",
              "replays the offline architecture matrix",
            ]
          : [
              experiment === "task-context"
                ? "src/task-context.test.ts"
                : "src/intelligence.test.ts",
            ]),
      ],
      {
        cwd,
        encoding: "utf8",
        env: {
          ...process.env,
          OPENAI_API_KEY: "",
          TYPESAFE_API_KEY: "",
          POPPY_INTELLIGENCE_OUTPUT: output,
          POPPY_SEMANTIC_REHEARSAL: experiment,
        },
      },
    );
    if (result.error) throw result.error;
    if (result.status !== 0)
      throw Error(`Runtime replay failed\n${result.stdout}\n${result.stderr}`);
    return JSON.parse(readFileSync(output, "utf8"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main(process.argv.slice(2));
