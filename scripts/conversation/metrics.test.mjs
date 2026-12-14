import assert from "node:assert/strict";
import { test } from "node:test";
import { report } from "./metrics.mjs";

test("reports nearest-rank latency buckets and a fallback rate only for attempted routes", () => {
  const r = report();
  const add = (metric, ms) =>
    r.line(
      JSON.stringify({
        schema: "poppy.conversation.v1",
        metric,
        ms,
        secret: "private",
      }),
    );
  for (let n = 1; n <= 100; n++) add("system_two.answer", n);
  for (const kind of ["company", "none", "defer", "timeout", "unavailable"])
    add("system_one." + kind, 70);
  r.line("private log line");
  add("private", 1);
  add("turn.success", -1);
  const { metrics, rates } = r.summary();
  assert.deepEqual(metrics["system_two.answer"], {
    count: 100,
    timed: 100,
    p50Ms: 50,
    p95Ms: 100,
    p99Ms: 100,
  });
  assert.equal(rates.routingFallback, 0.6);
  assert.equal(rates.jevGateUnavailable, null);
  assert.equal(metrics["turn.success"], undefined);
  assert.ok(!JSON.stringify(metrics).includes("private"));
});

test("separates voice modes, missing playback, blocked tools and confirmed cancellation", () => {
  const r = report();
  const base = {
    mode: "parallel",
    responseMs: null,
    interruptionMs: null,
    gateMs: 100,
    interrupted: false,
  };
  r.line(
    JSON.stringify({
      version: 1,
      turns: [
        { ...base, verdict: "hold", toolsBlocked: true },
        { ...base, verdict: "timeout", cancelled: true },
        { ...base, verdict: "cancelled" },
        { ...base, verdict: "conflict" },
        {
          ...base,
          mode: "vad",
          responseMs: 310,
          interrupted: true,
          interruptionSource: "stop",
        },
        { ...base, mode: "private" },
      ],
    }),
  );
  const { metrics, rates } = r.summary();
  assert.equal(metrics["voice.parallel.turn"].count, 4);
  assert.equal(metrics["voice.parallel.verdict.conflict"].count, 1);
  assert.equal(metrics["voice.parallel.verdict.timeout"].count, 1);
  assert.equal(metrics["voice.parallel.first_audio"], undefined);
  assert.equal(metrics["voice.parallel.cancelled"].count, 1);
  assert.equal(metrics["voice.parallel.tools_blocked"].count, 1);
  assert.equal(metrics["voice.vad.first_audio"].p50Ms, 350);
  assert.deepEqual(metrics["voice.vad.interruption"], { count: 1 });
  assert.equal(rates.parallelGateUnavailable, 2 / 3);
  assert.ok(!JSON.stringify(metrics).includes("private"));
});
