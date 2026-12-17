# Services and personal agents as participants

Poppy can serve two different roles. When Iris reads an account, Poppy is the user's Personal Agent. When a background task asks its owner a question, Poppy can be the user's inbox and reply channel without making Iris the owner or the decision maker. A user need not keep the sending service open, and receipt must not require an inference call.

PAP 1.0 §2 defines Company by its protocol role, not by corporate status. A personal service may implement that role. Keep Company in existing wire types, discovery, scope validation and compatibility code. Use **service**, **sender**, **recipient** and **task** when discussing application behavior. Two agents serving the same person are not the same principal. Do not share a pairwise subject, credentials, grants, memory or standing instructions merely because their names or owners match.

## Distinguish three interactions

| Interaction                                | Initiator               | Permitted consequence                                                                 |
| ------------------------------------------ | ----------------------- | ------------------------------------------------------------------------------------- |
| User asks Iris to read something           | User                    | Selected service, live grant, scoped tool; no implicit change                         |
| A connected service has a pending question | Authorized service task | Deliver a private item to the intended recipient, not an instruction to a model       |
| User chooses a reply                       | Authenticated recipient | Send that response to that question only. Acceptance is not proof of downstream work. |

For example, an always-on task can ask “Where should I put the checklist?” while the user is away. The inbox shows the verified sender, task, question and two options. Changing the active chat must not retarget the answer. A notification can say “You have a question” without showing private content. A model must not convert “My notes” into a grant to browse notes. Any subsequent change needs the authority required at the service. Treat a reply as disclosure and a potentially consequential action in its own right.

## Existing transport versus new delivery

PAP §8 provides messages and event reads for an existing conversation. Use that path when a task already has an authorized conversation and the protocol supports its messages. A service-wide inbox of tasks started elsewhere is different. The pilot does not define an unsolicited push endpoint, grant permission to start a conversation for a user, or claim interoperable delivery across unrelated sessions. Prefer an authenticated pull of pending items first; any future push is a wake-up hint, never authenticated content or consent. Do not have a timer start a personal turn just because project work exists.

## Offline Loop-shaped pilot

`packages/pap-channel/src/private-question.ts` is internal and unexported. The companion tests use a synthetic projection of Loop's `QuestionViewItem` (`src/contracts/question-view.ts`) and the lifetime of `ChannelSession.session`. It is independent of Voice, the current chat, company selection and the model loop. There is no dependency on a sibling checkout.

- A trusted host supplies a port bound to a service, project and recipient. `current()` must reflect live authorization and session generation. A private shape alone proves no audience ownership.
- Accept only pending non-confirmation questions with bounded, distinct choices. No room questions, free text, callbacks from content, approvals or ambient access. Display strings as untrusted text. Never put the inbox into model context automatically.
- Display a detached snapshot. On an explicit choice, consume the local handle before awaiting anything, read again, compare the complete projected card and check the live binding. A changed question, reordered option or revoked session stops the reply.
- The host must atomically check current principal, membership, private audience, task, exact pending question and choice at dispatch. A second read is not CAS. Duplicate delivery across tabs or a restart must be resolved at the host. A lost acknowledgement is unknown; never blindly resend.

Loop's `ProjectQuestionsPort` in `src/contracts/runtime.ts` lists and answers questions, but its answer signature alone supplies no expected revision. The project route in `src/http/project-ops-routes.ts` authorizes the actor; that alone is not evidence of private audience enforcement at every backend. Before live wiring, verify immutable IDs or add an expected-version condition, enforce owner-only access on list and answer, and prove single consumption and readback after restart. Never populate `answeredBy` from model output. Limit the integration to question delivery; do not give the channel general project or agent tools.

## Consolidation boundaries

`captureNative()` snapshots local inputs and consumes one-use tickets before body parsing. Under lease it produces a frozen local, read, review, prepare or revise plan, or refuses. These are authority ceilings, not natural-language labels. Revalidate selection, terms and grants at use. The optional preparation experiment still permits unwanted disclosure if offered for an entire session; do not use it for inbound questions. A pending inbox item grants **none** of these capabilities. A generic “yes” in chat or speech must not consume an item.

## Multiple service bindings

`PrivateInbox` pulls from up to eight trusted service/workspace bindings for one account generation. Each returns up to twenty question ports. These are pilot limits, not PAP limits. Bindings are supplied by the host, never taken from an item. Identical IDs across bindings are valid; duplicates in a single projected batch make it unavailable. An empty successful batch is distinct from a failed, oversized or timed-out batch. The ten-second discovery deadline does not expire successful cards. A newer pull retires the old cards for selection, including preflight work. It does not invalidate the acknowledgement or readback of a dispatched answer. Keep that handle while reconciliation is pending. That handle is in-memory only. The optional versioned service adapter below uses a separate host journal to recover across client reconstruction. Session loss or revocation still prevents readback. Preflight, submission and readback each have an independent ten-second wait bound. A failed preflight can return `unavailable` without sending; after dispatch a timeout means `unknown`, never permission to resend. Options colliding after whitespace normalization or canonical Unicode composition are rejected; accepted replies preserve the original option string.

