/**
 * An operation as the page is told of it: its card and the guide read
 * these fields, and nothing else leaves the server. The stored operation
 * also keeps what only the server uses, such as the request it resends
 * with the User's approval (its URL and body), the approval's ledger
 * reference and who sent it, and whether a Direct Conversation proposed
 * it. Each field is picked by name, so one added to `Operation` later
 * stays on the server until it is added here.
 */
import { createHash } from "node:crypto";
import type { ReviewOperation } from "./operation-presentation";
import { localNativeOrigin } from "./local-native-transport";
import { originOf } from "./connections";
import { answeredCard, noPendingReadWork } from "./read-continuity";
import {
  soleApproval,
  formerApproval,
  needsReconciliation,
  operationDisclosure,
} from "./operation-policy";
import type { Connection, Operation, Run } from "./run-types";

export type ShownOperation = Pick<
  Operation,
  | "operation_id"
  | "revision"
  | "summary"
  | "terms"
  | "expires_at"
  | "state"
  | "result"
  | "notPerformed"
  | "changed"
  | "approvedBy"
  | "declinedBy"
  | "agentDeclined"
  | "agentSuperseded"
  | "requiresHumanApproval"
  | "tapOnly"
  | "notApplied"
  | "userSaid"
  | "labels"
> & {
  /** When the approval was sent, in seconds: the card's "Approved at". */
  approval?: { approved_at: number };
  reviewTag?: string;
  answeredPrompt?: true;
};

export function shownOperation(op: Operation): ShownOperation {
  // Responses to attempted decisions must not disclose hidden terms either.
  if (operationDisclosure(op) !== "full") return shownOperationStatus(op);
  return {
    operation_id: op.operation_id,
    revision: op.revision,
    ...(op.summary !== undefined ? { summary: op.summary } : {}),
    ...(op.terms !== undefined ? { terms: op.terms } : {}),
    expires_at: op.expires_at,
    state: op.state,
    ...(op.result !== undefined
      ? { result: op.result && { summary: op.result.summary } }
      : {}),
    ...(op.notPerformed ? { notPerformed: op.notPerformed } : {}),
    ...(op.changed !== undefined ? { changed: op.changed } : {}),
    ...(typeof op.approval?.approved_at === "number"
      ? { approval: { approved_at: op.approval.approved_at } }
      : {}),
    ...(op.approvedBy
      ? {
          approvedBy: {
            approver: op.approvedBy.approver,
            ...(op.approvedBy.rule !== undefined
              ? { rule: op.approvedBy.rule }
              : {}),
            ...(op.approvedBy.reference !== undefined
              ? { reference: op.approvedBy.reference }
              : {}),
          },
        }
      : {}),
    ...(op.declinedBy
      ? { declinedBy: { decider: op.declinedBy.decider } }
      : {}),
    ...(op.agentDeclined
      ? {
          agentDeclined:
            op.agentDeclined.reason !== undefined
              ? { reason: op.agentDeclined.reason }
              : {},
        }
      : {}),
    ...(op.agentSuperseded ? { agentSuperseded: true as const } : {}),
    ...(op.tapOnly ? { tapOnly: true as const } : {}),
    ...(op.requiresHumanApproval
      ? { requiresHumanApproval: true as const }
      : {}),
    ...(op.notApplied !== undefined ? { notApplied: op.notApplied } : {}),
    ...(op.userSaid
      ? { userSaid: { outcome: op.userSaid.outcome, at: op.userSaid.at } }
      : {}),
    ...(op.labels ? { labels: { ...op.labels } } : {}),
  };
}

/**
 * Every field the card reads (`ReviewOperation`) is one the page is told:
 * a field added there and not here fails the build.
 */
type Missing = Exclude<keyof ReviewOperation, keyof ShownOperation>;
export const everyReviewFieldShown: [Missing] extends [never] ? true : Missing =
  true;

export function shownOperationStatus(
  op: Pick<
    Operation,
    "operation_id" | "revision" | "expires_at" | "state" | "changed"
  >,
): ShownOperation {
  return {
    operation_id: op.operation_id,
    revision: op.revision,
    expires_at: op.expires_at,
    state: op.state,
    ...(op.changed !== undefined ? { changed: op.changed } : {}),
  };
}

/** Optimistic read precondition, not an approval reference or authority. */
export function reviewTag(
  company: string,
  op: Pick<Operation, "operation_id" | "revision">,
) {
  return createHash("sha256")
    .update(JSON.stringify([company, op.operation_id, op.revision]))
    .digest("base64url");
}

// A routing hint only. Never infer a completed question from hidden buttons.
export function shownDecision(op: Operation, run: Run | undefined) {
  const shown = shownOperation(op);
  if (
    run &&
    !run.archived &&
    run.connections.length === 1 &&
    run.asking &&
    localNativeOrigin(originOf(run.connections[0]!)) &&
    answeredCard(run) === op &&
    noPendingReadWork(run, true)
  )
    shown.answeredPrompt = true;
  return shown;
}

export function shownOperations(
  connection: Pick<Connection, "url" | "operations"> | undefined,
  run: Run | undefined,
): ShownOperation[] {
  if (!connection) return [];
  const origin = originOf(connection);
  const ref = soleApproval(run?.asking);
  return Object.values(connection.operations ?? {}).flatMap((op) => {
    if (
      operationDisclosure(op) === "hidden" ||
      (run && formerApproval(run, origin, op.operation_id))
    )
      return [];
    const shown = shownDecision(op, run);
    if (
      shown.tapOnly &&
      shown.requiresHumanApproval &&
      shown.state === "proposed" &&
      ref?.company === origin &&
      ref.proposal === op.operation_id &&
      ref.revision === op.revision &&
      localNativeOrigin(origin)
    )
      shown.reviewTag = reviewTag(origin, op);
    return [shown];
  });
}

/** Also limits former records written before removal stripped account data. */
export function shownFormerOperations(
  operations: Record<string, Operation> | undefined,
): ShownOperation[] {
  return Object.values(operations ?? {}).flatMap((op) =>
    needsReconciliation(op) ? [shownOperationStatus(op)] : [],
  );
}
