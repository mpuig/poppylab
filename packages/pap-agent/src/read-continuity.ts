import { originOf } from "./connections";
import { localNativeOrigin } from "./local-native-transport";
import { soleApproval } from "./operation-policy";
import type { Operation, Run } from "./run-types";

export function finishedDecision(op: Operation | undefined) {
  return (
    (op?.state === "succeeded" || op?.state === "declined") &&
    op.request === undefined
  );
}

/** The account action can finish a card outside chat. The next read may
 * consume its obsolete prompt, never a choice or a different revision. */
export function answeredCard(run: Run) {
  const ref = soleApproval(run.asking);
  if (!ref) return;
  const matches = run.connections.filter((c) => originOf(c) === ref.company);
  const ops = matches.length === 1 && matches[0]!.operations;
  if (!ops || !Object.hasOwn(ops, ref.proposal)) return;
  const op = ops[ref.proposal];
  if (
    op?.operation_id === ref.proposal &&
    op.revision === ref.revision &&
    finishedDecision(op)
  )
    return op;
}

export function noPendingReadWork(
  run: Run,
  allowFinished: boolean,
  review = false,
) {
  return (
    !run.removing &&
    run.waiting === undefined &&
    !run.displacedApprovals?.length &&
    !run.former?.length &&
    !run.connections.some(
      (c) =>
        c.auth ||
        c.resume ||
        (c.conversation &&
          !(
            !c.accountToken &&
            !c.companyAccount &&
            localNativeOrigin(originOf(c)) &&
            !c.conversation.direct &&
            !c.conversation.invitation
          )) ||
        // Retained outcomes are not pending work. Contact still requires
        // the plan's own selection, capability and dispatch checks.
        (!review &&
          Object.values(c.operations ?? {}).some(
            (op) => !allowFinished || !finishedDecision(op),
          )),
    )
  );
}
