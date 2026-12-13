/* global process, Buffer, fetch, clearTimeout, setTimeout, AbortController, console, performance */
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import WebSocket from "ws";
import { COMPLETE } from "@poppy-lab/pap-agent/system-one";

// Paced PCM replay, not a microphone or speaker measurement. No company tools.
const [flag, language, first, last, gap, order = "vad,jev"] =
  process.argv.slice(2);
const gapMs = Number(gap);
if (
  flag !== "--live" ||
  !["en", "es"].includes(language) ||
  !last ||
  !Number.isInteger(gapMs) ||
  gapMs < 0 ||
  gapMs > 3000 ||
  !["jev,vad", "jev,parallel,vad"].includes(order.split(",").sort().join(","))
) {
  throw new Error(
    "Usage: node scripts/audio-ab/replay.mjs --live en|es start.pcm end.pcm gapMs [vad,jev[,parallel] in any order]",
  );
}
const { OPENAI_API_KEY, TYPESAFE_API_KEY } = process.env;
if (!OPENAI_API_KEY || !TYPESAFE_API_KEY)
  throw new Error("Both provider keys are required");
const clips = await Promise.all([first, last].map((path) => readFile(path)));
if (clips.some((c) => !c.length || c.length % 2 || c.length > 480000))
  throw new Error(
    "Expected two mono 24kHz signed 16-bit LE PCM clips of up to ten seconds each",
  );
const audio = Buffer.concat([
  Buffer.alloc(48 * 300),
  clips[0],
  Buffer.alloc(48 * gapMs),
  clips[1],
  Buffer.alloc(48000 * 4),
]);
const speechEnd = audio.length / 48 - 4000;

async function check(transcript, signal) {
  if (!transcript) return undefined;
  const res = await fetch("https://api.typesafe.ai/v1/systemone", {
    method: "POST",
    signal,
    headers: {
      authorization: `Bearer ${TYPESAFE_API_KEY}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: process.env.TYPESAFE_MODEL || "jev-latest",
      state: { transcript: transcript.slice(0, 500), language },
      questions: { complete: { type: "noul", instructions: COMPLETE } },
    }),
  });
  if (!res.ok) return undefined;
  const score = (await res.json()).answers?.complete?.noul;
  return Number.isFinite(score) && score >= 0 && score <= 1 ? score : undefined;
}

async function run(mode) {
  const gated = mode === "jev";
  const socket = new WebSocket(
    "wss://api.openai.com/v1/realtime?model=gpt-realtime",
    {
      headers: { Authorization: `Bearer ${OPENAI_API_KEY}` },
      handshakeTimeout: 10000,
    },
  );
  const send = (body) => socket.send(JSON.stringify(body));
  let start, active, firstAudio, failure;
  const events = [];
  function stopCheck() {
    if (active) {
      clearTimeout(active.timer);
      active.abort.abort();
      active = undefined;
    }
  }
  function release(turn, reason) {
    if (turn !== active) return;
    stopCheck();
    const finished = performance.now();
    events.push({
      reason,
      gateMs: Math.round(finished - turn.at),
      checkRelativeToEndMs: Math.round(finished - start - speechEnd),
    });
    if (gated && !failure) send({ type: "response.create" });
  }
  socket.on("error", () => {
    failure = "connection error";
  });
  socket.on("close", () => {
    failure ||= "socket closed";
  });
  socket.on("open", () =>
    send({
      type: "session.update",
      session: {
        type: "realtime",
        instructions:
          "This is a timing test. Reply with just OK to any input. No actions.",
        tools: [],
        audio: {
          input: {
            transcription: { model: "gpt-4o-mini-transcribe", language },
            turn_detection: {
              type: "semantic_vad",
              eagerness: "medium",
              create_response: !gated,
              interrupt_response: !gated,
            },
          },
        },
      },
    }),
  );
  socket.on("message", (raw) => {
    const e = JSON.parse(raw.toString());
    if (e.type === "error") failure = e.error?.code || "realtime error";
    if (e.type === "session.updated") start ??= performance.now();
    if (e.type === "response.output_audio.delta")
      firstAudio ??= performance.now();
    if (e.type === "input_audio_buffer.speech_started") stopCheck();
    if (e.type === "input_audio_buffer.committed") {
      events.push({ committedMs: Math.round(performance.now() - start) });
      if (mode === "vad") return;
      stopCheck();
      const turn = {
        id: e.item_id,
        at: performance.now(),
        abort: new AbortController(),
      };
      active = turn;
      turn.timer = setTimeout(() => release(turn, "timeout"), 1500);
    }
    if (
      active &&
      e.item_id === active.id &&
      e.type === "conversation.item.input_audio_transcription.completed"
    ) {
      const turn = active;
      check(e.transcript, turn.abort.signal)
        .catch(() => undefined)
        .then((score) => {
          if (turn !== active) return;
          events.push({ score: score ?? null });
          if (!gated && !(score >= 0.8)) release(turn, "blocked");
          else if (score === undefined || score >= 0.8)
            release(turn, score === undefined ? "fallback" : "ready");
        });
    }
  });
  try {
    const limit = performance.now() + 15000;
    while (!start && !failure && performance.now() < limit) await delay(10);
    if (!start || failure) throw new Error(failure || "session timeout");
    for (let i = 0; i < audio.length && !failure && !firstAudio; i += 1920) {
      await delay(Math.max(0, start + i / 48 - performance.now()));
      if (!failure && !firstAudio)
        send({
          type: "input_audio_buffer.append",
          audio: audio.subarray(i, i + 1920).toString("base64"),
        });
    }
    while (mode === "parallel" && active && !failure) await delay(10);
    if (failure) throw new Error(failure);
    const offset =
      firstAudio === undefined
        ? null
        : Math.round(firstAudio - start - speechEnd);
    return {
      mode,
      firstAudioRelativeToEndMs: offset,
      early: offset === null ? null : offset < 0,
      events,
    };
  } finally {
    stopCheck();
    socket.terminate();
  }
}
console.log(
  JSON.stringify({
    language,
    gapMs,
    sha256: createHash("sha256").update(audio).digest("hex"),
    speechEndMs: Math.round(speechEnd),
  }),
);
for (const mode of order.split(","))
  console.log(JSON.stringify(await run(mode)));
