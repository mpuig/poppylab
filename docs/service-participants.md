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

Next gate: two independent principals, identical text in two tasks, delivery while offline, revocation mid-read, simultaneous answers, expired questions, ambiguous acknowledgements and service restart using a real host contract in an isolated environment. Only then consider a public channel export or a protocol extension.
