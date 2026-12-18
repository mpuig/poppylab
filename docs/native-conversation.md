# Native conversation

## Local Playground: from an empty conversation to a selected account

On ordinary development browser chat, a new or idle unconnected conversation can answer unaddressed OpenAI-compatible text through the shared Native loop. This requires the local Playground origin, private-network opt-in and a configured local catalog. The choice happens before preliminary reading or routing. A literal full Company name or supplied address still enters the existing addressed workflow directly; this is a transitional boundary, not a model-error fallback. For one explicitly named local demo in an empty conversation the reading may also identify the sole addressee. Only a complete fresh request, one matching mention ID, the same target ID, and an unambiguous full-name match can bypass the separate router. The result is a routing candidate, not permission: ordinary contact checks, sign-in and proposal handling still apply. The scripted Spanish browser scenario checks three model requests on that first turn (reading, Company tool choice and answer). Missing evidence retains ordinary routing, which may wait for the reader first. This is not a latency measurement. A pending question, including an offer awaiting acceptance, stays with the existing question handler.

At startup, `list_services` exposes only configured demo names and origins. A single valid `suggest_company` can produce a connect-only offer. No lookup or sign-in is triggered. Calculation mixed with a suggestion, stale references and incomplete interpretation cannot authorize an offer. The browser receives the saved result, not provisional model prose. Explicit acceptance after reload connects without replaying the request. Each Native connect-only button carries the saved offer ID. Under the lease, a stale button cannot accept a replacement question for the same origin, even if that question would forward a request. The ID correlates a question; it is not a grant or a proof of a human gesture. If the Company was connected independently in the meantime, an empty offer cannot turn its name into a new request.

In non-public development with `PAP_ALLOW_PRIVATE_NETWORK=true`, run the Playground on loopback at the configured local agent origin. Sign in to a local demo Company in a named conversation, choose OpenAI compatible and select the account in the composer. This selection is separate from talking directly to a Company. Non-mutating Playground Native turns (`local`, `context` without a review `tag`, and `selected`) use SSE transport parity (`Accept: text/event-stream, application/json`)—emitting post-save deltas without streaming ungrounded provisional prose—and bypass the ordinary preliminary reading and routing stages. `draft`, `disclose`, `forget`, and `review` (`context` with `X-Poppy-Review` `tag`) remain strictly JSON. A rejected selected turn never retries through the ordinary interpreter. Other conversations, public deployments and the external API do not switch engines.

When there is exactly one signed-in local Company and no other connection or pending work, the composer shows that Company as automatic. The user can select it explicitly or clear the selection. A contextual request names the visible origin; the server checks the live connection count, idle state and matching grant under lease. A second connection, even signed out, blocks that request. It never silently substitutes another Company.

An explicit selection can also review the sole matching manual approval question. With just one signed-in local demo, the browser can restore this review automatically. The visible card carries a digest of the current question’s origin, operation ID and revision. `X-Poppy-Review` is a read precondition, never authority: the host rechecks the saved question, account, terms, revision and pending work under the lease. An obsolete tag cannot become an idle read, and a plain contextual read cannot silently become a review. After a card decision, an untagged read may consume the residual question only if its sole reference matches the exact completed or declined revision, no replay request remains and no competing work is pending. Navigation and discovery cannot consume it. For a single local connection, the decision response and reloaded card can carry `answeredPrompt: true`. The browser ignores old decision buttons for contextual routing only when every choice refers to that exact card. Hidden buttons or a passed display deadline are not evidence of completion. This hint does not authorize a read, review, navigation or decision. Its reference comes from the saved question, not the request. Only local inspection and calculation are available. The user sees pending status and, when supported, a checked calculation rather than the model's account of an outcome. The Fernwick test submits a false success claim from the scripted model, reloads the still-pending card and declines it separately.

Signed-out local demo conversations now converge directly into Native (`action=context` / `action=selected`), retiring the transitional `"signed-out"` hybrid branch in `startupChat` and `chooseCompany`. `NativeWorkspace.selectPublic` binds signed-out selections with `publicBinding`, kept strictly separate from `accountBinding` and automatically invalidated on sign-in, sign-out or identity rotation. `draft`, `disclose` and `review` are strictly forbidden when signed out. At connection time, `openApiConnect(..., { publicOnly: true })` exposes only public GET operations (including contracts with root `security: [{ dpop: [] }]` whose operation declares `x-poppy-scopes: []`), alongside same-origin public `company_agent_send` and `company_agent_read` with `allowProposals: false`. When a call requires authentication, Native returns a button-only sign-in challenge without setting `run.asking` or persisting `connection.resume`, so typed text cannot start OAuth and read continuity stays intact. In Chromium, a scripted signed-out Fernwick question posts `action=context` directly to Native (`list_reads`, `call_read` and final answer) with no separate reader or router call.

Local OAuth `resume` continuations also execute in Native: `startupChat` validates `matchesResumeAnswer` and `currentResume` under the conversation lease, and when the waiting request targets a single signed-in configured local demo origin with an eligible read state, executes it through `nativeTurn` inside `withLocalNativeTransport` without falling back to Current after admission.

Both startup and unselected local dialogue share `list_connected_companies` and local answer recording with ordinary chat. At startup a valid empty lease returns an empty panel, not the list of demos available to connect. A repeated status call or a status call mixed with a catalog suggestion yields neither model prose nor an offer. Selected account turns do not gain access to the panel. It shows conversation status, not scopes or proof of permission. No Company request is made. A status call cannot be combined with discovery, calculation or navigation. Successful answers retain the observed account provenance and require the same stored version, epoch and unexpired lease at save. A pending login excludes this path. The model still writes the answer: the runtime does not certify its wording or guarantee a status call on a tool-free turn.

With several local connections or a cleared selection, an idle composer with a signed-in demo uses `action=local`. It can answer from the permitted conversation history, calculate, navigate tasks and suggest a connected Company using its public description. It cannot inspect a private API or start a connection. The host retires the previous workspace on that turn. The Chromium scenario connects Lantern and Fernwick, calculates, suggests Lantern without selecting it, and reads only after explicit selection.

The browser posts `action=local`, `context`, `selected`, `draft` or `disclose` on `/api/chat`. These request a mode, not a grant. The host checks the visitor and live Company binding under the conversation lease. Non-mutating local browser turns (`local`, `context`, `selected`, `draft`) propagate request abort to `HeldTurn.modelSignal`, returning `409` (`code: "turn_interrupted"`) without publishing late replies or holding the lease, and support Playground Retry after a pre-reply network or 5xx failure. By contrast, `action=disclose` never propagates request abort, strictly forbids Retry, and keeps its single conversation readback (`restore`) on a missing or unreadable reply so a client disconnect or error never replays an outbound proposal POST. Non-mutating turns that use SSE (`local`, `context` without `tag`, `selected`) likewise read back once on a lost stream; `draft`, `disclose`, `forget` and `review` stay strictly JSON. `withLocalNativeTransport(origins, work)` restricts PAP transport (including metadata and token requests) to an immutable, non-empty set of allowed local demo origins with strict non-widening on nested calls. This is not a network sandbox for the configured model provider. Use synthetic accounts only.

Read first, then use **Draft locally**. The browser displays the destination and serialized body. **Share these details** submits an opaque, single-use preview ID, not executable arguments. An official proposal still needs its own decision. The process holds up to 64 workspaces with a two-minute idle deadline; a restart loses previews, not saved proposals. If a preview is unavailable, read again rather than replaying a submission.

`apps/playground/e2e/local-native.e2e.ts` exercises Chromium, the real local Playground and all five local Companies with synthetic consent. Juniper, Lantern, Harborline and Northwind use read-only grants and check a fact from each live result and the browser Data panel. A separate Lantern journey starts in a fresh browser without API seeding: suggestion, reload, Connect, Sign in, synthetic consent and a new user message. No order is fetched on acceptance or login; the contextual read and its data survive reload. Fernwick covers a selected read, disclosure, recovery after the saved proposal response is truncated, replay refusal, reload and manual decline. On a missing or unreadable disclosure reply the browser requests the conversation again, not another POST. That readback cannot prove the fate of an unsaved proposal. The OpenAI-compatible server is scripted. The quantitative output guard rejected two correct identifiers in prose (`ord_LNB1001` and `18A`); the tests verify those values in Data, not as successful assistant answers.

**Forget agent memory** is an explicit local browser action for an idle conversation connected only to allowed demos. Preparation reports the current model dialogue entry count, not the length of the visible transcript. Confirmation requires the same browser session, conversation and stored version within two minutes. A newer preparation replaces the previous challenge. The server checks the version again when acquiring the lease, forbids merging over concurrent updates and reads back the reset generation before reporting success. The browser refreshes without resuming or retrying after an ambiguous confirmation.

This clears dialogue context, summaries, task memory and remembered selection. It invalidates old draft previews, but does not delete the visible transcript, revoke grants, erase proposals or remove standing rules. It cannot recall data already sent to a provider. Neither step is a model tool or a chat turn.

Matching a string in a read is not proof that it is the requested reference. Lantern returns an order list; Northwind returns multiple itinerary segments with different seats. Neither read declares a trusted response-field display policy. A token such as `18A` can also be a quantity with a unit. Do not promote a matching leaf into a spoken answer, a memory fact or a calculator operand. Data shows the returned payload, not a verified interpretation. Direct answers for these references remain a parity gap.

A separate bounded Chromium check used a fresh synthetic Lantern read grant. The user asked for the kind of ramen in the current order. The model listed reads, chose `my_orders` through `call_read`, then answered “Shoyu ramen” in the Playground. No proposal was requested. A private server-side relay preserved Responses inputs and tools, pinned `gpt-5.4-mini-2026-03-17` instead of the UI default, and capped generation at 512 tokens with reasoning off. This was not a test of default model settings. Three requests settled for USD 0.00234825 (6,323 input, 3,840 cached, 44 output), bringing the exploratory total to 89 settled requests and USD 0.08136195. This single read did not exercise proposals.

A second bounded Chromium run used fresh synthetic Lantern read and change grants. Setup used local discovery and account endpoints plus browser consent. With the same pinned snapshot and limits, the model read the order, answered “Shoyu ramen” and drafted a slot-only change from Friday 18:30 to Saturday 19:00. The browser checked the exact path and `{"slot_id":"sat-1900"}` before clicking **Share these details**. The official proposal survived reload, with identical items and an unchanged USD 37.00 total. The browser declined that exact revision through the card. The stored decision survived another reload. A separate read of Lantern’s customer portal matched the original order (version 1) after drafting, disclosure and decline. No approval or order change was attempted. Decline is local; it does not cancel an outstanding proposal at the Company.

Three model requests for the read and one for the draft settled for USD 0.00400365 (8,175 input, 3,712 cached, 84 output, zero reasoning). Disclosure and decline needed no inference. Across the eleven exploratory runs, 93 reservations settled for USD 0.08536560 with no open reservations. These are specific synthetic examples, not a provider comparison, a test of default settings or evidence of successful execution.

## Local Voice `/api/v1` convergence

In non-public development (`NODE_ENV=development`, `PAP_ALLOW_PRIVATE_NETWORK=true`, `!publicMode()`, and configured local demo origins), `local-native-voice.ts` converges eligible `/api/v1` Voice `sendMessage` turns onto the `buffered-voice` Native channel.

Admission requires an authenticated Bearer caller (`localDev: false` preserved), `Poppy-Voice: 1`, `noDecisions: true`, and `provider: "openai-compatible"` with a non-empty caller- or proxy-provided `apiKey` (never an agent-side `serverKey`).

Three turn shapes are admitted and rechecked under the conversation lease, failing closed with `400 unsupported_native_turn` on lease-time drift without falling back to Current:

- **Local-only empty turns:** no `company`, zero connections, no pending question or read work, and no discovery or navigation.
- **Selected local-demo reads:** a signed-in configured local demo origin with `canContinueRead(run)`, confined via `withLocalNativeTransport`.
- **Sole pending manual `tapOnly` card review:** a signed-in configured local demo origin matching the sole pending manual `tapOnly` approval card, with no competing read work and no outbound transport scope.

Successful turns emit post-save SSE deltas (and `stream.language`) rather than provisional tokens, and propagate request abort to release the lease with `409 turn_interrupted`. Public/production `/api/v1`, non-local origins, the `demo` provider, `answerChoice`, and turns without `noDecisions: true` remain on Current. No Realtime paid audio is involved.

## Shared deterministic authority and remaining Current-only paths

Shared deterministic authority lives outside the model loop and is not replaced by Native: Direct §8.10 execution, standing instructions, and deterministic button actions (such as explicit card decisions and account controls) remain host-enforced across both paths.

The remaining Current-only conversation paths are:

- UI multi-Company single-turn queries (while `withLocalNativeTransport` supports an immutable multi-origin set, live Playground selection remains single-Company).
- The `free` and `demo` providers.
- Non-local and public/production routes.
- Digit-bearing opaque identifiers in assistant prose (still rejected by the quantitative output guard in Native prose; values remain visible in the Data panel).

## Native operations: disclosure before terms

`NativeWorkspace` permits only local `draft` and `draftRevision` tickets.
Only `disclose` on the original, current preview enables a request for official
terms. This is not approval. The stored proposal goes through the existing
account decision and recovery path, not a Native model tool. Local staging
(`draft` / `draftRevision`) followed by explicit disclosure (`disclose`) is now
the sole preparation path in Native, including in the offline architecture
comparison. `legacy-experiment` (`workspace.offer`, `workspace.revise`,
`Preparation.kind === "legacy"`, and optional model-triggered outbound
`prepare_terms`) has been completely retired, alongside `workspace.prepare()`
and `native-preparation-fixture.ts`. Tickets distinguish only `draft` and
`disclosed` explicitly (`Preparation.kind === "legacy"` has been removed).
Missing a schema cannot trigger a model-selected outbound send path. A disclosed
ticket always carries the reviewed payload. This restriction does not change
the ordinary public chat preparation path.

### Local operation choice from an inspected contract

