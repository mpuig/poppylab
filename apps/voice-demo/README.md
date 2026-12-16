# Poppy Voice Demo (`@poppy-lab/voice-demo`)

A TypeScript full-duplex continuous-voice web app built as an **external client** of Poppy Lab's `/api/v1` API, using **OpenAI Realtime WebRTC (`gpt-realtime`)** for native speech-to-speech conversation, live **web search**, and optional **TypeSafe AI (Jev)** guardrails.

## Features

- **External Client Flow (`/api/v1`):**
  - Proxies `/api/poppy/*` to either local Poppy Lab (`http://localhost:3000`) or `https://poppylab.dev`, stripping `Origin` and cookies so Poppy treats it strictly as an external client app.
  - Authenticates via **WebAuthn Passkeys** (creating or signing in to an agent account to receive Bearer + rotating refresh tokens) or imported **API Session Tokens**.
  - Single-flight rotating refresh token handling (`POST /api/v1/sessions/refresh`), one-time Company sign-in links (`POST /api/v1/conversations/{id}/sign-ins`), and background `/events` SSE sync.
- **Full-Duplex Native Voice (OpenAI Realtime WebRTC):**
  - Low-latency WebRTC speech-to-speech with native `semantic_vad`, echo cancellation, and instant barge-in.
  - Static Realtime policy; advertised Companies and capabilities are fetched through a read-only tool from the selected deployment's public `/api/v1/companies` catalog.
  - Real-time tools wired to Poppy `/api/v1` (`ask_poppy_agent`, `decide_proposal`, `open_company_signin`, `get_inbox_and_receipts`) plus live `web_search`.
- **Voice + Interactive UI:**
  - Live transcript distinguishing User, Iris (Agent), and Company words (`§10.1`), collapsible **Tool / Activity Trace** panels, Operations v3 **Proposal approval cards**, and a **Pending Inbox + Action Receipts** sidebar.
  - Separate interface (**English, Español**) and starting voice language (**English, Español, Català, Français**) selectors. Settings offers voice, optional Jev checks, and LLM provider.

## Quick Start

1. Start Poppy Lab locally (if targeting `http://localhost:3000`):

   ```sh
   pnpm dev
   ```

2. Use your own provider keys in Settings. Enter the **OpenAI Realtime API key** under Full-Duplex Voice and the conversation model key under its own provider. They are separate even when the conversation model also uses OpenAI. Jev has its own TypeSafe key. Keys are kept only for the current page unless you choose **Remember this key in this browser** for that field and save. Replacing a key requires a new opt-in. Leave remembering off on shared devices. Setting provider keys in `.env.local` alone no longer makes them available to browsers.

3. Start the voice demo on `http://localhost:4600`:

   ```sh
   pnpm dev:voice
   ```

Browser-funded web search still uses the OpenAI-compatible conversation model key when that provider is selected, not the Realtime key. Otherwise, web search needs authenticated server-funded OpenAI access.

**Upgrading existing Voice settings:** Re-enter any existing model or Realtime key in the correct field. Voice does not reuse the old shared model key because its provider and purpose cannot be verified. A previously remembered TypeSafe (Jev) key can still be restored because it had a dedicated field and prior opt-in. The old browser key record is removed on the next successful settings save; to remove it immediately, clear this site's local storage (which also clears the saved sign-in).

## Server-funded access

Server keys are disabled unless `VOICE_ACCESS_SECRET` (at least 32 random ASCII characters) matches `X-Voice-Access` on that request. Only a trusted authenticating reverse proxy should inject this header. Strip any incoming value first, preserve the public HTTPS origin, restrict direct origin access and keep the secret out of the browser, logs and URLs. Never use the Poppy bearer token as proof of Voice access. Without a proxy use BYOK. Deploying this change without configuring that boundary switches existing installations to BYOK. Verify this before rollout.

