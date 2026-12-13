import { heldFor, withoutModel } from "./chat-answers";
import type { ChatRequest } from "./chat-body";
import { answers } from "./company-commands";
import { MAX_CONNECTIONS, originOf } from "./connections";
import type { Run } from "./runtime";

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
