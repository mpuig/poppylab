import { isDeepStrictEqual } from "node:util";
import { connectionAt, originOf } from "./connections";
import { operationActionable, sameOperationConsent } from "./operation-policy";
import {
  operationAccounts,
  retiredAction,
  revisionUnavailable,
  storedOperation,
} from "./operation-store";
import type { Connection, Operation, Run } from "./run-types";

/** Only the same live connection, consent and unchanged stored operation may be checkpointed. */
export function approvalCheckpointConnection(
  stored: Run,
  live: Run,
  baseline: Run,
  connection: Connection,
  evidence: Operation<"uncertain">,
) {
  const origin = originOf(connection);
  const target = connectionAt(stored, origin);
  const base = connectionAt(baseline, origin);
  const id = evidence.operation_id;
  if (!target || !base || !sameOperationConsent(connection, target))
    return undefined;
  const previous = storedOperation(target, id);
  if (
    !operationActionable(stored, target, evidence) ||
    !isDeepStrictEqual(previous, storedOperation(base, id)) ||
    !isDeepStrictEqual(
      operationAccounts(target, id),
      operationAccounts(base, id),
    )
  )
    return undefined;
  if (
    previous?.state === "uncertain" &&
    (!isDeepStrictEqual(previous.approval, evidence.approval) ||
      !isDeepStrictEqual(previous.request, evidence.request))
  )
    return undefined;
  const accounts = operationAccounts(connection, id);
  // A retry already has durable evidence, possibly with disclosure taken
  // back. For a first send, don't introduce old-account words after a reset.
  if (
    previous?.state !== "uncertain" &&
    (retiredAction(target, id) ||
      revisionUnavailable(target, id, evidence.revision) ||
      accounts.some(
        (account) =>
          !sameOperationConsent(
            connectionAt(live, account),
            connectionAt(stored, account),
          ),
      ))
  )
    return undefined;
  return target;
}

/** Apply only the approval delta, never the unfinished turn or its credentials. */
export function keepApprovalEvidence(
  connection: Connection,
  evidence: Operation<"uncertain">,
  accounts: readonly string[],
) {
  const id = evidence.operation_id;
  connection.operations = { ...connection.operations, [id]: evidence };
  if (accounts.length)
    connection.operationAccounts = {
      ...connection.operationAccounts,
      [id]: [...accounts],
    };
}