Voice requires a matching `Origin` on API writes and checks browser fetch metadata. API bodies are limited to 256 KiB. Each server instance accepts up to 180 writes and ten Realtime session requests per minute. These are local overload guards, not distributed quotas. Enforce per-user limits and a spending cap at the proxy/provider. Only the configured default Poppy target may receive the server key. Public web reads use the PAP public transport (500,000 bytes, eight seconds); Workers must retain `global_fetch_strictly_public`.

## Client lifecycle

[App.tsx](src/client/App.tsx) wires the views to hooks. The [channel SDK](../../docs/channel-sdk.md) coordinates local work, and `@poppy-lab/pap-agent/ui` supplies browser-safe view helpers and types without importing agent grants, storage or models (`src/client/lib/agent-ui.test.ts`). The [agent runtime](../../docs/architecture.md) owns the stored conversation and checks every decision. The WebRTC connection to Realtime and the event stream from Iris are independent.

| Concern                                 | Start here                                                                                                                                                                              |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Login, target and session changes       | [Session hook](src/client/hooks/use-voice-session.ts), [token storage](src/client/lib/voice-session.ts), [HTTP client](src/client/lib/poppy-client.ts)                                  |
| Microphone, mute, barge-in and turn end | [Realtime hook](src/client/hooks/use-voice-realtime.ts), [WebRTC client](src/client/lib/realtime-voice.ts)                                                                              |
| Conversation replacement                | [Switch hook](src/client/hooks/use-voice-conversation-switch.ts), [Realtime tools](src/client/lib/voice-tools.ts)                                                                       |
| Ordered events and queued writes        | [Event subscription](src/client/hooks/use-voice-events.ts), [coordinator](src/client/lib/voice-conversation-coordinator.ts), [display state](src/client/lib/voice-conversation-view.ts) |
| Choices and decisions                   | [Turns](src/client/hooks/use-voice-turns.ts), [proposals](src/client/hooks/use-voice-proposals.ts), [spoken approval checks](src/client/lib/voice-approval.ts)                          |

### What happens during a session

1. **Sign in.** Stored tokens belong to a specific server target. Web Locks serialize shared refreshes across tabs. Without Web Locks the client does not rotate shared credentials. A blocked refresh has a 20-second deadline. A timeout or an unreadable successful rotation retires the affected token pair, not a newer session. Logout forgets the local session without waiting for that lock; remote revocation is best effort, with a 10-second timeout.
2. **Start audio.** The 20-second WebRTC startup deadline covers both SDP negotiation and opening the data channel. A manual `response.create` has five seconds to receive its matching acknowledgement. On timeout, Voice can proceed to a newer turn without resending the old request. Stop cancels startup, closes resources and stops microphone tracks, including tracks returned after cancellation. Barge-in invalidates the previous tool turn, not a request already accepted by Iris.
3. **Send a turn.** The coordinator serializes mutations per conversation. An explicit Company hint must resolve unambiguously; Voice never silently redirects it to the only connected Company. HTTP and streamed turn results must match the requested conversation before publication. A finite streamed reply finishes at its terminal event, without waiting for the connection to close. The separate `/events` subscription supplies the ordered transcript. A mutation can expose a pending revision before the stream catches up, blocking queued text and text choices. A terminal mutation preserves the full final snapshot.
4. **Switch conversations.** An explicit switch retires the old audio session and preserves mute on restart. A voice tool preparing a replacement keeps the old conversation usable until the new one is ready. Interruption or failure before commit leaves the original target in place.
5. **Review outcomes.** A pending inbox read has ten seconds, including the response body. An unreadable response is a failed check, not an empty inbox. After an unconfirmed decision, Voice reads the conversation rather than replaying the decision. A former Company's informational record cannot be retried, settled or turned into a receipt. Reopening history does not give a receipt a fresh execution time. Manual successes are labelled as user-reported, not Company-confirmed. A newer negative result removes the receipt. Up to 40 timestamped corrections per account prevent stale tabs from restoring withdrawn receipts without keeping their terms. See [operation policy](../../docs/operation-policy.md).

### Offered services and spoken language

