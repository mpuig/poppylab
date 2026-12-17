# Operation policy: decisions, disclosure and reconciliation

When a response arrives late, ask three questions separately: what evidence must survive, who may see it, and what can still be sent? The [runtime policy](../packages/pap-agent/src/operation-policy.ts) answers them independently. A channel cannot infer permission from a card's presence.

The [executable transition tables](consent-and-operation-state.md) distinguish local state changes from commands that can cross the transport boundary.

## Decision guide

| Record                           | Client behavior                                                                                                                                 |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Live `proposed` terms            | Show the exact revision. Send the Company origin, operation ID and revision for a decision. A replacement revision needs a fresh decision.      |
| Active `uncertain` approval      | Do not approve again. Retry only the existing approval when eligible, or record the user's verified outcome with `settle`. Settlement is local. |
| Former or `informational` record | Show status only. Do not offer retry, settlement or a receipt. Reconnecting the origin does not restore authority.                              |
| Ended conversation               | Show read-only history. No action, even if a previous snapshot contained a live proposal.                                                       |

A normal removal stops with `409 approval_unsettled` if the connection already has an uncertain approval. A race is different. A writer can lose its lease, another request can remove the Company, and only then can the first writer report the uncertainty. The [merge](../packages/pap-agent/src/run-operation-merge.ts) keeps evidence under the former connection. It does not reconnect the Company.

A `tapOnly` card cannot be approved via chat, including a client-constructed `answer.approve` object. Chat re-presents the review instead. An explicit structured decline of the exact revision remains local and sends no approval. The separate account or API decision still requires the exact Company, operation ID and revision. A request to that endpoint is not cryptographic proof of a physical tap.

The v1 proposal view carries `tapOnly: true` from the stored operation, not from Company terms. Voice checks it before the Juniper demo exception and invalidates a pending utterance if the restriction changes during verification. A manual card remains usable. This is a restriction observed by updated clients; older clients and an already submitted decision cannot be retroactively constrained by a new snapshot.

## What a standing instruction covers

A spending limit is a ceiling, not permission for an arbitrary effect. Both the page and the server check the same unformatted terms. Only recognized one-off exchanges with a matching amount field can qualify. Currency, fees, balance movements, summary conflicts, account identity, revision and hourly allowances still apply. Recurring changes, unknown fields and amounts without an identified effect require personal review. This includes older proposals containing only a total and currency. They remain reviewable; they do not acquire authority from a catalog entry or a card layout.

The legacy term recognizers describe supported shapes, not a universal account of what a Company does. A new renderer cannot by itself enable typed or automatic decisions. An unknown operation can still be reviewed against its exact terms. These checks do not attest remote execution, change Voice eligibility or reinterpret a retry as a fresh approval.

## Before sending an approval

The [account authority index](../packages/pap-agent/src/account-operation-authority.ts) uses a row per visitor and Company origin. Keys hash the verified Company account and operation ID. It reserves an attempt by compare-and-swap before checkpointing. A pending attempt blocks all new approvals, including manual approvals in another conversation. A fresh revision or the end of the Company's replay window does not lift this fence. Resolve uncertainty in the original conversation. Confirmed performance and a verified `done` stop new sends; verified nonperformance releases the matching claim only after a durable save. A Company refusal of either a human or agent approval or a superseded agent approval requires a human decision on subsequent terms. A late proposal cannot displace confirmed performance in a run. The index does not copy terms, credentials or receipt text between conversations. It does not replace the original approval needed for Retry.

A different, valid operation ID returned in response to Retry is linked to the original claim for that account. Neither manual nor automatic approval of the replacement can proceed while the original is uncertain. Performance closes both IDs. A durable `not_done` releases only the matching owner and retains any human-only requirement, including one established when the Company superseded an automatic approval. This relationship comes from the Company response, never from comparing amounts or wording.

A Retry with a verified account installs a temporary account-wide interlock at the checkpoint. Other first sends for that account must wait: the response may name a replacement whose identity is not known yet. On a supporting backend the interlock and the Retry checkpoint commit together. A negative CAS prevents transport. A response naming a replacement narrows the interlock to the linked IDs in one authority write. If that write cannot be confirmed, a 503 alone would not protect a second client, so the interlock remains. A different Retry cannot silently clear an earlier missing link.

A Company receipt that wins a late merge can also close the linked IDs captured at the Retry checkpoint, even after a concurrent local `not_done` report released them. A newer owner is never released to do this. If an unrelated merge preserves the exact refusal, the runtime can close the matching claim to human-only review. A merge does not refund allowance.

The index can hold 512 actions per row and one exclusive claim per action. At capacity it refuses first sends for untracked actions rather than forget evidence. Legacy rows with unidentifiable pending owners remain conservatively blocked. [Operational recovery](operation-recovery.md) can reclaim expired preparations only when the store atomically removes the preparation marker with the checkpoint. A crash after that write can still leave a conservative block. A rule replacement is not a reset. Older records can supply only surviving evidence; all writers need to implement these checks. Each reported balance movement must match the amount counted against the hourly limit and currencies must agree, including nested fields. Two balance changes must be opposite legs of one transfer. Compound movements and repeated debits or credits require manual review.

The runtime [checkpoints](../packages/pap-agent/src/approval-checkpoint.ts) the exact request and approval reference as `uncertain` under the conversation's write lease before contacting the Company. If the checkpoint cannot be verified, the runtime does not dispatch.

For a first automatic approval, the checkpoint is the authorization point. Its atomic write checks both the standing instruction and the operation authority row against the versions the runtime evaluated in the same storage bucket. Removing an instruction leaves a versioned tombstone. Replacing it, even with identical terms, invalidates an in-flight decision that has not checkpointed. A later withdrawal does not revoke an approval already checkpointed.

