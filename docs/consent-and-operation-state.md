# B2.3–B2.4: consent and operation transitions

A grant gives a connection access. A continuation identifies a request that may use it. An approval authorizes a specific operation. A receipt establishes an outcome. No one of these proves the others.

This extends [question and task transitions](conversation-state.md). The tests below use synthetic accounts and intercepted transports. The callback and account handlers run against in-memory storage, not a deployed service. File names refer to `packages/pap-agent/src/` unless noted otherwise.

## B2.3 · Which request may follow a sign-in?

Consider two timelines. The user opens the sign-in tab to see orders at Market. While the tab is open, they ask to compare Birch and Cedar. The agent now needs them to choose a Company. The Market grant can complete without replacing that question. Alternatively the user asks about Market again. Even identical words can create a different wait. A sign-in started before the new wait cannot issue a continuation for it.

On the `8cd78999` baseline, `signInCallback()` could replace the Birch/Cedar question with a Market `resume` question. A separate reproduction started a real local authorization flow with a synthetic endpoint, then wrote a new wait under the conversation lease. The callback could offer that wait even if there had been no wait when authorization began. These are reproductions of an incorrect **offer**, not observations of a live read or a production incident.

### Grant and continuation advance separately

| Event                                                        | Connection                                                                                            | Conversation                                                                                                      |
| ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Start authorization                                          | Save browser-bound state, issuer, expiry, scopes and the current wait's `resumeId` or explicit `null` | No new permission or automatic answer                                                                             |
| Callback fails validation                                    | No new grant                                                                                          | No continuation from that callback                                                                                |
| Callback succeeds                                            | Refresh credentials, start a new Session, advance `consentVersion`, apply existing account isolation  | Evaluate the wait **after** account cleanup                                                                       |
| No wait at start or different wait now                       | Grant survives                                                                                        | Do not offer or consume the newer wait                                                                            |
| Bound wait but competing question, retained input or removal | Grant survives                                                                                        | Preserve the newer interaction, drop the competing focused wait; do not retire a suspended task's wait            |
| Same wait and free slot or matching sign-in/continuation     | Check available access, required scopes and participants                                              | Offer only a live focused request. Explicitly read-only work may carry `goOn.auto`; other work requires an answer |
| Answer arrives                                               | Access must still suffice                                                                             | Recheck the current question, wait, group and task under the lease. A stale button cannot consume a new question  |
| Sign-out, revocation or account replacement                  | Existing access and privacy rules apply                                                               | A former account's request cannot establish access for another account                                            |

`account-sign-in.ts` captures the wait at **OAuth start**, not at creation of an app's one-time browser link. This is server-side `Connection.auth` metadata, not another OAuth parameter, scope, token or channel field. Existing records with no `auth.resumeId` retain legacy matching because their start binding is unknown. They still get the competing-question check. Only new flows distinguish a missing wait at start (`null`) from an unbound legacy flow. Deploying older code would not enforce this new check.

`finishSignInWait()` in `chat-questions.ts` arbitrates the question slot. `askToResume()` checks eligibility. A current routed request has the task's participants in order, with the primary last. Previously `waitingGroup()` accepted a subset or a permutation on membership alone. The negative controls deliberately alter persisted records; they do not demonstrate a writer producing such a record.

A legacy topic can be wider than the actual request, even with a stored task revision. Requiring exact task membership everywhere broke the existing single-Company continuation test in `task-routing-context.test.ts`. A strict subset is now accepted only if the exact, unambiguous historical request independently identifies that ordered group. A permutation of the full group never qualifies. The legacy test in `consent-state.test.ts` checks this again after reload and withdraws the offer when the anchor becomes ambiguous. An unambiguous single-Company task still needs no history to infer its only participant.

`shownTranscript()` and `currentResume()` must agree after reload. The 30-minute limit runs from the wait, not the grant. `ConsentContinuation.claim()` in `packages/pap-channel/src/consent.ts` can claim an automatic offer once within its live conversation, but is not server authorization. Continuing a change may produce a proposal; it never approves it.

### Executable checks

