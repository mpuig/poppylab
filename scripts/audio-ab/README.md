# Paired audio replay

This opt-in experiment sends both clips to OpenAI Realtime, and a transcript to TypeSafe AI in the gated run. Use synthetic speech or consented recordings only. It makes paid calls, with no company tools. Set `OPENAI_API_KEY` and `TYPESAFE_API_KEY` in the environment. Run from the repo root with Node 22.18+ and installed workspace dependencies.

For the English pair on macOS with ffmpeg:

```sh
say -v Samantha -o start.aiff 'Yes, but before paying'
say -v Samantha -o end.aiff 'how much will I have left in my account?'
for i in start end; do
  ffmpeg -i "$i.aiff" -af 'silenceremove=start_periods=1:start_threshold=-45dB,areverse,silenceremove=start_periods=1:start_threshold=-45dB,areverse' -ar 24000 -ac 1 -f s16le "$i.pcm"
done
node scripts/audio-ab/replay.mjs --live en start.pcm end.pcm 1100 vad,jev
node scripts/audio-ab/replay.mjs --live en start.pcm end.pcm 2400 jev,vad
```

For Spanish use `Mónica`, `Sí, pero antes de pagar` and `¿Cuánto me quedará en la cuenta?`, change `en` to `es` and reverse each order. Only use raw mono 24 kHz PCM signed 16-bit little-endian clips, each ≤10 seconds. Both modes receive the same input until the first response; the script stops at that first audio packet or after four seconds of trailing silence. `early` means first audio before the scheduled end of the second clip; `null` means no audio observed. Output includes no transcript. The SHA-256 covers the planned stream, including 300 ms pre-roll, gap and trailing silence.

Both arms use `gpt-realtime` with semantic VAD (medium), `gpt-4o-mini-transcribe` and a one-word reply. The second arm disables automatic replies and waits for Jev (`jev-latest`, threshold 0.80) after commitment, releasing at 1.5 s or on check failure. This is a WebSocket simulation of the gating decision, not the WebRTC app: no speaker, physical mic, network jitter buffer for playback, tool calls or interruption handling after first output. Timings include network and local scheduling. Do not compare them directly to the browser Voice lab's event intervals.

`sample.ndjson` contains one paired run per language and gap, in that order, recorded with synthetic speech. Each input record is followed by two response records. Vary speakers, wording and order, and repeat before drawing general conclusions. Audio files and credentials do not belong in the repo.
