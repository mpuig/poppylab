import { originOf } from "./connections";
import type {
  Connection,
  DisplacedApproval,
  Operation,
  Run,
} from "./run-types";

/** The approval may have been sent; retain it even when no action is permitted. */
export function needsReconciliation(
  op: Operation | undefined,
): op is Operation<"uncertain"> {
  return op?.state === "uncertain";
}

export const closesRevision = (
  op: Operation,
): op is Operation<"declined"> | Operation<"expired"> =>
  op.state === "declined" ||
  (op.state === "expired" && op.userSaid?.outcome === "not_done");

/** A revision named by the saved question, not permission to act on it. */
export function soleApproval(open: Run["asking"]) {
  return open && "approve" in open && !open.which && open.approve.length === 1
    ? open.approve[0]
    : undefined;
}

export const approvalReference = (op: Operation) =>
  op.approval?.reference ??
  op.settledApprovalReference ??
  op.approvedBy?.reference;

/** Older records may have no reference; retain their same-revision merge precedence. */
export function sameApprovalAttempt(a: Operation, b: Operation) {
  const first = approvalReference(a);
  const second = approvalReference(b);
  return a.revision === b.revision && (!first || !second || first === second);
}

export function displacedApproval(
  origin: string,
  op: Operation<"uncertain">,
): DisplacedApproval {
  return {
    origin,
    operation_id: op.operation_id,
    revision: op.revision,
    ...(op.approval && {
      reference: op.approval.reference,
      approved_at: op.approval.approved_at,
    }),
  };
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

/** Matching the destination cannot restore permission to resend data from
 * another account. Keep the uncertain record for local settlement. */
export function retryAccountAllowed(connection: Connection, op: Operation) {
  if (
    op.accountContextLost &&
    connection.operationAccounts &&
    Object.hasOwn(connection.operationAccounts, op.operation_id) &&
    connection.operationAccounts[op.operation_id]?.some(
      (origin) => origin !== originOf(connection),
    )
  )
    return false;
  return op.account !== undefined
    ? op.account === connection.companyAccount
    : !op.accountContextLost;
}

/** View and receipt permission is distinct from both model disclosure and reconciliation. */
export function operationDisclosure(
  op: Operation,
): "full" | "status" | "hidden" {
  if (!op.accountContextLost && op.accountWords !== "withheld") return "full";
  return needsReconciliation(op) ? "status" : "hidden";
}
