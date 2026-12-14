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
export const outcomeUnknown = (
  op: Operation<"uncertain">,
  includeTerms = true,
) => ({
  status: "outcome_unknown",
  operation_id: op.operation_id,
  ...(includeTerms
    ? {
        ...(op.summary ? { summary: op.summary } : {}),
        terms: structuredClone(op.terms),
      }
    : {}),
  note: "An approval of these terms may have reached the Company and its outcome is unknown: the change may have been made. Nothing new was proposed, so there is nothing to approve: what the Company answered now doesn't say whether that approval was performed. Tell the user what is unknown and what they can do: retry the same approval, which the Company performs at most once, or check with the Company whether the change was made and say what they found, which settles it as their word. Don't ask for the change again.",
});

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
) => ({
  status: "approval_required",
  operation_id: op.operation_id,
  ...(includeTerms
    ? {
        ...(op.summary ? { summary: op.summary } : {}),
        terms: structuredClone(op.terms),
      }
    : {}),
  expires_at: op.expires_at,
  note: APPROVAL_NOTE,
});
