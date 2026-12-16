# Security boundaries and trust model

Poppy Lab separates what a language model can suggest, what a browser channel can display, what deterministic server code enforces, and what deployment infrastructure must enforce. This page is a map of those boundaries across the current codebase. It is not an independent security audit or conformance certification.

## 1. The model boundary

Everything sent to a model can leak into prose or tool arguments. Deterministic code keeps credentials and authority out of model context:

- **Never in prompts, tool outputs or traces:** OAuth access and refresh tokens, authorization codes and URLs, PKCE verifiers, OAuth `state`, private root/delegated/DPoP keys, Session JWTs, passkey ceremony secrets, API bearer/refresh tokens, and `VOICE_ACCESS_SECRET`.
- **Untrusted Company content (§10.1):** API payloads, Company Agent replies, feedback alternatives, skill text, tool descriptions and operation summaries are marked `untrusted_company_content` and treated strictly as data. Direct Conversation messages (§8.10) never enter model history.
- **No model approval or grant authority:** Tools take validated parameters, never arbitrary URLs, headers or approval tokens. `notAddressed()` (`packages/pap-agent/src/addressed.ts`) blocks calls to Companies the user did not address; `runModel()` stops on nonempty text without restarting tools from assistant prose (`packages/llm-adapters/src/server.ts`).
- **Typed answers:** The selected model may classify which option of an open question the user's words pick (`message-reading.ts`), without Company content in that reading; deterministic code (`chat-answers.ts`, `chat-decisions.ts`) enforces the open question, exact revision, absence of `?`, and absence of competing requests.
- **No restoration of forgotten memory:** If `forget_earlier` or `forgetConversationMemory()` clears model history, a failed model attempt never restores forgotten history (`session-memory.ts`, `local-memory.ts`).

## 2. Browser vs server boundary

- **Browser UI entry (`@poppy-lab/pap-agent/ui`):** Playground and Voice import browser-safe view helpers and types from `packages/pap-agent/src/ui.ts`. Grants, persistence, HTTP handlers and model clients are kept out of the browser value graph (`apps/voice-demo/src/client/lib/agent-ui.test.ts`).
- **Client coordination (`@poppy-lab/pap-channel`):** Owns local generations, optimistic barriers, ordered delta validation (`deltaSequence`), proposal reconciliation (`ProposalReconciler`), decision holds (`decision-hold.ts`), and single continuation claims (`ConsentContinuation`). Client checks are preflight UX only; the server revalidates every mutation.
- **API v1 boundary (`api-http.ts`, `agent-account-http.ts`, `api-contract/`):** Strict Zod contracts validate every path and body parameter with project-written error messages that never echo submitted secrets or malformed tokens. Browser mutations require same-origin `Origin`; native apps send no `Origin` and authenticate with rotating bearer/refresh tokens. Adding/removing passkeys or creating link codes requires a fresh passkey step-up (`Poppy-Step-Up`).

## 3. Approval authority and account isolation

- **Pre-transport checkpoint:** Both manual and automatic first approvals reserve an exclusive claim in `account-operation-authority.ts` and atomically checkpoint the `uncertain` approval under the conversation lease before any outbound Company request (`approval-checkpoint.ts`, `runs.ts`). A failed checkpoint stops before transport (`dispatchState: "not_dispatched"`).
- **Standing instructions:** Evaluated in deterministic code against exact server `terms`, bound to the Company account (`Connection.companyAccount`), and rechecked at the durable checkpoint against versioned instruction records and tombstones. Hourly quota is reserved atomically and is not refunded on ambiguous writes, late merges or compatibility-store saves.
- **Cross-conversation fences and transfers:** Pending claims, Retry interlocks, `!flight:` markers and source account fences (`authority-handoff.ts`, `merged-authority.ts`) prevent a second conversation or an account claim/transfer from issuing a duplicate approval while an outcome or replacement is unresolved. See [operation policy](operation-policy.md) and [operational recovery](operation-recovery.md).
- **Read-only evidence:** `Proposal.informational: true` identifies non-actionable evidence (for example from a removed connection). Neither UI nor server permits approve, decline, retry, settle or receipt generation on it, even after reconnecting the origin.