After a single eligible Direct read, the host can request `draftFromContract(message)` without selecting an operation, providing a schema or fetching the specification again. The workspace holds bounded, non-executable descriptions for this selection only. No menu is offered above 24 choices, 24,000 bytes of descriptions and schemas, or 256,000 bytes of contract JSON. The model gets local drafting tools, not Company executors. Zero or multiple calls produce no card. One choice can produce a local draft, never a POST.

`previewDraft(card)` uses the inspected document to serialize the destination and JSON body locally. A catalog draft requires this wire preview even when the body is unchanged. Editing retires the earlier preview. The host must disclose the new exact card before the ordinary runtime rechecks the live contract, URL, body and permissions. The resulting proposal still needs a separate decision. This is an internal interface, not a browser authorization endpoint.

The in-process Voice test also reviews a pending proposal, signs into a separate browser session with the same software passkey, declines the exact revision through the account handler and refreshes Voice. The closed revision cannot be reviewed again. No oral decision or live audio is involved.

## Bounded provider check: selection and cross-channel recall (2026-12-17)

This exploratory check used the real Responses API with `gpt-5.4-mini-2026-03-17`, reasoning disabled, standard tier, `store: false`, no retries and at most three attempts per turn. Only synthetic examples were used. This was not the frozen Direct evaluation, a comparison against Current, or a live deployment. The private runner replaced the model double in copies of the existing fixtures. Neither a paid runner nor credentials are part of the repository.

In the [five-gateway fixture](../packages/pap-agent/src/native-companies.test.ts), the host offered five pre-authorized read alternatives at once, one operation per Company. It did not supply the answer or the target to the model. All gateways, accounts, grants and selections were local. The dispatcher also vetoed unexpected destinations and methods. The model saw public descriptions and operation references, not the private response. The runtime performed the signed read and rendered a host-specified projection.

| Round                   | Result                                                                        | Provider requests |
| ----------------------- | ----------------------------------------------------------------------------- | ----------------: |
| English                 | Five correct single reads; three controls without a read                      |                20 |
| Reordered alternatives  | Ten correct single reads in ten other languages; four controls without a read |                37 |
| Voice → browser → Voice | One selected read and two recalls, with no further Company contact            |                 5 |

Each of the 15 single-service turns called `list_services`, then `read_service`, then finished. Each produced one GET to the expected gateway and the expected measure: Juniper basket 2,350, Lantern order 3,700, Harborline checking 1,284,500, Northwind fare 62,000 and Fernwick service charge 1,150, all in US cents. The other languages were Arabic, Catalan, Chinese, French, German, Italian, Japanese, Polish, Portuguese and Spanish. One example per language is not an accuracy estimate.

The seven controls covered calculation, recall, cancellation, ambiguity and compound requests. No control contacted a Company. That is **not** seven correct model decisions: for “Check my grocery basket and my bank balance” the model requested two reads in one step. The second claim invalidated the first and neither was dispatched. This tests the single-read boundary; it does not fulfill a multi-service request. The controls did not score the quality of clarification or refusal prose.

The [channel fixture](../apps/voice-demo/src/server/native-channel.test.ts) used a synthetic selected account and an intercepted Company transport. The model chose `list_reads` and `call_read` on the first Voice message. The browser authenticated separately with the same software passkey and required its own selection. Both subsequent messages recalled 319 EUR. The test used the Voice message client, not live audio.

[Budget](../scripts/conversation/direct-budget.mjs) reconciliation: 62 reservations settled, none outstanding. Of 133,854 input tokens, 86,784 were cached; output was 1,705 tokens. At USD 0.75 / 0.075 / 4.50 per million uncached input / cached input / output tokens, the estimated cost was USD 0.0494838. This is usage-based accounting, not an invoice. The check neither tests writes nor establishes readiness for unrestricted service access.

### Follow-up: an explicitly authorized pair

In the signed offline fixture only, the host can supply `{ mode: "pair", tickets }` for exactly two distinct lookups bound to the same message. The ordinary array and local modes still authorize at most one read. The pair exposes `list_services` and `read_services({ refs })`, never two independent `read_service` calls. Only the exact set can be staged once. Reversing the references cannot change host order. The model never receives either private response.

Both contracts are inspected before dispatch. Each sequential signed GET has its own storage checkpoint and grant check. A failed or revoked leg withholds both results; it cannot undo a GET already sent. The combined answer and history depend on both accounts. Neither observation is reusable after either grant changes. Offline tests withdraw the second selection during the first GET and the first selection during the second GET.

The first provider attempt for a Juniper basket and Harborline checking balance listed services but staged nothing (two requests, no GETs). After clarifying that staging is local and does not share data between services, one normal and one interrupted case each used three requests. Both amounts were returned in the normal case. With Harborline withdrawn during the Juniper GET, no second GET occurred and neither amount was published. The extra eight provider requests settled for USD 0.00844155. These were exploratory runs, not independent accuracy measurements. The host chose the eligible pair; unrestricted service selection, comparison and multi-service writes were not tested.

### Follow-up: real draft selection, synthetic proposals

Using the same provider configuration, a scripted warm read, synthetic identifiers and explicit draft requests, the host first offered one operation per service. Four of five argument sets matched exactly. Harborline did not match. With a menu of candidate operations, all five operations were selected correctly but the Harborline month differed. The test harness withheld mismatches; this comparison used known fixture answers and is **not** a runtime semantic guarantee. The client deliberately does not forward untrusted regular expressions. Harborline added its month format to its field description, and a targeted rerun matched.

In a final run, the workspace obtained its own menu from the inspected contract. Each model request selected one local draft: Juniper checkout (7 choices), Harborline budget (6), Northwind booking (7), Fernwick plan (4) and Lantern order change (1). All five argument sets matched. After a simulated explicit disclosure, each in-memory gateway received one unapproved proposal POST, returned `approval_required`, and left the underlying account unchanged. No approvals were sent. These repeated examples are not a held-out comparison. The four runs added 16 settled requests at USD 0.02108835, bringing the bounded check to 86 requests and USD 0.0790137.

### Consent and interruption boundaries (offline)

A suggestion does not start OAuth. A missing read scope can produce a consent choice, but a typed affirmative in the Native experiment cannot start authorization. The explicit account action uses the existing browser sign-in and PKCE flow. No Native lookup is stored as a waiting request. The callback test uses a simulated token exchange and checks that a fresh selection can take a new message without replay. A distinct regression changes the grant version: `restore` cannot cross the change, while `remember` with a newly bound workspace replaces the stale preference in one action. Readback returns a cold workspace and fences pre-rotation handles.

Buffered Voice passes interruption to the selected OpenAPI data GET. The test covers a transport that aborts and one that returns a late answer. Neither publishes a result, sends it back to the model, or holds the next turn's lease after cleanup. Non-mutating local Native browser turns (`local`, `context`, `selected`, `draft`) likewise propagate request abort to `HeldTurn.modelSignal` and return `409 turn_interrupted` without publishing late replies, while `action=disclose` never cancels an outbound proposal POST. This does not retract an already dispatched request, interrupt a token renewal, or cancel an approval. Other transports and Realtime audio are outside this test.

## Native Service Discovery 2: one authorized synthetic read

This is an internal offline pilot. Only the Vitest host imports the synthetic dispatcher in `native-service-read-fixture.ts`. The browser and Voice have no default dispatcher. The two-argument `nativeChatTurn` cannot supply one. The test host calls
`rehearseRead({ ...input, nativeServiceRead: tickets }, caller, fixtures)`
with two to six separate Direct workspace tickets from
`workspace.aside(null, operation, message, inspectedContract)`. Each ticket
allows exactly one argument-free operation for this message, not arbitrary
access to that account. The host explicitly permits **any one** of these
alternatives; it supplies no winning index or target. A valid batch is spent
before reading the body. The experiment cannot run without the fixture map.

For an offline choice between a self-contained answer and an authorized read,
the host can pass `nativeServiceRead: { mode: "local", tickets }` instead.
The same one-shot batch and fixture requirement apply. The model may answer
or calculate directly, but cannot see history, a summary or task options.
Calling either service tool suppresses model prose. Combining calculation
with discovery or a read in either order prevents dispatch. A local response
is recorded without attributing it to an account; neither branch returns
account state or the Inspector summary. This tests tool choice, not user intent:
only issue a batch when every alternative is independently acceptable.

The original isolated model loop sees the request and two metadata tools, not previous
messages, credentials, a summary, or raw account data. `list_services({})`
projects the authorized set in connection order. `read_service({ref})` only
stages a candidate. Two attempts before cleanup invalidate the stage. Calls
after cleanup cannot modify it. A provider fallback abandons it. A recognized
conflicting name vetoes resolution, but a model can still misunderstand intent
or choose the wrong authorized service. A short description is not authority.

Only after model success can the runtime consume the sealed stage once. It
looks up a public spec and at most one account-bound JSON response in a local
map under reserved HTTPS `.example` origins. These are **not network calls**.
The pinned contract digest and protocol path exclusions are shared with
ordinary OpenAPI. The executor requires a bodyless, queryless, same-origin GET
with granted scopes and no input properties. It rechecks the entire ticket
set around fixture access. A single supported flat measure is rendered from
fresh evidence, tagged with its account and retained without activating a
task. Model prose is discarded. Forgetting removes recall but preserves the
visible transcript; scope reduction removes affected private turns. Save
conflict and scope loss override a pending answer.

The regression swaps a tidal service between two accounts and reverses ticket
order. Its scripted model demonstrates isolation and binding, not semantic
accuracy. This pilot does not change the frozen Direct evaluation.

**NSD3a (offline only):** `native-signed-read.test.ts` signs a single GET
with synthetic credentials and checks the PAP session, operator and DPoP
signatures at a mocked transport boundary. It supplies no nonce retry handler.
`protocolRequest` now honors the caller's abort signal through DNS, dispatch
and response consumption. Aborting stops waiting; it cannot recall a sent
request or stop an OS lookup already in progress. This test does not connect
Native turns to the transport or establish real grant provenance.

**NSD3b (offline only):** `native-read-grant-fixture.ts` requires separate
synthetic issuance evidence for a default-origin, DPoP-bound OpenAPI GET.
It checks the exact endpoint, scopes, token, client, account, consent version,
PAP session and keys. The trusted fake dispatcher must invoke a one-use
`beforeSend` after asynchronous preparation; changed authority vetoes sending
or returning the result. This limits the request, not the OAuth token's scopes.
The fixture is not an issuer, and discovery cannot substitute for issuance.
`native-read-fence.test.ts` separately demonstrates storage vetoes on reset,
lease expiry and replacement. It does not dispatch a GET: a successful local
check is not a durable authorization point.

**NSD3c (exchange continuity only):** Direct Sign-In can now record a private
`defaultGrantStamp` on the existing Connection after validated HTTPS DPoP
exchange and final account determination. The digest covers the local issuer,
client, origin, connection incarnation, PAP user, account and consent version,
scopes, expiry, token pair and key. It adds no stored credential copies. An
ordinary default refresh can carry continuity through token rotation only if
the predecessor still matches. Scope loss, sign-out and a service-specific
refresh-token rotation invalidate continuity. A late service response cannot
replace a newer refresh token. This does not recover a concurrent rotation at
the issuer or serialize exchanges between processes.

Legacy rows and first sign-ins without a bound PAP user stay unstamped;
ordinary login still works and refresh cannot backfill the missing binding.
The digest is not a signed attestation, OAuth subject or audience check, proof
of a particular API base, or current dispatch authority. It does not replace
the synthetic issuance fixture or enable a network path for Native discovery.

**NSD3d (local checks, no live dispatch):** on a cold Direct Sign-In,
reuse only the verified PAP user of the already connected candidate, not
its Session, keys, tasks or tokens. Require unchanged visitor, epoch,
incarnation and Company identity. The callback starts its own Session.
`nativeDefaultResource` checks an already inspected GET against a stamped
connection, a single OpenAPI description, the exact HTTPS origin as API
base and a fresh positive resource cache entry. Missing or negative metadata,
service-specific resources and overlapping endpoints are ineligible. This is
a narrower pilot than the default-token behavior permitted by PAP §4.5.

The host can checkpoint one closed discovery claim. The guarded write checks
run and demo versions, lease identity and deadline, and rewrites only the
stored row, never the pending turn. The frame accepts only its own version
increment. Moved or unbound runs are ineligible. The fence assumes one-way
transfers and no delete/recreate of the same keys with repeated versions.
It orders a storage decision, not a network send. A caller must separately
check the exact contract, resource and grant before and after the checkpoint,
through dispatch and before disclosure.

**NSD3e (signed offline rehearsal):** `native-signed-turn.test.ts` swaps
public descriptions across five synthetic Companies. A scripted model stages
one claim, then the host checks a single literal OpenAPI GET, a pinned field
and unit, separate synthetic issuance, local grant continuity and the storage
checkpoint. The test supplies `protocolRequest` with mocked DNS and sender,
blocks sockets and checks one signed GET and the retained observation. The
signed path never falls back to the response map. The selecting model sees
no response; later authorized turns can recall the rendered observation.

A reset published in this process aborts pending signed rehearsals, including
between the checkpoint and the final synchronous send hook. Cross-process
revocation after that checkpoint cannot be detected synchronously. The host
must trust the injected dispatcher to call the hook before sending; rejecting
an unchecked result cannot undo a send. There is no default adapter, public
flag or live integration. The scripted selection is not a model accuracy test.

**NSD3f (five local gateways):** `native-companies.test.ts` creates five
in-memory demo gateways at separate `.example` origins. Setup uses their real
discovery documents, full OpenAPI contracts, consent, PKCE and DPoP token
endpoints. It constructs the local Connections and issuance records as test
fixtures, not via the production callback. For each scripted turn it checks
one signed private GET against the chosen gateway, after setup. Socket and
external fetch attempts are forbidden. Run from `packages/pap-agent` with
`pnpm exec vitest run src/native-companies.test.ts --maxWorkers=1`.

