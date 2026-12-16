// Offline child process only. Drive the same data-channel entry point as the browser tests.
import { tsImport } from "tsx/esm/api";
import { setImmediate } from "node:timers/promises";
import process from "node:process";
import { report } from "../../../scripts/conversation/metrics.mjs";
import { modes } from "../../../scripts/conversation/paired.mjs";

const { RealtimeWebRtcController } = await tsImport(
  "../src/client/lib/realtime-voice.ts",
  import.meta.url,
);
const { VoiceLabCapture } = await tsImport(
  "../src/client/lib/voice-lab.ts",
  import.meta.url,
);

// Elapsed values here are scripted, not wall-clock measurements. Flush promise
// continuations between events (including tool calls waiting on parallel Jev).
async function simulate(mode, scenario, capture) {
  const queue = new Map();
  let now = 0,
    next = 0;
  const schedule = (fn, delay) => {
    queue.set(++next, { fn, at: now + delay });
    return next;
  };
  const original = {
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
    performance: globalThis.performance,
  };
  Object.assign(globalThis, {
    setTimeout: schedule,
    clearTimeout: (id) => queue.delete(id),
    performance: { now: () => now },
  });
  try {
    const noop = () => {};
    let turn,
      created = false,
      mutedOnInterruption = null;
    const calls = [];
    const event = (type, fields = {}) =>
      controller.handleEvent(JSON.stringify({ type, ...fields }));
    const playback = () =>
      event("output_audio_buffer.started", { response_id: "r" });
    const respond = (metadata) => {
      if (created) return; // Ignore follow-up response requests after the single mock tool.
      created = true;
      schedule(
        () => event("response.created", { response: { id: "r", metadata } }),
        10,
      );
      schedule(
        () =>
          event("response.output_audio_transcript.delta", {
            response_id: "r",
            delta: "OK",
          }),
        300,
      );
      schedule(playback, 400);
      if (!scenario.interruptAt)
        schedule(
          () =>
            event("response.done", {
              response: {
                id: "r",
                status: "completed",
                output: [
                  {
                    type: "function_call",
                    name: "mock_read",
                    call_id: "c",
                    arguments: "{}",
                  },
                ],
              },
            }),
          450,
        );
    };
    const controller = new RealtimeWebRtcController({
      jevTurnEnd: mode === "jev",
      jevParallel: mode === "parallel",
      getConversationLanguage: () => "en",
      getProposalKey: noop,
      getVoice: noop,
      getOpenAiKey: noop,
      onLevel: noop,
      onUserSpeaking: noop,
      onAssistantSpeaking: noop,
      onUserPartialTranscript: noop,
      onUserTranscript: noop,
      onAssistantDelta: noop,
      onAssistantTranscript: noop,
      onTransportFailure: noop,
      onError: noop,
      // A second speech start is only an interruption stimulus, not a trial.
      beginLabTurn: (active) => {
        if (turn) return undefined;
        turn = capture.beginTurn(active);
        return turn;
      },
      checkTurnEnd: () =>
        new Promise((resolve) =>
          schedule(() => resolve(scenario.score), scenario.checkMs),
        ),
      onToolCall: async () => {
        calls.push(now);
        return { ok: true };
      },
    });
    // Do not start a microphone, call a provider, or connect to a company.
    controller.running = true;
    controller.audioEl = { muted: true };
    controller.dc = {
      readyState: "open",
      send(raw) {
        const e = JSON.parse(raw);
        if (e.type === "response.create") respond(e.response.metadata);
      },
    };
    const item = { item_id: "first" };
    event("input_audio_buffer.speech_started", item);
    event("input_audio_buffer.speech_stopped", item);
    event("input_audio_buffer.committed", item);
    if (mode !== "jev") respond(null);
    if (!scenario.noTranscript)
      schedule(
        () =>
          event("conversation.item.input_audio_transcription.completed", {
            ...item,
            transcript: "test",
          }),
        100,
      );
    if (scenario.interruptAt)
      schedule(() => {
        event("input_audio_buffer.speech_started", { item_id: "second" });
        mutedOnInterruption = controller.audioEl.muted;
        if (created) {
          playback(); // stale output must never regain playback ownership
          if (!controller.audioEl.muted) throw new Error("stale audio");
          schedule(
            () => event("output_audio_buffer.cleared", { response_id: "r" }),
            40,
          );
          schedule(
            () =>
              event("response.done", {
                response: { id: "r", status: "cancelled" },
              }),
            50,
          );
        }
      }, scenario.interruptAt);
    while (queue.size) {
      const [id, { fn, at }] = [...queue].sort(
        ([, a], [, b]) => a.at - b.at,
      )[0];
      if (at > 3000) break;
      queue.delete(id);
      now = at;
      fn();
      await setImmediate();
    }
    return {
      firstAudioMs: turn.responseMs,
      gateMs: turn.gateMs,
      verdict: turn.verdict ?? null,
      toolCalls: calls.length,
      firstToolMs: calls[0] ?? null,
      toolsBlocked: !!turn.toolsBlocked,
      interrupted: turn.interrupted,
      mutedOnInterruption,
    };
  } finally {
    Object.assign(globalThis, original);
  }
}

const scenarios = {
  fast: { score: 0.95, checkMs: 100 },
  slow: { score: 0.95, checkMs: 800 },
  hold: { score: 0.2, checkMs: 100 },
  timeout: { score: 0.95, checkMs: 2000 },
  unavailable: { checkMs: 100 },
  missingTranscript: { noTranscript: true },
  pause: { score: 0.2, checkMs: 100, interruptAt: 700 },
  bargeIn: { score: 0.95, checkMs: 100, interruptAt: 900 },
  superseded: { score: 0.95, checkMs: 800, interruptAt: 200 },
};
const capture = new VoiceLabCapture();
const outcomes = {};
for (const [name, scenario] of Object.entries(scenarios)) {
  const arms = {};
  for (const mode of modes)
    arms[mode] = await simulate(mode, scenario, capture);
  outcomes[name] = arms;
}
const measurements = report();
measurements.line(capture.exportJson());
process.stdout.write(
  JSON.stringify({
    source: "controller-virtual-clock",
    outcomes,
    observability: measurements.summary(),
  }),
);
