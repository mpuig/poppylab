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
  - Language selector (**English, Español**) and Settings drawer for voice, optional Jev checks, and LLM provider.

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

## Voice approval and experimental turn end

- **Approvals:** Review the exact proposal on its card. The only voice-eligible operation is a zero-fee change to the regular delivery day on the hosted Juniper demo (`https://grocery-demo.poppylab.dev`), with the expected structured terms and exactly one pending revision. Say, for example, **“I approve moving my recurring delivery to Saturday”** or **“Apruebo cambiar mi entrega recurrente al sábado”**. “Yes,” questions, corrections, and approvals for other days don't count. To change the terms, decline the pending proposal on the card, then ask again. Payments, other sensitive actions, unknown operations, local demo origins, missing or stale transcripts, and ambiguous proposal matches require the on-screen card. Voice evidence is single-use and expires 12 seconds after speech stops.
- **Optional Jev approval guardrail:** In Settings, enable the Jev approval guardrail to add a veto before an otherwise eligible spoken approval. Jev does not authorize the operation. A negative verdict requires explicit reconfirmation or the card. Missing credentials, timeout, unavailable or invalid verdicts require the card; they never approve. The card works without Jev.
- **Experimental Jev turn end:** Enable separately in Settings and restart voice. OpenAI `semantic_vad` still detects and commits speech, but automatic response creation is disabled in this mode. A complete finalized transcript (Jev score ≥ 0.80) unlocks the Realtime response; an incomplete transcript waits for resumed speech or the 1.5-second budget after VAD commit. Missing transcription or unavailable Jev falls back to the VAD boundary no later than that budget (provided the Realtime connection can accept a response). New speech aborts stale checks, cancels output and invalidates previous voice evidence. With the experiment off, OpenAI owns automatic response creation and interruption as before.
- **Keys and data:** Both Jev checks accept the Settings TypeSafe key (BYOK) or fall back to the server's `TYPESAFE_API_KEY`. The enabled checks send finalized text, and for approval the spoken proposal summary, to TypeSafe AI through the existing Voice Demo endpoints. Keys are only stored in the browser when **Remember keys** is chosen.

**Limitations:** This is a Voice Demo client policy, not a new PAP authorization layer; it does not change policies of other clients or server-side standing instructions. Client-side pending checks and revision checks do not lock another client out of the conversation. Interrupting prevents stale local dispatch but cannot undo a request already accepted by Poppy. Turn end does not predict speech boundaries before OpenAI VAD; the experiment can add a pause, and spontaneous voice notices may be skipped while a turn is active. Pronunciation, ASR punctuation, or different wording may require a tap. Event flows are tested with mocked Realtime and Jev, not live services.