Ask what the current deployment offers or name the task you want to do. Iris can look up advertised service names, origins and areas through `list_offered_services`, without sending account or sign-in information. The tool returns up to 20 entries at a time and follows `nextPage` through the deployment limit of 50. It distinguishes an empty catalog from an unavailable one and flags results when entries were skipped. Pages read the current catalog, so results can change if the deployment updates it during the lookup. Service text is untrusted tool data, not system policy, proof of access, or authorization. For other providers, ask Iris to search the directory by task or brand. Directory matches are not connected until you choose one.

The voice language selector sets a starting preference for the next session, independent of the interface language. Speak or request a different language during a session without restarting. Transcription is not pinned to a single language. Realtime does not report a reliable locale for the finalized transcript, so the Jev turn-end check sends the text without a language hint, rather than reusing the starting preference. If Parallel Jev blocks a tool, the notice uses the demo’s English interface copy. Voice tools can pass the current turn's language to the catalog, Poppy and web search; the preference is used when there is no clear turn hint. Local repeat uses the selected voice language and requires a matching on-device voice. Detected language and accent quality depend on the provider. The spoken approval exception below still accepts only its existing English or Spanish wording; use the card rather than translating it.

### Local regression checks

Run from the repository root with `agent-browser` installed. The browser harness uses simulated services, audio and WebRTC. It does not measure live microphone quality, passkeys or provider latency.

```sh
pnpm --filter @poppy-lab/voice-demo test
pnpm --filter @poppy-lab/voice-demo build
(cd apps/voice-demo && node scripts/test-browser.mjs)
```

## Voice approval and experimental turn end

- **Approvals:** Review the exact proposal on its card. The only voice-eligible operation is a zero-fee change to the regular delivery day on the hosted Juniper demo (`https://grocery-demo.poppylab.dev`), with the expected structured terms and exactly one pending revision. Say, for example, **“I approve moving my recurring delivery to Saturday”** or **“Apruebo cambiar mi entrega recurrente al sábado”**. “Yes,” questions, corrections, and approvals for other days don't count. To change the terms, decline the pending proposal on the card, then ask again. Payments, other sensitive actions, unknown operations, local demo origins, missing or stale transcripts, and ambiguous proposal matches require the on-screen card. Voice evidence is single-use and expires 12 seconds after speech stops.
- **Optional Jev approval guardrail:** In Settings, enable the Jev approval guardrail to add a veto before an otherwise eligible spoken approval. Jev does not authorize the operation. A negative verdict requires explicit reconfirmation or the card. Missing credentials, timeout, unavailable or invalid verdicts require the card; they never approve. The card works without Jev.
- **Experimental Jev turn end (serial):** Select in Settings and restart voice. OpenAI `semantic_vad` still detects and commits speech, but automatic response creation is disabled in this mode. A complete finalized transcript (Jev score ≥ 0.80) unlocks the Realtime response; an incomplete transcript waits for resumed speech or the 1.5-second budget after VAD commit. Missing transcription or unavailable Jev falls back to the VAD boundary no later than that budget (provided the Realtime connection can accept a response). New speech aborts stale checks, cancels output and invalidates previous voice evidence. In Semantic VAD mode, OpenAI owns automatic response creation and interruption as before.
- **Experimental Parallel Jev:** Select instead of serial Jev and restart voice. Realtime starts its response at the VAD boundary while Jev checks the finalized transcript. The score does not delay or cancel speech. Tool dispatch waits for the check and is suppressed for incomplete turns or when the check is unavailable or times out. This is separate from the optional Jev approval guardrail.
- **Keys and data:** The Jev approval and turn-end checks accept the Settings TypeSafe key (BYOK) or, with authenticated server access, fall back to the server's `TYPESAFE_API_KEY`. The enabled checks send finalized text, and for approval the spoken proposal summary, to TypeSafe AI through the existing Voice Demo endpoints. The Jev key is only stored in the browser when its own **Remember this key in this browser** option is chosen and saved.