The client checks the first-send deadline immediately before each outbound approval request, including a DPoP nonce replay, after asynchronous preparation. This bounds dispatch, not arrival at the Company. An explicit retry uses the original evidence even after expiry, without borrowing authority from a new instruction or reserving the same allowance twice.

For HTTP approvals the Lab requires a 200 response with a nonblank `summary` and the **performed** `operation_id`, `revision`, `approver` and `reference`. The Company snapshots terms and the result, and replays the identity that actually performed the action. The agent cannot credit a different approval for that result. Older or third-party responses without sufficient evidence remain uncertain. Upgrade Company producers before the agent. A `403 approval_declined` must match both operation ID and revision. [Conversation approvals](conversations.md) use correlated terminal evidence instead. Closing a thread can refuse a first submission but cannot disprove earlier execution on Retry.

A crash between the checkpoint and dispatch can therefore leave an `uncertain` record even if nothing left the agent. A failed final save can leave the same record after the Company performed the change. Neither case permits a new approval or an ordinary decline. A standing instruction's hourly reservation stays counted while its checkpoint may still be retryable. A refusal can return that place after a confirmed save replaces the checkpoint; ambiguous writes can conservatively keep the place until it ages out.

## What clients receive

`dispatchState: "not_dispatched"` on a save failure means **this request** stopped before approval transport. It says nothing about prior attempts or whether storage committed a checkpoint. Only a fresh read of the exact `proposed` revision can restore manual control. An error's optional `operationState` describes what the handler observed. It is not a receipt or proof that the result was saved. Read the conversation again before offering recovery, honor `Retry-After`, and never repeat a write just because its response was lost.

`Proposal.changedAt?: number` is the server's stored operation change time in
Unix milliseconds. It appears in a conversation snapshot and in proposal event
payloads when the operation has a stored `changed` value. The field is absent
for older records without that value. It is not evidence of execution or the
time the client first saw the operation. Use it to order receipts when present;
keep a separate local recording time if needed.

`Proposal.informational?: true` is not a decision target or receipt input. In
snapshots and events it identifies evidence from a removed connection: an
approval might have been performed, but the user must check with the company.
Even if that origin is later connected again, the server will not approve,
decline, retry, or settle the former operation ID on the new connection. An
unrelated operation (including the same ID at a different company) is not
blocked. A successful decision may also return a metadata-only informational
acknowledgment if the card can no longer be disclosed or retained. It is not
an additional snapshot proposal.

## Account changes and retention

Claiming browser conversations transfers restrictions before publishing the destination. The source no longer accepts new approvals or Retries for the transferred Company account. A busy conversation left behind may need a subsequent move into the **same** destination. See [the storage contract](portable-runtime.md) and [upgrade guidance](operation-recovery.md#upgrading-an-existing-store).

After an account or consent change, the server can still reconcile a late
result without exposing the old account's card or supplying receipt data. An
uncertain active operation can remain visible without its terms or result and
can still be settled locally. A retry requires the stored request and approval,
a valid sign-in with change permission, and no switch to a different account.
If an uncertain request also depends on another account and its context has
been lost, a matching destination sign-in cannot authorize retransmission.
The user can still settle the outcome locally after checking with the Company.
Former records do not keep the request, terms, credentials, or result; the
internal approval ledger reference is not returned to clients. Every new
connection has its own incarnation, even if the name note for an earlier
connection to that origin has already been pruned. Existing connections on
legacy records keep their original identity until they are removed.

The former list prunes the oldest name-only notes until at most eight records
remain or all remaining records hold uncertain approvals. Those approvals can
arrive after their name note is pruned, so the ordinary note limit never
expels their minimal evidence. The hard stored-run byte limit still applies;
a lost-lease merge tries keeping only uncertain changes if the full merge
does not fit.

Normal recording and lost-lease merges use the same eviction order and remove
metadata belonging to evicted records. `MAX_OPERATIONS` is the ordinary
per-connection limit of 20. Concurrent requests can each observe room and produce
more uncertain approvals than fit under that limit. In that exceptional case
only uncertain approvals may exceed it, new offers have no space until an
outcome makes room, and settlement normalizes the store again. Existing global
storage, company, and archive limits still apply. A late release cannot reopen
or write to an archived or deleted conversation.

An explicit decline or a user settlement of `not_done` closes that exact
revision. The [revision ledger](../packages/pap-agent/src/operation-evidence.ts) also binds an operation ID and revision to a fingerprint of canonical terms and expiry. A different summary or object key order is harmless. Substitution or card eviction cannot erase that binding or restore automatic approval after the Company declined or superseded it. The two indexes hold up to 512 entries each, without retaining the original request or refusal text. Conflicting histories block the affected revision. Overflow blocks new proposals, not reconciliation. Older records can only be indexed from surviving evidence.

A connection remembers up to 256 digests of closed operation ID
and revision pairs, even if the card is replaced or evicted. A different
revision can still be offered. At capacity the connection stops accepting
proposals rather than forgetting a closure; reads and reconciliation still
work. The limit is separate from completed-operation replay protection.

If two approval sends contend for the same operation slot after a lost lease,
the server retains distinct unresolved references without turning the displaced
send into an actionable card. A newer successful revision stays authoritative.
Displaced evidence is internal and carries no terms, request or account data;
it is subject to the same stored-run byte limit.

See [storage limits and conflicts](portable-runtime.md#conversation-storage-and-conflicts) for the byte budget and [ordered proposals](channel-sdk.md#proposals-and-ordered-sse-voice) for client-side reconciliation.
