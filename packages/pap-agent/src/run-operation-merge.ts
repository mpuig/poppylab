import { isDeepStrictEqual } from "node:util";
import { companyName, connectionAt, noteFormer, originOf } from "./connections";
import {
  accountWordsWithheld,
  operationAccounts,
  mergeRetiredActions,
  normalizeOperations,
  retiredAction,
  storedOperation,
} from "./operation-store";
import { mergeOperationEvidence } from "./operation-evidence";
import { bytesOf, RUN_LIMITS } from "./run-size";
import {
  approvalReference,
  closesRevision,
  displacedApproval,
  formerEvidence,
  loseOperationContext,
  needsReconciliation,
  sameApprovalAttempt,
  sameOperationConsent,
} from "./operation-policy";
import type { DisplacedApproval, Operation, Run } from "./run-types";

type OperationMergePolicy = "all" | "uncertain-only";
type OperationMerge =
  { kind: "ready" | "unchanged"; run: Run } | { kind: "too_large" };

/** Merge only changes since the incoming request acquired its lock. */
export function planOperationMerge(
  target: Run,
  incoming: Run,
  baseline: Run,
): OperationMerge {
  // Even when ordinary proposals don't fit, preserve unknown approvals (§7).
  for (const policy of ["all", "uncertain-only"] as const) {
    const run = structuredClone(target);
    mergeOperations(run, incoming, baseline, policy);
    for (const connection of run.connections) normalizeOperations(connection);
    run.calls = Math.max(run.calls, incoming.calls);
    if (bytesOf(run) <= RUN_LIMITS.bytes)
      return isDeepStrictEqual(run, target)
        ? { kind: "unchanged", run: target }
        : { kind: "ready", run };
  }
  return { kind: "too_large" };
}

function mergeOperations(
  latest: Run,
  incoming: Run,
  baseline: Run,
  policy: OperationMergePolicy,
) {
  for (const evidence of incoming.displacedApprovals ?? [])
    if (!baseline.displacedApprovals?.some((op) => sameEvidence(op, evidence)))
      keepEvidence(latest, evidence);

  // A removal can win before or after the stale approval is merged into
  // the still-locked run. Both orders leave the same minimal evidence.
  for (const mine of incoming.connections) {
    const origin = originOf(mine);
    const active = connectionAt(latest, origin);
    if (active && active.incarnation === mine.incarnation) continue;
    const base = connectionAt(baseline, origin);
    if (!base || base.incarnation !== mine.incarnation) continue;
    const left = latest.former?.find((company) => originOf(company) === origin);
    const unknown = Object.entries(mine.operations ?? {}).flatMap(
      ([id, op]) => {
        if (
          !needsReconciliation(op) ||
          isDeepStrictEqual(op, storedOperation(base, id))
        )
          return [];
        const previous = left && storedOperation(left, id);
        if (!previous) return [[id, formerEvidence(op)] as const];
        if (!sameApprovalAttempt(op, previous))
          keepEvidence(latest, displacedApproval(origin, op));
        return [];
      },
    );
    if (unknown.length)
      noteFormer(latest, {
        url: left?.url ?? mine.url,
        name: left?.name ?? companyName(mine),
        operations: Object.fromEntries(unknown),
      });
  }
  for (const theirs of latest.connections) {
    const origin = originOf(theirs);
    const mine = connectionAt(incoming, origin);
    if (!mine || mine.incarnation !== theirs.incarnation) continue;
    const base = connectionAt(baseline, origin);
    mergeOperationEvidence(theirs, mine);
    const retired = mine.retiredActions?.filter(
      (id) => !base?.retiredActions?.includes(id),
    );
    if (retired?.length)
      mergeRetiredActions(theirs, { retiredActions: retired });
    for (const [id, op] of Object.entries(theirs.operations ?? {})) {
      if (op.state !== "proposed" || !retiredAction(theirs, id)) continue;
      delete theirs.operations![id];
    }
    for (const [id, op] of Object.entries(mine.operations ?? {})) {
      if (policy === "uncertain-only" && op.state !== "uncertain") continue;
      const listed = operationAccounts(mine, id);
      if (
        isDeepStrictEqual(op, base && storedOperation(base, id)) &&
        isDeepStrictEqual(listed, operationAccounts(base ?? {}, id))
      )
        continue;
      const other = storedOperation(theirs, id);
      const consentChanged = !sameOperationConsent(mine, theirs);
      const foreignConsentChanged = listed.some((account) => {
        if (account === origin) return false;
        const earlier = connectionAt(incoming, account);
        const current = connectionAt(latest, account);
        return (
          !earlier?.accountToken ||
          !earlier.companyAccount ||
          !sameOperationConsent(earlier, current)
        );
      });
      // An ordinary proposal has not sent approval and must not cross an
      // account reset, even if the resetting copy never saw its ID to retire it.
      if (
        (progress(op) === 0 && (consentChanged || foreignConsentChanged)) ||
        (op.state === "proposed" && retiredAction(theirs, id))
      )
        continue;
      const contextChanged = consentChanged || foreignConsentChanged;
      if (progress(op) >= 2) discardEvidence(latest, origin, op);
      // A late old-account outcome cannot displace today's record. An
      // uncertain send still blocks a repeat under the same local consent.
      const reference = approvalReference(op);
      const reconcilesOther =
        progress(op) >= 2 &&
        needsReconciliation(other) &&
        op.revision === other.revision &&
        !!reference &&
        reference === approvalReference(other);
      const unchangedOffer =
        other?.state === "proposed" &&
        base &&
        isDeepStrictEqual(other, storedOperation(base, id));
      const take =
        !other ||
        ((!contextChanged ||
          reconcilesOther ||
          unchangedOffer ||
          (!consentChanged &&
            needsReconciliation(op) &&
            other.state === "proposed")) &&
          keepsMine(op, other));
      const winner = take ? op : other;
      const displaced = take ? other : op;
      if (
        needsReconciliation(displaced) &&
        (contextChanged || !sameApprovalAttempt(displaced, winner))
      )
        keepEvidence(latest, displacedApproval(origin, displaced));
      const linked =
        !!other && !contextChanged && sameApprovalAttempt(op, other);
      // Preserve reconciliation, not permission to disclose old account words.
      const withheld =
        accountWordsWithheld(winner) ||
        (linked && (accountWordsWithheld(op) || accountWordsWithheld(other))) ||
        (take && contextChanged);
      const result = withheld
        ? { ...winner, accountWords: "withheld" as const }
        : { ...winner };
      if (
        (take && contextChanged) ||
        (linked && (op.accountContextLost || other.accountContextLost))
      )
        loseOperationContext(result);
      (theirs.operations ??= {})[id] = result;
      if (take || !contextChanged) {
        const accounts = [
          ...new Set([
            ...(other && !consentChanged ? operationAccounts(theirs, id) : []),
            ...listed,
          ]),
        ];
        if (accounts.length) (theirs.operationAccounts ??= {})[id] = accounts;
      }
    }
  }
  if (latest.displacedApprovals) {
    latest.displacedApprovals = latest.displacedApprovals.filter((evidence) => {
      const connection = connectionAt(latest, evidence.origin);
      const op =
        connection && storedOperation(connection, evidence.operation_id);
      return (
        !op ||
        !evidence.reference ||
        evidence.revision !== op.revision ||
        evidence.reference !== approvalReference(op) ||
        (!needsReconciliation(op) && progress(op) < 2)
      );
    });
    if (!latest.displacedApprovals.length) delete latest.displacedApprovals;
  }
}

