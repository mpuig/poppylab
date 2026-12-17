# Semantic independence: integration boundaries

The goal is to add services without teaching the conversation runtime their vocabulary. This is a staged migration. The deployed chat path, the local Native experiment and the presentation layer do not all use the same mechanisms yet.

## Local task navigation

A trusted local host can call `nativeChatTurn` for an existing conversation with a message, model settings and an optional language hint. With no target or Native flags, a single answer loop handles recall, calculation and eligible task navigation. The separate `nativeTaskNavigation: true` compatibility input restricts that loop to navigation with bounded excerpts only. Navigation is not a public HTTP input or a classifier run before every turn. It is mutually exclusive with reads, side lookups, proposals and review. An outstanding question, sign-in, removal, pending request, Company conversation or operation blocks navigation. Never retry a refused control as ordinary chat.

When eligible, the model receives `navigate_task` and opaque turn references. A pause targets the active task; a resume targets a specific suspended task. Neither repeats a request. The model can also ask for clarification or abstain. The frame excludes summaries, visible transcript, assistant turns and account-tainted excerpts. Even the bounded retained user excerpts can contain personal information: local here means **no Company contact**, not on-device inference. On the integrated path the model also sees the usual authorized dialogue and memory, which may identify a subject even when its option has no excerpt. The restriction to structural position for such options is an instruction, not an enforceable inference boundary.

The tool only stages a proposal. Completion checks the original lease, task snapshot, exact group, revision, state, freshness and account bindings. Multiple calls, stale references and failed model completion do not authorize a transition. A guarded save must succeed before reporting success. Only `taskReceipt.transition` on a successful Native reply reports a saved local pause or resume. Model prose, even an explicit claim of success, is not evidence. The runtime rejects mixed tool calls, not mixed natural-language intent: a mistaken model can still pause a topic when asked to pause and resend a payment. It cannot resend the payment, modify terms or grant access.

Ordinary chat resolves task controls once before inferring consent. A prior ended task does not suppress a valid response to the current Retry question. The ordinary path still uses `task-routing-context.ts` and legacy task reconstruction. Do not remove these by file or regex count. Replacement requires evidence for ordinary continuations, consent recovery, compatibility with existing sessions and ambiguous references. See [Native conversation](native-conversation.md) for the separate draft and side-lookup controls.

## Grounding Native numeric answers

On the internal, non-streaming Native workspace read and local answer paths, check the final answer **before** it becomes text, speech, transcript or model history. Selecting a service, discovering a tool, a previous assistant sentence and a summary are not observations. This does not enable Native on public chat.

A successful read may attach bounded numeric evidence to its own retained assistant turn. Only numbers also displayed to the user qualify. Reuse requires that exact turn in the current attempt's authorized history and the original account bindings. Compaction does not turn prose into fresh evidence. Revoking access, forgetting or changing an account must not leave a second cache of recoverable observations.

For a single integer observation, a numeric answer can select the value but cannot supply its own attribution or conclusion. The host distinguishes an earlier observation from a fresh result. If a model reports a different quantity, the host says it cannot verify it instead of silently performing another lookup. For supported arithmetic the host can show the exact expression and result, not infer a real-world constraint. For example, adding two observed quantities does not prove they fit into a vehicle.

For a flat measurement with one numeric field and one explicit `unit` or `currency`, the host renders the field, value, unit, service and operation together. Ambiguous matches fail closed. Selected-service arithmetic cannot borrow another service's remembered scalar or silently strip units. A single matching ISO date from a fresh read can be displayed with its field, but is not a retained numeric operand. Pending reviews use the exact revalidated card for status, never generated completion claims. A review calculation requires inspecting the terms and matching an explicit sum or difference in the current message; it cannot establish a new account balance.

This is a narrow defense, not general fact checking. It cannot validate a service's claims, infer conversions, recover attribution within arbitrary complex records or verify quantities spelled out in words and qualitative assertions. Conservative refusals can reject genuine quantities in ambiguous notation. Protocol-specific fields, authorization and capability discovery remain separate from the answer boundary.

## Current connections and authority

Ordinary local chat and Voice expose the same `list_connected_companies` projection of the active conversation: company name, origin and status. Catalog entries and old replies are not evidence of sign-in. The existing ordinary reader can identify a status-only turn before discovery. Ordinary Company tool setup now follows routing, local decisions and commands, including when there is just one Company. Explicit targets skip routing, not the reading. This avoids unused discovery but can increase latency for turns that need a Company. It does not guarantee correct classification. Native capability limits are unchanged.

A correction prefix alone cannot carry over a task ID or topic. Structured follow-on evidence can still establish continuity. Correction detection still protects login invalidation; other legacy routing heuristics remain.

The adapter budgets 16,000 UTF-8 bytes per returned tool value, including any agent-recorded operation notice. It replaces oversized JSON with a complete JSON omission notice. A separate preamble preserves pending or uncertain status only for results marked in process by the agent, never from Company JSON alone. The same marker drives the empty-answer fallback. Serialization loses the marker; a conversation wrapper explicitly forwards it on fresh results. The limit does not cover thrown exceptions, the entire provider request, token usage or local serialization cost. These checks cannot guarantee the wording of a live model's reply.

Voice marks generated Company messages `noDecisions: true`. The receiving agent must support that restriction; deploy the agent API before relying on a new Voice client. Ordinary text cannot settle an uncertain operation. Use the revision-bound settlement control after checking the outcome. A narrower grant invalidates affected history and continuations; when detected during a model step it cancels further work and suppresses stale replies and retries. Already delivered output cannot be retracted.

## Protocol events and compatibility

OpenAPI, FDX, ESPI and MCP producers can attach structured facts to plain trace lines. `protocol-event.ts` associates a fact with an array slot and its text, not an arbitrary string match. Use the trace forwarding helpers rather than copying raw arrays when facts must survive. Facts describe Inspector activity, not authorization, receipts or billing. Do not forward them to conversation metrics.

The public trace remains readable text. Consumers supporting the optional metadata validate alignment and fields. Historical lines and producers not migrated yet retain the legacy decoder. `/api/v1` JSON and SSE steps retain their existing contract. Missing metadata never proves non-dispatch. Company conversations, handoffs and some lifecycle notes still need structured producers.

## Capabilities, languages and review

- Connection notices use catalog declarations only, never additional requests or tool caches populated later. An advertisement is not a grant. Known demo vocabulary is isolated from generic capability discovery.
- Use a specialized presentation only for matching terms. Unknown shapes require the exact review card; a typed yes or no cannot decide them. Presentation adapters are not approval validators.
- Voice fetches the deployment's public offered catalog as bounded, untrusted tool data. Pages contain up to 20 entries. The initial conversation language is separate from interface preferences and is not sent to Jev as the detected turn language. The restricted spoken approval exception is unchanged.
- The canonical BCP 47 preference reaches streaming and spoken formatting separately from UI copy. It does not add new deterministic UI translations or authorize inference of ambiguous amounts. Tested presentation locales and supported product languages are different sets.

Run the [offline generalization benchmark](generalization.md) for scripted cross-sector regression checks. It does not establish live model accuracy or parity with the ordinary path. New Native navigation controls have separate tests in `packages/pap-agent/src/task-navigation.test.ts`.
