import { opaqueId } from "./account-store";
import { connectionAt, originOf } from "./connections";
import { fingerprint } from "./operation-evidence";
import { retiredAction, storedOperation } from "./operation-store";
import { OPERATION_AUTHORITY_PREFIX, storage } from "./run-backend";
import { readRun } from "./run-record";
import { readRunTransfer } from "./run-transfer-record";
import type { Connection, Operation } from "./run-types";

import {
  MAX_ACCOUNT_OPERATION_AUTHORITY,
  preparing,
  reclaimPreparations,
  type Row,
} from "./operation-authority-row";
import { observe } from "./observe";
export { MAX_ACCOUNT_OPERATION_AUTHORITY };
// Normally at most 20 run rows. Do not truncate a scan and miss older evidence.
const MAX_LEGACY_ROWS = 64;

// Digests only. true allows a manual decision; done blocks all first sends.
// A Claim excludes new sends until reconciled. Legacy arrays are unresolved
// claims with no provable owner, so we cannot remove one for a new send.
type Attempt = {
  user: string;
  key: string;
  action: string;
  account: string;
  claim: string;
  retry: boolean;
};
const actionKey = (account: string, id: string) =>
  fingerprint(JSON.stringify([account, id]));

export function accountOperationAttempt(
  user: string,
  connection: Connection,
  op: Operation,
  runId: string,
  retry: boolean,
): Attempt | undefined {
  const account = op.account ?? connection.companyAccount;
  if (!account || !op.approval) return undefined;
  return {
    user,
    key: `${OPERATION_AUTHORITY_PREFIX}${originOf(connection)}`,
    action: actionKey(account, op.operation_id),
    account,
    // A new decision can reuse its approval reference after known
    // nonperformance. Its fence may not be released by the old save.
    retry,
    claim:
      retry && op.authorityClaim
        ? op.authorityClaim
        : fingerprint(
            JSON.stringify(
              retry ? [runId, op.approval.reference] : [opaqueId()],
            ),
          ),
  };
}

/** Existing durable evidence, or a single CAS publishing the new evidence. */
async function update<Result>(
  { user, key }: Attempt,
  change: (row: Row) => { next?: Row; result: Result },
): Promise<Result> {
  const backend = storage();
  for (let attempt = 0; attempt < 5; attempt++) {
    const current = await backend.get(user, key);
    const row = (current ? current.value : {}) as Row;
    const { next, result } = change(row);
    if (
      next === undefined ||
      (await backend.put(user, key, next, current?.version ?? null))
    )
      return result;
  }
  throw new Error("Operation authority conflict");
}

/** Read the evidence that survived from before account-wide tracking. */
export async function priorApprovalBlock(
  user: string,
  connection: Connection,
  id: string,
): Promise<"closed" | "unknown" | undefined> {
  const account = connection.companyAccount;
  const rows = await storage().list(user, "run:");
  if (rows.length > MAX_LEGACY_ROWS) return "unknown";
  let closed = false;
  for (const [, row] of rows) {
    const transfer = readRunTransfer(row.value);
    const run = transfer
      ? transfer.handoff === "retired"
        ? undefined
        : transfer.run
      : readRun(row.value);
    if (
      run?.displacedApprovals?.some(
        (a) => a.origin === originOf(connection) && a.operation_id === id,
      )
    )
      return "unknown";
    const prior = run && connectionAt(run, originOf(connection));
    if (!prior) continue;
    const op = storedOperation(prior, id);
    if (
      op &&
      (op.account ?? prior.companyAccount) === account &&
      (op.state === "uncertain" || op.state === "succeeded")
    )
      return "unknown";
    if (
      op &&
      (op.account ?? prior.companyAccount) === account &&
      (op.state === "refused" || op.agentDeclined || op.agentSuperseded)
    )
      closed = true;
    if (
      prior.companyAccount === account &&
      (prior.operationEvidence?.manual[fingerprint(id)] ||
        retiredAction(prior, id))
    )
      closed = true;
  }
  return closed ? "closed" : undefined;
}