## 4. Public chat vs local Native experiments

- **Separate entry points:** Public HTTP/Playground/Voice traffic enters `chat()` / `chatTurn()` (`packages/pap-agent/src/chat.ts`), which refuses legacy top-level Native flags rather than silently falling back to ordinary chat. Local development experiments enter `nativeChatTurn()` (`packages/pap-agent/src/native-entry.ts`) over the shared `chat-engine.ts`.
- **Local drafting before disclosure:** Native proposal preparation (`native-proposal.ts`, `native-workspace.ts`) separates local argument drafting from explicit disclosure to a Company. Replacement drafts stay local until explicit disclosure of the exact reviewed revision.
- **Checked preference without restoring capabilities:** `localSelection()` (`packages/pap-agent/src/local-selection.ts`) can reopen a Direct workspace preference after readback, rotating `selectionGeneration` to fence older selections and tickets without reviving prior write/draft capabilities.
- **Memory reset invalidation:** `forgetConversationMemory()` (`packages/pap-agent/src/local-memory.ts`) is a host-only control that clears model context, advances `memoryGeneration` and invalidates pre-forget Native selections without erasing visible transcript or operation evidence.

## 5. Private service inbox boundary

- **Outside the model loop:** `PrivateInbox` (`private-inbox.ts`) and `serviceInbox` (`service-inbox.ts`) deliver recipient-scoped private clarifications from host-supplied bindings without entering model prompts, memory, speech or active chat routing.
- **Journal before dispatch:** `serviceInbox` binds each selection to a host-issued `(id, revision)` and opaque option ID, and reserves an attempt in the host `ReplyJournal` before dispatch. Ambiguous outcomes stay blocked until `recover()` reads authoritative evidence by ID and revision; there is no automatic resend. See [service participants](service-participants.md) and [PAP 1.0 inbox analysis](pap-inbox-analysis.md).

## 6. Network and Voice server boundaries

- **SSRF and transport:** `packages/pap-client/src/transport.ts` enforces HTTPS-only public destinations (plain HTTP only for the exact five local demo origins in development), DNS pinning on Node (`undici`), manual redirect checks, response byte/time caps, and per-origin `Retry-After` cooldowns. Workers builds exclude `undici` and enforce `global_fetch_strictly_public`.
- **Voice server-funded access (`apps/voice-demo/src/server/api-policy.ts`):** Browser callers use BYOK in Settings by default. Server-configured `OPENAI_API_KEY` and `TYPESAFE_API_KEY` are disabled unless `VOICE_ACCESS_SECRET` (at least 32 random ASCII characters) matches `X-Voice-Access` on the request, injected only by a trusted authenticating reverse proxy that strips incoming client headers first.
- **Voice API guards:** Same-origin `Origin` and `Sec-Fetch-Site` enforcement on writes, 256 KiB body cap, per-instance load shedding (180 writes/min and 10 Realtime sessions/min), and bounded public web reads via the PAP public transport (500,000 bytes, 8 seconds).

## 7. What code enforces vs what infrastructure must enforce

| Layer                           | Enforced in code                                                                                              | Must be enforced by deployment / edge / proxy                                                                       |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| **Playground & Companies**      | Sealing at rest (`POPPY_STATE_KEY`), per-visitor Durable Objects, per-client cap shares, CSRF origin checks   | Edge IP rate-limiting in front of Companies, secret management (`POPPY_IDENTITY`, `POPPY_STATE_KEY`, Turnstile)     |
| **Voice Demo**                  | `X-Voice-Access` constant-time check, origin/fetch-metadata checks, 256 KiB body cap, per-instance load guard | Authenticating reverse proxy stripping `X-Voice-Access`, restricting direct origin access, per-user spending caps   |
| **External Company compliance** | Operations v3 validation, revision/terms binding, no-op rejection, SSRF checks                                | Remote Company actually enforcing proposal-only POSTs and real customer authentication (passwords/passkeys)         |
| **Private inbox pilot**         | Local binding/session checks, pre-dispatch journaling, bounded pagination and option validation               | Real host authentication, atomic server-side CAS on revision/audience/task, production key management and retention |
