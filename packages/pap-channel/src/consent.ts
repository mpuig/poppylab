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
type ResumeAnswer = { resume: string; resumeId?: string };
// Match the agent's wire contract without importing server code into the channel.
const waitId =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** At most one dispatch per explicit go-on offer, within the conversation that supplied it. */
export class ConsentContinuation {
  private readonly claimed = new Set<string>();

  constructor(private readonly scope: ConversationWork) {}

  claim(
    offer: ContinuationOffer | undefined,
    readiness: { signedIn: readonly string[]; pendingProposal: boolean },
  ): ResumeAnswer | undefined {
    if (
      !this.scope.isCurrent() ||
      this.scope.phase !== "open" ||
      readiness.pendingProposal ||
      !offer?.key
    )
      return;
    const answer = offer.answer;
    if (
      !answer ||
      typeof answer !== "object" ||
      !Object.hasOwn(answer, "resume") ||
      Object.keys(answer).some((key) => key !== "resume" && key !== "resumeId")
    )
      return;
    const resume = (answer as { resume: unknown }).resume;
    if (
      typeof resume !== "string" ||
      !resume ||
      !readiness.signedIn.includes(resume)
    )
      return;
    const id = (answer as { resumeId?: unknown }).resumeId;
    if (
      "resumeId" in answer &&
      (!Object.hasOwn(answer, "resumeId") ||
        typeof id !== "string" ||
        !waitId.test(id))
    )
      return;
    // The same wait may be repeated in another snapshot with a new message ID.
    const key = id ? `wait:${id}` : `legacy:${offer.key}`;
    if (this.claimed.has(key)) return;
    this.claimed.add(key);
    return answer as ResumeAnswer;
  }
}
