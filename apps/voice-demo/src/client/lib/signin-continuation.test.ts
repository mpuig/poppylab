import { describe, expect, it } from "vitest";
import type { AgentMessage, ConversationState } from "../../shared/types.ts";
import {
  newSignInContinuation,
  signInContinuation,
} from "./signin-continuation.ts";

const company = { origin: "https://company.example", name: "Company" };
const answer = { resume: company.origin };
const message: AgentMessage = {
  from: "agent",
  company,
  text: "Continue reading after sign-in.",
  choices: [{ label: "Continue", answer }],
};
const before: ConversationState = {
  id: "conversation",
  active: true,
  companies: [],
  removed: [],
  messages: [],
  proposals: [],
};

describe("sign-in continuation", () => {
  it("runs only an explicit resume goOn, not a choice or a sign-in notification", () => {
    expect(newSignInContinuation(before, before)).toBeUndefined();
    expect(
      newSignInContinuation(before, { ...before, messages: [message] }),
    ).toBeUndefined();
    expect(
      newSignInContinuation(before, {
        ...before,
        messages: [{ ...message, goOn: { connect: company.origin } }],
      }),
    ).toBeUndefined();
    expect(
      newSignInContinuation(before, {
        ...before,
        messages: [{ ...message, goOn: answer }],
      })?.answer,
    ).toEqual(answer);
  });

  it("does not repeat an already observed continuation on a duplicate event or snapshot", () => {
    const after = { ...before, messages: [{ ...message, goOn: answer }] };
    expect(newSignInContinuation(after, { ...after })).toBeUndefined();
    expect(
      newSignInContinuation(after, {
        ...after,
        messages: [...after.messages, ...after.messages],
      }),
    ).toBeUndefined();
    expect(signInContinuation({ ...after, active: false })).toBeUndefined();
    expect(
      signInContinuation({ ...after, messages: [...after.messages, message] }),
    ).toBeUndefined();
  });

  it("distinguishes two waits with identical words at the same company", () => {
    const offer = (resumeId: string, choiceId = resumeId) => ({
      ...before,
      messages: [
        {
          ...message,
          goOn: { ...answer, resumeId },
          choices: [
            { label: "Continue", answer: { ...answer, resumeId: choiceId } },
          ],
        },
      ],
    });
    expect(signInContinuation(offer("first", "next"))).toBeUndefined();
    expect(
      newSignInContinuation(offer("first"), offer("next"))?.answer,
    ).toEqual({ ...answer, resumeId: "next" });
    expect(newSignInContinuation(offer("next"), offer("next"))).toBeUndefined();
  });

  it("does not continue around a pending proposal", () => {
    const after = { ...before, messages: [{ ...message, goOn: answer }] };
    const blocked: ConversationState = {
      ...after,
      proposals: [
        {
          id: "approval",
          revision: "1",
          company,
          state: "proposed",
          spoken: "Review the exact terms.",
          terms: {},
          expiresAt: "2030-01-01",
        },
      ],
    };
    expect(newSignInContinuation(before, blocked)).toBeUndefined();
    expect(signInContinuation(blocked)).toBeUndefined();
    expect(newSignInContinuation(blocked, after)).toBeUndefined();
  });
});
