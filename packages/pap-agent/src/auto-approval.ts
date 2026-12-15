import { agentName } from "./agent";
import type { ReviewOperation } from "./operation-presentation";
import {
  coveredBy,
  formatLimit,
  notCovered,
  type Approval,
  type Instruction,
} from "./standing-instructions";

/** At most this many automatic approvals an hour per Company. */
export const MAX_PER_HOUR = 5;
/** And no more than this many times the limit in total over that hour. */
export const BUDGET_FACTOR = 3;
const HOUR = 3_600_000;

/** Which of the hour's two limits holds a covered change back. */
export type Allowance = "count" | "total";

/**
 * Why the hour's allowance leaves a covered change to the User, as the end
 * of a sentence. The page and the server say it in these words.
 */
export const allowanceReason = (held: Allowance, instruction: Instruction) =>
  held === "count"
    ? `it already approved ${MAX_PER_HOUR} changes in the last hour`
    : `with this change it would approve more than ${BUDGET_FACTOR} times your limit (${formatLimit({ ...instruction, maxCents: instruction.maxCents * BUDGET_FACTOR })}) within an hour`;

/**
 * What a standing instruction does now, only while signed in and idle. It
 * approves an operation only when the fixed check covers its exact terms
 * and the hour's count and total allow it, and tries each revision once
 * (`decided` remembers it). A waiting operation it leaves to the User is
 * `left`, with the reason its card gives: the terms aren't covered, or the
 * hour's `allowance` is used up. Each reason is given once. The server
 * keeps it with the operation (`notApplied`), so a reload doesn't say what
 * the terms lack again. An operation whose agent approval the Company
 * declined or answered with new terms stays for the User too, and the
 * account route wrote its line then. `leftToUser` says why in every case.
 */
export type AutoDecision =
  | { kind: "approve"; op: ReviewOperation; covered: string; cents: number }
  | {
      kind: "left";
      op: ReviewOperation;
      reason: string;
      /** The hour's limit that holds it back; none when it isn't covered. */
      allowance?: Allowance;
    };

export function nextAutoApproval(input: {
  operations: ReviewOperation[];
  instruction: Instruction | undefined;
  signedIn: boolean;
  busy: boolean;
  decided: Set<string>;
  /** Approvals this rule made recently, for the hour's allowance. */
  recent?: Approval[];
  now?: number;
}): AutoDecision | null {
  const { operations, instruction, signedIn, busy, decided } = input;
  if (!signedIn || busy || !instruction) return null;
  const now = input.now ?? Date.now();
  const live = (input.recent ?? []).filter((a) => a.at > now - HOUR);
  let uncovered: (AutoDecision & { kind: "left" }) | undefined;
  for (const op of operations) {
    const key = `${op.operation_id}:${op.revision}`;
    if (decided.has(key)) continue;
    // The Company declined an agent approval for it, or answered one with
    // new terms (§5): the User decides now. `decided` is lost on a reload;
    // this is not.
    if (op.agentDeclined || op.agentSuperseded || op.requiresHumanApproval)
      continue;
    const covered = coveredBy(op, instruction, now);
    if (!covered) {
      const reason = notCovered(op, instruction, now);
      if (
        !uncovered &&
        reason &&
        op.notApplied !== reason &&
        !decided.has(`${key}:${reason}`)
      )
        uncovered = { kind: "left", op, reason };
      continue;
    }
    decided.add(key);
    const spent = live.reduce((sum, a) => sum + a.cents, 0);
    const allowance: Allowance | undefined =
      live.length >= MAX_PER_HOUR
        ? "count"
        : spent + covered.cents > instruction.maxCents * BUDGET_FACTOR
          ? "total"
          : undefined;
    if (allowance)
      return {
        kind: "left",
        op,
        reason: allowanceReason(allowance, instruction),
        allowance,
      };
    return { kind: "approve", op, covered: covered.text, cents: covered.cents };
  }
  // Nothing to approve: say why the first one not covered is left. Its
  // revision isn't marked as decided, since a limit the User raises may
  // still cover it; only this reason is, so it is given once.
  if (uncovered)
    decided.add(
      `${uncovered.op.operation_id}:${uncovered.op.revision}:${uncovered.reason}`,
    );
  return uncovered ?? null;
}

/**
 * Why a waiting operation was left to the User although they wrote a
 * standing instruction, as the end of a sentence that begins "Your standing
 * instruction did not apply:". In the order `nextAutoApproval` decides: the
 * Company declined Iris's approval for it or answered it with new terms,
 * the terms are not covered, or the hour's allowance was used up (`held`,
 * the reason `nextAutoApproval` gave for this revision). Null when there is
 * nothing to explain: no instruction, an operation that no longer waits, or
 * one the instruction is about to approve.
 */
export function leftToUser(
  op: ReviewOperation,
  instruction: Instruction | undefined,
  company: string,
  held?: string,
  now = Date.now(),
): string | null {
  if (
    !instruction ||
    op.state !== "proposed" ||
    !(Date.parse(op.expires_at) > now)
  )
    return null;
  if (op.tapOnly)
    return `Review and decide on the proposal from ${company} yourself`;
  if (op.requiresHumanApproval)
    return `${company} declined your earlier approval and needs a new decision from you`;
  if (op.agentDeclined)
    return `${company} declined the approval ${agentName()} sent on it`;
  if (op.agentSuperseded)
    return `${company} answered the approval ${agentName()} sent on it with new terms`;
  return notCovered(op, instruction, now) ?? held ?? null;
}

/**
 * How the account route answered an approval sent on a standing
 * instruction: its status and the operation it returned, or `lost` when no
 * answer came back (the approval may still have reached the Company).
 */
export type ApprovalAnswer =
  { status: number; operation?: ReviewOperation | undefined } | "lost";

/**
 * Whether that approval uses up the hour's allowance. One the Company
 * performed on Iris's approval does. So does one whose outcome is unknown,
 * because it may have been performed and the allowance bounds what is: no
 * answer, the route's 502 for a lost Company response, or its 429 while the
 * Company is still performing (the page can't tell that from Poppy's own
 * rate limit). An answer that says nothing was performed doesn't: not
 * covered, declined or refused by the Company, new terms, expired.
 */
export function usesAllowance(answer: ApprovalAnswer) {
  if (answer === "lost") return true;
  if (answer.operation?.state === "succeeded")
    return answer.operation.approvedBy?.approver === "agent";
  return answer.status === 429 || answer.status >= 500;
}
