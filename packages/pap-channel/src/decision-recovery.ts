import type { ProposalAction } from "./proposals.ts";

export type DecisionRecovery = "manual" | "same_approval" | "settle_only";

/** A transport failure alone does not prove dispatch or its outcome. */
export function decisionRecovery(operationState?: string): DecisionRecovery {
  return operationState === "uncertain" || operationState === "refused"
    ? "same_approval"
    : "settle_only";
}

/** The returned state must still be verified by an authoritative exact reread. */
export function decisionRecoveryState(
  recovery: DecisionRecovery,
  action: Exclude<ProposalAction, "wait">,
): "proposed" | "uncertain" | undefined {
  if (recovery === "manual")
    return action === "approve" || action === "decline"
      ? "proposed"
      : undefined;
  if (
    action === "settle" ||
    (action === "retry" && recovery === "same_approval")
  )
    return "uncertain";
}
