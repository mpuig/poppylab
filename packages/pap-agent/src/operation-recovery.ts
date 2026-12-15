import { originOf } from "./connections";
import { actionKey } from "./account-operation-authority";
import {
  MAX_ACCOUNT_OPERATION_AUTHORITY,
  OVERFLOW,
  authoritySize,
  ownerClaim,
  type Resolution,
  resolveClaim,
  preparing,
  reclaimPreparations,
  type Authority,
} from "./operation-authority-row";
import {
  hasRetryEvidence,
  operationActionable,
  retryAccountAllowed,
} from "./operation-policy";
import { OPERATION_AUTHORITY_PREFIX, type Backend } from "./run-backend";
import { readRun } from "./run-record";
import { readRunTransfer } from "./run-transfer-record";
import type { Run } from "./run-types";

const authorityKey = (origin: string) => {
  if (new URL(origin).origin !== origin)
    throw Error("Expected a Company origin");
  return OPERATION_AUTHORITY_PREFIX + origin;
};

function authorityRow(value: unknown): Authority | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return;
  return value as Authority;
}

/** Server-side observations, never an authorization snapshot or an instruction to retry. */
export async function inspectOperationRecovery(
  backend: Backend,
  visitor: string,
  origin: string,
) {
  const entry = await backend.get(visitor, authorityKey(origin));
  const row = authorityRow(entry?.value);
  const runs = await backend.list(visitor, "run:");
  const now = Date.now();
  const counts = {
    manual: 0,
    done: 0,
    preparing: 0,
    reclaimable: 0,
    repairable: 0,
    retryInterlocks: 0,
    quarantined: 0,
    transferredOut: 0,
    pending: 0,
    unmatched: 0,
    legacy: 0,
  };
  const evidence = {
    retryEvidence: 0,
    settlementOnly: 0,
    readOnly: 0,
    confirmed: 0,
    reportedDone: 0,
    reportedNotDone: 0,
  };
  const claims = new Set<string>();
  for (const [, stored] of runs) {
    const transfer = readRunTransfer(stored.value);
    if (transfer?.handoff === "retired") continue;
    const run = transfer ? transfer.run : readRun(stored.value);
    if (!run) continue;
    if (!transfer && row)
      counts.repairable += [...settlements(run, visitor, origin, row)].length;
    for (const displaced of run.displacedApprovals ?? [])
      if (displaced.origin === origin) evidence.readOnly++;
    for (const former of run.former ?? []) {
      if (originOf(former) !== origin) continue;
      for (const op of Object.values(former.operations ?? {}))
        if (op.state === "uncertain") evidence.readOnly++;
    }
    for (const connection of run.connections) {
      if (originOf(connection) !== origin) continue;
      for (const op of Object.values(connection.operations ?? {})) {
        if (op.authorityClaim) claims.add(op.authorityClaim);
        if (op.state === "uncertain") {
          if (transfer || !operationActionable(run, connection, op, now))
            evidence.readOnly++;
          else if (hasRetryEvidence(op) && retryAccountAllowed(connection, op))
            evidence.retryEvidence++;
          else evidence.settlementOnly++;
        } else if (op.userSaid?.outcome === "done") evidence.reportedDone++;
        else if (op.userSaid?.outcome === "not_done")
          evidence.reportedNotDone++;
        else if (op.state === "succeeded") evidence.confirmed++;
      }
    }
  }
  for (const [id, item] of Object.entries(row ?? {})) {
    if (id.startsWith("!")) {
      if (id.startsWith("!retry:")) counts.retryInterlocks++;
      else if (id.startsWith("!legacy:")) counts.quarantined++;
      else if (id.startsWith("!exit:")) counts.transferredOut++;
      continue;
    }
    if (item === true) counts.manual++;
    else if (item === "done") counts.done++;
    else if (preparing(item)) {
      if (item.prepareUntil <= now) counts.reclaimable++;
      else counts.preparing++;
    } else if (
      item &&
      typeof item === "object" &&
      !Array.isArray(item) &&
      typeof item.claim === "string" &&
      typeof item.manual === "boolean" &&
      !("prepareUntil" in item)
    ) {
      counts.pending++;
      if (!claims.has(item.claim)) counts.unmatched++;
    } else counts.legacy++;
  }
  const used = row ? authoritySize(row) : null;
  return {
    status:
      entry?.value === "saturated" || row?.[OVERFLOW]
        ? "saturated"
        : used === null
          ? "unavailable"
          : used >= MAX_ACCOUNT_OPERATION_AUTHORITY
            ? "full"
            : "tracked",
    ...(row?.[OVERFLOW] && {
      overflow: row[OVERFLOW] === true ? "automatic" : "all",
    }),
    limit: MAX_ACCOUNT_OPERATION_AUTHORITY,
    used,
    counts,
    evidence,
  };
}

