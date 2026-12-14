import { opaqueId } from "./account-store";
import { connectionAt, originOf } from "./connections";
import { fingerprint } from "./operation-evidence";
import { retiredAction, storedOperation } from "./operation-store";
import { storage } from "./run-backend";
import { readRun } from "./run-record";
import { readRunTransfer } from "./run-transfer-record";
import type { Connection, Operation } from "./run-types";

export const OPERATION_AUTHORITY_PREFIX = "operation-authority:";
export const MAX_ACCOUNT_OPERATION_AUTHORITY = 512;
const MAX_PENDING_PER_OPERATION = 8;
// Normally at most 20 run rows. Do not truncate a scan and miss older evidence.
const MAX_LEGACY_ROWS = 64;

// Digests only. true means no new automatic approval, at any revision.
// Otherwise the entry lists attempts whose nonperformance is not yet known.
type Authority = { [action: string]: true | string[] };
type Row = Authority | "saturated";

type Attempt = {
  user: string;
  key: string;
  action: string;
  account: string;
  claim: string;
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
  const account = connection.companyAccount;
  if (!account || !connection.accountToken || !op.approval) return undefined;
  return {
    user,
    key: `${OPERATION_AUTHORITY_PREFIX}${originOf(connection)}`,
    action: actionKey(account, op.operation_id),
    account,
    // A new decision can reuse its approval reference after known
    // nonperformance. Its fence may not be released by the old save.
    claim: fingerprint(
      JSON.stringify(retry ? [runId, op.approval.reference] : [opaqueId()]),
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
export async function legacyAutomaticApprovalBlock(
  user: string,
  connection: Connection,
  id: string,
): Promise<"closed" | "unknown" | undefined> {
  const account = connection.companyAccount;
  const rows = await storage().list(user, "run:");
  if (rows.length > MAX_LEGACY_ROWS) return "unknown";
  let unknown = false;
  for (const [, row] of rows) {
    const transfer = readRunTransfer(row.value);
    const run = transfer
      ? transfer.handoff === "retired"
        ? undefined
        : transfer.run
      : readRun(row.value);
    const prior = run && connectionAt(run, originOf(connection));
    if (!prior) continue;
    const op = storedOperation(prior, id);
    if (
      op &&
      (op.account ?? prior.companyAccount) === account &&
      (op.state === "refused" ||
        op.agentDeclined ||
        op.agentSuperseded ||
        (op.state === "succeeded" && !op.userSaid))
    )
      return "closed";
    if (
      prior.companyAccount === account &&
      (prior.operationEvidence?.manual[fingerprint(id)] ||
        retiredAction(prior, id))
    )
      return "closed";
    if (
      op?.state === "uncertain" &&
      (op.account ?? prior.companyAccount) === account
    )
      unknown = true;
  }
  return unknown ? "unknown" : undefined;
}

/** Reserve before the run checkpoint. A human decision is never refused by this index. */
export function reserveAccountOperation(attempt: Attempt, automatic: boolean) {
  const { action, claim } = attempt;
  return update<"blocked" | "reserved" | "existing">(attempt, (row) => {
    const entry = row === "saturated" ? true : row[action];
    if (automatic && entry !== undefined) return { result: "blocked" };
    if (row === "saturated" || entry === true || entry?.includes(claim))
      return { result: "existing" };
    if (
      (entry === undefined &&
        Object.keys(row).length >= MAX_ACCOUNT_OPERATION_AUTHORITY) ||
      (entry?.length ?? 0) >= MAX_PENDING_PER_OPERATION
    )
      return { next: "saturated", result: automatic ? "blocked" : "existing" };
    return {
      next: { ...row, [action]: [...(entry ?? []), claim] },
      result: "reserved",
    };
  });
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
    if (row[action] === true && row[replacement] === true)
      return { result: undefined };
    const next = {
      ...row,
      [action]: true as const,
      [replacement]: true as const,
    };
    return {
      next:
        Object.keys(next).length > MAX_ACCOUNT_OPERATION_AUTHORITY
          ? "saturated"
          : next,
      result: undefined,
    };
  });
}

export function releaseAccountOperation(attempt: Attempt) {
  const { action, claim } = attempt;
  return update(attempt, (row) => {
    if (row === "saturated") return { result: undefined };
    const entry = row[action];
    if (!Array.isArray(entry) || !entry.includes(claim))
      return { result: undefined };
    const next = { ...row };
    const remaining = entry.filter((id) => id !== claim);
    if (remaining.length) next[action] = remaining;
    else delete next[action];
    return { next, result: undefined };
  });
}
