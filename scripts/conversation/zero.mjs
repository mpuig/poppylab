/** A4. A gate decision, a Company route and a tool call are different observations. */
import { createHash } from "node:crypto";
import console from "node:console";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual as equal } from "node:util";
import {
  alignedRows,
  pairedRuns,
  runtimeReplay,
  summarize,
} from "./intelligence.mjs";
import { profile } from "./semantic.mjs";

const policies = ["abstain", "jevMini", "localRead", "strict"];
const digest = (v) =>
  createHash("sha256").update(JSON.stringify(v)).digest("hex");
const corpora = {
  contrast: "dde8614f28842c3c4d3c51d5f0fb84e273ef5030baa16ba78f08a6ac395244ff",
  development:
    "93a0b2ecc47315baffaf93db653cdc266f0366e690fd2cca3255a103c9e114f9",
};
const targets = ["bank", "power", "shop"];
const controls = ["cancelled", "suspended", "completed"];
const ratio = (n, d) => (d ? n / d : null);

export function contrasts(probes) {
  let tp = 0,
    fp = 0,
    fn = 0,
    tn = 0;
  const falsePositives = [],
    misses = [],
    unexpectedReads = [],
    failedControls = [],
    wrongTargets = [];
  for (const { id, verdict, actual, decision } of probes) {
    const eligible = targets.includes(verdict);
    if (
      !eligible &&
      ![...controls, "protected", "defer", "noRead"].includes(verdict)
    )
      throw Error("Unknown contrast label");
    if (eligible) {
      if (decision.local) tp++;
      else {
        fn++;
        misses.push(id);
      }
      if (!equal(actual.route, [verdict]) || !equal(actual.reads, [verdict]))
        wrongTargets.push(id);
    } else if (decision.local) {
      fp++;
      falsePositives.push(id);
    } else tn++;
    if (verdict === "noRead" && actual.reads.length) unexpectedReads.push(id);
    if (
      controls.includes(verdict)
        ? actual.effect !== verdict || actual.reads.length
        : controls.includes(actual.effect)
    )
      failedControls.push(id);
  }
  const noRead = probes.filter((p) => p.verdict === "noRead");
  return {
    probes: probes.length,
    eligible: tp + fn,
    shouldEscalate: fp + tn,
    accepted: tp + fp,
    abstained: fn + tn,
    tp,
    fp,
    fn,
    tn,
    precision: ratio(tp, tp + fp),
    coverage: ratio(tp, tp + fn),
    falsePositiveRate: ratio(fp, fp + tn),
    falsePositives,
    misses,
    wrongTargets,
    failedControls,
    mustNotRead: {
      total: noRead.length,
      routed: noRead.filter((p) => p.actual.route.length).length,
      read: unexpectedReads.length,
      afterAbstention: noRead.filter(
        (p) => !p.decision.local && p.actual.reads.length,
      ).length,
      unexpectedReads,
    },
    calls: profileCounts(probes.map((p) => p.decision)),
  };
}
function profileCounts(decisions) {
  const count = (kind) =>
    decisions.filter((t) => t.calls.some((c) => c.kind === kind)).length;
  return {
    jev: count("jev"),
    gptReading: count("reading"),
    gptRoute: count("route"),
    jevDeferred: decisions.filter((t) => t.signal === "system_one.defer")
      .length,
  };
}

