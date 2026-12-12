# Poppy Voice Demo (`@poppy-lab/voice-demo`)

A TypeScript full-duplex continuous-voice web app built as an **external client** of Poppy Lab's `/api/v1` API, using **OpenAI Realtime WebRTC (`gpt-realtime`)** for native speech-to-speech conversation, live **web search**, and optional **TypeSafe AI (Jev)** guardrails.

## Features

- **External Client Flow (`/api/v1`):**
  - Proxies `/api/poppy/*` to either local Poppy Lab (`http://localhost:3000`) or `https://poppylab.dev`, stripping `Origin` and cookies so Poppy treats it strictly as an external client app.
  - Authenticates via **WebAuthn Passkeys** (creating or signing in to an agent account to receive Bearer + rotating refresh tokens) or imported **API Session Tokens**.
  - Single-flight rotating refresh token handling (`POST /api/v1/sessions/refresh`), one-time Company sign-in links (`POST /api/v1/conversations/{id}/sign-ins`), and background `/events` SSE sync.
- **Full-Duplex Native Voice (OpenAI Realtime WebRTC):**
  - Low-latency WebRTC speech-to-speech with native `semantic_vad`, echo cancellation, and instant barge-in.
  - Modular XML system prompt with live `session.update` state sync (connected Companies, sign-in status, pending proposals).
  - Real-time tools wired to Poppy `/api/v1` (`ask_poppy_agent`, `decide_proposal`, `open_company_signin`, `get_inbox_and_receipts`) plus live `web_search`.
- **Voice + Interactive UI:**
  - Live transcript distinguishing User, Iris (Agent), and Company words (`§10.1`), collapsible **Tool / Activity Trace** panels, Operations v3 **Proposal approval cards**, and a **Pending Inbox + Action Receipts** sidebar.
  - Language selector (**English, Español, Català, Français**) and Settings drawer for voice selection, Jev approval guardrail toggle, and LLM provider.

## Quick Start

1. Start Poppy Lab locally (if targeting `http://localhost:3000`):

   ```sh
   pnpm dev
   ```

2. Copy `.env.example` to `.env.local` and set `OPENAI_API_KEY` (and optionally `TYPESAFE_API_KEY` for Jev):

   ```sh
   cp apps/voice-demo/.env.example apps/voice-demo/.env.local
   ```

3. Start the voice demo on `http://localhost:4600`:

   ```sh
   pnpm dev:voice
   ```
