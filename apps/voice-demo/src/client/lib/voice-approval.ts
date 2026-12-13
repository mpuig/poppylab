import type {
  Answer,
  ConversationState,
  Proposal,
} from "../../shared/types.ts";
import { VOICE_APPROVAL_MAX_CHARS } from "../../shared/voice-approval.ts";
import { checkJev } from "./jev.ts";

const DEMO_JUNIPER = "https://grocery-demo.poppylab.dev";
const DAYS = {
  Tuesday: "martes",
  Thursday: "jueves",
  Saturday: "sábado",
} as const;

export function pendingVoiceProposal(
  state: ConversationState | null,
): Proposal | undefined {
  if (!state?.active) return undefined;
  const pending = state.proposals.filter((p) => p.state === "proposed");
  return pending.length === 1 ? pending[0] : undefined;
}

export function proposalKey(
  state: ConversationState | null,
): string | undefined {
  const p = pendingVoiceProposal(state);
  return p && JSON.stringify([state?.id, p.company.origin, p.id, p.revision]);
}

export function hasPendingProposal(state: ConversationState | null): boolean {
  return !!state?.proposals.some((p) => p.state === "proposed");
}

// Mutations can finish before /events delivers their proposal.created event.
// Never replay their transcript or overwrite a newer revision already seen on SSE.
export function includePendingProposals(
  current: ConversationState | null,
  result: ConversationState,
): ConversationState | null {
  if (!current?.active || current.id !== result.id) return current;
  const added = result.proposals.filter(
    (p) =>
      p.state === "proposed" &&
      !current.proposals.some(
        (seen) => seen.id === p.id && seen.company.origin === p.company.origin,
      ),
  );
  return added.length
    ? { ...current, proposals: [...current.proposals, ...added] }
    : current;
}

export function canSendConversationMessage(
  state: ConversationState | null,
  id: string,
): boolean {
  return state?.id === id && state.active && !hasPendingProposal(state);
}

export function canAutoContinue(
  state: ConversationState | null,
  id: string,
  answer: Answer,
): boolean {
  // Message answers can be interpreted by Iris as a proposal decision.
  return (
    canSendConversationMessage(state, id) &&
    ("connect" in answer || "resume" in answer)
  );
}

export function isVoiceApprovalEligible(p: Proposal): boolean {
  const t = p.terms;
  return (
    p.company.origin === DEMO_JUNIPER &&
    Object.keys(t).length === 7 &&
    t.kind === "delivery" &&
    t.delivery_id === "delivery_001" &&
    t.currency === "USD" &&
    t.fee_cents === 0 &&
    typeof t.delivery_version === "number" &&
    Number.isSafeInteger(t.delivery_version) &&
    t.delivery_version >= 1 &&
    typeof t.from === "string" &&
    Object.hasOwn(DAYS, t.from) &&
    typeof t.to === "string" &&
    Object.hasOwn(DAYS, t.to) &&
    t.from !== t.to
  );
}

export async function voiceDecisionProblem({
  proposal,
  decision,
  text,
  current,
  useJev,
  jevKey,
}: {
  proposal: Proposal;
  decision: "approve" | "decline";
  text: string | undefined;
  current: () => boolean;
  useJev: boolean;
  jevKey: string;
}): Promise<"tap" | "explicit" | undefined> {
  if (
    !current() ||
    !text ||
    text.trim().length > VOICE_APPROVAL_MAX_CHARS ||
    !proposal.spoken.trim() ||
    proposal.spoken.trim().length > VOICE_APPROVAL_MAX_CHARS ||
    !isVoiceApprovalEligible(proposal)
  )
    return "tap";
  const normalized = text.trim().toLowerCase().replace(/\.$/, "");
  if (decision === "decline") {
    return /^(decline (?:the|this) proposal|rechazo (?:la|esta) propuesta)$/.test(
      normalized,
    )
      ? undefined
      : "explicit";
  }
  const day = proposal.terms.to as keyof typeof DAYS;
  if (
    normalized !==
      `i approve moving my recurring delivery to ${day.toLowerCase()}` &&
    normalized !== `apruebo cambiar mi entrega recurrente al ${DAYS[day]}`
  )
    return "explicit";
  if (!useJev) return undefined;
  const verdict = await checkJev(
    "verify-approval",
    jevKey,
    {
      userText: text,
      proposalSummary: proposal.spoken,
    },
    AbortSignal.timeout(2000),
  );
  if (
    !current() ||
    verdict?.enabled !== true ||
    typeof verdict.probability !== "number" ||
    !Number.isFinite(verdict.probability) ||
    verdict.probability < 0 ||
    verdict.probability > 1 ||
    typeof verdict.approved !== "boolean" ||
    verdict.approved !== verdict.probability >= 0.82
  )
    return "tap";
  return verdict.approved ? undefined : "explicit";
}

export function explicitApprovalPhrase(
  p: Proposal,
  language: "en" | "es",
): string {
  const day = p.terms.to as keyof typeof DAYS;
  return language === "es"
    ? `Apruebo cambiar mi entrega recurrente al ${DAYS[day]}`
    : `I approve moving my recurring delivery to ${day}`;
}