function sameEvidence(a: DisplacedApproval, b: DisplacedApproval) {
  return (
    a.origin === b.origin &&
    a.operation_id === b.operation_id &&
    a.revision === b.revision &&
    a.reference === b.reference
  );
}

function discardEvidence(run: Run, origin: string, op: Operation) {
  const reference = approvalReference(op);
  if (!reference || !run.displacedApprovals) return;
  run.displacedApprovals = run.displacedApprovals.filter(
    (entry) =>
      !sameEvidence(entry, {
        origin,
        operation_id: op.operation_id,
        revision: op.revision,
        reference,
      }),
  );
}

function keepEvidence(run: Run, evidence: DisplacedApproval) {
  const entries = (run.displacedApprovals ??= []);
  if (!entries.some((op) => sameEvidence(op, evidence))) entries.push(evidence);
}

/**
 * Keep one authoritative record per ID. A replay can't outrank a decision
 * on its revision. Performance closes the entire action, regardless of
 * offer timestamps. Preserve any displaced uncertainty separately.
 */
function keepsMine(mine: Operation, theirs: Operation) {
  const confirmed = (op: Operation) => op.state === "succeeded" && !op.userSaid;
  if (confirmed(mine) !== confirmed(theirs)) return confirmed(mine);
  const changed = (mine.changed ?? 0) > (theirs.changed ?? 0);
  if (mine.revision === theirs.revision) {
    if (progress(mine) !== progress(theirs))
      return progress(mine) > progress(theirs);
    if (closesRevision(mine) !== closesRevision(theirs))
      return closesRevision(mine);
    return changed;
  }
  // When each revision came; for one stored before revisions were timed,
  // when it expires, the next best sign of which came last.
  const timed = mine.offered !== undefined && theirs.offered !== undefined;
  const came = (op: Operation) =>
    (timed ? op.offered : Date.parse(op.expires_at)) || 0;
  const recency =
    came(mine) - came(theirs) ||
    (timed ? (mine.recordedOrder ?? 0) - (theirs.recordedOrder ?? 0) : 0) ||
    (mine.changed ?? 0) - (theirs.changed ?? 0);
  if (needsReconciliation(mine) !== needsReconciliation(theirs)) {
    if (mine.state === "succeeded" && recency >= 0) return true;
    if (theirs.state === "succeeded" && recency <= 0) return false;
    return needsReconciliation(mine);
  }
  return recency > 0;
}

/**
 * How far along one revision of an operation is, for a merge: the
 * Company's own outcome of its approval; then the User's word on one
 * whose outcome was unknown, which the Company's outcome overrides; then
 * an approval out with an unknown outcome, which must be found out about
 * (§7); then the rest (proposed, declined here, expired here), the
 * User's to decide on, with no approval out.
 */
const progress = (op: Operation) =>
  op.userSaid
    ? 2
    : op.state === "succeeded" ||
        op.state === "refused" ||
        op.state === "superseded"
      ? 3
      : op.state === "uncertain"
        ? 1
        : 0;
