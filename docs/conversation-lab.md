# Conversation Lab (`/conversation-lab`)

`/conversation-lab` (`apps/playground/app/conversation-lab/`) is a browser workspace inside the playground for testing speech turn-taking policies side by side and inspecting timing captures exported from [Voice Lab](../apps/voice-demo/README.md#voice-lab-compare-vad-a-and-jev-b).

## What it does

1. **Record or import short speech clips** (`use-audio-recorder.ts`, `conversation-lab.tsx`):
   - Records from the local microphone via `MediaRecorder` (up to **60 seconds** per clip, `recordingLimitSeconds`), or imports local audio files (`.wav`, `.mp3`, `.m4a`, `.aac`, `.ogg`, `.opus`, `.webm`, `.mp4`, `.flac`) under **25 MiB**.
   - Holds up to **12 clips** in memory as local object URLs, revoking every URL on removal or unmount.
   - Cancelling a pending microphone permission request stops late media tracks cleanly without leaking streams or errors (verified by `apps/playground/e2e/conversation-lab.e2e.ts`).
2. **Paired A/B scoring** (`evaluation.ts`):
   - Provides three bilingual (English and Spanish) prompt scenarios: `pause` (pause mid-thought), `complete` (finish a clear request), and `correction` (cut in with a correction while the assistant is speaking).
   - Lets a reviewer replay the same clip across two turn-taking modes — **Semantic VAD (`vad`)** and **VAD + Jev serial (`jev`)** — and label each outcome (`expected`, `early`, `late`, `missed`). `summarizePairs()` counts only complete A/B pairs.
3. **Import Voice Lab timing JSON** (`parseVoiceRun`, `summarizeVoiceTurns`):
   - Accepts version 1 compact JSON captures exported from Voice Lab (up to **1 MiB**) covering all three modes (`vad`, `jev`, `parallel`).
   - Computes per-mode turn counts, interruption counts, and medians for `responseMs`, `interruptionMs` and `gateMs`.

## Privacy and scope

- **Local to the browser:** Recorded clips, imported audio files, manual labels and imported timing JSON stay in browser memory. Nothing is uploaded, persisted to storage or sent to a Company or model by `/conversation-lab`.
- **Not a live benchmark runner:** Manual clip review complements — and does not replace — the offline three-mode replay and controller simulations in [Conversation Benchmark 2.0](conversation-benchmark.md) and the bucketed metrics report in [Conversation observability](conversation-observability.md#voice).

## Verification

- Unit tests: `apps/playground/app/conversation-lab/evaluation.test.ts` and `use-audio-recorder.test.ts`.
- Browser test: `apps/playground/e2e/conversation-lab.e2e.ts` (included in `pnpm e2e`).
