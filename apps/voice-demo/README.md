# Poppy Voice Demo (`@poppy-lab/voice-demo`)

A TypeScript continuous-conversation voicebot web app built as an **external client** of Poppy Lab's `/api/v1` API, using **ElevenLabs** for Speech-to-Text (`scribe_v1`) and streaming sentence-by-sentence Text-to-Speech (`eleven_flash_v2_5` / `eleven_multilingual_v2`).

## Features

- **External Client Flow (`/api/v1`):**
  - Proxies `/api/poppy/*` to either local Poppy Lab (`http://localhost:3000`) or `https://poppylab.dev`, stripping `Origin` and cookies so Poppy treats it strictly as an external client app.
  - Authenticates via **WebAuthn Passkeys** (creating or signing in to an agent account to receive Bearer + rotating refresh tokens) or imported **API Session Tokens**.
  - Single-flight rotating refresh token handling (`POST /api/v1/sessions/refresh`) and one-time Company sign-in links (`POST /api/v1/conversations/{id}/sign-ins`).
- **Continuous Hands-Free Voice (ElevenLabs):**
  - Web Audio API Voice Activity Detection (VAD) with configurable sensitivity and barge-in interruption while Iris is speaking.
  - Streams Poppy's `Accept: text/event-stream` `message.delta` events and speaks each sentence's `spoken` field via ElevenLabs TTS as soon as it arrives.
- **Voice + Interactive UI:**
  - Live transcript distinguishing User, Iris (Agent), and Company words (`§10.1`).
  - Operations v3 **Proposal approval cards** (Approve / Decline / Retry / Settle) and quick-reply choice buttons alongside voice responses.
  - Language selector (**Español, English, Català, Français**) and Settings drawer for ElevenLabs key/voice and LLM model API key (`openai-compatible`, `anthropic`, or `demo`).

## Quick Start

1. Start Poppy Lab locally (if targeting `http://localhost:3000`):

   ```sh
   pnpm dev
   ```

2. Optionally copy `.env.example` to `.env.local` and set `ELEVENLABS_API_KEY` (or paste it in the Settings drawer in the UI):

   ```sh
   cp apps/voice-demo/.env.local.example apps/voice-demo/.env.local.local
   ```

3. Start the voice demo on `http://localhost:4600`:

   ```sh
   pnpm dev:voice
   ```
