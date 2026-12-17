import {
  canDecideProposal as canDecideChannelProposal,
  findProposal,
  isPendingProposal,
  type ProposalAction,
  type ProposalPresence,
} from "@poppy-lab/pap-channel";
export { findProposal, proposalRef } from "@poppy-lab/pap-channel";
import type {
  AgentEvent,
  Answer,
  ConversationState,
  Proposal,
  ProposalRef,
} from "../../shared/types.ts";
import { VOICE_APPROVAL_MAX_CHARS } from "../../shared/voice-approval.ts";
import { checkJev } from "./jev.ts";

const DEMO_JUNIPER = "https://grocery-demo.poppylab.dev";
const DAYS = {
  Tuesday: "martes",
  Thursday: "jueves",
  Saturday: "sábado",
} as const;

export function withVoiceProposalExpiry(event: AgentEvent): AgentEvent {
  // The stream can announce expiry without rewriting the wire snapshot.
  // Honor the server's clock even if the device still sees time remaining.
  return event.type === "proposal.expired" &&
    event.proposal.state === "proposed"
    ? { ...event, proposal: { ...event.proposal, state: "expired" } }
    : event;
}

export function proposalStateAt(p: Proposal, now: number): Proposal["state"] {
  // An unknown outcome represents an approval already sent, not terms waiting.
  return p.state === "proposed" && !isPendingProposal(p, now)
    ? "expired"
    : p.state;
}

export function pendingProposals(
  state: ConversationState | null,
  now = Date.now(),
): Proposal[] {
  return state?.active
    ? state.proposals.filter(
        (p) => !p.informational && isPendingProposal(p, now),
      )
    : [];
}

export function pendingVoiceProposal(
  state: ConversationState | null,
  now = Date.now(),
): Proposal | undefined {
  const pending = pendingProposals(state, now);
  return pending.length === 1 ? pending[0] : undefined;
}

function proposalPresence(
  state: ConversationState | null,
  proposal: Proposal | undefined,
): ProposalPresence {
  if (proposal?.informational) return "removed";
  if (
    state?.companies.some(
      (company) => company.origin === proposal?.company.origin,
    )
  ) {
    // A legacy view can list unmarked former uncertainties beside a new
    // connection. A marked former record distinguishes the current records.
    if (
      proposal?.state === "uncertain" &&
      state.removed.some((c) => c.origin === proposal.company.origin) &&
      !state.proposals.some(
        (p) => p.informational && p.company.origin === proposal.company.origin,
      )
    )
      return "unknown";
    return "active";
  }
  return state?.removed.some(
    (company) => company.origin === proposal?.company.origin,
  )
    ? "removed"
    : "unknown";
}

export function canDecideProposal(
  state: ConversationState | null,
  id: string,
  ref: ProposalRef,
  decision: ProposalAction,
  now = Date.now(),
): boolean {
  const proposals = state?.proposals ?? [];
  return canDecideChannelProposal(
    state,
    id,
    proposals,
    ref,
    proposalPresence(state, findProposal(proposals, ref)),
    decision,
    now,
  );
}

export function canChooseAnswer(
  state: ConversationState | null,
  id: string,
  answer: Answer,
  now = Date.now(),
): boolean {
  if (!state?.active || state.id !== id) return false;
  if ("message" in answer) return canSendConversationMessage(state, id);
  const ref =
    "approve" in answer
      ? answer.approve
      : "decline" in answer
        ? answer.decline
        : "wait" in answer
          ? answer.wait
          : undefined;
  if (!ref) return true;
  return canDecideProposal(state, id, ref, "wait", now);
}

export function proposalKey(
  state: ConversationState | null,
): string | undefined {
  const p = pendingVoiceProposal(state);
  // A restriction arriving during verification invalidates the old utterance.
  return (
    p &&
    JSON.stringify([
      state?.id,
      p.company.origin,
      p.id,
      p.revision,
      p.tapOnly === true,
    ])
  );
}

export function hasPendingProposal(state: ConversationState | null): boolean {
  return pendingProposals(state).length > 0;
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
    p.tapOnly === undefined &&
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

export function canUseVoiceApproval(p: Proposal): boolean {
  const spoken = p.spoken.trim();
  return (
    spoken.length > 0 &&
    spoken.length <= VOICE_APPROVAL_MAX_CHARS &&
    isVoiceApprovalEligible(p)
  );
}

export function explicitDeclinePhrase(language: "en" | "es"): string {
  return language === "es" ? "Rechazo esta propuesta" : "Decline this proposal";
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
    !canUseVoiceApproval(proposal)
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

export function canStartCompanySignIn(
  state: ConversationState | null,
  id: string,
  origin: string,
): boolean {
  return (
    !!state?.active &&
    state.id === id &&
    state.companies.some((c) => c.origin === origin)
  );
}
