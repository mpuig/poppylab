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
  OVERFLOW,
  authoritySize,
  accountBlocked,
  exitKey,
  flightKey,
  retryKey,
  ownerClaim,
  resolveClaim,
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
  nonce: string;
  linkedActions?: string[];
};
export const actionKey = (account: string, id: string) =>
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
    nonce: opaqueId(),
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
    // CR12 could discard a replacement identity. Never infer the missing
    // link from amounts or text; quarantine the verified account instead.
    if (
      Object.values(prior.operations ?? {}).some(
        (p) =>
          p.state === "uncertain" &&
          p.authorityClaim &&
          !p.authorityV2 &&
          (p.account ?? prior.companyAccount) === account,
      )
    )
      return "unknown";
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
    if (
      current === "saturated" ||
      current[OVERFLOW] === "done" ||
      (automatic && current[OVERFLOW])
    )
      return { result: "capacity" };
    if (accountBlocked(current, fingerprint(attempt.account), automatic))
      return { result: "blocked" };
    const plan = paired ? reclaimPreparations(current, Date.now()) : undefined;
    const row = plan?.next ?? current;
    const entry = row[action];
    if (entry !== undefined && entry !== true) return { result: "blocked" };
    if (!entry && authoritySize(row) >= MAX_ACCOUNT_OPERATION_AUTHORITY)
      return { result: "capacity" };
    if (automatic && entry) return { result: "blocked" };
    if (automatic && manual)
      return { next: { ...row, [action]: true }, result: "blocked" };
    return {
      next: {
        ...row,
        ...(!paired &&
          automatic && {
            [flightKey(claim)]: [fingerprint(attempt.account), attempt.nonce],
          }),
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
  { user, key, action, claim, account, nonce }: Attempt,
  automatic: boolean,
) {
  const current = await storage().get(user, key);
  const row = current?.value as Row | undefined;
  const entry = row && row !== "saturated" && row[action];
  if (
    !current ||
    !entry ||
    row[OVERFLOW] === "done" ||
    (automatic && row[OVERFLOW]) ||
    accountBlocked(row, fingerprint(account), automatic) ||
    typeof entry !== "object" ||
    Array.isArray(entry) ||
    entry.claim !== claim ||
    entry.linked ||
    (automatic && entry.manual)
  )
    return undefined;
  if (!storage().atomicAuthority)
    return preparing(entry) ? undefined : { key, version: current.version };
  if (!preparing(entry)) return undefined;
  return {
    key,
    version: current.version,
    replace: {
      ...row,
      [action]: { claim, manual: entry.manual },
      ...(automatic && { [flightKey(claim)]: [fingerprint(account), nonce] }),
    },
  };
}

/** Before Retry can reveal a replacement, interlock first sends for this
 * account. A failed or ambiguous link write leaves the interlock durable. */
export async function retryGuard(attempt: Attempt) {
  const { user, key, action, claim, account, nonce } = attempt;
  const b = storage();
  const hash = fingerprint(account);
  for (let i = 0; i < 5; i++) {
    const current = await b.get(user, key);
    const row = (current?.value ?? {}) as Row;
    if (row === "saturated" || row[exitKey(hash)]) return;
    const owner = row[action];
    if (owner && (!ownerClaim(owner) || owner.claim !== claim)) return;
    if (!owner && authoritySize(row) >= MAX_ACCOUNT_OPERATION_AUTHORITY) return;
    const next = { ...row };
    if (!owner) next[action] = { claim, manual: true };
    attempt.linkedActions = Object.keys(row).filter((id) => {
      const e = row[id];
      return (
        typeof e === "object" &&
        !Array.isArray(e) &&
        e?.linked === true &&
        e.claim === claim
      );
    });
    // A previous writer disappeared before durably identifying the reply.
    // A new response cannot establish what that earlier one named.
    if (row[retryKey(claim)]) next[`!legacy:${hash}`] = "done";
    next[retryKey(claim)] = [hash, nonce];
    if (b.atomicAuthority && current)
      return { key, version: current.version, replace: next };
    if (await b.put(user, key, next, current?.version ?? null))
      return { key, version: (current?.version ?? 0) + 1 };
  }
}

export function finishFlight(attempt: Attempt) {
  return update(attempt, (row) => {
    if (row === "saturated") return { result: undefined };
    const key = attempt.retry
      ? retryKey(attempt.claim)
      : flightKey(attempt.claim);
    const marker = row[key];
    if (!Array.isArray(marker) || marker[1] !== attempt.nonce)
      return { result: undefined };
    const next = { ...row };
    delete next[key];
    return { next, result: undefined };
  });
}

/** A retry returning a new ID establishes a link, not nonperformance (§7).
 * A superseded agent decision also leaves both identities manual-only (§5). */
export function fenceReplacement(attempt: Attempt, id: string, agent: boolean) {
  const { action, account, claim, retry } = attempt;
  const replacement = actionKey(account, id);
  return update(attempt, (row) => {
    if (row === "saturated" || row[OVERFLOW] === "done")
      return { result: undefined };
    const next = { ...row };
    const owner = row[action];
    if (retry) {
      const marker = row[retryKey(claim)];
      if (Array.isArray(marker) && marker[1] === attempt.nonce)
        delete next[retryKey(claim)];
      if (!ownerClaim(owner) || owner.claim !== claim) {
        // The original was resolved while this response was in flight.
        if (owner === "done") next[OVERFLOW] = "done";
        else if (agent && replacement !== action) next[OVERFLOW] = true;
        return { next, result: undefined };
      }
    }
    if (
      agent &&
      typeof owner === "object" &&
      !Array.isArray(owner) &&
      owner.claim === claim
    )
      next[action] = { ...owner, manual: true };
    if (replacement !== action) {
      const entry = row[replacement];
      if (entry !== "done" && !Array.isArray(entry)) {
        if (!entry && authoritySize(row) >= MAX_ACCOUNT_OPERATION_AUTHORITY) {
          next[OVERFLOW] = retry ? "done" : true;
        } else if (retry) {
          if (
            typeof entry === "object" &&
            !preparing(entry) &&
            entry.claim !== claim
          ) {
            // Two independent owners cannot safely release one another's link.
            next[OVERFLOW] = "done";
          } else {
            next[replacement] = {
              claim,
              linked: true,
              manual: agent || entry === true || !!entry?.manual,
            };
          }
        } else if (agent) {
          next[replacement] =
            typeof entry === "object" ? { ...entry, manual: true } : true;
        }
      }
    }
    return { next, result: undefined };
  });
}

export function reconcileAccountOperation(
  attempt: Attempt,
  outcome: "performed" | "close" | "release",
) {
  return update(attempt, (row) => {
    if (row === "saturated") return { result: undefined };
    const next = resolveClaim(row, { ...attempt, outcome });
    if (next) return { next, result: undefined };
    // Legacy attempts without a matching owner may strengthen, never remove, a fence.
    const entry = row[attempt.action];
    if (outcome === "release" || entry === "done" || Array.isArray(entry))
      return { result: undefined };
    if (!entry && authoritySize(row) >= MAX_ACCOUNT_OPERATION_AUTHORITY)
      return {
        next: {
          ...row,
          [OVERFLOW]:
            outcome === "performed" || row[OVERFLOW] === "done" ? "done" : true,
        },
        result: undefined,
      };
    if (typeof entry === "object" && outcome === "performed")
      return { next: { ...row, [OVERFLOW]: "done" }, result: undefined };
    return {
      next: {
        ...row,
        [attempt.action]:
          outcome === "performed"
            ? "done"
            : typeof entry === "object"
              ? { ...entry, manual: true }
              : true,
      },
      result: undefined,
    };
  });
}
