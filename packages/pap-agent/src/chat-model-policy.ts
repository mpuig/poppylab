import type { ProposalRef } from "./approval-question";
import { waitingProposals } from "./chat-decisions";
import { soleApproval } from "./operation-policy";
import { wordsAllowed } from "./operation-disclosure";
import { heldFor, withoutModel } from "./chat-answers";
import type { ChatRequest } from "./chat-body";
import { answers } from "./company-commands";
import { MAX_CONNECTIONS, originOf } from "./connections";
import type { Run } from "./runtime";
import {
  answeredCard,
  finishedDecision,
  noPendingReadWork,
} from "./read-continuity";

/** One exact manual card. Never widen a local review to the other proposals
 * that the shared operation_terms tool could otherwise enumerate. */
export function reviewCard(run: Run, ref: ProposalRef) {
  const asked = soleApproval(run.asking);
  if (
    !asked ||
    asked.company !== ref.company ||
    asked.proposal !== ref.proposal ||
    asked.revision !== ref.revision
  )
    return;
  if (
    run.connections.reduce(
      (n, c) =>
        n +
        Object.values(c.operations ?? {}).filter((op) => !finishedDecision(op))
          .length,
      0,
    ) !== 1
  )
    return;
  const card = waitingProposals(run)[0];
  if (!card) return;
  const { connection, op } = card;
  if (
    originOf(connection) === ref.company &&
    op.operation_id === ref.proposal &&
    op.revision === ref.revision &&
    op.tapOnly &&
    op.requiresHumanApproval &&
    wordsAllowed(connection, op, [ref.company]) &&
    // Only complete small records, well below the adapter's 16k output cut.
    JSON.stringify(op.terms).length <= 4000
  )
    return card;
}

/** Only reads can consume a matching question already settled outside chat. */
export function canContinueRead(run: Run) {
  return (!run.asking || !!answeredCard(run)) && noPendingReadWork(run, true);
}

/** Only an exact local review can keep an open approval question. */
export function supportsNativeRead(
  request: ChatRequest,
  run: Run,
  mode: ProposalRef | "continue" | "idle" = "idle",
  serverKey = false,
): boolean {
  const review = typeof mode === "object" ? mode : undefined;
  const { body } = request;
  if (
    request.provider !== "openai-compatible" ||
    (!request.modelConfig.apiKey && !serverKey) ||
    request.direct ||
    body.answer !== undefined ||
    body.url !== undefined
  )
    return false;
  if (
    body.company !== undefined &&
    !run.connections.some((c) => originOf(c) === body.company)
  )
    return false;
  if (review)
    return !!reviewCard(run, review) && noPendingReadWork(run, false, true);
  return mode === "continue"
    ? canContinueRead(run)
    : !run.asking && noPendingReadWork(run, false);
}

/** A navigation turn cannot even open, refresh, or consume a pending question. */
function navigationBlocked(run: Run) {
  return run.archived || run.asking;
}

export function taskNavigationIdle(run: Run, allowFinished = false) {
  return !navigationBlocked(run) && noPendingReadWork(run, allowFinished);
}

/** An idle navigation ceiling excludes even retained decision outcomes. */
export function nativeLocalCeiling(
  request: ChatRequest,
  run: Run,
  serverKey = false,
) {
  if (!supportsNativeRead(request, run, "continue", serverKey)) return;
  // Only text, model settings and a locale hint are meaningful for navigation.
  if (
    navigationBlocked(run) ||
    Object.keys(request.body).some(
      (key) =>
        !["message", "provider", "apiKey", "model", "language"].includes(key),
    )
  )
    return "read";
  return run.connections.some((c) => Object.keys(c.operations ?? {}).length)
    ? "navigation"
    : "idle";
}

type ModelUse =
  | "action-only"
  | "scripted-example"
  | "model"
  // The decision still goes through if free-model admission is refused.
  | "decision-continuation";

/** Which part of a checked request may use a model after the run is held. */
export function modelUseFor(
  request: ChatRequest,
  run: Run,
  open: Run["asking"],
): ModelUse {
  if (request.direct) return "action-only";
  const { pressed } = request;
  if (!pressed) return withoutModel(request) ? "scripted-example" : "model";
  if ("approve" in pressed || "decline" in pressed || "signout" in pressed)
    return heldFor(run, open) ? "decision-continuation" : "action-only";
  if ("company" in pressed || "together" in pressed)
    return run.waiting ? "model" : "action-only";
  if ("resume" in pressed) return "model";
  if ("connect" in pressed)
    return open &&
      "connect" in open &&
      open.connect.asked &&
      originOf({ url: pressed.connect }) ===
        originOf({ url: open.connect.company })
      ? "model"
      : "action-only";
  const removing = run.removing;
  if ("remove" in pressed)
    return removing && answers(removing, pressed.remove) && removing.rest
      ? "model"
      : "action-only";
  if ("swap" in pressed)
    return (pressed.swap.remove !== undefined ||
      run.connections.length < MAX_CONNECTIONS) &&
      removing?.connect &&
      removing.rest &&
      originOf({ url: removing.connect }) ===
        originOf({ url: pressed.swap.connect })
      ? "model"
      : "action-only";
  return "action-only";
}