/** Explicit maintenance for one bucket. Never replay, settle, refund or edit a run. */
export async function recoverOperationReservations(
  backend: Backend,
  visitor: string,
  origin: string,
) {
  const key = authorityKey(origin);
  if (!backend.atomicAuthority) return { status: "unsupported", recovered: 0 };
  const entry = await backend.get(visitor, key);
  const row = authorityRow(entry?.value);
  if (!entry || !row) return { status: "unavailable", recovered: 0 };
  const { next, recovered } = reclaimPreparations(row, Date.now());
  if (!next)
    return repairSettlement(backend, visitor, origin, key, row, entry.version);
  if (!(await backend.put(visitor, key, next, entry.version)))
    return { status: "conflict", recovered: 0 };
  return { status: "recovered", recovered };
}

// Older writers saved a settlement before publishing its authority outcome.
// Repair at most one exact owner per call. Never act on an absent or moved run.
async function repairSettlement(
  backend: Backend,
  visitor: string,
  origin: string,
  key: string,
  row: Authority,
  version: number,
) {
  if (!Object.values(row).some(ownerClaim))
    return { status: "unchanged", recovered: 0 };
  for (const [runKey, stored] of await backend.list(visitor, "run:")) {
    if (readRunTransfer(stored.value)) continue;
    const run = readRun(stored.value);
    if (!run) continue;
    for (const resolution of settlements(run, visitor, origin, row)) {
      const next = resolveClaim(row, resolution);
      if (!next) continue;
      const committed = await backend.put(
        visitor,
        key,
        next,
        version,
        undefined,
        { key: runKey, version: stored.version, before: run.expires },
      );
      return committed
        ? { status: "recovered", recovered: 1 }
        : { status: "conflict", recovered: 0 };
    }
  }
  return { status: "unchanged", recovered: 0 };
}

function* settlements(
  run: Run,
  visitor: string,
  origin: string,
  row: Authority,
): Generator<Resolution> {
  if (
    (run.busy &&
      !(
        typeof run.busyUntil === "number" &&
        Number.isFinite(run.busyUntil) &&
        run.busyUntil <= Date.now()
      )) ||
    (run.visitor !== visitor && run.storageEpoch === undefined) ||
    run.archived ||
    run.protocol !== "1.0"
  )
    return;
  for (const connection of run.connections) {
    if (originOf(connection) !== origin) continue;
    for (const [id, op] of Object.entries(connection.operations ?? {})) {
      if (
        !op.account ||
        !op.authorityClaim ||
        !op.userSaid ||
        id !== op.operation_id ||
        !operationActionable(run, connection, op) ||
        run.displacedApprovals?.some(
          (e) => e.origin === origin && e.operation_id === id,
        )
      )
        continue;
      const action = actionKey(op.account, id);
      const owner = row[action];
      if (!ownerClaim(owner) || owner.claim !== op.authorityClaim) continue;
      const base = {
        key: authorityKey(origin),
        action,
        claim: op.authorityClaim,
      };
      if (
        op.state === "succeeded" &&
        op.userSaid.outcome === "done" &&
        op.approvedBy?.reference
      )
        yield { ...base, outcome: "performed" };
      else if (
        op.state === "expired" &&
        op.userSaid.outcome === "not_done" &&
        op.settledApprovalReference
      )
        yield {
          ...base,
          outcome:
            op.agentSuperseded || op.agentDeclined || op.requiresHumanApproval
              ? "close"
              : "release",
        };
    }
  }
}
