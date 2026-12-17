import { withOperationNotice } from "@poppy-lab/llm-adapters/operation-notice";
import type { Operation } from "./runtime";

/** What the model is told when a proposal it asked for would change nothing. */
export const unchangedResult = () => ({
  status: "no_change",
  note: "Nothing was proposed: these terms change nothing, since what they would set is already so. Don't ask for the same change again; tell the user it is already that way, or ask what they want instead.",
});

/**
 * What the model is told with terms that wait for the User. The agent's
 * own question about them follows its answer, so a question of the
 * model's in the same answer would be a second one, and the User's reply
 * could be to either: the model asks first, or asks nothing.
 */
const APPROVAL_NOTE =
  "Nothing was done. The agent asks the user right after your answer whether to approve these exact terms; your words can't approve it. Ask the user nothing in this answer, so their reply is to that question.";

/**
 * What the model is told when the operation it asked for again is still
 * `uncertain`: the terms the approval was for, never the ones offered since,
 * and that no new proposal waits.
 */
const OUTCOME_UNKNOWN_NOTE =
  "The earlier approval may have reached the Company and its outcome is unknown: the change may have been made. Nothing new was proposed, so there is nothing new to approve. Don't ask for the change again. Tell the user to retry the same approval (the Company performs it at most once), or to check with the Company and confirm the outcome on that exact approval: say what they found (done or not done). This settles it on the user's word, not the Company's confirmation.";

export const outcomeUnknown = (
  op: Operation<"uncertain">,
  includeTerms = true,
) => {
  const notice = {
    status: "outcome_unknown" as const,
    note: OUTCOME_UNKNOWN_NOTE,
  };
  return withOperationNotice(
    {
      ...notice,
      operation_id: op.operation_id,
      ...(includeTerms
        ? {
            ...(op.summary ? { summary: op.summary } : {}),
            terms: structuredClone(op.terms),
          }
        : {}),
    },
    notice,
  );
};

/** A replay is not evidence of a new proposal or of a new completion. */
export const succeededReplay = (op: Operation<"succeeded">) => ({
  status: "outcome_known",
  operation_id: op.operation_id,
  note: op.userSaid
    ? "The user already checked and said this change was done; the Company did not confirm it here. Nothing new was proposed or approved. Don't ask for the change again."
    : "The Company already performed this operation. Nothing new was proposed or approved. Don't ask for the change again.",
});

export const inactiveReplay = () => ({
  status: "not_reopened",
  note: "Nothing new was proposed or performed. These terms are not open for approval; do not ask for approval or repeat the request.",
});

export const approvalRequired = (
  op: Operation<"proposed">,
  includeTerms = true,
) => {
  const notice = { status: "approval_required", note: APPROVAL_NOTE } as const;
  return withOperationNotice(
    {
      ...notice,
      operation_id: op.operation_id,
      ...(includeTerms
        ? {
            ...(op.summary ? { summary: op.summary } : {}),
            terms: structuredClone(op.terms),
          }
        : {}),
      expires_at: op.expires_at,
    },
    notice,
  );
};
