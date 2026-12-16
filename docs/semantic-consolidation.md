# Semantic independence: integration boundaries

The goal is to add services without teaching the conversation runtime their vocabulary. This is a staged migration. The deployed chat path, the local Native experiment and the presentation layer do not all use the same mechanisms yet.

## Local task navigation

A trusted local host may pass `nativeTaskNavigation: true` to the internal `nativeChatTurn` entry point for an existing conversation. Use an ordinary message and model settings only. This is not an HTTP input or a classifier run before every turn. It is mutually exclusive with reads, side lookups, proposals and review. An outstanding question, sign-in, removal, pending request, Company conversation or operation blocks navigation. Never retry a refused control as ordinary chat.

The existing model loop receives one local tool, `navigate_task`, and opaque turn references. A pause targets the active task; a resume targets a specific suspended task. Neither repeats a request. The model can also ask for clarification or abstain. The frame excludes summaries, visible transcript, assistant turns and account-tainted excerpts. Even the bounded retained user excerpts can contain personal information: local here means **no Company contact**, not on-device inference. A position-only option is not evidence of its subject.

The tool only stages a proposal. Completion checks the original lease, task snapshot, exact group, revision, state, freshness and account bindings. Multiple calls, stale references and failed model completion do not authorize a transition. A guarded save must succeed before reporting success. The navigation model cannot execute a Company operation, modify terms or grant access.

The ordinary path still uses `task-routing-context.ts` and legacy task reconstruction. Do not remove these by file or regex count. Replacement requires evidence for ordinary continuations, consent recovery, compatibility with existing sessions and ambiguous references. See [Native conversation](native-conversation.md) for the separate draft and side-lookup controls.

## Protocol events and compatibility

OpenAPI, FDX, ESPI and MCP producers can attach structured facts to plain trace lines. `protocol-event.ts` associates a fact with an array slot and its text, not an arbitrary string match. Use the trace forwarding helpers rather than copying raw arrays when facts must survive. Facts describe Inspector activity, not authorization, receipts or billing. Do not forward them to conversation metrics.

The public trace remains readable text. Consumers supporting the optional metadata validate alignment and fields. Historical lines and producers not migrated yet retain the legacy decoder. `/api/v1` JSON and SSE steps retain their existing contract. Missing metadata never proves non-dispatch. Company conversations, handoffs and some lifecycle notes still need structured producers.

## Capabilities, languages and review

- Prefer advertised labels and offered capabilities over inferring topics from English prose. An advertisement is not a grant. Known demo vocabulary is isolated from generic capability discovery.
- Use a specialized presentation only for matching terms. Unknown shapes receive neutral wording and a review of the supplied fields. Presentation adapters are not approval validators.
- Voice fetches the deployment's public offered catalog as bounded, untrusted tool data. The initial conversation language is separate from interface preferences. The restricted spoken approval exception is unchanged.
- BCP 47 hints and Intl formatting do not add new deterministic UI translations or authorize inference of ambiguous amounts. Tested presentation locales and supported product languages are different sets.

Run the [offline generalization benchmark](generalization.md) for scripted cross-sector regression checks. It does not establish live model accuracy or parity with the ordinary path. New Native navigation controls have separate tests in `packages/pap-agent/src/task-navigation.test.ts`.
