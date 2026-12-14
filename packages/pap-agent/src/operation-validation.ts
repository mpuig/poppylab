import type { Approval } from "@poppy-lab/pap-client";
import type { Operation } from "./runtime";
export const compareCodeUnits = (a: string, b: string) =>
  a < b ? -1 : a > b ? 1 : 0;

const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(
          Object.entries(v).sort(([a], [b]) => compareCodeUnits(a, b)),
        )
      : v,
  );
const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

/** The Operations gate returns the performed operation's ID and summary.
 * A successful HTTP exchange alone is not evidence of performance. */
export function confirmedApprovalSummary(
  op: Pick<Operation, "operation_id" | "revision">,
  value: unknown,
): string {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    "error" in value ||
    "status" in value ||
    "state" in value ||
    "operation" in value ||
    "declined" in value ||
    !("operation_id" in value) ||
    value.operation_id !== op.operation_id ||
    ("revision" in value && value.revision !== op.revision) ||
    !("summary" in value) ||
    typeof value.summary !== "string" ||
    !value.summary.slice(0, 2000).trim()
  )
    throw new Error("Unconfirmed approval result");
  return value.summary.slice(0, 2000);
}

/** §7 may return an earlier receipt for the operation, not this attempt. */
export function validateHttpApprovalResult(approval: Approval, value: unknown) {
  if (
    !value ||
    typeof value !== "object" ||
    !("revision" in value) ||
    value.revision !== approval.revision ||
    !("approver" in value) ||
    value.approver !== approval.approver ||
    !approval.reference ||
    !("reference" in value) ||
    value.reference !== approval.reference
  )
    throw new Error("Unconfirmed approval result");
  confirmedApprovalSummary(approval, value);
}

export type RemoteOperation = Pick<
  Operation,
  "operation_id" | "revision" | "summary" | "expires_at"
> & { terms: Record<string, unknown> };
/**
 * Operations v3 §3. Validates an untrusted operation from approval_required
 * and returns only its defined fields: `terms` is required, `summary`
 * optional. A revision's terms never change: the same revision with other
 * terms or expiry is refused (§3 "New terms"); a reworded summary may keep it.
 */
export function validateOperation(
  value: unknown,
  previous?: Operation,
): RemoteOperation {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw Error("Invalid operation");
  const op = value as Record<string, unknown>;
  if (
    typeof op.operation_id !== "string" ||
    !ID.test(op.operation_id) ||
    typeof op.revision !== "string" ||
    !ID.test(op.revision) ||
    (op.summary !== undefined &&
      (typeof op.summary !== "string" || op.summary.length > 10000)) ||
    !op.terms ||
    typeof op.terms !== "object" ||
    Array.isArray(op.terms) ||
    JSON.stringify(op.terms).length > 20000 ||
    typeof op.expires_at !== "string" ||
    !Number.isFinite(Date.parse(op.expires_at))
  )
    throw Error("Invalid operation");
  const clean: RemoteOperation = {
    operation_id: op.operation_id,
    revision: op.revision,
    ...(typeof op.summary === "string" && op.summary.trim()
      ? { summary: op.summary }
      : {}),
    terms: op.terms as Record<string, unknown>,
    expires_at: op.expires_at,
  };
  validateRevision(clean, previous);
  return clean;
}

export const immutableRevisionTerms = (
  op: Pick<Operation, "terms" | "expires_at">,
) => canonical({ terms: op.terms, expires_at: op.expires_at });

export function validateRevision(clean: RemoteOperation, previous?: Operation) {
  if (!previous) return;
  if (clean.operation_id !== previous.operation_id)
    throw Error("Operation identity mismatch");
  if (
    clean.revision === previous.revision &&
    immutableRevisionTerms(clean) !== immutableRevisionTerms(previous)
  )
    throw Error("Company changed immutable revision");
  if (previous.state === "succeeded" && clean.revision !== previous.revision)
    throw Error("Performed operation changed");
}
