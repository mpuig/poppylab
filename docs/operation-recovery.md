# Operational recovery

A missing response is not evidence of failure. Check the original conversation and the Company's records before deciding what to do. Never send a new approval to test whether a previous one worked.

## Inspect one bucket

The [server library](../packages/pap-agent/src/operation-recovery.ts) requires an already-authorized backend, the actual storage bucket and a canonical Company origin. Use the same sealing adapter as the agent. Do not open a second writer on a running Node vault. These functions are not HTTP routes, model tools or support impersonation grants.

```ts
import {
  inspectOperationRecovery,
  recoverOperationReservations,
} from "@poppy-lab/pap-agent/operation-recovery";

const report = await inspectOperationRecovery(backend, visitor, origin);
// Optional maintenance, never needed to retry or settle an existing approval.
if (report.counts.reclaimable > 0 || report.counts.repairable > 0) {
  const result = await recoverOperationReservations(backend, visitor, origin);
  // Inspect again after a conflict or an ambiguous acknowledgement.
}
```

The report contains only counts and status, not action keys, claim digests, account IDs, text, receipts or credentials. It covers all accounts in that bucket at the specified origin. Reads of the authority row and runs are not a transaction. `unavailable` includes missing and unreadable rows. Sealed storage may omit unreadable runs. An empty count never proves nothing happened.

| Observation                | Next step                                                                                                                                                                                                                                                           |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `preparing`                | Leave the active reservation alone.                                                                                                                                                                                                                                 |
| `reclaimable`              | The lease ended while the reservation still had its pre-checkpoint marker. A fresh reservation can reclaim it automatically. Explicit maintenance uses the same rule.                                                                                               |
| `pending`                  | Treat as possibly sent. `unmatched` is the subset without a visible matching claim, not permission to remove it.                                                                                                                                                    |
| `manual`, `done`, `legacy` | Keep the fence. Manual-only still requires a human. `done` blocks first sends and does not distinguish a user report from a Company receipt. Legacy or malformed evidence cannot establish ownership.                                                               |
| `full`, `saturated`        | At 512 entries, reclaim only eligible preparations. Restoring a manual fence does not free a slot. If still full, stop untracked first sends. A legacy saturation sentinel has no recoverable inventory. Never truncate the row or rotate buckets to get around it. |

`evidence` counts stored records, not distinct payments. `retryEvidence` means the original request and approval survive with a compatible account, not that a Retry is safe or authorized. Re-read the exact revision, check current consent and follow [channel recovery](channel-sdk.md). A known success whose save failed must not be retried. `settlementOnly` needs explicit user verification; `readOnly` includes displaced, former, transferring and inactive evidence. `confirmed` excludes the separate `reportedDone` and `reportedNotDone` counts. A report is not a Company receipt.

## Why a stale writer cannot send

A supporting backend reserves a fresh random claim with `prepareUntil` set to the run lease deadline. The [checkpoint](../packages/pap-agent/src/runs.ts) compares the run and authority versions, plus the instruction version and deadline for automatic approvals. In **one commit** it stores the uncertain approval and removes `prepareUntil` from that claim. Both manual and automatic first sends require this commit. The checkpoint permits transport but does not prove it took place.

Recovery compares the exact authority version. If it wins, an older writer cannot checkpoint; if the checkpoint wins, recovery cannot erase it. Only an expired marker in the recognized format is eligible. Age, a missing run, an expired Company replay window or an absent receipt cannot release an unmarked claim. A manual restriction survives reclamation. The empty row remains versioned. Quota reservations are separate and age out on their normal hourly schedule.

On supporting stores the final unmerged save also resolves the matching claim and any linked replacements atomically. Older writers could save an explicit settlement but fail to update authority. `repairable` counts surviving candidates for that specific mismatch. When no preparations are reclaimable, maintenance can apply one such settlement per call. It requires a live, non-transferring run with no active lease (a valid expired lease is eligible), the exact account, action, approval evidence and claim, and a comparison of both versions before expiry. A user report is not a Company receipt. Inspect again after each change; counters alone never permit recovery.

If a replacement cannot fit, `saturated` with `overflow: "automatic"` blocks automatic first sends across this bucket and origin. `overflow: "all"` blocks every first send when an uncertain link cannot be represented safely. Neither marker consumes an action slot or disappears when slots become free. Do not remove it to restore service.

`retryInterlocks` counts pending Retry markers, `quarantined` counts persisted account restrictions for missing historical evidence, and `transferredOut` counts account fences at the source of a handoff. These markers do not consume action slots. A live legacy uncertainty can also block a first send during the run scan before a quarantine marker exists. Do not infer clearance from a zero count or a `tracked` row. Maintenance does not expire these markers.

Explicit maintenance returns `recovered` with the number of preparations changed or settlements reconciled, `unchanged`, `conflict`, `unavailable` or `unsupported`. Storage errors propagate: read again before taking further action. It never calls a Company, edits a conversation, returns allowance, or synthesizes a settlement. See the [storage contract](portable-runtime.md) before adding an adapter.

## Upgrading an existing store

A transfer fences the source account before planning publication. A recognized preparation for a matching action still present after the fence cannot win its checkpoint. The destination keeps any manual restriction without importing that unsent reservation. An ordinary claim has no such proof. A busy matching automatic approval or Retry can defer publication; repeat the transfer after the owner finishes, not the approval.

Automatic first sends record a source-only `!flight:` marker with an account digest and attempt nonce. A lease expiry, retirement or new lease cannot establish that the provider has finished naming replacements. A surviving marker or an unresolved matching agent checkpoint can therefore force manual review across the destination account, even for unrelated actions. The planner does not automatically relax this quarantine when a late response arrives. An interrupted transfer can require operator investigation. These markers are not Retry counters.

A merged settlement requires the exact prior owner, revision, approval reference and winning card under the settling lease. A compatibility store without paired writes reconciles that owner after the run save, without refunding quota. A crash between writes remains possible. Prefer paired storage; never treat compatibility mode as atomic.

Upgrade every writer together. Before enabling approvals, inspect affected buckets with the same storage adapter and keys. Preserve a restorable snapshot under the existing access and retention policy. Do not roll back to a writer that ignores handoff, flight or Retry markers.

Earlier writers could record an uncertain approval without retaining the identity of its replacement. An unresolved older claim without the replacement-aware `authorityV2` marker blocks new sends for that verified account, including different IDs. Resolve it in the original conversation where possible. Retiring or transferring an unresolved legacy record conservatively quarantines the account. The sweep and Node snapshot path preserve surviving terminal and human-only restrictions before deleting old history. This is lazy migration, not a production backfill job.

No amount, text, adjacent card or age establishes a missing link. If a restriction or interlock cannot be reconciled from surviving evidence, keep it blocked and investigate with the Company. A new rule or recovered capacity is not a reset. Records already deleted before the upgrade cannot be reconstructed.
