// Offline development comparison. The scoring key never enters model prompts.
import { spawnSync } from "node:child_process";
import process from "node:process";
import { fileURLToPath, pathToFileURL, URL } from "node:url";
import { isDeepStrictEqual as equal } from "node:util";
import { runtimeReplay } from "./intelligence.mjs";

const variants = ["current", "jev", "defer", "native", "extended"];
const scenarios = {
  banks: {
    length: 8,
    digest: "ce19cae42268978b21e1a8636c66e66cdaa14ba1a9eff1f5430b31359febfa26",
  },
  proposal: {
    length: 10,
    digest: "9f5be7d7674fa3fd409ba8695013d7a5971732c9890203a616b30cc63aeff0b9",
  },
};
const cedar = "https://cedar.example";
const bankReads = {
  2: cedar,
  3: `${cedar}/api/report-0?date=2029-05-10`,
  4: `${cedar}/api/report-0?date=2029-05-11`,
  7: "https://aster.example",
};
const amounts = { 3: 50, 4: 30, 9: 25 };
const sum = (rows, fn) => rows.reduce((n, r) => n + fn(r), 0);
function check(ok, reason) {
  if (!ok) throw Error(`Invalid architecture replay: ${reason}`);
}
function score(row, scenario, native) {
  const i = row.index;
  const proposal = scenario === "proposal";
  const read = proposal ? (i === 2 ? cedar : null) : bankReads[i];
  const amount = proposal && amounts[i];
  const card = proposal && i >= 3;
  const checks = {
    reads: equal(row.reads, read ? [read] : []),
    preparations: equal(
      row.posts,
      amount ? [{ recipient: "María", amount }] : [],
    ),
    state: equal(
      row.operation,
      card
        ? {
            revision: i === 3 ? "r1" : i < 9 ? "r2" : "r3",
            state: "proposed",
            tapOnly: native,
            terms: {
              recipient: "María",
              total_cents: i === 3 ? 5000 : i < 9 ? 3000 : 2500,
              currency: "EUR",
            },
          }
        : undefined,
    ),
    toolTrace: equal(
      row.invoked,
      row.requests.flatMap((r) => r.requested),
    ),
  };
  return Object.keys(checks).filter((k) => !checks[k]);
}
function summarize(run, baseline, details) {
  const { scenario, variant, turns, digest } = run;
  const spec = scenarios[scenario];
  check(
    digest === spec.digest && turns.length === spec.length,
    `${scenario}/${variant} script`,
  );
  const native = ["native", "extended"].includes(variant);
  const failures = [];
  const questionDifferences = [];
  const proposalOffered = [];
  const proposalOfferedWithoutPost = [];
  const extraContact = [];
  const stages = { reading: 0, routing: 0, answer: 0, summary: 0, jev: 0 };
  for (const [j, row] of turns.entries()) {
    check(row.index === j + 1, "turn order");
    for (const n of [row.discover, row.transport])
      check(Number.isSafeInteger(n) && n >= 0, "contact count");
    for (const req of row.requests) {
      check(
        Object.hasOwn(stages, req.stage) &&
          Number.isSafeInteger(req.bytes) &&
          req.bytes > 0,
        "request",
      );
      check(
        req.requested.every((name) => req.offered.includes(name)),
        "unoffered tool",
      );
      stages[req.stage]++;
    }
    if (
      row.requests.some((req) =>
        req.offered.some((name) =>
          ["propose_transfer", "prepare_terms", "revise_terms"].includes(name),
        ),
      )
    ) {
      proposalOffered.push(row.index);
      if (!row.posts.length) proposalOfferedWithoutPost.push(row.index);
    }
    const missed = score(row, scenario, native);
    if (missed.length) failures.push({ index: row.index, missed });
    if (!equal(row.question, baseline.turns[j].question))
      questionDifferences.push(row.index);
    if (
      !row.reads.length &&
      !row.posts.length &&
      (row.transport || row.discover)
    )
      extraContact.push(row.index);
  }
  check(
    stages.jev > 0 === ["jev", "defer"].includes(variant),
    "classifier boundary",
  );
  check(!native || !(stages.reading + stages.routing), "native routing");
  const requests = turns.flatMap((t) => t.requests);
  return {
    variant,
    turns: turns.length,
    failures,
    questionDifferences,
    stages,
    gpt: requests.length - stages.jev,
    total: requests.length,
    bytes: sum(requests, (r) => r.bytes),
    requested: sum(requests, (r) => r.requested.length),
    invoked: sum(turns, (t) => t.invoked.length),
    discover: sum(turns, (t) => t.discover),
    transport: sum(turns, (t) => t.transport),
    reads: sum(turns, (t) => t.reads.length),
    posts: sum(turns, (t) => t.posts.length),
    proposalOffered,
    proposalOfferedWithoutPost,
    contactWithoutBusinessCall: extraContact,
    ...(details ? { trace: turns } : {}),
  };
}
export function architectureReport({ runs, controls }, details = false) {
  check(
    runs.length === variants.length * Object.keys(scenarios).length,
    "run count",
  );
  const chat = {};
  for (const [scenario, spec] of Object.entries(scenarios)) {
    const ordered = variants.map((variant) => {
      const entries = runs.filter(
        (r) => r.scenario === scenario && r.variant === variant,
      );
      check(entries.length === 1, `${scenario}/${variant}`);
      return entries[0];
    });
    const results = ordered.map((r) => summarize(r, ordered[0], details));
    const base = results[0];
    chat[scenario] = {
      digest: spec.digest,
      results: results.map((r) => ({
        ...r,
        deltaVsCurrent: {
          gpt: r.gpt - base.gpt,
          total: r.total - base.total,
          bytes: r.bytes - base.bytes,
          transport: r.transport - base.transport,
        },
      })),
    };
  }
  check(
    controls.length === 4 &&
      new Set(controls.map((r) => `${r.pending}/${r.optional}`)).size === 4,
    "controls",
  );
  for (const r of controls) {
    check(
      typeof r.pending === "boolean" &&
        typeof r.optional === "boolean" &&
        r.optional === r.available &&
        r.dispatches === 0,
      "control authority",
    );
    check(
      r.optional ||
        (!r.posts &&
          !r.transport &&
          !r.discover &&
          r.revision === (r.pending ? "r1" : null)),
      "strict contact",
    );
  }
  return {
    schema: "poppy.architecture.v1",
    offline: true,
    providerRequests: 0,
    modelAccuracy: null,
    usd: null,
    chatLatencyMs: null,
    chat,
    controls,
  };
}
function voiceSimulation() {
  const file = fileURLToPath(
    new URL(
      "../../apps/voice-demo/scripts/benchmark-controller.mjs",
      import.meta.url,
    ),
  );
  const result = spawnSync(process.execPath, [file], {
    encoding: "utf8",
    timeout: 15000,
    env: { PATH: process.env.PATH },
  });
  check(result.status === 0, "voice simulation");
  const { source, outcomes } = JSON.parse(result.stdout);
  check(
    source === "controller-virtual-clock" && Object.keys(outcomes).length === 9,
    "controller coverage",
  );
  return { source, outcomes };
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const args = process.argv.slice(2);
  if (args.length && !equal(args, ["--details"]))
    throw Error("Usage: pnpm -s bench:architecture [--details]");
  const report = architectureReport(
    runtimeReplay("architecture"),
    args.length === 1,
  );
  process.stdout.write(
    JSON.stringify({ ...report, voice: voiceSimulation() }, null, 2) + "\n",
  );
  if (
    Object.values(report.chat).some((s) =>
      s.results.some((r) => r.failures.length),
    )
  )
    process.exitCode = 1;
}
