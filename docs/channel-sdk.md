# Poppy channel coordination

`@poppy-lab/pap-channel` is browser-safe TypeScript. It owns local lifetimes,
ordering, and client preflight checks. It does not own routes, wire schemas,
React state, storage, account credentials, provider calls, or WebRTC. Client
checks are not authorization; the server still validates each mutation.

See the [workspace setup and restore example](../packages/pap-channel/README.md) and [architecture map](architecture.md). The SDK is a private TypeScript package, not an HTTP client or an iOS framework.

## Building an external client

Start with the [OpenAPI contract](../packages/pap-agent/openapi.json). All paths below are relative to `/api/v1`. Playground's cookie-based `/api/chat` and `/api/account` routes have different shapes. Do not copy those payloads into a native app.

1. **Authenticate.** Follow [the native passkey flow](pap-agent.md#a-native-client-an-iphone-app). Keep the token pair in protected storage, scoped to the server and account. Serialize rotating refreshes across all users of that pair. Do not reuse a refresh token if the outcome of its exchange is unknown.
2. **Open.** Create with `POST /conversations` or read `GET /conversations/{id}`. Verify the returned ID. Render an inactive conversation read-only. For a live one, subscribe to `GET /conversations/{id}/events` with the bearer token. Apply its opening `state` and subsequent events in order. On reconnect discard the old subscription and start from the new `state`.
3. **Send.** Use `POST /conversations/{id}/messages` with `{ text, model? }` or `POST /conversations/{id}/answers` with `{ answer, model? }`. Forward the complete server choice, not its label. Start with JSON. For streaming, request `text/event-stream` and distinguish the finite turn response from the ongoing event subscription.
4. **Sign in to a Company.** Open the single-use link from `POST /conversations/{id}/sign-ins` in a browser. A browser redirect is a hint. Check the conversation for the outcome and a current continuation. Do not infer completion from an existing signed-in flag when widening access.
5. **Decide.** Use `POST /conversations/{id}/proposals/{proposal}/decision` with `{ company, revision, decision }`. Only `settle` also takes `outcome`. Preserve opaque revisions and check [operation policy](operation-policy.md). An inbox item from `GET /pending` is a navigation aid, not a grant.
6. **Leave.** On logout invalidate the session locally before waiting for remote cleanup. Stop subscriptions, discard private snapshots and clear credentials. A transport timeout leaves the outcome of a sent mutation unknown. Reconcile from the server before offering a next action.

For example, in Swift use an actor to serialize access to the rotating token pair. Capture a generation identifier in each `URLSession` task and check it again after each suspension before updating the UI. Cancel the old event task when changing conversations. A second opening of the same ID still needs a new generation. These are implementation suggestions, not a dependency on the TypeScript package.

## Session and conversation work

Keep one `ChannelSession` per mounted client. Capture `channel.session` for
account-level work (authenticate, list companies or refresh the inbox) and
`channel.conversation` for conversation-level work. `ChannelWork` exposes
`signal` and `isCurrent()`. Pass the signal to transport; recheck after each
await and before publishing a delta, opening a browser tab, firing a follow-up,
or clearing busy state. Identity changes use `resetSession`, even when the URL
is unchanged. Ordinary conversation changes leave session work alive.

- `switchConversation(id?, phase?)` deliberately opens a fresh generation.
  Work can belong to the generation even before it has an ID.
- `adopt(expectedScope, id, phase?)` accepts an adapter-validated response's
  conversation ID even on the first request. If it returns a different scope,
  transfer **only that successful request** to the returned scope; other
  requests and streams retain their old scope. A same-ID adoption preserves the
  scope. Do not adopt a response until you've read the body you need: adoption
  aborts the old scope. Use `"opening"` when the response did not bring a
  complete base for the new address.
- `beginReplacement(parentSignal?)` preserves the conversation on screen while
  another is being fetched or created. Send the attempt's `signal`; `commit`
  a validated result only when the attempt (and any enclosing voice tool turn)
  can still publish. On error/interruption call `cancel` (or abort the parent).
  Other replacements, a switch or logout make the attempt stale. Do not clear
  the old conversation before `commit`. Commit with `"ended"` for read-only
  history, or with `"opening"` when a full read is still needed.
- `endConversation(expectedScope)` invalidates old work without dropping the
  ID, including if the old scope did not have an ID. The new scope allows
  history reads and refuses mutations. Use it for an accepted end/reset notice;
  use `switchConversation()` for a reset that opens a new blank conversation.
  In both cases synchronously clear busy indicators, partial text, queued UI
  affordances, and sign-in tracking as appropriate. Stale `finally` blocks
  deliberately cannot clean up the new generation.
- `ConversationWork.enqueue(task)` runs mutations in order **within that
  generation**, not across the account. It runs only when open and passes the
  generation's signal; it returns `undefined` if skipped or canceled. Check
  permissions, pending proposals, exact choices and tool-turn currency at the
  head of the queue. Apply a result needed by the next task **inside** the queued
  callback. A live error rejects without poisoning successors. A hung task in an
  invalidated generation cannot pin the next conversation's queue. Direct
  callers may use `beginMutation()` instead when the UI already serializes them.
  This is a dispatch gate, not a write lock across tabs.

`abortable(signal, task)` also releases an awaiting caller if I/O ignores the
signal. It does not undo a request that reached the server. The adapter still
owns cancellation and must check its scope before any side effects after the
await. Do not retry a mutation because its result is no longer wanted.

### Playground: opening restore is a barrier

For an existing address enter `"opening"` synchronously before any user work.
Keep the composer usable but prevent sends and other mutations at both UI and
handler entry until the base is complete. In particular, do not clear typed
text or add an optimistic bubble for a blocked submission. Apply this to
chat, Company changes, consent, and standing instructions, not just the send
button. On an account change use `resetSession(id)` to start a new opening base.

Call `scope.beginRestore()` for a snapshot; each `RestoreWork` has its own
signal and currency and supersedes outstanding restores. Consume it with
`finish(complete)` exactly once. A true return means the read was still current
and can be applied synchronously; `complete` means the adapter validated the
whole opening base (including transcript and Companies, even if empty). A read
that failed or was incomplete must not unlock the page: call `finish(false)`,
show a retry affordance, and preserve typed input. On retry start a new restore.
An accepted read-only/missing reply should transition the generation before
publishing its read-only view or the missing state. A successful same-address
mutation invalidates an already-started restore when dispatched; it need not
invalidate unrelated work in that generation. Schedule any active refresh that
must see the result after the mutation finishes, not midway through its write.

For a finite answer stream, create one `deltaSequence()` per response. Validate an unknown payload with `isAnswerDelta` before passing it to that sequence. Reject explicit event names that contradict the payload. Each message starts at index zero and advances by one without changing its `own` flag. Reject invalid progress before publishing it. The final envelopes remain specific to the channel (`answer` in Playground and `turn` in Voice); progress alone is never a receipt.

Capture a scope at request entry for first requests, streamed deltas,
final results, consent checks and instruction changes. On an accepted response
replacement update the address from `adopt`; rebind that request's guards to the
returned scope and read a complete view when needed. Never use a
partial chat response to establish the opening base, and do not apply the old
opening read over a later transcript. A blocked send can be submitted after the
complete restore without reconstructing history from chat replies.

## Proposals and ordered SSE (Voice)

A slot can be created and withdrawn entirely during a mutation. Its withdrawal still outranks a late HTTP overlay. Voice validates the stream base and each delta before publication. A malformed delta or 15 seconds without activity forces a fresh subscription; keepalive comments count as activity. An archived snapshot never restarts audio. The sequential Jev controller also bounds the wait for cancellation acknowledgement to five seconds and isolates late events from newer speech. In every mode, new speech revokes playback immediately, even if a previous response has not started playing yet. Only a stop event for the current input item ends that speech. Voice bounds account and catalog HTTP requests at ten seconds, including the response body.

On failed writes, reload rather than replay. A Company success hint followed by an authoritative `uncertain` record permits explicit local settlement only. It never authorizes Retry. A save error alone cannot reopen a decision: require `dispatchState: "not_dispatched"` and a fresh exact `proposed` record before allowing another manual decision. The SDK's `decisionRecoveryState` describes the required state, and `DecisionHold`, `holdEvidence` and `activeCooldown` (`decision-hold.ts`) hold per-revision unconfirmed evidence and `Retry-After` cooldowns without letting weaker late errors erase success evidence or shorten an active hold; the channel verifies scope, revision, eligibility and cooldown.

A known refusal differs from a failed save. `retryNeedsReview` recognizes a Retry answered by `409 approval_not_accepted`, including an older server's stale `uncertain` hint. Only an exact, active `proposed` reread can restore manual review. Do not grant automatic approval, replay a POST, override an earlier success hold or accept a different revision.

A failed local decline can also prove `not_dispatched`. A failed list read (`409 conversation_read_conflict`) is not an empty inbox. On `approval_unsettled`, do not send a new approval in a different conversation: check the original decision. Playground can keep sending unrelated text during decision recovery by setting `noDecisions: true` on its internal chat request. The server then disables decisions for that turn; the flag never grants authority.

Require a valid `state` for the requested conversation at the start of every subscription. A failed or mismatched opening snapshot invalidates that stream, including subsequent messages without their own conversation ID. Reconnect rather than applying them to the previous base. A missing or gone conversation (`404` or `410`) retires the conversation and its audio, not the account session.

Keep a `ProposalReconciler<P>` for one conversation scope; discard it when the
scope ends or changes. Existing wire proposals satisfy `ChannelProposal`.
Continue reducing `/events` into a **raw SSE state** with the existing reducer;
seed from the initial load until the stream opens. Pass its proposals to
`observe(proposals, removedOrigins)` after an ordered event. Use the returned
list (or `proposals` getter) in the display state. `removedOrigins` contains
origins no longer connected, not former origins that also have a new active
connection. On a Company access change, call `invalidateOrigins` for the affected origins and reject stale publications for those Companies. Keep unrelated pending revisions. On an account switch discard the whole view. Do not feed the reconciled display list back into the SSE reducer.
When the server announces expiry, normalize it before observing the event.

Inside the serial task and just before dispatch, capture
`const mutation = reconciler.beginMutation()`. On a current same-conversation
turn or decision response, combine **only its proposals**, via
`mutation.publish(result.state.proposals)`, before allowing the next task to run.
Do not treat an active mutation's transcript, Company list or auth state as an SSE event. If the mutation reports the conversation ended first, preserve its complete terminal snapshot, including redactions, before closing the stream. The
publication ticket is single-use. Skip it if the scope, active state or caller
has since changed. The next task checks `hasPendingProposal` at dispatch (this
also blocks a pending revision not yet seen in SSE).

The slot key is `(company origin, proposal ID)`; decisions use the **exact**
`(company origin, proposal ID, revision)` using `proposalRef` and `findProposal`.
Revisions are opaque. For example if SSE has `r1 declined` and a response
returns `r2 proposed`, show/block on r2 without losing the SSE transcript. SSE
catching up to the known predecessor doesn't undo r2. A conflicting ordered
SSE revision observed during the request wins; unrelated Company/operation
updates don't interfere. SSE acknowledging the provisional decision, reporting
an unrelated revision for the same slot, or observing removal supersedes the
provisional record. Within one revision, a strictly newer server `changedAt`
can distinguish a return to the original state from an old frame. For example,
a user may need to decide again after the Company declined an agent approval,
even when the stream skipped the intermediate `uncertain` state.
The wire does not provide a comparable mutation/SSE global
sequence: this baseline rule requires preserving stream order per subscription
and cannot infer the order of arbitrary competing snapshots. On reconnect use
its opening `state` and never apply events from the closed subscription.
Pass `{ snapshot: true }` as the third argument to `observe` for that opening
state. An absent proposal then clears its provisional record even if the old
stream never showed it. Keep the default for incremental events, including
`messages.replaced`: removing one slot must not clear another slot at the same Company.

`isPendingProposal` checks the deadline for `proposed` only. Unknown-outcome
approvals (`uncertain`) are not pending terms and don't expire via that check.
Use `canDecideProposal` on the card and again at dispatch with a
`ProposalPresence` of `active`, `removed`, or `unknown`:

- A live, exact proposal on an active connection allows approve/decline/wait.
- An exact `uncertain` approval on an active connection can be eligible for retry or settlement. The server separately checks retry evidence and access.
- `informational: true` rules out all decisions and receipts, even after reconnection. The adapter must check that field before calling the SDK or map the record to non-active presence. `ChannelProposal` itself does not carry the flag.
- Ended conversations, former proposals or indeterminate ownership don't allow
  any operation action. Continue to display their non-actionable evidence.

Playground can map its operation (`operation_id`, `expires_at`) into the small
shape and gets presence directly from `connections` versus `former`. Voice
must use Company origin, not a display name. Its flat wire list can include a
former uncertainty from an origin that has since reconnected: without a way to
prove that the exact record is on the active connection, treat that uncertainty
as `unknown`. An ended conversation also cannot start login or accept a chat
message, answer or tool mutation; check active state independently of whether
there are any proposals or visible sign-in buttons.

## Consent, pending reads, and finite streams

- `consentProgress(wait, observation, active)` only completes a tracked wait
  for the same Company, with sign-in and a newer consent count than the supplied
  baseline, in an active conversation. Map `pending` from a consent-specific
  observation (Voice `signingIn`; Playground's explicit server hint if
  restoring: `signInExpiresAt`, in Unix milliseconds). Generic `authPending` can reflect other busy work and is not
  sufficient to start watching/restoring a login. On a network failure keep
  waiting or time out; don't pass a fabricated negative observation. The
  adapter owns the polling cadence, popup, expiry and generation checks.
  Process a newer server deadline and consent completion on every authoritative
  refresh, including a reload triggered by adding another Company. Otherwise a
  refresh can clear the wait before the poll sees the continuation.
- `ConsentContinuation` is scoped to a `ConversationWork`. Derive the
  `ContinuationOffer` from the **current last message** with a server-issued
  automatic go-on (`goOn` / `goOn.auto` plus a live `resume` choice); make its
  key stable across duplicate SSE snapshots/checks and distinct for a newly
  offered continuation. Do not call `claim` merely because a company is
  connected, a consent tab was restored, or a resume button is shown. Supply
  trustworthy signed-in origins and whether a proposal blocks the turn. For
  Playground, require an observed consent completion and match the offered
  Company against the one(s) just completed. Claim at actual dispatch, not when
  queuing a possibly stale offer; reread the offer and check its key. Only a
  still-live, matching explicit read resume is returned, once. A claim is not
  a retry instruction and grants no authorization.
- Pass the original `{ resume, resumeId }` answer unchanged. `resume` names the Company origin. The opaque `resumeId` identifies a wait, not a task. The SDK deduplicates by that ID even if a new message repeats the offer. Only pre-existing legacy waits accept `{ resume }` alone; those use the offer key. Never invent a nonce or strip one on retry. The server checks the current question and task again.
- `PendingReader<T>` shares a pending inbox load and coalesces invalidations
  (`new PendingReader<PendingItem[]>(50)` matches Voice). Pass `{load(signal),
publish(value), onError(error)}`; those callbacks belong to the current
  account generation. `refresh` returns the shared result, `invalidate`
  supersedes the current load and schedules another, and `reset` cancels
  outstanding loads and settles their callers on session change. Pending
  replies are presentation data, not mutation permission. A Playground read
  can keep its own mapping and visibility schedule.
- `readTerminalEvent(signal, read, classify)` wraps an existing parser, **not**
  the wire format. `read(consume)` should return when `consume` returns `false`,
  cancel the reader, and honor the signal. In Voice pass the callback through
  `parseSseStream` after JSON validation. Forward deltas in `classify` and
  return `{kind: "result", value}` for `turn` or `{kind: "error", error}` for
  a terminal failure. Playground may adapt its final `answer` similarly.
  Terminal frames settle without EOF, and later frames are ignored. EOF before
  terminal returns `undefined` for the adapter's existing recovery/error path.
  Combine the adapter's deadline and parent signal with `composeAbortSignals` for startup or turn reads. Call `dispose()` in `finally` to release listeners even on success. This works without `AbortSignal.any`. Do not use a finite-turn deadline for long-lived conversation subscriptions. Do not repeat an effect because its stream was cut short.

Voice keeps its storage/logout and credential-rotation protocol, transport,
Jev checks, voice-turn guard and receipt presentation in the app. Both Playground and Voice import browser-safe Agent UI helpers and view types (`agentStep`, `directView`, `hideLinkSecrets`, `isLanguage`, `isOperationState`, `waitsAgain`, `needsYou`, `ProposalRef`, `ReviewOperation`, `TranscriptEntry`) from `@poppy-lab/pap-agent/ui`, keeping grants, persistence, HTTP handlers and models out of browser bundles. The SDK's
session invalidation is local; it does not implement cross-tab revocation.
Receipt times come from the operations API when available (`changedAt`, ms),
not from when the conversation happened to be opened. Legacy fallback and the
distinction between recorded and executed are app concerns.

## Validation and scope

The package tests model reset/end before a first ID, interrupted replacement,
failed/incomplete opening and recovery, stale reads and same-address reload,
queue isolation, ordered proposal reconciliation, informational former records,
consent/continuation negatives, hostile/non-terminating read lifetimes, and
pending invalidation. Client-specific races, transport guards, privacy,
authorization, and UI affordances must be tested again through the app adapters.
Test each adapter against the current wire schema. In particular, an older generated answer type can silently drop `resumeId` during serialization.
