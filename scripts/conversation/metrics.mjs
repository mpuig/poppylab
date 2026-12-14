import { createInterface } from "node:readline";
import process from "node:process";
import console from "node:console";
import { pathToFileURL } from "node:url";
import {
  conversationMetrics,
  latencyBucket,
} from "@poppy-lab/pap-agent/conversation-metrics";

const allowed = new Set(conversationMetrics);
const modes = ["vad", "jev", "parallel"];
const verdicts = [
  "complete",
  "hold",
  "unavailable",
  "timeout",
  "no_transcript",
  "cancelled",
  "conflict",
];
const validTime = (n) => typeof n === "number" && Number.isFinite(n) && n >= 0;

/** Fixed-cardinality histograms. Never copy an input key, line or value into output. */
export function report() {
  const rows = new Map();
  const add = (name, ms) => {
    let row = rows.get(name);
    if (!row) {
      row = { count: 0, timed: 0, buckets: new Map() };
      rows.set(name, row);
    }
    row.count++;
    if (!validTime(ms)) return;
    const le = latencyBucket(ms);
    row.timed++;
    row.buckets.set(le, (row.buckets.get(le) ?? 0) + 1);
  };
  const count = (name) => rows.get(name)?.count ?? 0;
  const ratio = (part, total) => (total ? part / total : null);
  const voice = (turn) => {
    const mode = modes.find((value) => value === turn?.mode);
    if (
      !mode ||
      typeof turn.interrupted !== "boolean" ||
      ![turn.gateMs, turn.responseMs, turn.interruptionMs].every(
        (ms) => ms === null || validTime(ms),
      )
    )
      return;
    const prefix = `voice.${mode}.`;
    add(prefix + "turn");
    for (const [key, name] of [
      ["responseMs", "first_audio"],
      ["firstTextMs", "first_text"],
      ["checkMs", "system_one"],
      ["gateMs", "gate"],
    ]) {
      if (validTime(turn[key])) add(prefix + name, turn[key]);
    }
    if (turn.interrupted) {
      add(prefix + "interruption", turn.interruptionMs);
      if (turn.interruptionSource === "speech") add(prefix + "speech");
      if (turn.interruptionSource === "stop") add(prefix + "stop");
    }
    if (turn.cancelled === true) add(prefix + "cancelled");
    if (turn.toolsBlocked === true) add(prefix + "tools_blocked");
    const verdict = verdicts.find((v) => v === turn.verdict);
    if (mode !== "vad" && verdict) add(prefix + "verdict." + verdict);
  };
  const line = (text) => {
    let value;
    try {
      value = JSON.parse(text);
    } catch {
      return;
    }
    if (
      value?.schema === "poppy.conversation.v1" &&
      allowed.has(value.metric) &&
      (value.ms === undefined || validTime(value.ms))
    )
      add(value.metric, value.ms);
    else if (
      value?.version === 1 &&
      Array.isArray(value.turns) &&
      value.turns.length <= 500
    )
      value.turns.forEach(voice);
  };
  const summary = () => {
    const metrics = {};
    for (const [name, row] of rows) {
      const buckets = [...row.buckets].sort(([a], [b]) => a - b);
      const percentile = (p) => {
        let n = Math.ceil(row.timed * p);
        for (const [ms, size] of buckets) if ((n -= size) <= 0) return ms;
        return null;
      };
      metrics[name] = {
        count: row.count,
        ...(row.timed
          ? {
              timed: row.timed,
              p50Ms: percentile(0.5),
              p95Ms: percentile(0.95),
              p99Ms: percentile(0.99),
            }
          : {}),
      };
    }
    const fallback =
      count("system_one.defer") +
      count("system_one.timeout") +
      count("system_one.unavailable");
    const rates = {
      routingFallback: ratio(
        fallback,
        fallback + count("system_one.company") + count("system_one.none"),
      ),
    };
    for (const mode of modes.slice(1)) {
      const n = (v) => count(`voice.${mode}.verdict.${v}`);
      const unavailable =
        n("unavailable") + n("timeout") + n("no_transcript") + n("conflict");
      rates[`${mode}GateUnavailable`] = ratio(
        unavailable,
        unavailable + n("complete") + n("hold"),
      );
    }
    return { metrics, rates };
  };
  return { line, summary };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const result = report();
  for await (const line of createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
  }))
    result.line(line);
  console.log(JSON.stringify(result.summary(), null, 2));
}
