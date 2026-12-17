import type { ProposalRef } from "./approval-question";
import { waitingProposals } from "./chat-decisions";
import { wordsAllowed } from "./operation-disclosure";
import { heldFor, withoutModel } from "./chat-answers";
import type { ChatRequest } from "./chat-body";
import { answers } from "./company-commands";
import { MAX_CONNECTIONS, originOf } from "./connections";
import type { Operation, Run } from "./runtime";

function finishedDecision(op: Operation | undefined) {
  return (
    (op?.state === "succeeded" || op?.state === "declined") &&
    op.request === undefined
  );
}

/** One exact manual card. Never widen a local review to the other proposals
 * that the shared operation_terms tool could otherwise enumerate. */
export function reviewCard(run: Run, ref: ProposalRef) {
  const open = run.asking;
  if (!open || !("approve" in open) || open.which || open.approve.length !== 1)
    return;
  const asked = open.approve[0]!;
  if (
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

/** The account action can finish a card outside chat. The next read may
 * consume its obsolete prompt, never a choice or a different revision. */
function answeredPrompt(run: Run) {
  const open = run.asking;
  if (!open || !("approve" in open) || open.which || open.approve.length !== 1)
    return false;
  const ref = open.approve[0]!;
  const matches = run.connections.filter((c) => originOf(c) === ref.company);
  const ops = matches.length === 1 && matches[0]!.operations;
  if (!ops || !Object.hasOwn(ops, ref.proposal)) return false;
  const op = ops[ref.proposal];
  return (
    op?.operation_id === ref.proposal &&
    op.revision === ref.revision &&
    finishedDecision(op)
  );
}

/** Only an explicit local review can keep an open approval question. */
export function supportsNativeRead(
  request: ChatRequest,
  run: Run,
  mode: ProposalRef | "continue" | "idle" = "idle",
): boolean {
  const review = typeof mode === "object" ? mode : undefined;
  const { body } = request;
  if (
    request.provider !== "openai-compatible" ||
    !request.modelConfig.apiKey ||
    request.direct ||
    body.answer !== undefined ||
    body.url !== undefined
  )
    return false;
  if (
    (review
      ? !reviewCard(run, review)
      : run.asking && !(mode === "continue" && answeredPrompt(run))) ||
    run.removing ||
    run.waiting !== undefined ||
    run.displacedApprovals?.length ||
    run.former?.length
  )
    return false;
  if (
    run.connections.some(
      (c) =>
        c.auth ||
        c.resume ||
        c.conversation ||
        // Retained outcomes are not pending work. Contact still requires
        // the plan's own selection, capability and dispatch checks.
        (!review &&
          Object.values(c.operations ?? {}).some(
            (op) => mode !== "continue" || !finishedDecision(op),
          )),
    )
  )
    return false;
  return (
    body.company === undefined ||
    run.connections.some((c) => originOf(c) === body.company)
  );
}

/** A navigation turn cannot even open, refresh, or consume a pending question. */
export function taskNavigationIdle(run: Run, allowFinished = false) {
  return (
    !run.archived &&
    !run.asking &&
    !run.removing &&
    run.waiting === undefined &&
    !run.displacedApprovals?.length &&
    !run.former?.length &&
    !run.connections.some(
      (c) =>
        c.auth ||
        c.resume ||
        c.conversation ||
        Object.values(c.operations ?? {}).some(
          (op) => !allowFinished || !finishedDecision(op),
        ),
    )
  );
}

export function supportsTaskNavigation(
  request: ChatRequest,
  run: Run,
  allowFinished = false,
) {
  // Only text, model settings and a locale hint are meaningful here.
  return (
    supportsNativeRead(request, run, allowFinished ? "continue" : "idle") &&
    taskNavigationIdle(run, allowFinished) &&
    Object.keys(request.body).every((key) =>
      ["message", "provider", "apiKey", "model", "language"].includes(key),
    )
  );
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
