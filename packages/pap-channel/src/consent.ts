import type { ConversationWork } from "./lifecycle.ts";

export type ConsentBaseline = { origin: string; baseline: number };
export type ConsentObservation = {
  origin: string;
  pending: boolean;
  signedIn: boolean;
  consentVersion: number;
};

export function consentProgress(
  wait: ConsentBaseline,
  view: ConsentObservation | undefined,
  active: boolean,
): "pending" | "completed" | "not_completed" {
  if (!active || view?.origin !== wait.origin) return "not_completed";
  if (view.pending) return "pending";
  return view.signedIn &&
    Number.isSafeInteger(view.consentVersion) &&
    view.consentVersion > wait.baseline
    ? "completed"
    : "not_completed";
}

export type ContinuationOffer = { key: string; answer: unknown };

/** At most one dispatch per explicit go-on offer, within the conversation that supplied it. */
export class ConsentContinuation {
  private readonly claimed = new Set<string>();

  constructor(private readonly scope: ConversationWork) {}

  claim(
    offer: ContinuationOffer | undefined,
    readiness: { signedIn: readonly string[]; pendingProposal: boolean },
  ): { resume: string } | undefined {
    if (
      !this.scope.isCurrent() ||
      this.scope.phase !== "open" ||
      readiness.pendingProposal ||
      !offer?.key ||
      this.claimed.has(offer.key)
    )
      return;
    const answer = offer.answer;
    if (
      !answer ||
      typeof answer !== "object" ||
      !Object.hasOwn(answer, "resume") ||
      Object.keys(answer).length !== 1
    )
      return;
    const resume = (answer as { resume: unknown }).resume;
    if (
      typeof resume !== "string" ||
      !resume ||
      !readiness.signedIn.includes(resume)
    )
      return;
    this.claimed.add(offer.key);
    return answer as { resume: string };
  }
}
