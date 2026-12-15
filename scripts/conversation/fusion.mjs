/** Compare semantic request graphs on the same saved conversations. Offline only. */
import console from "node:console";
import process from "node:process";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual as equal } from "node:util";
import { pairedRuns, runtimeReplay, summarize } from "./intelligence.mjs";
import { profile } from "./semantic.mjs";

const digest = (value) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
const policies = [
  "mini",
  "jevMini",
  "combined",
  "selective",
  "lowConfidence",
  "localRead",
  "localSelective",
];
const names = ["pilot", "development"];

function validate(row, ref, pending) {
  const arm = row.policy;
  const reference = arm === "mini" || arm === "jevMini";
  const localArm = arm === "localRead" || arm === "localSelective";
  const selective = arm === "selective" || arm === "localSelective";
  for (const [i, t] of row.semantic.entries()) {
    const { path, batch, fused, local, signal, calls } = t;
    const outcome = row.turns[i];
    if (
      !outcome ||
      outcome.status !== 200 ||
      outcome.dispatches !== 0 ||
      ![batch, fused, local].every((x) => typeof x === "boolean") ||
      (reference
        ? path !== "reference"
        : !["protected", "ordinary", "candidate", "bypass"].includes(path)) ||
      (pending && !reference && path !== "protected")
    )
      throw Error("Invalid fusion trace");
    if (path === "bypass" && (!selective || signal !== null))
      throw Error("Invalid Jev bypass");
    if (batch && (path !== "candidate" || localArm || !signal))
      throw Error("Invalid combined batch");
    if (
      fused &&
      (!batch || signal !== "system_one.company" || arm === "lowConfidence")
    )
      throw Error("Unconfirmed reading");
    if (
      local &&
      (path !== "candidate" || !localArm || calls.length || signal !== null)
    )
      throw Error("Invalid local read");
    if (
      path === "protected" &&
      (!equal(calls, ref.semantic[i].calls) ||
        signal !== ref.semantic[i].signal)
    )
      throw Error("Protected path changed");
  }
}

function differences(observed, reference) {
  const changes = [];
  for (const [index, trial] of observed.entries()) {
    const control = reference[index];
    if (trial.id !== control.id) throw Error("Unpaired trial");
    for (const [i, t] of trial.turns.entries()) {
      const before = control.turns[i].actual;
      const keys = new Set([...Object.keys(before), ...Object.keys(t.actual)]);
      const fields = [...keys].filter((k) => !equal(before[k], t.actual[k]));
      if (fields.length) changes.push({ id: trial.id, turn: t.turn, fields });
    }
  }
  return changes;
}

export function fusionReport(
  { experiment, cases, rows },
  dataset,
  details = false,
) {
  if (!names.includes(dataset)) throw Error("Invalid fusion split");
  const { fusionArms, schedule, maxBodyBytes } = experiment;
  if (
    experiment.dataset !== dataset ||
    !equal(fusionArms, policies) ||
    schedule.corpusSha256 !== digest(cases) ||
    cases.length !== schedule.trialsPerArm
  )
    throw Error("Fusion plan drift");
  const { runs } = pairedRuns({ cases, rows }, policies);
  const slots = {};
  const reference = new Map(
    rows.filter((r) => r.policy === "jevMini").map((r) => [r.id, r]),
  );
  const pending = new Set(cases.filter((c) => c.pending).map((c) => c.id));
  const inputs = new Map(cases.map((c) => [c.id, c.turns]));
  let gpt = 0,
    jev = 0;
  for (const arm of policies) {
    const selected = rows.filter((r) => r.policy === arm);
    for (const row of selected)
      validate(row, reference.get(row.id), pending.has(row.id));
    const counts = profile(
      selected,
      { gpt: "small", jev: arm !== "mini" },
      maxBodyBytes,
      null,
      (t) => !t.fused && !t.local,
    );
    const traces = selected.flatMap((r) => r.semantic);
    const count = (predicate) => traces.filter(predicate).length;
    // Do not present repeated prompts or reversed connection order as new evidence.
    const distinct = (predicate) =>
      new Set(
        selected.flatMap((row) =>
          row.semantic.flatMap((t, i) =>
            predicate(t) ? [inputs.get(row.id)[i].message] : [],
          ),
        ),
      ).size;
    const changes = differences(runs[arm], runs.jevMini);
    const checks = summarize(runs[arm], details);
    const gptCalls = counts.reading + counts.route;
    gpt += gptCalls;
    jev += counts.jev;
    slots[arm] = {
      ...counts,
      gptCalls,
      wireBytes: traces
        .flatMap((t) => t.calls)
        .reduce((n, c) => n + c.bytes, 0),
      answerStubCalls: selected
        .flatMap((r) => r.turns)
        .reduce((n, t) => n + t.modelCalls, 0),
      protected: count((t) => t.path === "protected"),
      bypassed: count((t) => t.path === "bypass"),
      extendedBatches: count((t) => t.batch),
      fused: count((t) => t.fused),
      local: count((t) => t.local),
      distinctReadingShortcuts: distinct((t) => t.fused || t.local),
      distinctBypasses: distinct((t) => t.path === "bypass"),
      extendedThenGptReading: count((t) => t.batch && !t.fused),
      changedTurnsVsHybrid: changes.length,
      changes,
      scriptedChecks: checks,
    };
  }
  if (
    gpt > schedule.maxAttempts.small ||
    jev > schedule.maxAttempts["enhanced-jev"] ||
    gpt + jev > schedule.maxTotal
  )
    throw Error("Fusion budget exceeded");
  return {
    schema: "poppy.fusion.v1",
    mode: "offline-scripted",
    dataset,
    experiment,
    providerRequests: 0,
    measuredLatencyMs: null,
    providerUsage: null,
    simulatedAttempts: { gpt, jev },
    slots,
    traceSha256: digest(rows),
    ...(details
      ? {
          traces: rows.map(({ policy, id, semantic }) => ({
            policy,
            id,
            semantic,
          })),
        }
      : {}),
  };
}

export function fusionOptions(args) {
  const [dataset = "pilot", flag] = args;
  if (
    !names.includes(dataset) ||
    args.length > 2 ||
    (flag !== undefined && flag !== "--details")
  )
    throw Error("Usage: pnpm -s bench:fusion [pilot|development] [--details]");
  return { dataset, details: flag === "--details" };
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const { dataset, details } = fusionOptions(process.argv.slice(2));
  console.log(
    JSON.stringify(
      fusionReport(runtimeReplay(`fusion-${dataset}`), dataset, details),
      null,
      2,
    ),
  );
}