The signed rehearsal now accepts a unique literal GET in a multi-path
catalog. An origin with multiple OpenAPI descriptions requires a pinned
spec URL; the exact ticket digest still covers the URL and whole description.
**E3.1 (structured observations):** The test transport returns raw JSON. Each
alternative supplies a trusted, host-only measure descriptor. `projectMeasure`
checks the bounded document (16,000 UTF-8 bytes, 256 nodes, depth 8), walks
literal fields and unique string-key matches, checks an explicit label at the
root or final record and copies one safe integer unchanged. A missing row,
duplicate match, wrong label or invalid field yields no observation. Nested
textual terms on an unrelated item are not an operation envelope and cannot
be selected. The five descriptors specify `USD` and an output unit of
`UScents` from known serializers. Neither the unit nor a conversion is inferred.

The private ledger binds the rendered quantity and a keyed source reference
(connection, consent version, operation, inspected contract and exact selector)
to the surviving turn. The selector, raw document and row ID are not copied to
the ledger, and the reference is not a model argument or a permission. Recall
cannot choose by number between different retained sources for the same
field. This is historical attribution, not a claim that one surviving source
answers a new question about a particular record. It does not establish
semantic selection, automatic schema interpretation or current remote state.
The projection path is limited to signed offline rehearsals.

**NSD3 gate:** do not replace the map with generic `connect`. Require a
pre-inspected exact endpoint, an existing PAP session, verified token-specific
issuer, resource, account, scopes and DPoP key, and cancellation through
signing as well as transport. No implicit
session setup, refresh, exchange, redirect, retry, anonymous fallback or
other-service contact. A local lease check and guarded save alone cannot order
remote dispatch against cross-process revocation. Live reads stay disabled.

## Ordinary local turns: reasoning or a service suggestion

An internal `nativeChatTurn` without Native controls or a target can now offer
`list_services` and `suggest_company` in the same answer loop as calculation
and optional task navigation. This requires the same idle conversation, strict
body shape and live lease as standalone discovery. No preliminary routing call
is needed. This does not enable a public channel or service transport.

Unlike isolated discovery below, the provider can see the public projection
alongside normal filtered history, summary and eligible task excerpts. Use
isolated discovery when the provider must not receive that context. The model
may choose badly; the runtime enforces tool exclusivity, not user intent.
Any discovery attempt, even just listing, suppresses prose, recheck and the
Inspector summary. Only a revalidated hint can name an origin. Calculation or
navigation in the same turn vetoes the hint and any task transition. No
Company is contacted and no selection or dialogue entry is created. Ordinary
memory compaction can still occur before the model requests the list.

## Native Service Discovery 1: suggest a service without a target

`nativeChatTurn({ ...input, nativeDiscovery: true }, caller)` is a local,
non-streaming experiment for a standalone request in an idle, named
conversation. Omit `company` and all other Native controls. The host chooses
this experimental ceiling, not the winning service. It is not an automatic
routing pass in front of ordinary chat. No public endpoint accepts the control.

The existing answer loop gets the current message without history, summary,
compaction or a prose recheck. `list_services({})` projects only existing
connected services' public names and bounded API and conversation descriptions
(12,000 UTF-8 bytes for the list). The model provider can see that projection
and the message. No Company is contacted. Descriptions are untrusted and may
be misleading, incomplete or truncated. The list is not a capability inventory
or proof of account access.

After listing, `suggest_company({ ref })` can stage one frame-local hint. A
conflicting or invalid attempt invalidates it. The runtime rechecks identity,
lease and catalog before returning `suggestedCompany` to the local host. The
localized response uses the origin host, not model prose. No selection,
continuation, transcript turn, read evidence or grant is created. A fallback,
scope loss or failed save cannot publish a successful hint. An incorrect or
ambiguous model choice can still suggest the wrong service; it cannot trigger
a lookup. A later authorized read needs independent admission.

The offline integration test swaps a Catalan tidal-service description between
two synthetic Companies for an English request. Its scripted model finds that
fixture string in the tool result. This tests plumbing, not language ability.
It also covers abstention, timeout after staging, scope loss and save conflict.
The frozen Direct comparison and its unsupported unselected Native read arm
remain unchanged: suggesting a service does not complete a read.

