import { originOf } from "./connections";
import type { Connection, Operation, Run } from "./run-types";

/** The approval was sent; retention is required even if no action is permitted. */
export function needsReconciliation(
  op: Operation | undefined,
): op is Operation<"uncertain"> {
  return op?.state === "uncertain";
}

/** A token rotation alone changes neither the account nor its consent. */
export function sameOperationConsent(
  earlier: Connection | undefined,
  current: Connection | undefined,
) {
  return (
    !!earlier &&
    !!current &&
    earlier.incarnation === current.incarnation &&
    earlier.companyAccount === current.companyAccount &&
    !!earlier.accountToken === !!current.accountToken &&
    (!!earlier.companyAccount ||
      earlier.accountToken === current.accountToken) &&
    !earlier.accountUnavailable &&
    !current.accountUnavailable &&
    earlier.consentVersion === current.consentVersion
  );
}

/** Match by origin and ID, not revision: a disconnected approval is never actionable. */
export function formerApproval(
  run: Pick<Run, "former">,
  origin: string,
  id: string,
) {
  const operations = run.former?.find(
    (company) => originOf(company) === origin,
  )?.operations;
  return (
    operations &&
    Object.hasOwn(operations, id) &&
    needsReconciliation(operations[id])
  );
}

/** Keep minimal ledger evidence, but leave no request or account data. */
export function formerEvidence(
  op: Operation<"uncertain">,
): Operation<"uncertain"> {
  return {
    operation_id: op.operation_id,
    revision: op.revision,
    expires_at: op.expires_at,
    state: "uncertain",
    ...(op.approval
      ? {
          approval: {
            approved_at: op.approval.approved_at,
            reference: op.approval.reference,
          },
        }
      : {}),
    ...(op.changed !== undefined ? { changed: op.changed } : {}),
  };
}

export function loseOperationContext(op: Operation) {
  op.accountWords = "withheld";
  op.accountContextLost = true;
}

/** Only live decisions are addressed here; protocol, revision and scope checks still apply. */
export function operationActionable(
  run: Run,
  connection: Connection,
  op: Operation,
  now = Date.now(),
) {
  return (
    !run.archived &&
    run.expires > now &&
    run.connections.includes(connection) &&
    !formerApproval(run, originOf(connection), op.operation_id)
  );
}

export const canDecideOperation = (op: Operation) =>
  op.state === "proposed" && operationDisclosure(op) === "full";
export const canSettleOperation = needsReconciliation;
export const hasRetryEvidence = (op: Operation) =>
  needsReconciliation(op) && !!op.approval && !!op.request;

/** Retry can preserve an old approval, but never send its request as another account. */
export const retryAccountAllowed = (connection: Connection, op: Operation) =>
  op.account !== undefined
    ? op.account === connection.companyAccount
    : !op.accountContextLost;

/** View and receipt permission is distinct from both model disclosure and reconciliation. */
export function operationDisclosure(
  op: Operation,
): "full" | "status" | "hidden" {
  if (!op.accountContextLost && op.accountWords !== "withheld") return "full";
  return needsReconciliation(op) ? "status" : "hidden";
}