/** All first sends are exclusive. Retry reuses only its durable checkpoint. */
export async function reserveAccountOperation(
  attempt: Attempt,
  automatic: boolean,
  manual: boolean,
  leaseEnd: number | undefined,
) {
  const { action, claim } = attempt;
  const paired = storage().atomicAuthority;
  const result = await update<
    "blocked" | "reserved" | "recovered" | "capacity"
  >(attempt, (current) => {
    if (current === "saturated") return { result: "capacity" };
    const plan = paired ? reclaimPreparations(current, Date.now()) : undefined;
    const row = plan?.next ?? current;
    const entry = row[action];
    if (entry !== undefined && entry !== true) return { result: "blocked" };
    if (!entry && Object.keys(row).length >= MAX_ACCOUNT_OPERATION_AUTHORITY)
      return { result: "capacity" };
    if (automatic && entry) return { result: "blocked" };
    if (automatic && manual)
      return { next: { ...row, [action]: true }, result: "blocked" };
    return {
      next: {
        ...row,
        [action]: {
          claim,
          manual: manual || !!entry,
          ...(paired && leaseEnd && { prepareUntil: leaseEnd }),
        },
      },
      result: plan?.next ? "recovered" : "reserved",
    };
  });
  if (result === "recovered") observe("operation.reservation_recovered");
  if (result === "capacity") observe("operation.authority_full");
  return result === "reserved" || result === "recovered"
    ? "reserved"
    : "blocked";
}

/** Fence the exact reservation together with the instruction in the run CAS. */
export async function accountOperationGuard(
  { user, key, action, claim }: Attempt,
  automatic: boolean,
) {
  const current = await storage().get(user, key);
  const row = current?.value as Row | undefined;
  const entry = row && row !== "saturated" && row[action];
  if (
    !current ||
    !entry ||
    typeof entry !== "object" ||
    Array.isArray(entry) ||
    entry.claim !== claim ||
    (automatic && entry.manual)
  )
    return undefined;
  if (!storage().atomicAuthority)
    return preparing(entry) ? undefined : { key, version: current.version };
  if (!preparing(entry)) return undefined;
  return {
    key,
    version: current.version,
    replace: { ...row, [action]: { claim, manual: entry.manual } },
  };
}

/** Make an operation manual-only, and fence a replacement ID if supplied. */
export function closeAutomaticApproval(
  attempt: Attempt,
  replacementId?: string,
) {
  const { action, account } = attempt;
  return update(attempt, (row) => {
    if (row === "saturated") return { result: undefined };
    const replacement =
      replacementId === undefined ? action : actionKey(account, replacementId);
    const next = { ...row };
    const entry = row[replacement];
    if (entry === "done" || Array.isArray(entry)) return { result: undefined };
    if (typeof entry === "object" && entry.claim !== attempt.claim) {
      next[replacement] = { ...entry, manual: true };
    } else next[replacement] = true;
    // Never discard a pending claim to make room for a replacement.
    if (Object.keys(next).length > MAX_ACCOUNT_OPERATION_AUTHORITY)
      return { result: undefined };
    return { next, result: undefined };
  });
}

export function completeAccountOperation(attempt: Attempt) {
  return update(attempt, (row) =>
    row === "saturated" || row[attempt.action] === "done"
      ? { result: undefined }
      : { next: { ...row, [attempt.action]: "done" }, result: undefined },
  );
}

export function releaseAccountOperation(attempt: Attempt) {
  const { action, claim } = attempt;
  return update(attempt, (row) => {
    if (row === "saturated") return { result: undefined };
    const entry = row[action];
    if (
      !entry ||
      typeof entry !== "object" ||
      Array.isArray(entry) ||
      entry.claim !== claim
    )
      return { result: undefined };
    const next = { ...row };
    if (entry.manual) next[action] = true;
    else delete next[action];
    return { next, result: undefined };
  });
}