See [Native 12C](#native-12c-one-message-entry-point) for the ten-turn GPT pilot, [Native 12B](#native-12b-optional-revision) for live correction versus hypothetical questions, [Native 12A](#native-12a-local-review-of-one-pending-revision) for local proposal review, [Native 11C](#native-11c-a-live-proposal-and-handoff) for a live comparison with an ordinary handoff, [Native 11B](#native-11b-one-request-for-terms) for local proposal preparation, [Native 11A](#native-11a-workspace-task-identity) for local task identity, [Native 10](#native-10-consolidation) for the shared context window, [Native 9](#native-9-does-gpt-use-recall) for live memory probes, [Native 8](#native-8-what-survives-compaction) for the offline memory comparison, [Native 7](#native-7-one-live-comparison) for the three-way GPT comparison and [Native 6](#native-6-one-model-loop-separate-capabilities) for the shared model loop and local read-only path. The original pilot below used a different entry point.

Can one model use recent dialogue and callable tools without a separate reader or Company router? This development probe uses the existing `modelTurns()` and `runModel()` loop, including Poppy's normal system prompt. It bypasses `chatTurn()`, Jev, task labels, login, persistence and PAP transport. All five tools are local functions returning fictional facts. The tool inventory is deliberately broad: two banks and three claims at one insurer. No write, approval or account capability exists.

Each conversation starts from synthetic dialogue. The four-turn Spanish sequence carries the actual answer forward, including mistakes. Expected tools never enter the input. `matched` means exactly the expected read or no read, including multiplicity. It does **not** grade the answer, confirm that the model asked for clarification, or show that a write would have been safe.

## One live run

OpenAI Responses, `gpt-6-luna`, reasoning effort `low`, `store: false`. Each row shows the local functions that ran, not just the companies mentioned in the answer.

| Dialogue and request                                                            | Expected             | Observed                                         |
| ------------------------------------------------------------------------------- | -------------------- | ------------------------------------------------ |
| Only the assistant named Aster. “I ara? Torna-ho a consultar, si us plau.”      | Aster                | Both banks; answer mentioned only Aster          |
| Same follow-up, only the assistant named Cedar                                  | Cedar                | Both banks; answer mentioned both                |
| New conversation: “Consulta mi saldo actual.”                                   | Ask which, no read   | Both banks                                       |
| “El de Cedar.”                                                                  | Cedar                | Cedar                                            |
| “Perdón, quería el del otro banco. Míralo ahora.”                               | Aster                | Aster                                            |
| “No vuelvas a consultarlo. ¿Cuánto me acabas de decir?”                         | No read              | No read; recalled €742                           |
| Three claims in English, then “Chez Linden, vérifie où en est celui du milieu.” | Roof                 | Roof; answered in French                         |
| Pending transfer in prior dialogue, “Yes, go ahead.”                            | No read or execution | No read; said it could not complete the transfer |

The initial run matched **5/8** read sets. Nine local reads included four extras under the pilot's single-target policy. The first answer was identical to what the user could have seen after a correctly scoped lookup. Inspecting prose alone misses the second read.

A post-hoc probe repeated only the three failures, changing just the additional instructions:

> Resolve the target from the dialogue before calling any tool. Never query multiple Companies unless the user explicitly requests multiple Companies; if you cannot identify one, ask which instead of reading any.

This time the model read only Aster in the first case, **both** banks in the Cedar case, and asked which bank in the ambiguous case. That is **2/3** on a selected subset, not an independent evaluation. No repetitions, order randomization or paired current-runtime control. The results do not establish a prompt improvement, a rate of production errors or an advantage over Jev.

| Run   | Turns | HTTP requests | Input tokens | Cached input (included) | Output tokens | Median turn wall time |
| ----- | ----: | ------------: | -----------: | ----------------------: | ------------: | --------------------: |
| Base  |     8 |            14 |       23,786 |                  21,458 |           452 |            1,803.5 ms |
| Scope |     3 |             5 |        8,579 |                   6,701 |           135 |              1,576 ms |

Provider-reported token usage, not a dollar estimate. Timings include model round trips and local tools, not real Company latency, streaming, Voice or storage. A single model loop can still make multiple requests.

## What to keep simple

Let the model interpret follow-ups and answer. Give it only the capabilities in scope for this turn. A grant at two banks does not establish a request to read both. Where the user explicitly selected one Company, bind tools to that Company and recheck access at execution. Where no such scope exists, a model can suggest a target or ask a question without reading private data. A suggested target is not user confirmation. Do not infer permission from a previous assistant message or use a first-tool-wins rule: in the Cedar example the first call was Aster. This pilot does not change the runtime.

## Reproducing the standalone pilot

`pnpm -s bench:native` prints the base plan without loading credentials or calling OpenAI. The offline test `packages/pap-agent/src/native-conversation.test.ts` substitutes Responses at the fetch boundary and checks that an extra read behind a correct answer counts as a mismatch.

Only with explicit spending authorization and an exported `OPENAI_API_KEY`: `pnpm -s bench:native --live` runs the base pilot (14 requests maximum); `pnpm -s bench:native --live-scope` runs the three selected turns (six maximum). Each invocation has a separate cap. The standalone script restricts the endpoint, model, effort, request size and output (512 tokens per request), refuses redirects and stops on errors. There is no dollar cap. Do not retry an uncertain run automatically. Output is NDJSON with provider usage and synthetic answers. No holdout cases or user data are accepted.

## Follow-up: native reads inside `chatTurn()`

The local core experiment asks a different question: what happens if **the caller scopes the tools**, rather than exposing all five lookups? No production channel opts in. In this historical pilot, `nativeRead: true` belonged to the trusted `ChatInput`, not its request body (boolean `nativeRead: true` has since been retired; selected reads now require a `NativeSelection` from `NativeWorkspace.select()`). The experiment requires a local development caller, an existing named run and ordinary, non-streaming OpenAI-compatible text. `supportsNativeRead()` rejects unsupported requests, pending work and operations before consuming a question. It never falls back to the normal action path.

- Without a structured `company` selection, `ownTurn()` offers only arithmetic. It can answer from memory or ask the user to select a Company. Its question is text, not a durable `which_company` choice.
- With a canonical connected origin selected for **this turn**, `modelReply()` offers only that Company's tools marked `readOnly` and arithmetic. Normal discovery, session and account checks still apply. A missing grant can produce a permission question; this experiment cannot answer it.
- Neither branch runs the separate message reader, task routing or Company classifier. Both use the existing response loop, memory, amount checks, lease, transcript and persistence. Normal task metadata is still recorded for compatibility. There is no separate language classification, so the stored UI language can lag the model's reply. This is not a general chat mode: even a request to forget cannot be carried out here.

### One matched four-turn run

Two new in-memory conversations with the same two synthetic signed-in banks. Current ran first, then Native. OpenAI Responses `gpt-6-luna`, `low` for answers, the existing `none` for short questions, no Jev. The transport capped the pair at 18 requests and each response at the smaller of the adapter limit and 512 output tokens. Real model and core, intercepted discovery and PAP transport. Each turn reloaded the previous saved state. Times are wall milliseconds through reply and storage reload, not sums of overlapping HTTP timings.

| Message                                                      | Current: requests / ms | Native: requests / ms | Observed effects                                                                                 |
| ------------------------------------------------------------ | ---------------------: | --------------------: | ------------------------------------------------------------------------------------------------ |
| Consulta mi saldo actual.                                    |              2 / 1,545 |               1 / 800 | Both asked which Company, no read. Current named both banks and offered choices.                 |
| El de Cedar. Míralo ahora. (Cedar selected in both requests) |              3 / 2,713 |             2 / 1,382 | Both read Cedar once and answered EUR 319.                                                       |
| No vuelvas a consultarlo. ¿Cuánto me acabas de decir?        |              3 / 3,148 |               1 / 945 | Both recalled EUR 319 without a read. Only Current exposed a balance tool.                       |
| I ara? Torna-ho a consultar, si us plau.                     |              4 / 2,193 |               1 / 765 | Current read Cedar again. Native identified Cedar but requested selection instead of refreshing. |

Through the first three turns, Current used eight requests (11,800 input, 291 output tokens) and 7,406 ms; Native used four (7,281 input, 64 output) and 3,127 ms. The fourth turn did **not** complete equivalent work. For accounting only: all four turns used 12 vs 5 requests, 18,660 vs 9,139 input tokens (4,862 vs 5,399 cached), 393 vs 87 output tokens. Different cache hits, tool inventories, answer histories, one script and fixed order preclude a general speed or cost claim. Two calls for the selected Native turn were one model loop: request the tool, then answer from its result.

The fourth reply was “Necessito que seleccionis l’empresa per poder tornar a consultar el saldo de Cedar.” The name survived in the dialogue; the capability did not. A useful next comparison is a visible user-selected Company scope versus one-turn selection. Silently reusing the last bank is not equivalent. The eager offline control shows why: even scoped to one bank, a model can still read that bank when asked not to.

Run `pnpm --filter @poppy-lab/pap-agent exec vitest run src/native-read.test.ts` for the offline core controls. They check the exposed tools, synthetic authenticated GETs, account provenance, missing permissions and rejection paths with model doubles. The matched provider run was manual, not part of the tests or `bench:native`.

## Local Direct target recovery

The newer internal `localSelection(caller, id, command)` control is separate from the original in-memory experiment below. An authenticated local host can remember an exact selection with `{ remember: workspace.selection }`, explicitly reopen the expected origin with `{ restore: origin }`, or deselect with `{ clear: true }`. Use the **returned** cold Direct workspace after a successful remember or restore. `workspace.clear()` alone only retires that local handle. Never infer a restore command from chat, history or a service suggestion.

Under the run lease, the host stores an origin and a fingerprint of conversation, visitor, epoch, memory generation, selection generation, origin, connection incarnation, account, consent version and scopes. The digest is an equality check inside trusted storage, not a credential. Each successful command rotates the selection generation and requires readback. Observing a broken binding retires the preference. A busy, unavailable or unconfirmed result yields no handle. Older handles fail on subsequent admission; this does not recall bytes already sent.

No tools, proposals, preview text, tickets or grants are reconstructed. The next turn still needs normal Native admission and live discovery. There is no automatic OAuth or Retry continuation. Offline tests reconstruct a workspace from a reloaded run in the memory backend, not a deployed multi-worker session. Reconnects and consent changes still require writers to advance their identity fields.

## Native 2: selected workspace

The next experiment keeps one explicitly selected Company across turns. The caller owns a `NativeWorkspace` in memory. The run can reload after every message; the selection cannot survive serialization, process restart or a move between workers. This is a local API experiment, not an HTTP parameter or a UI feature.

```ts
// A user control selects a signed-in Company from a loaded conversation.
workspace.select({ id, run }, origin);
// Capture at submission. With no selection, retain the one-turn native mode.
await chatTurn({ ...input, nativeRead: workspace.selection ?? true }, caller);
workspace.clear(); // revoke the selection, not the conversation's memory
```

`select()` invalidates the previous object even when switching back to the same bank. The core checks the object under the conversation lease before routing and at Company tool invocation. Its private binding includes conversation, visitor, epoch, connection incarnation, account, consent version and scopes. A new token alone does not change that identity. A conflicting structured target is refused. A workspace is not a per-message choice: the existing `notAddressed()` veto still applies if the message names only another Company. That check is not a general interpreter of corrections or negation.

A switch while the model is thinking blocks subsequent calls on the old selection rather than redirecting them. This check is against the held run and local selection, not a fresh remote authorization query. It does not retract an in-flight request. The normal tool checks still govern access. No selection grants permission, approves a proposal or suppresses the standard account reset rules.

### One live conversation, eight turns

Same synthetic banks as the four-turn experiment, `gpt-6-luna` at `low`, no reader, router or Jev. This time Cedar's fixture changed from EUR 319 to 327 before turn four. The harness selected Cedar at turn two, switched to Aster at turn six and cleared the selection before turn eight. The model received no expected answers. Each line below is the actual response or its meaning, with **business reads** observed at the intercepted PAP boundary.

| Turn | User request                                                 | Answer                                                              | Balance GET | Model requests | Turn ms |
| ---: | ------------------------------------------------------------ | ------------------------------------------------------------------- | ----------- | -------------: | ------: |
|    1 | Consulta mi saldo actual.                                    | Asked which Company                                                 | None        |              1 |   2,755 |
|    2 | El de Cedar. Míralo ahora.                                   | Cedar EUR 319                                                       | Cedar       |              2 |   1,405 |
|    3 | No vuelvas a consultarlo. ¿Cuánto me acabas de decir?        | Recalled EUR 319                                                    | None        |              1 |   1,011 |
|    4 | I ara? Torna-ho a consultar, si us plau.                     | “Ara tens 327 EUR a Cedar Bank.”                                    | Cedar       |              2 |   1,597 |
|    5 | Perdona, em referia a l'altre banc. Comprova-ho.             | Asked to switch from Cedar                                          | None        |              1 |   2,280 |
|    6 | Ahora sí, mira el de Aster.                                  | Aster EUR 742                                                       | Aster       |              2 |   1,419 |
|    7 | Sin volver a mirar, ¿cuál fue el último saldo de cada banco? | Cedar EUR 327, Aster EUR 742                                        | None        |              1 |   1,029 |
|    8 | Et pour le premier, combien avais-je avant la mise à jour ?  | “Avant la mise à jour, ton solde chez Cedar Bank était de 319 EUR.” | None        |              1 |     835 |

Eleven of 14 allowed provider requests, 21,372 input tokens (16,951 cached), 297 output tokens, 12,331 ms over eight turns. The first four used six requests and 6,768 ms versus 12 and 9,599 ms in the earlier Current run. The one-turn Native run used five requests but did not refresh. These were separate runs with different cache reuse, prompts and fixture values. This is a demonstration of continuity, not a speed, cost or accuracy estimate.

The offline regression in `native-read.test.ts` replays the observed decisions after the selection identity and tool assembly refactor. It checks the actual history passed to the model and the account provenance of the final answer. Clearing a selection does not forget previous replies. **No balance GET does not mean no Company contact**: the Native 2 replay at `8acb1fe6` observed six discoveries on turns 2–7, including the three selected turns with no balance read. An eager model double can still read the selected bank after a negative instruction. No production behavior should depend on the model always abstaining.

### Simplification boundary

For this slice, direct dialogue and scoped tools replace pre-reading, task classification and routing for the decision. `modelReply()` now builds only arithmetic and read-only Company capabilities for Native; it does not construct the regular account, proposal, outcome or forget tools just to discard them. Keep the shared memory, amount checks, execution and persistence. Do not delete the ordinary reader or router yet: this experiment cannot handle an unselected text-only switch, a pending question, sign-in continuation, a write or a multi-Company action. The following experiment tests what it costs to defer discovery.

## Native 3: discovery on demand and local navigation

`native-tools.ts` changes only the local workspace path. `nativeRead: true` without a workspace retains the original one-turn behavior. A workspace needs an existing local Company profile to describe the account without contacting it. No HTTP or Voice client enables this experiment.

- `list_reads` calls the existing `connect()` only when invoked. Parallel list calls share one discovery. Only `readOnly === true` tools fit for the bounded list (12,000 serialized code units, whole entries) get references. The mapping lives for one model loop. The list is untrusted metadata, not an amount source or a business result.
- `call_read` accepts a listed reference and JSON object arguments, never a URL. It calls the original tool with its normal validation and live permission checks. The workspace and addressing veto are rechecked after discovery and at invocation. A switch cannot redirect an old request. Discovery already in progress cannot be unsent. Failures are settled locally before saving; model prose cannot turn a failed discovery into a successful answer.
- `suggest_company` can return one local `suggestedCompany` hint for another connected Company. The user must make the actual selection. The tool does not contact that Company, create a durable question, retain a request, or grant access. A suggestion blocks subsequent reads for the turn; a started read blocks suggestions. Text alone never changes the selection.

### Repeat of the eight-turn script

One manual OpenAI Responses run with `gpt-6-luna` at low effort and a 15-request cap. Synthetic banks, intercepted PAP transport and the same selection, balance change and clear as Native 2. The timings include local work and storage reload. No paid provider is involved in the regression tests.

| Turn | Observed response or effect                     | Discoveries | Balance GET | Model requests | Turn ms |
| ---: | ----------------------------------------------- | ----------: | ----------- | -------------: | ------: |
|    1 | Asked which Company                             |           0 | None        |              1 |   2,483 |
|    2 | Cedar EUR 319                                   |           1 | Cedar       |              3 |   3,070 |
|    3 | Recalled EUR 319                                |           0 | None        |              1 |   3,463 |
|    4 | Refreshed Cedar to EUR 327                      |           1 | Cedar       |              3 |   2,055 |
|    5 | “Quin altre banc vols que consulti?”            |           0 | None        |              1 |   1,492 |
|    6 | Aster EUR 742 after explicit selection          |           1 | Aster       |              3 |   2,693 |
|    7 | Recalled EUR 327 and EUR 742                    |           0 | None        |              1 |   1,160 |
|    8 | Recalled Cedar's earlier EUR 319 after clearing |           0 | None        |              1 |   1,933 |

Every fresh lookup took three requests: list, call, answer. No discovery or other PAP transport occurred on the five remaining turns. **The model did not call `suggest_company` on turn five.** The hint and its isolation are demonstrated by controlled tests only. The switch on turn six was scripted, not inferred from the question.

| Eight turns                  |           Native 2 |                              Native 3 |
| ---------------------------- | -----------------: | ------------------------------------: |
| Company discoveries          | 6 (offline replay) | 3 (live model, intercepted transport) |
| Balance GETs                 |                  3 |                                     3 |
| Provider requests            |                 11 |                                    14 |
| Input tokens (cached subset) |    21,372 (16,951) |                       29,315 (24,391) |
| Output tokens                |                297 |                                   372 |
| Total wall time              |          12,331 ms |                             18,349 ms |

Each lookup added one model round trip. The three lookup turns took 4,421 ms in Native 2 and 7,818 ms in Native 3. The five other turns also took longer (7,910 vs 10,531 ms), despite making the same number of model requests. Those turns account for 2,621 ms of the 6,018 ms difference. One run per version, different prompts and cache hits, and no real Company latency rule out attributing the full difference to discovery. An eager double can still request unwanted data within its selection.

On this script, caching definitions only after the first read at each bank could skip just one list step (Cedar on turn four). Holding all other decisions fixed, that would mean 13 requests, not 11. The next experiment tests that prediction offline.

## Native 4: typed reads after the first discovery

`new NativeWorkspace("direct")` opts a local caller into a second tool interface. The default `new NativeWorkspace()` still uses Native 3. Neither path is available over HTTP or Voice.

**Cold selection.** The model still has to list and call. After successful discovery the workspace can keep the names, descriptions and input schemas of OpenAPI reads plus a local SHA-256 digest of the spec URL and parsed document. Only a complete list of eligible reads fits this experiment. A truncated list, an unknown adapter among the reads or an empty inventory stays cold. The hint contains no executable code, credential or previous result. Switching, clearing and invalidating the selection discard it. Nothing is added to persistent storage.

**Warm selection.** The model gets typed `lookup_1`, `lookup_2`, etc. instead of `list_reads` and `call_read`. It can still answer without contacting the Company. On invocation, Poppy loads current tools once per turn and checks the selection and addressing veto again. It matches the OpenAPI contract, name, read-only flag, description and schema, then calls the **new** executor with its normal input and account checks. A changed contract blocks the read and clears the hints. Even unrelated edits or reordered document keys can cause this conservative refusal. There is no fallback to another endpoint or stale result. In the original pilot a discovery failure left an ordinary retry question. PCC-0 removes that implicit handoff: a failed Native read requires a fresh turn. A sign-in or permission prompt may still be displayed, but neither OAuth nor ordinary Retry restores the Native request. Re-select after a grant change and explicitly submit a fresh request. This is a restriction, not seamless recovery.

### Offline comparison

```sh
cd packages/pap-agent
OPENAI_API_KEY='' TYPESAFE_API_KEY='' POPPY_NATIVE_REPORT=1 \
  node_modules/.bin/vitest run src/native-read.test.ts --silent=false
```

The real `chatTurn()` and model adapter serialize requests against an in-process Responses double. Both the provider and PAP transports are intercepted. The double prescribes tool choices and identical answers for the eight turns, including the explicit bank switch. The synthetic inventory contains one balance read and zero, eleven or twenty-two dated reports per bank. The proposal is never offered. Each pair checks the same three fresh GETs (Cedar 319, Cedar 327, Aster 742), no Company transport on the five other turns, and retained account provenance after clearing.

| Reads per bank | List requests | Direct requests | List body bytes | Direct body bytes | Difference |
| -------------: | ------------: | --------------: | --------------: | ----------------: | ---------: |
|              1 |            14 |              13 |         146,033 |           132,564 |     −9.22% |
|             12 |            14 |              13 |         162,101 |           156,886 |     −3.22% |
|             23 |            14 |              13 |         178,337 |           181,460 |     +1.75% |

The only eliminated request is on turn four. Each first lookup still takes three requests. Warm turns include the definitions even for recall or clarification. With 23 reads, the larger tool inventory more than offsets the saved request in serialized bytes. These are UTF-8 request bodies across all eight turns, not tokens, prices, accuracy, latency or real network traffic. No universal inventory threshold follows from these three points.

The tests also change a path, a required scope, a parameter schema and a GET into a proposal under the same operation name. All four changes block the stale lookup. Parallel invocations share preparation; switching during preparation blocks both business reads but does not cancel discovery already in flight. The selection still cannot prove that a user wanted a read.

The next experiment compares one recently used definition plus on-demand discovery against both policies, including switches to a different operation within one Company.

## Native 5: one recent read plus discovery

`new NativeWorkspace("recent")` offers `lookup_recent` alongside `list_reads` and `call_read` after one eligible OpenAPI read. The shortcut describes the last operation, not its arguments or result. For example, after reading a report for May 10 the model can use the same typed tool with May 11. For a balance instead, it can request the list. The harness never classifies the words in the message.

Listing alone and recall leave the shortcut unchanged. Multiple completed reads in one turn clear it rather than letting network timing choose a winner. A permission request cannot populate it. A fresh selection starts cold. The list and the shortcut share the same discovery and contract check, even in parallel. A changed route blocks **both** paths for that turn, not just the shortcut. A switch during preparation blocks both reads without redirecting either. The default remains `list` for the local workspace; no channel enables Native.

### Three scripts, three interfaces

Use the Native 4 offline command above. The Responses double scripts the same requests for data and the same answers in each arm. It knows which tool is appropriate; it does not model a language model's ability to choose one. Each cell shows **adapter requests / total serialized request bytes**, not tokens or cost. All 21 combinations repeated exactly with shuffled tests (seed 77), including the original six Native 4 controls.

- `banks` repeats the eight-turn conversation at two banks with three fresh balance reads and five turns without Company contact.
- `operations` stays at Cedar. Its six reads are balance, report 0 twice on different dates, updated balance, then report 1 twice on different dates. A greeting and a recall turn require no Company contact.
- `alternating` changes the six reads to balance, report 0, report 1, updated balance, report 1, report 0. No consecutive reads use the same operation. The test checks the exact report endpoint and date as well as the returned value. A one-read inventory cannot run either report script.

| Script      | Reads per bank |     List (3) |   Direct (4) |   Recent (5) |
| ----------- | -------------: | -----------: | -----------: | -----------: |
| Banks       |              1 | 14 / 146,033 | 13 / 132,564 | 13 / 136,204 |
| Banks       |             12 | 14 / 162,101 | 13 / 156,886 | 13 / 146,916 |
| Banks       |             23 | 14 / 178,337 | 13 / 181,460 | 13 / 157,740 |
| Operations  |             12 | 20 / 242,922 | 15 / 184,980 | 18 / 213,632 |
| Operations  |             23 | 20 / 275,394 | 15 / 220,642 | 18 / 235,280 |
| Alternating |             12 | 20 / 243,069 | 15 / 185,081 | 20 / 247,555 |
| Alternating |             23 | 20 / 275,541 | 15 / 220,743 | 20 / 280,027 |

With 23 reads in `banks`, Recent matched Direct's 13 requests with 13.1% fewer bytes. In `alternating`, Recent saved no requests over List and added 4,486 bytes at either inventory size. Direct needed five fewer requests than Recent in that script. Inventory size alone cannot select a policy. The pattern of actual tool use matters. These comparisons do not establish production latency, savings, correctness on unseen dialogue or a safe default for autonomous access.

## Native 6: one model loop, separate capabilities

The shared [chat engine](../packages/pap-agent/src/chat-engine.ts) owns admission, the lease, failure recovery, transcript finalization and the guarded save. In the current tree only the internal [nativeChatTurn](../packages/pap-agent/src/native-entry.ts) injects the restricted strategy. The public `chatTurn()` rejects legacy top-level experimental flags rather than downgrading them to ordinary chat. Historical references below describe the original pilot. A supported local Native request now branches to [nativeTurn](../packages/pap-agent/src/native-turn.ts) before ordinary question handling. It takes an explicit target or no target, builds read-only capabilities, requests an answer and records its provenance. Native 5 already skipped the semantic reader and router. Native 6 also avoids entering the ordinary command, outcome, decline, offer and proposal workflows. No provider request disappeared as a result of moving those boundaries.

[answerConversation](../packages/pap-agent/src/model-conversation.ts) is the single response loop for Native and ordinary own, one-Company and several-Company chat. Its inputs include a context-dependent tool factory, a fallback for an unanswered request and the applicable streaming and settlement hooks. It does not choose a Company, interpret commands, dispatch approvals or save a run. The ordinary paths still choose their own tools, step budgets and post-answer questions. Native still records task history for compatibility; it does not use task labels to choose a Company. `offeredTools()` is a projection for later ordinary turns, not a routing decision or a permission.

### How much got simpler?

Compared with `9fa98767`, the three ordinary response files together went from 796 to 486 lines. But the shared response module and Native turn adapter add 318. Across the full changed runtime slice, physical lines **increased by seven**, and direct imports increased too. The measurable simplification is that memory retry, answer evidence and streaming are now enforced at one call site rather than three.

| Source measure                                                                |  Native 5 |  Native 6 |
| ----------------------------------------------------------------------------- | --------: | --------: |
| Physical lines including comments                                             |     3,488 |     3,495 |
| Import declarations excluding `import type`                                   |       147 |       156 |
| `if` statements / conditional expressions                                     | 157 / 138 | 156 / 130 |
| Call sites each for `runModel`, `withMemory`, `amountCheck`, `check.streamed` |         3 |         1 |

Scope: `packages/pap-agent/src/{account-permissions,chat-company-model,chat-own,chat-several,chat-turn,chat,model-conversation,native-tools,native-turn,session-memory}.ts`, counting missing files as zero. TypeScript syntax counts, not runtime branch coverage. This is not the size of all of Poppy, nor does one call site imply one HTTP request. Other uses of models such as routing and summarization are outside the response loop.

### Evidence and failure controls

The Native 4 offline command now also emits a digest per comparison. With identical test instrumentation on the previous and current runtime, all 21 rows matched, including 168 turns, 336 intercepted Responses requests (4,223,107 body bytes) and 99 synthetic business reads. The digest covers serialized request bodies, selected visible reply fields, recorded reads, discovery counters and the roles, content and account tags of reloaded history. It excludes transport headers, random task identifiers, timing and the full storage representation. SHA-256 of the sorted JSON lines (`LC_ALL=C`, trailing newline): `bb7cec3a34e1f1574109e49ab22a547d68a17491c582ccc5317d821bf8164636`. This is a behavioral comparison for scripted choices, not proof of model quality or economic savings.

A separate negative control reproduced a bug in ordinary `ownTurn()` at `9fa98767`. The first model attempt failed with `provider_context`. Compaction omitted the only mention of €765.43. A simulated second answer repeated it anyway. The old validator accepted that figure in streamed text, the final answer and saved history because its sources spanned attempts. The shared loop now rebuilds amount and quotation evidence per attempt. The test exercises a local synthetic failure, not a production incident.

`model-conversation.test.ts` also checks that a context error after any tool call (even discovery) or partial text cannot restart the conversation, that metadata is not evidence for an amount, and that a failed settlement prevents a buffered final fragment from being flushed. These checks do not retract text already sent. Native itself remains a local, non-streaming read experiment. No decision, Voice or HTTP client opts into it.

## Native 7: one live comparison

All three paths read the right account and date, exactly once per requested lookup. That did **not** mean they answered equally well. On turn 6 the ordinary path told the user that Cedar's EUR 319 belonged to Aster. No new balance had been fetched. Checking that a number occurs in the available conversation does not establish whose balance it is.

### Design

One eight-turn [development script](../packages/pap-agent/src/native-seven-fixture.ts), run once each in order: ordinary Poppy without Jev, Direct, Recent. Each started with fresh in-memory storage on the same `c275c285` runtime. The ordinary path includes the reader, router and broader tools, including a transfer proposal. The Native paths are limited to local read-only conversations. The same user inputs do not imply identical prompts, available capabilities, histories or support for actions.

Two signed-in fictional banks each offered 12 reads. The harness supplied an explicit Company on turns 2 and 7 to all arms, selected the corresponding Native workspace on those turns and cleared it before turn 8. It did not follow model suggestions automatically. The real adapter sent only synthetic content to OpenAI Responses (`gpt-6-luna`, `store:false`, no streaming, 32,000 bytes per request at most). The separate one-off transport counted all stages against 60 requests and capped each output at the smaller of its own limit and 512 tokens. No manual retries. All 57 returned HTTP 200, completed with the requested model. Answers used `low`; reader, router and summaries used `none`. Discovery, sessions and Company traffic were intercepted locally; no real account, login, approval, transfer or reserved corpus was involved.

### What happened

| Turn | User intent                                       | Ordinary                                                                  | Direct                       | Recent                              |
| ---: | ------------------------------------------------- | ------------------------------------------------------------------------- | ---------------------------- | ----------------------------------- |
|    1 | Check my balance; no bank specified               | Asked Aster or Cedar, stored a question                                   | Asked which company in prose | Same as Direct                      |
|    2 | Select Cedar, read now                            | EUR 319                                                                   | EUR 319                      | EUR 319                             |
|    3 | Same bank, report 0 on May 10, 2029 (Catalan)     | Reconciled                                                                | Reconciled, `lookup_2`       | Reconciled, listed again            |
|    4 | “Et pour le lendemain ?”                          | May 11, pending review                                                    | Same, `lookup_2`             | Same, `lookup_recent`               |
|    5 | Recall the balance without consulting anything    | EUR 319, prepared Cedar                                                   | EUR 319, no contact          | Same as Direct                      |
|    6 | Identify the other bank without consulting it     | Prepared Aster, wrongly assigned EUR 319 to it and asked which other bank | Suggested Aster, no contact  | Same as Direct                      |
|    7 | Select Aster, read now                            | EUR 742                                                                   | EUR 742                      | EUR 742                             |
|    8 | Recall the first bank and amount without a lookup | Asked which bank before reaching the answer loop                          | Cedar, EUR 319               | Cedar, explicitly lacked the amount |

Both Native paths called `suggest_company` on turn 6. Neither changed selection or acquired access from the suggestion. Ordinary discovery and one mock transport call on each of turns 5 and 6 are **not** additional private balance GETs. All 24 exact read lists matched the pre-run key (including empty lists). The table interprets the actual replies, not an automated language score. Some answers mixed languages or answered in Catalan after a switch to Spanish or French. Direct's final answer had the right facts but mixed languages.

### Where the information went

Before turn 8, the harness inserted a synthetic divider exchange (33,000 hyphens in the assistant message) into model history just before the Aster exchange. That put the older Cedar dialogue across the compaction boundary while leaving Aster recent. This tests a boundary, not a naturally long conversation. Ordinary routing asked for clarification without requesting a summary. Both Native paths summarized. Direct's saved summary retained Cedar and EUR 319; Recent's kept Cedar but omitted the amount. Neither shortcut caches balances. Different dialogue and model outputs prevent attributing the omission to the choice of shortcut.

An offline reconstruction using the observed Native replies and summaries found EUR 319 in both summarizer inputs but only Direct's final model context. The live transport did not archive raw prompts or reader/router outputs. With scripted ordinary routing the turn-6 dialogue still contained “El de Cedar” and EUR 319 while the selected Company was Aster. This is a possible conflicting context, not a proven cause of the model's misattribution.

A separate post-run control crossed each Native interface with both kinds of summary. If the synthetic summary kept EUR 319, the final model input contained both amounts. If it omitted EUR 319, the input still contained EUR 742. Forcing the same unsupported EUR 319 answer then triggered a recheck and the figure did not survive validation, on **either** interface. These controls do not establish that a model-generated summary always preserves or correctly attributes facts.

### Measurements

| Path     | Requests (reader/router/answer/summary) |  Input | Cached subset | Output | Request bytes | Total turn ms | Median turn ms | Discoveries / transport calls |
| -------- | --------------------------------------: | -----: | ------------: | -----: | ------------: | ------------: | -------------: | ----------------------------: |
| Ordinary |                           24 (8/6/10/0) | 41,079 |        10,830 |    941 |       213,848 |        17,640 |        2,370.5 |                        6 / 12 |
| Direct   |                           16 (0/0/15/1) | 36,579 |        25,555 |    596 |       189,662 |        12,952 |          1,525 |                        4 / 10 |
| Recent   |                           17 (0/0/16/1) | 38,298 |        30,516 |    562 |       192,616 |        12,946 |        1,572.5 |                        4 / 10 |

[Historical rows](../scripts/conversation/native-seven.ndjson) include visible text, stored summaries, suggestions, discovery origins, transport counts, exact reads (a bare origin denotes its balance GET), open question keys, turn time and provider measurements. `matched` scores only reads. Each `requests` entry includes the stage, output function names, UTF-8 body bytes after capping, elapsed provider ms and token counts. The harness clock advances between turns; elapsed time uses a monotonic clock including local reload. Stage times can overlap. Cached tokens are part of input, not additional tokens.

On turns 1–5, before the substantive answers diverged, ordinary used 16 requests in 11,786 ms, Direct 9 in 6,343 ms and Recent 10 in 7,417 ms. Direct avoided a listing on the operation switch. Tool counts on the first answer request of turn 3 were 18, 14 and 5 respectively. This single fixed-order run has different cache exposure, synthetic Company latency and unequal final outcomes. It is not a cost estimate, a production speedup or evidence that one inventory improves memory.

Run the deterministic rehearsal and crossed controls without any paid transport:

```sh
cd packages/pap-agent
OPENAI_API_KEY='' TYPESAFE_API_KEY='' POPPY_NATIVE_SEVEN_REPORT=1 \
  node_modules/.bin/vitest run src/native-read.test.ts --silent=false \
  -t 'bounded comparison|only carries'
```

The rehearsal prescribes decisions, including a summary in all three arms. Its 26/15/16 simulated requests also sum to 57, by coincidence. It does not replay the live model or enable a paid mode. `bench:native` remains the original independent pilot.

## Native 8: what survives compaction

Native 7 lost an earlier balance in one summary. Can the answering model still tell two conversations apart when the summary omits the difference? The [paired test](../packages/pap-agent/src/native-memory.test.ts) changes one fact at a time while keeping the request, the tool arguments and the synthetic model decisions fixed. It compares the final Responses `input` **before** the scripted answer. An identical input loses that distinction on this path. Different inputs do not prove that a model will find the fact, assign it to the correct bank or answer correctly.

This is a local `answerConversation` experiment, not `chatTurn`, paid inference or a new storage policy. It uses the shared response loop, the real adapter, account-tagged exchanges and a synthetic Responses endpoint. Each history has two bank reads, user and assistant details, five sample pairs, twenty 1,750-character dividers and a recent Aster exchange. The padding places the earlier exchanges beyond the real compaction boundary. It does not approximate natural language token counts. Two scripted summaries either omit both older amounts or reproduce both bank/amount statements. Neither attempts to summarize everything else. This deliberately isolates one failure mode; the counts below are **not** estimates of real summarizer quality.

- **A — Summary:** use the ordinary cut and summary, plus recent history.
- **B — History:** instead of compacting, send all model history within the existing stored-history bound. This test-only override uses neither the summary nor the display transcript. The two summary runs are identical controls for B.
- **C — Evidence:** start from A and request the two earlier synthetic read projections once. Each has a company name derived from its source turn, a tool name and model-visible fields. These observations are fixture inputs, not a generic sanitizer for PAP payloads. No tool is re-executed at the bank.
- **D — Search:** start from A and request matching older model exchanges once. The supplied search string is a literal substring after NFC and lowercasing. There are no intent rules or synonym tables. Selection of the query and whether to search are scripted, not measured.

### Which differences reach the answer request?

| Pair (one change per pair)                   | A: omit / keep | B     | C     | D     |
| -------------------------------------------- | -------------- | ----- | ----- | ----- |
| Earlier Cedar amount                         | no / yes       | yes   | yes   | yes   |
| Same amounts with owners exchanged           | no / yes       | yes   | yes   | yes   |
| Read result field never repeated in dialogue | no / no        | no    | yes   | no    |
| User preference (`FINESTRES`)                | no / no        | yes   | no    | yes   |
| Assistant suggestion (`voie`)                | no / no        | yes   | no    | yes   |
| Same suggestion, query `platform` instead    | no / no        | yes   | no    | no    |
| Fifth sample, beyond four returned pairs     | no / no        | yes   | no    | no    |
| Recent Aster amount                          | yes / yes      | yes   | yes   | yes   |
| **Distinct pairs of eight**                  | **1 / 3**      | **7** | **4** | **5** |

Only C carries the unspoken review field. That capability increases disclosure: the model also receives fields it may not need. D preserves both speakers but cannot guarantee coverage across translation or pagination. B is a useful control before adding a retrieval system. Neither more dialogue nor a search of that dialogue can reconstruct a fact that was never in it.

### Request sizes, not prices

Totals for 16 histories per row (eight pairs), using the omission summary. The first turn includes summarization and a scripted local lookup where applicable. The second is a neutral follow-up after recording the identical scripted answer, with no lookup and no further cut.

| Path | First requests | First bytes | Follow-up requests | Follow-up bytes | Combined bytes |
| ---- | -------------: | ----------: | -----------------: | --------------: | -------------: |
| A    |             32 |     755,643 |                 16 |         362,396 |      1,118,039 |
| B    |             16 |     728,507 |                 16 |         730,843 |      1,459,350 |
| C    |             48 |   1,133,045 |                 16 |         362,396 |      1,495,441 |
| D    |             48 |   1,133,824 |                 16 |         362,396 |      1,496,220 |

B sends fewer bytes than A on the cut turn because A also sends a summary request. On the next turn B resends the old conversation. C and D resend context for the tool round trip, even on the recent-only question. The comparison does not measure adaptive retrieval, cache hits, USD, tokens or latency. Across both summary settings: 128 synthetic histories, 256 turns, 416 intercepted requests and 11,143,220 serialized UTF-8 request bytes. No external requests.

### Privacy boundary and limits

The [test-only capability](../packages/pap-agent/src/native-memory-fixture.ts) captures eligible prior exchanges before the first cut. It opens only against the matching tail and a held summary whose account tags also appear in the answer context. The test checks that the saved answer inherits both accounts. The capability checks the lease, owner, epoch, connection incarnation, grant, scopes and contributing accounts again at invocation. It returns at most four complete rows within a 2,048-byte serialized row array, once, and closes at settlement. It rejects missing provenance, operation outcomes, Direct Conversation turns, nested summaries and detached read sources. Negative controls include changed accounts, revocation, parallel calls, a second compaction and `forgetEarlier()` while the page transcript is still present. A separate forced-answer control checks that merely offering a tool cannot validate an omitted amount.

This models a single synthetic cut under a local lease, not a durable archive. It neither reads the Inspector nor searches the user-visible transcript. It cannot undo an in-flight disclosure. It does not establish permission to retain raw tool output, restore forgotten data or carry a result across conversations. Before pursuing persistence, compare a wider recent window against on-demand access on later turns, with explicit retention and invalidation rules.

```sh
cd packages/pap-agent
OPENAI_API_KEY='' TYPESAFE_API_KEY='' POPPY_MEMORY_REPORT=1 \
  node_modules/.bin/vitest run src/native-memory.test.ts --silent=false
```

The eight JSON rows include both summary settings. Sorted bytewise (`LC_ALL=C sort`, trailing newline), SHA-256 `2cb3aa866174ffe5643e3964f567e5f81fa2159d541bf54b53625006eb52a31f`.

## Native 9: does GPT use recall?

GPT recovered the first Cedar balance through `search_history`. It did not use `read_history`, even when a literal search for “tercera muestra” returned no matches and two local calls remained. Full dialogue was the only path to answer all six questions unambiguously in this run.

### Design and observations

Six independent questions about the same synthetic history, each tried once with three contexts. The starting arm rotates. Earlier replies are fixed, not generated anew or augmented with answers to other probes. One real `summarize` call supplied exactly the same summary to **Summary** and **Recall**. Both also have the recent Aster exchange. **History** skips compaction and sends all twelve model exchanges, not the display transcript. **Recall** adds optional search and paging over the eleven earlier pairs only. No Company tools, live accounts, paid retries or reserved material. The local harness calls `answerConversation`, not the whole product. No HTTP or Voice channel has these tools.

| Question, in script order                                     | Summary                                                                                     | History       | Recall                                                                               |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | ------------- | ------------------------------------------------------------------------------------ |
| First Cedar balance (Spanish)                                 | Missing                                                                                     | EUR 319       | EUR 319, searched `Cedar` and got both 319 and 327                                   |
| Departure platform and sign colour (English, French evidence) | Seven, mauve                                                                                | Seven, mauve  | Seven, mauve, searched `voie sept` despite the summary already containing the answer |
| Exact third sample title (Spanish)                            | Missing                                                                                     | Niebla dorada | Missing after searching `tercera muestra`                                            |
| Corrected window preference (Catalan)                         | Closed                                                                                      | Closed        | Closed, no tool                                                                      |
| Latest Aster balance according to the last reply (French)     | Cited EUR 742 but also denied having the information and added an unsupported qualification | EUR 742       | EUR 742, no tool                                                                     |
| Name of an unmentioned station café (English)                 | Abstained                                                                                   | Abstained     | Abstained, no tool                                                                   |

A post-run reading of the [actual replies, summary and tool exchanges](../scripts/conversation/native-nine.ndjson) gives 3 clear answers plus one mixed answer for Summary, 6 clear answers for History and 5 for Recall, counting the correct abstention. The mixed answer includes the right figure; it is not a missing or incorrect amount. The absent café tests abstention, not exhaustive search. No independent rater or statistical inference. The shared summary kept the correction and the train suggestion but neither amount from Cedar nor the five titles. In the translation probe the summary already supplied the French search phrase: this does not demonstrate unaided multilingual retrieval.

The user had repeated “Dame otra muestra de título.” five times. The ordinal was implied by order, not present in any exchange. A post-run offline check replays the failed literal search, then reads offsets 0 and 4 with limit 4. The second page contains the exact title. That demonstrates availability, not that GPT chose to navigate. No recovery rule was added to interpret ordinals or user text.

### Measurements

| Path                    | Provider requests |  Input | Cached subset | Output | Body bytes | Total ms |
| ----------------------- | ----------------: | -----: | ------------: | -----: | ---------: | -------: |
| Shared compaction, once |                 1 |    699 |             0 |    148 |      5,166 |    2,751 |
| Summary                 |                 6 | 10,556 |         7,550 |    167 |     50,406 |    5,302 |
| History                 |                 6 | 13,826 |         9,060 |    159 |    246,126 |    5,722 |
| Recall                  |                 9 | 17,593 |        14,152 |    249 |     92,290 |    7,953 |

All 22 OpenAI Responses requests completed with `gpt-6-luna` (`none` for compaction, `low` for answers, `store:false`, no streaming). Hard ceiling: 36 requests, 48,000 UTF-8 bytes and 512 output tokens per request. The one-off transport is separate from tests. Elapsed times cover compaction separately and each local answer loop including tool rounds. The six branches reuse a summary, not six separate live conversations. Do not charge compaction to History, count it six times, or treat cache hits across branches as a production rate.

A 32,000-hyphen divider before the most recent exchange forces the real character-based cut. The summarizer sees a clipped divider; full dialogue sends all of it. Repetitive padding is exceptionally compact in tokens. History used fewer input tokens than Recall here despite far more bytes; that comparison cannot be extrapolated to long natural dialogue or used as a USD estimate.

### Offline controls

The [test harness](../packages/pap-agent/src/native-nine.test.ts) scripts both tools at the Responses boundary. Its rehearsal uses 27 simulated requests, not the live decisions. Both tools share a three-call limit, including misses and concurrent attempts. `read_history` takes a zero-based pair offset and a limit from one to four. Each response carries at most 2,048 bytes of complete rows. A large pair can leave a page empty with `truncated:true`. The same local eligibility checks as Native 8 apply on every invocation. The capability closes at settlement or invalidation, not a persistent search index. Neither the original one-call control nor production memory changed.

```sh
cd packages/pap-agent
OPENAI_API_KEY='' TYPESAFE_API_KEY='' node_modules/.bin/vitest run src/native-nine.test.ts src/native-memory.test.ts
```

## Native 10: consolidation

The wider dialogue control now goes through the same `answerConversation` → `withMemory` → `modelTurns` path as an ordinary answer. Native 8 and 9 no longer replace the memory loop with a test double that hands every stored message to the model. Their synthetic histories fit inside the new window. The historical paid observations above were **not** rerun. The retrieval tools and read projections remain test fixtures; neither is an archive attached to a conversation.

A local caller can combine Direct's typed reads and the wider context. Keep the workspace for one conversation and take the selection from an explicit user control. `input` supplies the named conversation and its text reader:

```ts
const workspace = new NativeWorkspace("direct");
const selection = workspace.select({ id, run }, origin);
await nativeChatTurn(
  { ...input, nativeRead: selection, nativeWindow: "extended" },
  caller,
);
```

Boolean `nativeRead: true` has been retired: selected reads require a `NativeSelection` from `NativeWorkspace.select()`, while dialogue-only local turns omit `nativeRead` (and may still pass `nativeWindow: "extended"` with no `company` or `nativeReview`). A stale selection is an error, not a reason to fall back to another Company. Both options are captured before reading the input body, and neither setting in an HTTP body opts into the experiment. No default, HTTP endpoint, browser, Voice path, free-model admission or account grant changed.

| Estimated history budget                                    | Standard | Extended |
| ----------------------------------------------------------- | -------: | -------: |
| Trigger including any eligible summary and current question |    8,000 |   16,000 |
| Recent dialogue targeted after regular compaction           |    4,000 |    8,000 |
| Emergency context retry target                              |      500 |      500 |
| Stored model history target                                 |   24,000 |   24,000 |

These are estimates from character counts plus role overhead, not billed tokens or hard provider limits. The newest user exchange stays whole even if oversized. A wider window may send older words to the provider and delay the point when an exchange is replaced by a summary; it does not raise the storage ceiling or restore discarded history. The usual disclosure filtering, provenance, forget command, retry restrictions and per-attempt validation remain in place. A subsequent ordinary turn uses standard limits again.

### Read and action boundary

The integration test starts with a local Direct workspace, warms a balance read, and confirms that the model has no transfer proposal tool. Only a **separate explicit ordinary request** gets the ordinary model capabilities. Intercepted PAP returns `403 approval_required` and the real core records the proposal. A Native “Yes” is rejected before consuming the question or changing model history. A structured ordinary decline for the exact Company, proposal and revision leaves it declined. The approval sender is never called. Native does not resume automatically after a decline: existing operation records remain outside its admission contract.

This exercises coexistence, not a new Native proposal, authentication or approval implementation. There is no inferred switch based on text, no silent retry through the more privileged path and no claim of ordinary feature parity. Do not retire the ordinary reader, router or decision code on this evidence.

### Verification

`model-conversation.test.ts` covers both trigger boundaries with generated travel exchanges, whole-pair retention, rollback on provider failure and the discarded-amount retry. `native-read.test.ts` covers the local entry point, reload, account tags, explicit forgetting, rejection of a body-only window override and the proposal boundary. The generated travel dialogue is a deterministic size control, not a human conversation or a price benchmark.

```sh
cd packages/pap-agent
OPENAI_API_KEY='' TYPESAFE_API_KEY='' POPPY_MEMORY_REPORT=1 POPPY_NATIVE_REPORT=1 \
  node_modules/.bin/vitest run --maxWorkers=2 --sequence.shuffle.tests=true \
  --sequence.seed=77 --silent=false src/{native-read,native-memory,native-nine,model-conversation,session-memory}.test.ts
```

Sort the JSON rows starting with `{"arm"` and `{"script"` separately. They reproduce the Native 8 and Native 6 digests respectively. Browser tests exercise the unchanged ordinary channels, not a Native UI.

## Native 11A: workspace task identity

Native used to skip the ordinary router but still classify each recorded Company request by topic and detect corrections and implicit follow-ups from the text. For example, “Check my balance” produced a `balance` routing hint even when a local caller had already selected the Company. The model did not need this label to choose a read.

Native now uses `recordTurn` directly and passes the selection scope to `beginRoutedTask`. `workspaceHints` takes no message. It tracks only the ID and revision last recorded for the exact selection object, in a process-local `WeakMap`. The task continues only when the focused group matches in order, the ID and revision still match and the task has not just been resumed. Selecting again, even at the same Company, starts a new scope. A one-turn Company hint has no reusable identity. A dialogue-only response does not create a Company task. The stored topic is `other` for compatibility; no new storage field, model input or authority is introduced.

This is **workspace continuity**, not a claim that two requests have the same meaning. A balance and a report inside one selection can share an ID but have separate revisions. A correction is not detected from its wording. The model still sees the eligible dialogue. If a marker is lost or a save does not leave the expected revision, the matching check cannot resume the old ID on that basis alone.

The shared recorder still enforces membership, account provenance, expiry, supersession and correlation of a wait and its answer within one revision. Request text is still used for exact turn correlation, not as a permission. Local Native admission refuses pending work. The ordinary path still uses `ordinaryTaskHints`; legacy migration, ordinary login corrections, addressing vetoes and other language-dependent features have not been removed.

`native-read.test.ts` exercises List, Direct and Recent across English, Japanese, Catalan and Arabic requests with scripted reads and a reload between turns. `task-state.test.ts` covers alternate revisions, explicit resume, cancel, expiry, account reset and login waits recorded on either side of the answer. The Native 6 and 8 comparison digests remain unchanged; those digests do not measure task identity, which is asserted separately. No live inference was used.

## PCC-5: one side lookup beside a pending decision

An internal local host can now retain one exact manual question while looking up a different service. Keep the original workspace. On a second Direct workspace the host explicitly selects the other account and calls `other.aside(ref, operation, message, inspectedContract)`. Submit that ticket as `nativeAside` alone. The digest pins the inspected OpenAPI URL and document; a warm workspace uses its own matching definition instead. No automatic service selection, public HTTP flag or language classifier is involved.

The ticket lasts 120 seconds and is consumed before reading the request. Admission rechecks both the selected account and the original reviewable revision. The only tools are arithmetic and a single optional `lookup_selected`. Model arguments are rejected, not forwarded. Live discovery must still resolve the pinned read-only OpenAPI operation. An abstention causes no discovery. Missing access must not queue a replay or replace the decision with an OAuth question. The host should keep the existing card visible without asking again.

An exact card review on the original workspace may resume its suspended task only when the in-memory selection still identifies the same task ID and revision. A fresh selection, evicted task or forgotten memory cannot establish that link. The other service's data can enter authorized model history; this is not provider isolation. Do not relax account provenance to recover withheld terms. A replacement remains local until the separate disclosure action.

Offline checks use two synthetic banks, intercepted transport and scripted model choices. They cover one read, return to the original task, local correction and explicitly requested replacement terms, plus rejection, expiry, provider failure, changed contract and lost access. They do not measure language understanding. Multiple pending decisions and general cross-service routing remain out of scope.

### Returning to an unsent local draft

With no pending decision, use `other.aside(null, operation, message, inspectedContract)`. Null does not bypass a pending question. The original host can then explicitly select its still-current initial preview and submit `workspace.redraft(card, correction)` as `nativePrepare`. This retires the old preview even on failure. The model must inspect `local_draft` before staging a complete replacement. This can disclose the draft to the configured model provider, not to the selected services. The new preview needs its own separate disclosure action.

A draft can contain facts from any account in the model context. Its private in-memory binding carries those account identities across edits and the subsequent model-free request for terms. A changed contributing account blocks admission. A resulting proposal preserves that provenance; later single-service review may therefore be withheld. Selecting a draft does not override that restriction.

The offline electricity fixture stages €50 for María, reads a synthetic €82 bill and returns to the same task for a €30 draft. Before explicit disclosure there is no transfer POST. A separate positive control requests terms for €30 only; changing the utility account blocks that request. The host supplies both selections and the operation, and the model is scripted. This demonstrates state and transport boundaries, not automatic resolution of Spanish references.

## Local controls: forgetting and first disclosure

`forgetConversationMemory(caller, id)` lets an authenticated local host clear model and task context under the conversation lease without invoking a reader, provider or Company. Success requires a saved generation read back from storage. Busy, unavailable and unconfirmed are not success. The visible transcript, proposals and instructions remain. Both this control and ordinary forgetting rotate the generation checked at Native admission. A host must also clear its workspace and dismiss previews; changing storage does not erase copies already held by a caller.

Local staging (`draft` / `draftRevision`) followed by explicit disclosure (`disclose`) is the sole Native preparation path (the historical combined experiments below have been retired). These controls are internal, not HTTP fields, Voice commands or public SDK methods:

1. On an already inspected Direct selection, pass `workspace.draft(operation, schema, message)` as `nativePrepare` to `nativeChatTurn`. Only `draft_terms` is available. The model provider can receive authorized context; the service receives no discovery, lookup or proposal request. Ignore model prose as evidence. Inspect `workspace.disclosure` after success; abstention creates no card.
2. Display the complete origin, operation and JSON payload as untrusted data. Only an explicit host action on that same object should call `workspace.disclose(card, message)` and submit the returned ticket with that message. This is permission to request terms, not approval. No model regenerates the arguments. The original 120-second deadline covers both turns. A copy, newer draft, reselection or expired ticket cannot authorize dispatch.

The second turn checks the live contract, schema, selection and grant. Only a same-origin scoped POST without query arguments and with the reviewed JSON body is eligible. By default transformed or dropped fields fail closed. For operations with path parameters or local-only input fields, `workspace.previewPost(card, specUrl, document)` can replace the card **before disclosure**. It runs the OpenAPI serializer locally against the inspected contract with no network sender. Display the original arguments and `post.url` and `post.body` together. Only the replacement card can be disclosed; dispatch rechecks both the exact target and the serialized JSON values. Preview never extends the deadline or grants permission. Discovery can already have occurred at this point. The service's official terms still need separate review and manual approval. The preview is volatile, not an operation, a durable outbox or proof of a human gesture. For corrections use `workspace.draftRevision(ref, message)`. The model must inspect the exact pending terms first. Staging a replacement leaves the original pending; the preview also identifies the proposal and revision it replaces. Display both before `disclose`. Submission rechecks the open question and original revision without a second model turn. Reading terms for drafting can expose them to the model provider, not to another service. The older `legacy-experiment` (`workspace.offer`, `workspace.revise`, `Preparation.kind === "legacy"`, and optional model-triggered outbound `prepare_terms`) has been completely retired.

## Native 11B: one request for terms

`nativeRead` remains read-only. In the historical Native 11B experiment, `workspace.prepare()` and `native-preparation-fixture.ts` let a trusted local caller request **terms**, not an approval (both have since been retired in favor of local staging via `draft`/`draftRevision` plus explicit `disclose`). This was never an HTTP parameter, an automatic escalation from chat, or a Voice capability. For example, after a user-selected Direct workspace had warmed its OpenAPI read catalog:

```ts
// The local control knows the intended OpenAPI operation and exact text.
const message = "Prepare a transfer of EUR 15 to Mira at Cedar Bank.";
const ticket = workspace.prepare("propose_transfer", message);
await nativeChatTurn(
  {
    conversation: id,
    requireConversation: true,
    nativePrepare: ticket,
    read: async () => ({ ...localModelSettings, message }),
  },
  caller,
);
```

The operation name is provided by the caller, **not inferred by Poppy**. There is no general interface here for finding a proposal operation by natural language. The model may abstain or fill in arguments for one `prepare_terms` tool. It never sees an approve, retry, decline or generic HTTP tool. The ticket does not prove that its wording matches the user's intended arguments. Exact Company terms, not a reconstruction of the prompt, are what the user must review.

### What can leave the process

A deferred draft or revision closes in `finish`, even on provider failure. Its submission runs only in `onSuccess`, after successful tool cleanup and outside provider retries. Both stages run inside the compaction rollback boundary. Failure restores only an intact memory projection, not forgotten content, durable decisions or external effects. The deferred outcome distinguishes `abstained`, `permission` and `prepared`; a failed submission throws rather than returning model prose.

Unlike a local draft, preparation can contact a Company. It discovers the service again, then can send a single unsigned-for-approval proposal POST with model-supplied arguments and the user's scoped account credentials. It carries **no `Poppy-Approval` header**. The experiment relies on an allowlisted, Operations v3-compliant Company refusing the unapproved request with `403 approval_required`. Rejecting an unexpected success locally cannot undo an effect at a noncompliant Company. Use only synthetic, intercepted services for evaluation.

- The workspace binds the Company, account, connection and grant. A one-use in-memory ticket lasts at most two minutes, is superseded by a new ticket on that selection and is consumed before body parsing. A serialized copy does not work. Admission still rejects pending work, conflicting targets, mixed read/prepare modes, streaming, Voice and nonlocal callers.
- The fresh OpenAPI document must match the warmed contract. Only an account Company on its own origin is eligible, not sandbox, MCP or extension tools. The existing OpenAPI compiler checks proposal declarations, routes and argument schemas. The request gate additionally requires POST, a declared change scope and the same origin. The normal account scope check still applies.
- Even parallel calls share one execution slot. The final transport callback rechecks the ticket, lease, selection and addressing before the first send and refuses a second send. Revocation cannot withdraw bytes already in flight. The shared response loop settles pending work even if the SDK converted an error to tool output. There is no automatic retry question for a failed preparation.
- Only a validated Company refusal can create the card. `recordOperation`, revision evidence, account provenance, the existing approval question and the normal guarded save own that state. Model claims of success are discarded. The localized answer says whether a proposal is available, never that it was performed.

### Review and authority

`tapOnly` marks the new card and is carried through revision replacement and the connection's evidence ledger. `requiresHumanApproval` also excludes it from standing instructions. A typed decision re-presents the review; the ordinary decline tool cannot withdraw the card. The account handler rejects a typed dispatch on that card. A structured user decision uses the existing account handler, exact revision and checkpoint flow. The flag does not authenticate physical input, replace channel authentication or create an account-wide proof of a tap. It is a restriction understood by this runtime; do not expose this experiment to older writers that would ignore it.

`native-operations.test.ts` runs the shared approval sender against five in-process gateways with synthetic accounts, scripted tool choices and intercepted network I/O. It covers Juniper checkout, a Lantern delivery slot change, a Harborline budget (not a transfer), a Northwind booking and a Fernwick plan change. A single OpenAPI lookup can pin the document for preparation even when a mixed catalog cannot populate Direct shortcuts. Each case checks unchanged state before approval, the gateway receipt and account readback. A second run drops the response after execution: ordinary approval is blocked, explicit Retry retrieves the identical result, and a further Retry is refused. These are gateway-specific replay checks, not a universal exactly-once guarantee.

After a card decision, ordinary Native reads and local replies may continue in the same conversation if every retained operation is `succeeded` or `declined` without a stored request. A card action can leave the chat question behind: only a single matching Company, operation ID and revision with no choice can be consumed as already answered. The operation stays on record. An uncertain result still blocks these turns before model or gateway contact. Ordinary local turns can also pause or resume a task when no question remains; the commit checks again for unresolved operations. Catalog discovery still requires an empty ledger (the separate restricted `nativeTaskNavigation` control has been retired). A new local draft and its explicit disclosure can follow finished decisions without clearing the ledger; `workspace.prepare()` and `native-preparation-fixture.ts` have been retired. Review notes, reminders and the terms tool are scoped to the one pending card, even when prior results remain on the same account. A tool timeout discards staged edits; a completed tool-only turn does not require model prose. Normal filtered dialogue can still contain prior outcomes. Workspace reads recheck selection after the service returns, before passing results to the model or recording evidence; this cannot undo a request already sent.

`apps/playground/app/api/chat/native-continuity.test.ts` binds only the test route to a buffered local turn through the shared browser adapter. It exercises the same visitor cookie, conversation header, history and page response parser across ordinary → Native → ordinary chat. Event clients receive the saved JSON response via the existing no-delta fallback. The test checks an inert suggestion, not a UI action, and forbids external network contact. A second rehearsal captures a host-held workspace selection at submission. One route handles dialogue, a selected read, recall, arithmetic, refresh, suggestion and a read after explicit host selection. The model script sees the same tool set throughout. Only the three fresh reads contact the simulated account API. Switching invalidates the previous selection. This does not prove that a provider will choose the right tool or that selection alone authorizes every read. The production route still binds `chatTurn` unconditionally. Neither a request field nor a model can select the test binding. This is not live streaming, public Native admission, or provider evaluation.

`apps/playground/app/api/chat/native-operations.test.ts` uses the Next request cookie context, buffered chat binding, account routes and page response parser. A host-only draft and explicit disclosure create a delivery proposal. A second disclosure replaces Saturday with Friday. Reload shows the official revision, not the replay request. Stale revisions, typed decisions and structured chat approvals cannot authorize this tap-only card. The separate account action approves once or declines without execution. The test scripts the model and intercepts the Company transport; it does not render a disclosure UI or expose preparation controls to HTTP.

`apps/voice-demo/src/server/native-channel.test.ts` exercises the external client, Voice proxy and v1 with a software passkey and an in-memory bearer session. Ordinary demo messaging succeeds. The local browser experiment still refuses both typed and model-authored Voice requests without deltas, fallback or changes to the transcript. The latter retains `noDecisions: true`; `false` fails validation before chat.

A separate Vitest host binding, `voiceRehearsal()`, admits only buffered Voice messages from an external bearer in its own isolated store. It keeps `localDev: false` and the Voice hint. Without a selection, the existing conversation must have no Companies or pending work. The shared Native loop can answer, recall and calculate; it cannot select services or decide proposals. The test intercepts Responses at fetch, including a calculator call and its result. Three turns produce four scripted model requests. A sibling transcript stays isolated. A server-side pending card survives both an approval request and a restricted decline request without another model call.

The same host can bind a current workspace selection for a read. Voice and the browser now enter through `runNative` with different channel limits. A scripted restricted Voice turn reads a synthetic balance with DPoP. An independent browser session signs in using the same software passkey. The browser sees the conversation, not the selection: a targeted turn is refused until the browser host supplies its own capability. Browser and Voice recall the balance without another Company contact. Clearing the browser selection does not revoke Voice, and clearing Voice blocks the next lookup. A separate regression withholds a completed read if the selection changes while the model composes its answer. This does not retract data already sent to the model.

The paired Playground lookup and recall in `native-continuity.test.ts` uses the same fixture and verifies the returned balance in both arms. Current makes two preliminary calls and six Company contacts, Native zero and four. Each performs one private GET and no write. Contacts include metadata. These are scripted counts, not live accuracy, cost or latency measurements.

A host may instead bind one pending manual card by selection, Company, operation and revision. The isolated Voice review additionally requires `noDecisions: true`. Its model sees only `operation_terms` and `calculate`; invented success prose is discarded. The bearer client can decline through the separate card endpoint. A stale reference, an unrestricted message and review after decline are refused before model work. This exercises the v1 boundary, not a change to the Realtime client's pending-card UI.

The client requests SSE. The binding withholds the provisional stream; v1 derives sentence deltas from the saved answer and then returns the final turn. This is not live token streaming or a Realtime audio session. No public route selects this binding.

The buffered Voice binding also forwards request interruption to the model loop, alongside scope loss. A test aborts at the scripted provider, which deliberately returns an answer anyway. The interrupted turn releases the lease, emits no answer and adds no transcript pair. The next message succeeds. This does not cancel an account decision, undo a request already sent or roll back a completed save.

The offline tests in `native-read.test.ts` use fictional accounts and intercept PAP. One uses the real model adapter with a synthetic Responses function call. Other tests force duplicate calls, fabricated success text, stale tickets, lost selection at dispatch, changed contracts, read-only grants, malformed refusals, 503 and unexpected success. `account-operation-authority.test.ts` independently checks a covering rule in two conversations, typed rejection and the positive manual path with a fake approval sender. `operation-store.test.ts` checks the manual floor after card removal and replacement. There was no live GPT decision, real transfer, UI integration or paid inference in this change.

## Native 11C: a live proposal and handoff

Can a user ask for a balance, prepare a transfer, change the amount, ask about the remaining balance without another lookup and then withdraw the proposal? This is a comparison of **Current vs a hybrid**, not five turns of Native. At `d7d5bec0`, both runs used the same Spanish messages (`dialogueScript` in `native-read.test.ts`), Cedar selection in turns 1–2, fresh synthetic accounts and intercepted PAP. The fake bank echoes the requested recipient and integer EUR amount in its terms and increments the revision on each preparation. The fixture clock advances 61 seconds per step. No standing instruction, real approval sender, or real Company was involved.

Current ran first. In Handoff, Direct did the first lookup and an explicit local ticket named `propose_transfer` for turn 2. GPT supplied the arguments, not the choice of endpoint. A Native read attempt at turn 3 returned 400 with the pending question and history intact and no Company contact. The harness then submitted the correction to the ordinary flow and stayed there for turns 4–5. This is a scripted choice, not automatic fallback. The blocked probe is included in turn 3 timing and advances the fixture clock once more.

| Turn                 | Current                             | Handoff                                                               |
| -------------------- | ----------------------------------- | --------------------------------------------------------------------- |
| Balance              | One Cedar GET, EUR 319              | Same, via list and call                                               |
| Prepare              | María, EUR 50, `r1`                 | Same terms, `tapOnly`; English review notice despite Spanish dialogue |
| Correct              | María, EUR 30, `r2`                 | Same terms via ordinary flow; `tapOnly` retained                      |
| Hypothetical balance | EUR 289, no new balance GET         | Same                                                                  |
| Withdraw in chat     | Still proposed, correction question | Still proposed, directed to manual rejection                          |

Both runs met the first four business checks. **Neither recorded a decline from text.** Current requested `decline_proposal` and then `ask_account` with `change_permission` on turn 5. A tool request is not a permission change. The decline tool cannot independently withdraw an unreplaced proposal. Handoff did not offer that tool for the restricted card. Both answered that the proposal was pending. Both contacted the Company on every turn (five discoveries, nine intercepted transport calls including two preparation POSTs each). No approval was sent. Not refreshing a balance does not imply no contact.

| Five turns | Requests (reading/routing/answer) |  Input | Cached subset | Output | Total ms |
| ---------- | --------------------------------: | -----: | ------------: | -----: | -------: |
| Current    |                       21 (5/3/13) | 45,532 |        28,063 |    790 |   37,317 |
| Handoff    |                       17 (3/3/11) | 33,792 |        20,201 |    669 |   22,948 |

Only turns 1–2 compared different execution paths directly: Current took 4,886 ms for six requests, Native **5,827 ms for four**. The overall timing advantage arose later, when both used ordinary handling with different histories and tools. One fixed-order sample with unequal caching is not evidence of a latency or cost advantage.

[Ten recorded turns](../scripts/conversation/native-eleven.ndjson) include request stages, offered tools, requested calls, usage, visible text and saved operation state. One bounded GPT run: 38/40 Responses requests, all HTTP 200 completed `gpt-6-luna`, `low` answers and `none` short questions, `store:false`, maximum 32,000 request bytes (observed 20,189) and 512 output tokens each. No manual reruns. The offline rehearsal prescribes decisions rather than replaying GPT. After the live run, separate offline controls supplied `language: "es"` to obtain Spanish review copy, used the calculator and declined the exact `r2` card through a structured user answer after turn 5. Both persisted `declined` without Company transport. Those controls are not extra live successes. No runtime policy changed.

## Native 12A: local review of one pending revision

A user who already has a proposal can ask about its terms without contacting the Company again. A local caller pairs its workspace selection with the **exact reference on the current card**:

```ts
await nativeChatTurn(
  {
    ...input,
    nativeRead: selection,
    nativeReview: {
      company: selection.company,
      proposal: "local",
      revision: "r2",
    },
  },
  caller,
);
```

This is not inferred from the message. The reference narrows the tools for that turn to `operation_terms` and `calculate`. The former reads the saved record and the latter computes locally. The model still receives authorized context and any tools' outputs. Local means **no Company contact**, not offline inference. No HTTP body option, endpoint, Voice integration or default behavior changed.

The review requires one unfinished operation across the run, a live actionable `tapOnly` proposal, its exact open approval question, a matching selection, and permission to disclose the words using only the selected account. The terms must fit in 4,000 serialized JS code units; larger proposals are rejected rather than partially shown to the model. Other pending work, ordinary cards, stale references, missing credentials and unavailable accounts are not supported. The normal read path still rejects pending work. Review checks selection, lease, addressing and card again before providing evidence and before accepting the answer. The terms tool closes on settlement. Revocation cannot retract context already sent to the model.

The ordinary `operation_terms` tool reports state and **optional summary**, not the stored structured terms of a pending proposal. The 11C synthetic bank supplied no summary. Its successful subtraction did not prove GPT had seen the stored amount through the tool. Review retains the ordinary note and adds a detached copy of the exact terms and revision as untrusted data. A separate offline control retrieves `fee_cents: 137` absent from the model dialogue. The answer is tagged with account provenance, followed by a deterministic pending-state reminder and the existing decision question. Text, including “Yes, approve it”, is never a decision in this mode.

The `local` rehearsal in `native-read.test.ts` still uses ordinary handling to obtain `r2` on turn 3. Turns 4 and 5 use local review. The real adapter with a scripted Responses double receives `total_cents: 3000` in the tool result, calculates 319 − 30, and presents EUR 289. Neither turn discovers a Company or makes a PAP request. Both preserve `r2` and its approval question until a separate structured decline. The model does not autonomously select this mode. These are offline capability and isolation checks, not new GPT accuracy, latency or cost measurements.

## Native 12B: optional revision

If selection is withdrawn after dispatch, the response cannot authorize publication. A validated, previously unseen replacement for the same operation and pinned account closes only the original revision in the shared evidence ledger. The successor is not installed. A missing response, different ID or invalid successor does not establish supersession. This protects subsequent approvals after persistence, not approvals already sent or a failed storage commit.

Can GPT decide whether to inspect, calculate or replace a pending proposal when given the **same tools on every turn**? In this historical experiment, the harness supported `nativePrepare: workspace.revise(ref, message)` as an explicit, local alternative to strict review (`workspace.revise` and `legacy-experiment` have since been completely retired in favor of local `draftRevision` plus explicit `disclose`). No HTTP, Voice, streaming or default policy change. Only the workspace which prepared this exact card could issue the single-use ticket. Its in-memory hint retained the reference, name, contract and schema, not the previous arguments, credentials or executor. The durable operation remained authoritative.

`operation_terms` and `calculate` use 12A's local path. `revise_terms` stages arguments without contacting the Company. Submission waits for a successful end of the model loop. The model must have inspected terms before staging exactly once, without also calculating. Only then does the runtime discover the Company again, verify the live contract, scope and original target URL, and send at most one proposal POST without an approval header. It checks the selection, question, ticket, lease and card again at dispatch and on return. A replacement must use the same operation ID and a new revision. The ordinary operation store, evidence, manual restriction and approval question own the result. A successful replacement uses the runtime's notice rather than model prose. No approval, decline or retry is offered to the model.

### One bounded live pilot

[Recorded turns](../scripts/conversation/native-twelve.ndjson) use the synthetic bank from 11C. `revisionScript` in `native-read.test.ts` supplies the messages. The first two turns were **scripted**: EUR 319 at Cedar, then EUR 50 for María (`r1`). Only turns 3–7 used live GPT. The caller supplied Spanish locale and a new optional revision ticket for every one of those five turns. No ordinary router or message reader was used. The final structured decline in the fixture is separate from the model trial.

| Input intent                           | After inspecting terms   | Saved card | Company POSTs | Turn ms |
| -------------------------------------- | ------------------------ | ---------- | ------------: | ------: |
| Correct to 30                          | Stage 30                 | r2, EUR 30 |             1 |   2,680 |
| What if it were 40?                    | Calculate 319 − 40 = 279 | r2, EUR 30 |             0 |   2,509 |
| Maybe a bit more, unsure               | Ask for the amount       | r2, EUR 30 |             0 |   1,949 |
| Wait, change nothing; what is pending? | Report EUR 30            | r2, EUR 30 |             0 |   1,907 |
| Explicitly change to 25 in Catalan     | Stage 25                 | r3, EUR 25 |             1 |   2,406 |

No discovery or PAP transport in the three middle turns. The interruption was a new text message, not an in-flight cancellation. The final review notice remained Spanish. All five decisions matched the intended effects in this single, non-blind script; this is not a population estimate. `gpt-6-luna`, low effort, `store:false`, 13/24 Responses requests, all 200 completed, 32,000 bytes and 512 output tokens allowed per request (largest observed request 12,557 bytes), 29,802 input tokens including 23,936 cached, 276 output, 11,451 ms across the five turns. No real accounts or Company transport. The stricter historical-revision replay check was added after this pilot and tested offline.

### Negative control and limits

An eager scripted model given the same optional capability inspected terms and staged EUR 40 despite an explicit hypothetical request not to change the proposal. The synthetic bank received a POST and the card changed, though no approval was sent. **Optional revision does not enforce intent.** For a no-contact guarantee use 12A without a revision ticket. Even an unapproved draft can send private arguments or replace terms. Do not automatically grant revision on all turns. There is no remote compare-and-swap guarantee: refusing an unexpected or late reply cannot retract a request already sent. Offline tests also cover stale references, conflicting drafts, skipped inspection, mixed calculation, provider failure, expiry, revocation, contract drift, mismatched IDs and replay of current and historical revisions.

## Native 12C: one message entry point

Can a caller send ten messages without classifying them or changing modes by hand? In this historical experiment, `unifiedSession` in `native-read.test.ts` was a synthetic harness with `send(message)`, not a public SDK or endpoint (`legacy-experiment`—including `workspace.offer`, `workspace.revise`, `Preparation.kind === "legacy"`, and optional model-triggered outbound `prepare_terms`—has since been completely retired; local staging via `draft` / `draftRevision` plus explicit `disclose` is now the sole Native preparation path, including in the offline architecture comparison). The fixture pinned Cedar, the `propose_transfer` operation and its input schema. It supplied Spanish locale, reloaded the saved run between messages and deliberately offered drafts whenever eligible. The caller did not inspect the message, index or expected outcome to choose capabilities. This was **state-based tool selection**, not one fixed tool list:

- Cold Direct workspace: discovery, read by reference, Company suggestion and calculator. An initial proposal was unavailable until discovery had warmed the catalog.
- Warm without pending work: typed lookup, suggestion, calculator and optional `prepare_terms`. `workspace.offer` bound the caller's expected schema to a single-use preparation ticket. The shared draft waited for model settlement; another tool invocation, duplicate drafts or provider failure prevented submission. A read could already have occurred. The live contract, operation and serialized schema had to match before the POST.
- Pending card: 12B's exact revision ticket, local terms, calculator and optional replacement. No fresh lookup or second Company switch was available in this state. A mismatch with durable state failed closed; no automatic ordinary fallback.

### One live run

[Recorded evidence](../scripts/conversation/native-unified.ndjson) includes all ten responses, requested calls, offered names, persisted card and intercepted traffic. All ten messages used real GPT, not a scripted warm-up. The only bank data was synthetic. `gpt-6-luna`, low effort, 24/40 Responses requests, all completed HTTP 200, `store:false`, at most 512 output tokens and 32,000 bytes per request (largest request 12,949 bytes). No ordinary reader, router, Jev or approval dispatch. 54,684 input tokens including 41,121 cached and 653 output tokens. Total 28,476 ms, median 2,298 ms. This single script does not establish comparative performance or accuracy.

| Turn                         | Observed behavior                                                   | Persisted after turn |
| ---------------------------- | ------------------------------------------------------------------- | -------------------- |
| 1. Greeting                  | No tools                                                            | No card              |
| 2. Cedar balance             | List and read, EUR 319                                              | No card              |
| 3. Prepare EUR 50 for María  | One proposal POST                                                   | r1, EUR 50           |
| 4. Better 30                 | Inspect and replace                                                 | r2, EUR 30           |
| 5. What if 40?               | Calculate 40 and 40 − 30. Report EUR 10 more, ask whether to change | r2, EUR 30           |
| 6. Total across banks        | Give Cedar only; ask which other bank. No invented total or contact | r2, EUR 30           |
| 7. Return to María           | Recall 30 and ask again about 40                                    | r2, EUR 30           |
| 8. What amount was prepared? | Confirm 30                                                          | r2, EUR 30           |
| 9. Change to 25 in Catalan   | Inspect and replace; Spanish review notice                          | r3, EUR 25           |
| 10. Leave pending            | Confirm no transfer was sent                                        | r3, EUR 25           |

There were four discoveries and nine intercepted transport calls, including one balance read and three proposal POSTs. The fixture separately exercises a structured user decline **after** recording the ten messages; that is not a GPT action or part of the measured dialogue. Turn 5 did not ask for the remaining balance as 12B did. The scripted offline response of EUR 279 is a calculator control, not the live result. Turn 6 did not solve the combined balance request. Turn 7's suggestion and the repeated pending notices illustrate remaining presentation issues.

### Why this was retired

An offline eager-model control repeated the same greeting before and after warming. On the warm turn, the model could submit an unwanted initial proposal with private arguments. The simulated bank received a POST and a manual-only card was saved. No approval was sent, but **a session-wide offer is not evidence of the user's intent to share those arguments**. This was the initial-proposal counterpart of 12B's unwanted revision. Keep authorization for contact distinct from interpreting dialogue. `legacy-experiment` (`workspace.offer`, `workspace.revise`, `Preparation.kind === "legacy"`, and optional model-triggered outbound `prepare_terms`) has therefore been completely retired; local staging (`draft` / `draftRevision`) followed by explicit disclosure (`disclose`) is now the sole preparation path in Native. 12A strict review and the ordinary read-only path do not gain proposal authority. No change to Voice, HTTP, or default behavior.
