import type { Answer, ConversationState } from "../../shared/types.ts";
import { canAutoContinue } from "./voice-approval.ts";

function offeredSignInContinuation(state: ConversationState | null):
  | {
      answer: Answer;
      key: string;
    }
  | undefined {
  const message = state?.messages.at(-1);
  const answer = message?.goOn;
  // Only the agent's explicit read-resume instruction, never an offered choice.
  if (
    message?.from !== "agent" ||
    !answer ||
    !("resume" in answer) ||
    !message.choices?.some(
      ({ answer: choice }) =>
        "resume" in choice &&
        choice.resume === answer.resume &&
        choice.resumeId === answer.resumeId,
    )
  )
    return;
  return {
    answer,
    key: JSON.stringify([
      message.id,
      message.company?.origin,
      message.text,
      answer.resume,
      answer.resumeId,
    ]),
  };
}

export function signInContinuation(state: ConversationState | null) {
  const offered = offeredSignInContinuation(state);
  return state && offered && canAutoContinue(state, state.id, offered.answer)
    ? offered
    : undefined;
}

export function newSignInContinuation(
  previous: ConversationState | null,
  next: ConversationState | null,
) {
  const continuation = signInContinuation(next);
  return continuation?.key !== offeredSignInContinuation(previous)?.key
    ? continuation
    : undefined;
}