The Loop probe discovers items from the authorized personal projection, without giving the channel a known ID or a task handle. The host retains the task identity from discovery and rechecks it on every read and inside the answer transaction. Two-service isolation is tested with synthetic ports, not two live hosts. This is an internal pull abstraction, not a wire protocol, a polling scheduler or a public export.

## Durable compatibility probe

`packages/pap-channel/scripts/loop-inbox.mjs` is an optional integration probe, not part of the installed client. It runs against the **source and installed dependencies of a trusted local Loop checkout**. From the Poppy root with Loop alongside it (tested with Node 22.19 and Loop `9b324d2`):

```sh
probe="$PWD/packages/pap-channel/scripts/loop-inbox.mjs"
(cd ../loop-next && OPENAI_API_KEY='' TYPESAFE_API_KEY='' node --experimental-import-meta-resolve --import tsx "$probe")
```

The probe uses Loop's `createAskUserExtension`, `projectQuestionView` and `answerPendingQuestion`, a real Pi Durable harness and a fresh temporary SQLite database. The provider is scripted. User identities, project grants and the conversation binding are synthetic. No external HTTP service or existing project is opened. The test closes and reopens the harness while the task sleeps, then again after the reply. It verifies both the exact signal seen by the resumed task and the saved answer. Reacquiring the original submission uses the original request ID, not a new prompt.

The delivery context must be **audience-bound personal**. A project inbox projection can omit `sharedSessionId` for project-wide items too. Absence of a room ID is not proof of a personal audience. The probe supplies a transaction guard around Loop's answer operation: it checks the authorized projection and original task binding inside the same commit that stages the signal. This guard is laboratory code, not a property claimed for the public HTTP route.

Three offline runs each produced one accepted answer and one stale answer from two clients held at a barrier after their final reads. A second project member saw no item. Changes to the text, task or audience during the final gap blocked delivery. Revocation during submission produced `unknown` at the channel because it lost the binding, while an independent host check found the task still asleep. The channel must never regain access merely to resolve ambiguity.

Append `--lose-ack` to the Node command to drop the acknowledgement **after** Loop commits the reply. The client returns `unknown`; `readback()` can then report `matching`, `different` or `unresolved` from the same authorized question. This is evidence about the saved answer, not who won a race. It never submits another choice. A failed preflight read sends nothing and invalidates the local card. A pending or missing item, changed identity, inaccessible audience or lost binding cannot resolve a previous submission. The alternate run verified one committed reply, one matching readback, one resumed task and no pending question after reopening SQLite.

## PCC-7B: versioned service adapters

[serviceInbox](../packages/pap-channel/src/service-inbox.ts) adapts an authenticated host capability to `PrivateInbox`. The host, not the remote item or the model, provides the binding and stable account incarnation. A new grant must not reuse a revoked incarnation. Listing takes at most eight pages and twenty distinct references per binding; duplicate IDs, repeated cursors, snapshot changes and overflow fail the batch. These are object limits, not HTTP byte limits. A host must bound raw transport before parsing. The channel accepts only private clarifications, checks the projected card and maps the selected label back to the original opaque option ID. It cannot prove the host's claim of private audience.

Before calling the host, the client reserves the exact binding, generation, item and revision with a random attempt ID and the selected option ID. It stores no text, account token or tool arguments. A definitive accepted or stale result clears only the exact local record. An ambiguous outcome keeps it and suppresses another selection of that revision on refresh. `recover()` reads by ID and revision independently of the pending list; matching or different evidence clears the record, never wakes the task. Unresolved evidence stays blocked, including a crash before dispatch. A batch losing its session before publication keeps its records. There is no time-based release or automatic resend. An in-memory card readback alone does not acknowledge the journal.

The [SQLite probe adapter](../packages/pap-channel/scripts/reply-journal.mjs) uses opaque keyed indexes and authenticated encryption bound to the row. It caps each binding and generation at twenty attempts. The probe reopens a file using the same random in-process key; it does not implement production key management, durable user-facing receipt delivery or unattended recovery after process death. Temporary storage is deleted at exit. Define retention, explicit resolution of permanently unavailable evidence, key rotation and revocation behavior before real data.

| Offline check                                          | Synthetic notes service                                           | Loop task with fixture adapter                                |
| ------------------------------------------------------ | ----------------------------------------------------------------- | ------------------------------------------------------------- |
| Same `serviceInbox` and `PrivateInbox` path            | Yes                                                               | Yes                                                           |
| Wrong recipient, revocation, expiry, change and revert | Rejected                                                          | Rejected                                                      |
| Concurrent choices                                     | One simulated signal                                              | One durable commit and one observed task continuation         |
| Lost acknowledgement                                   | Reconstructed client, matching, different and unresolved evidence | Reopened SQLite service and client journal, matching evidence |
| Multiple identical items, paging and snapshot drift    | Covered                                                           | One task and one page only                                    |
| Replay of same attempt with changed payload            | Rejected in synthetic service                                     | Not independently demonstrated via public API                 |

The Loop probe adds revision, task binding, expiry and receipt metadata to a fixture document. Each controlled change-and-revert mutation increments the revision in the same transaction as the task edit. This would not catch an uncontrolled writer that bypassed the adapter. Both clients use independent journals. Neither probe proves end-to-end authentication, production host-issued tickets, network failure semantics, push delivery or multi-process contention. Keep the API internal; see the [protocol decision](pap-inbox-analysis.md).
