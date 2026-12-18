/**
 * Iris's questions as the page has them: the one open, the sign-in a
 * button opens, the answer to send at once after a sign-in, and the
 * buttons still worth pressing. The page reads nothing of what the User
 * types: the server's reading does, so a typed yes to a sign-in comes
 * back with the sign-in's page and its button (`signIn`). Plain data.
 */
import type { ProposalRef } from "@poppy-lab/pap-agent/ui";
import type { Choice, Message } from "./companies";
import type { CompanyState } from "./company-state";

/** A sign-in the page opens: at a Company, for read or change access. */
export type SignIn = { company: string; access: "read" | "write" };

/**
 * Iris's question, while it is the last thing said: its buttons. It is
 * Iris's own line when the chat's answer brings it, and an answer of
 * Iris's when it comes from the server's history (after a sign-in
 * completes, or a reload); both are the same question.
 */
export function openQuestion(messages: readonly Message[] | undefined) {
  const last = messages?.at(-1);
  return (last?.role === "Own" || last?.role === "Agent") &&
    last.choices?.length
    ? last.choices
    : undefined;
}

/** An explicit decision names one exact revision. */
export function decisionRef(
  answer: Choice["answer"] | undefined,
): ProposalRef | undefined {
  return proposalRef(answer?.approve ?? answer?.decline);
}

export function proposalRef(ref: unknown): ProposalRef | undefined {
  if (!ref || typeof ref !== "object") return;
  const { company, proposal, revision } = ref as Partial<ProposalRef>;
  if (
    typeof company === "string" &&
    typeof proposal === "string" &&
    typeof revision === "string"
  )
    return { company, proposal, revision };
}

/** The sign-in a button opens, if it is a sign-in button. */
export function signInOf(choice: Pick<Choice, "answer">): SignIn | undefined {
  const asked = choice.answer.signin as Partial<SignIn> | undefined;
  return asked &&
    typeof asked.company === "string" &&
    (asked.access === "read" || asked.access === "write")
    ? { company: asked.company, access: asked.access }
    : undefined;
}

/**
 * Whether a button's turn may ask the model, and so carries the free
 * model's browser-check token: a request asked again (the one that
 * waited for a Company to be chosen, or for a sign-in), and a decision
 * (approve, decline, sign out), which goes on with a typed message that
 * waited for it when there is one. The page can't tell cheaply whether
 * one waits, so a decision always carries it. A demo example's button
 * runs its own plan, and any other button only does what it says.
 */
export function choiceMayAskModel(answer: Choice["answer"]) {
  if ("message" in answer) return false;
  return (
    "company" in answer ||
    "resume" in answer ||
    "approve" in answer ||
    "decline" in answer ||
    "signout" in answer
  );
}

/**
 * The answer to send at once after a sign-in completes: Iris said it goes
 * on with a read the User asked for (`goOn.auto`), as the last thing said,
 * with its button still there. Nothing otherwise: a change still asks.
 */
export function autoGoOn(history: unknown): Choice["answer"] | undefined {
  if (!Array.isArray(history)) return undefined;
  const last: unknown = history.at(-1);
  if (!last || typeof last !== "object") return undefined;
  const entry = last as {
    role?: unknown;
    goOn?: { auto?: unknown };
    choices?: Choice[];
  };
  if (entry.role !== "assistant" || entry.goOn?.auto !== true) return undefined;
  if (!Array.isArray(entry.choices)) return undefined;
  return entry.choices.find((c) => typeof c?.answer?.resume === "string")
    ?.answer;
}

/**
 * The buttons still worth pressing: one that decides a proposal, or
 * leaves it waiting, goes once the proposal no longer waits at that
 * revision (its card or a standing instruction decided it, or it ran out).
 */
export function liveChoices(
  choices: readonly Choice[],
  companies: readonly CompanyState[],
  now = Date.now(),
) {
  return choices.filter((choice) => {
    const ref = (choice.answer.approve ??
      choice.answer.decline ??
      choice.answer.wait) as
      { company?: string; proposal?: string; revision?: string } | undefined;
    if (!ref) return true;
    const op = companies
      .find((c) => c.origin === ref.company)
      ?.operations.find((o) => o.operation_id === ref.proposal);
    return (
      !!op &&
      op.revision === ref.revision &&
      op.state === "proposed" &&
      Date.parse(op.expires_at) > now
    );
  });
}