- `consent-state.test.ts`: 2 positions of the sign-in Company × 2 request kinds × 5 grant conditions × 3 bindings × 5 question contexts = **300** cases. The oracle expects 8 automatic read offers, 4 manual offers and 288 without an offer. These are counts in a constructed matrix, not rates in normal use.
- Another 16 cases invalidate a previously eligible offer. They check the boundary at expiry, task and wait identity, grant loss, participant changes, cancellation and suspension. Rendering must leave the saved state unchanged.
- `sign-in-callback.test.ts`: the original wait, a replacement using the same text, no wait at start, and a competing question produced by a real chat turn. Existing tests cover account replacement, cancellation, a corrected multi-Company request, save failures and revocation. OAuth responses, model work and Company access are test doubles.

## B2.4 · What may the agent send after a lost response?

The local operation state, the account-wide restriction and the evidence explaining the outcome have different lifetimes. For example, a `succeeded` card may represent a Company confirmation **or** a local user report. `userSaid` distinguishes the two. Only the former is a receipt.

### Local event model

`operation-state.test.ts` defines allowed destinations independently of the guard in `operation-transitions.ts`. Seven source states × 13 event kinds, with `settled` split into `done` and `not_done`, give **98** combinations. The test checks 21 admitted transitions and that 77 rejections leave the record unchanged. A new event kind or source state requires an explicit fixture or table entry.

| Source            | Possible local destinations                                                          | Important distinction                                                                                                        |
| ----------------- | ------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| `proposed`        | `proposed`, `uncertain`, `succeeded`, `declined`, `refused`, `expired`, `superseded` | `send` alone updates the held record. The durable checkpoint is separately written as `uncertain` before transport.          |
| `uncertain`       | `uncertain`, `proposed`, `succeeded`, `refused`, `expired`, `superseded`             | Ordinary decline is forbidden. A matching Company response can require fresh human review; a user report can settle locally. |
| Other five states | No outgoing event on that card                                                       | A new revision, a late merge or replacement of a stored card is not a reducer event on the old card.                         |

A legal storage transition is not necessarily a legal user command. The account handler checks the exact revision, disclosure, account, instruction, deadline and current state. The [operation policy](operation-policy.md) describes restrictions that survive individual conversations.

### Durable decision model

The matrix in `account-operation-authority.test.ts` crosses two approvers, first send versus explicit Retry after a lost response, and ten simulated transport outcomes. It reads storage at the dispatch boundary, then checks the saved card, account authority, evidence, allowance and cross-conversation blocks. Retry must preserve the operation ID, revision, request, terms, approval and claim. Recovery must not submit a request.

| Transport outcome          | First response                                                                                        | Retry after loss                                                                 |
| -------------------------- | ----------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Confirmed result           | Succeeded; block new sends                                                                            | Same                                                                             |
| Loss, 408, 429 or 503      | Uncertain; retain claim                                                                               | Still uncertain                                                                  |
| Ordinary 409 refusal       | Terms still proposed; release the reservation                                                         | Does not disprove the original send; stay uncertain                              |
| Same terms requested again | Manual review                                                                                         | Manual review, not another Retry                                                 |
| Explicit approval decline  | Human approval refused; agent approval returns to human review                                        | Same, for the exact approval                                                     |
| New revision or ID         | New terms need review. A new ID supersedes the old card. Agent approval retains a manual restriction. | Keep the original uncertain. A different ID is linked, not offered for approval. |

Another **12** scenarios combine two approvers, a second loss or changed revision or ID, and two user reports. `done` blocks first sends; `not_done` closes the old revision and releases only the matching claim, preserving manual restrictions. Neither report creates a Company receipt. Repeated Retry, approval, decline and contradictory settlement attempts must leave the saved record unchanged.

These 40 + 12 scenarios start at `accountAction()` and intercept `sendApproval()`. The synthetic receipt stands for an already validated transport result, not a valid raw HTTP response. This model does not verify the wire parser, prove idempotency at a remote Company or exhaust all races. The separate [recovery](operation-recovery.md), lease, merge, transport and deadline tests remain necessary. No operation runtime rule was changed in B2.4.

## Reproduce offline

```sh
cd packages/pap-agent
OPENAI_API_KEY='' TYPESAFE_API_KEY='' node_modules/.bin/vitest run --maxWorkers=2 \
  src/consent-state.test.ts src/sign-in-callback.test.ts src/resume-question.test.ts \
  src/task-memory.test.ts src/task-routing-context.test.ts \
  src/operation-state.test.ts src/account-operation-authority.test.ts \
  src/operation-recovery.test.ts src/run-operation-merge.test.ts src/approval-deadline.test.ts
```
