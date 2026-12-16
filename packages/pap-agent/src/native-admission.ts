import type { ProposalRef } from "./approval-question";
import type { ChatInput } from "./chat";
import type { ChatRequest } from "./chat-body";
import { supportsNativeRead } from "./chat-model-policy";
import {
  currentSelection,
  takePreparation,
  type NativeSelection,
  type NativePreparation,
  type Preparation,
} from "./native-workspace";
import type { Held } from "./runs";

/** A turn-local ceiling, never a serialized grant. Only the last two variants
 * can carry a single-use outbound proposal capability. No variant can approve. */
export type NativePlan = Readonly<
  {
    window: "extended" | undefined;
  } & (
    | { kind: "local" }
    | { kind: "read"; target: string | NativeSelection }
    | { kind: "review"; target: NativeSelection; review: ProposalRef }
    | { kind: "prepare"; target: NativeSelection; preparation: Preparation }
    | {
        kind: "revise";
        target: NativeSelection;
        preparation: Preparation;
        review: ProposalRef;
      }
  )
>;

export type NativeInput = ChatInput & {
  nativeRead?: true | NativeSelection;
  nativeReview?: ProposalRef;
  nativePrepare?: NativePreparation;
  nativeWindow?: "extended";
};

/** Snapshot internal inputs before reading the body. An absent request uses
 * ordinary chat; a refused request must never silently fall through to it. */
export function captureNative(input: NativeInput) {
  const {
    nativePrepare: ticket,
    nativeRead: read,
    nativeWindow: window,
  } = input;
  const explicit =
    input.nativeReview === undefined
      ? undefined
      : Object.freeze({ ...input.nativeReview });
  if (
    ticket === undefined &&
    read === undefined &&
    window === undefined &&
    !explicit
  )
    return;
  const preparation = ticket && takePreparation(ticket);
  const selection = ticket?.selection ?? (read === true ? undefined : read);
  const review = preparation?.revision?.ref ?? explicit;
  return (request: ChatRequest, held: Held | undefined): NativePlan | null => {
    const { body } = request;
    if (
      !held ||
      !supportsNativeRead(request, held.run, review) ||
      (selection !== undefined &&
        (!currentSelection(selection, held) ||
          (body.company !== undefined &&
            body.company !== selection.company))) ||
      (review && (!selection || review.company !== selection.company))
    )
      return null;
    if (ticket !== undefined) {
      if (
        !preparation ||
        !preparation.current() ||
        preparation.message !== request.written ||
        !selection ||
        read !== undefined ||
        explicit !== undefined ||
        body.noDecisions === true
      )
        return null;
      return review
        ? Object.freeze({
            kind: "revise",
            target: selection,
            review,
            preparation,
            window,
          })
        : Object.freeze({
            kind: "prepare",
            target: selection,
            preparation,
            window,
          });
    }
    if (read === undefined) return null;
    if (review && selection)
      return Object.freeze({
        kind: "review",
        target: selection,
        review,
        window,
      });
    const target = selection ?? body.company;
    return target === undefined
      ? Object.freeze({ kind: "local", window })
      : Object.freeze({ kind: "read", target, window });
  };
}