**Limitations:** This is a Voice Demo client policy, not a new PAP authorization layer; it does not change policies of other clients or server-side standing instructions. Client-side pending checks and revision checks do not lock another client out of the conversation. Interrupting prevents stale local dispatch but cannot undo a request already accepted by Poppy. Turn end does not predict speech boundaries before OpenAI VAD; serial Jev can add a pause, and spontaneous voice notices may be skipped while a turn is active. Pronunciation, ASR punctuation, or different wording may require a tap. Event flows are tested with mocked Realtime and Jev, not live services.

## Voice lab: compare VAD (A) and Jev (B)

1. Open **Voice lab** under the voice controls and enable local measurement. It starts with the next Realtime speech-start event and is off by default.
2. Start voice in **Semantic VAD / A**. Try a short question, a question with a mid-sentence pause, and speaking over a reply. Also try the existing stop-speaking button while a reply is playing: it cuts playback locally and requests Realtime cancellation/clear. A status message distinguishes spoken barge-in from pressing Stop.
3. Stop voice, select serial **Jev turn end / B** in Settings, and restart. Leave the separate Jev approval setting unchanged. Repeat the same prompts on the same browser and device. The Jev waiting indicator is visible while the gate is holding the turn. The export labels each turn with its running session's mode, including Jev fallback turns.
4. Optionally repeat in **Parallel Jev (experimental)**. In this mode speech does not wait for Jev, so compare the gate and response timings separately.
5. Select **Download JSON** before turning measurement off. You can use one capture across all three modes. Turning measurement off, reloading or signing out discards the in-memory capture. Only the last 500 observed turns are kept. The v1 export includes `droppedTurns`; start a fresh capture before reaching the limit for paired benchmarks. The Playground's Conversation Lab keeps the manual clip comparison in A/B and accepts all three modes in imported timing JSON.

The file contains exactly this v1 shape (example values):

```json
{
  "version": 1,
  "turns": [
    {
      "mode": "vad",
      "responseMs": 220,
      "interruptionMs": 37,
      "gateMs": null,
      "interrupted": true
    },
    {
      "mode": "jev",
      "responseMs": 430,
      "interruptionMs": null,
      "gateMs": 180,
      "interrupted": false
    },
    {
      "mode": "parallel",
      "responseMs": 225,
      "interruptionMs": null,
      "gateMs": 310,
      "interrupted": false
    }
  ]
}
```

- `responseMs`: from receipt of the turn's Realtime `speech_stopped` event to receipt of the first matching `output_audio_buffer.started`. A spoken tool follow-up can supply that first output. `null` means no matching playback was observed.
- `interrupted`: spoken barge-in or the stop-speaking control while this turn's output was playing. The flag belongs to the reply that was interrupted, not the speech that interrupted it. `interruptionMs`: from that trigger to receipt of a matching `output_audio_buffer.cleared` or `stopped` event; `null` if none was observed.
- Optional v1 diagnostics: `firstTextMs`, `checkMs`, `verdict`, `interruptionSource`, `cancelled` and `toolsBlocked`. The [offline report](../../docs/conversation-observability.md#voice) reads both older and newer captures. No export is uploaded by Voice.
- `gateMs`: measured from when both speech stop and commit have been observed. For serial Jev it ends at gate release, including fallback, excluding any later wait for an earlier response to clear. For Parallel Jev it ends when the check resolves and does not measure a delay before speech. `null` for VAD or when the gate timing was not measured.

These rounded millisecond intervals use a monotonic browser clock and Realtime events, not acoustic timestamps; they include transport and scheduling effects. Pending or superseded turns can have missing values. Keep those counts separate when comparing distributions. The export contains no audio, text, IDs, keys, or absolute times. Measurement does not upload or persist telemetry and does not change the usual OpenAI, Poppy, or optional Jev data flows.

After stopping continuous voice, **Repeat locally** reads back the last finalized Iris reply using an installed on-device browser voice for the selected language, if available. It is not a replay of the original audio and cannot submit a voice turn, issue a tool call, or approve a proposal. **Stop repeat** cancels readback; restarting live voice also cancels it before opening the mic.