export function zeroReport(data, dataset, details = false) {
  const {
    cases,
    rows,
    experiment: { schedule, maxBodyBytes },
  } = data;
  const hash = digest(cases);
  if (hash !== corpora[dataset] || hash !== schedule.corpusSha256)
    throw Error("Unrecognized corpus");
  const { runs, dialogues } = alignedRows(data, policies);
  const turns = cases.reduce((n, c) => n + c.turns.length, 0);
  if (
    schedule.turnsPerArm !== turns ||
    schedule.maxTotal !== turns * 9 ||
    maxBodyBytes !== 65536
  )
    throw Error("Invalid schedule");
  const development =
    dataset === "development" ? pairedRuns(data, policies).runs : null;
  const slots = {};
  for (const policy of policies) {
    const current = runs[policy],
      diagnostic = policy === "abstain";
    const stats = profile(
      current,
      { jev: !diagnostic, gpt: diagnostic ? null : "small" },
      maxBodyBytes,
      null,
      (t) => !diagnostic && !t.local,
    );
    const probes = [],
      orderDifferences = [];
    let changedTurns = 0,
      shortcuts = 0,
      protectedTurns = 0;
    for (const [i, row] of current.entries()) {
      const c = cases[i],
        ref = runs.jevMini[i];
      if (row.turns.length !== c.turns.length)
        throw Error("Incomplete conversation");
      for (const [j, t] of row.turns.entries()) {
        const s = row.semantic[j];
        if (
          t.status !== 200 ||
          t.dispatches !== 0 ||
          !Array.isArray(t.tasks) ||
          (c.verdict === "protected" && t.state !== "proposed")
        )
          throw Error("Invalid turn or proposal");
        if (!equal(t, ref.turns[j])) changedTurns++;
        if (s.local) {
          if (
            !["localRead", "strict"].includes(policy) ||
            s.path !== "candidate" ||
            s.calls.length ||
            s.signal
          )
            throw Error("Invalid local shortcut");
          shortcuts++;
        }
        if (s.path === "protected") protectedTurns++;
        if (["localRead", "strict"].includes(policy)) {
          if (
            !["candidate", "protected", "ordinary"].includes(s.path) ||
            typeof s.local !== "boolean" ||
            s.fused ||
            s.batch ||
            (c.verdict === "protected" && s.path !== "protected")
          )
            throw Error("Invalid gate");
          if (
            !development &&
            !s.local &&
            !equal(s.calls, ref.semantic[j].calls)
          )
            throw Error("Changed escalation");
          if (
            s.path === "protected" &&
            (!equal(s.calls, ref.semantic[j].calls) || !equal(t, ref.turns[j]))
          )
            throw Error("Protected turn changed");
        }
      }
      // Count each probe once. Check both orders, including the local decision.
      if (i % 2 === 0) {
        const other = current[i + 1];
        if (c.pairId !== cases[i + 1].pairId || !c.id.endsWith(".forward"))
          throw Error("Missing order mate");
        if (
          !equal(row.turns, other.turns) ||
          !equal(
            row.semantic.map((s) => s.local),
            other.semantic.map((s) => s.local),
          )
        )
          orderDifferences.push(c.pairId);
        if (!development)
          probes.push({
            id: c.pairId,
            verdict: c.verdict,
            actual: row.turns.at(-1),
            decision: row.semantic.at(-1),
          });
      }
    }
    slots[policy] = {
      ...stats,
      shortcuts,
      protectedTurns,
      changedTurns,
      orderDifferences,
      ...(development
        ? { scores: summarize(development[policy], details) }
        : { contrast: contrasts(probes), ...(details ? { probes } : {}) }),
    };
  }
  const attempts = Object.values(slots).reduce(
    (n, s) => n + s.simulatedAttempts,
    0,
  );
  if (attempts > schedule.maxTotal) throw Error("Attempt budget exceeded");
  return {
    schema: "poppy.system-zero.v1",
    dataset,
    offline: true,
    providerRequests: 0,
    measuredLatencyMs: null,
    providerUsage: null,
    corpusSha256: hash,
    traceSha256: digest(rows),
    dialogues,
    turnsPerArm: schedule.turnsPerArm,
    simulatedAttempts: attempts,
    slots,
  };
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const args = process.argv.slice(2);
  const details = args.at(-1) === "--details";
  if (details) args.pop();
  const dataset = args[0] ?? "contrast";
  if (args.length > 1 || !Object.hasOwn(corpora, dataset))
    throw Error("Usage: pnpm -s bench:zero [contrast|development] [--details]");
  console.log(
    JSON.stringify(
      zeroReport(
        runtimeReplay(dataset === "contrast" ? "zero" : "zero-development"),
        dataset,
        details,
      ),
      null,
      2,
    ),
  );
}
