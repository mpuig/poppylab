import {
  withDecisionReadback,
  type PoppyApiError,
} from "../lib/poppy-client.ts";
import { useEffect } from "react";
import type { VoiceConversationCoordinator } from "../lib/voice-conversation-coordinator.ts";
import type {
  VoiceTurnState,
  VoiceClientRef,
  HandleSessionError,
} from "../lib/voice-coordinator-types.ts";

import { useState } from "react";
import type { ConversationState, Proposal } from "../../shared/types.ts";
import {
  canDecideProposal,
  pendingProposals,
  proposalRef,
} from "../lib/voice-approval.ts";

export function useVoiceProposals({
  coordinator,
  conversation,
  clientRef,
  invalidateVoiceTurn,
  notifyVoice,
  handleSessionError,
  turn,
}: {
  coordinator: VoiceConversationCoordinator;
  conversation: ConversationState | null;
  clientRef: VoiceClientRef;
  invalidateVoiceTurn: () => void;
  notifyVoice: (message: string) => void;
  handleSessionError: HandleSessionError;
  turn: Pick<VoiceTurnState, "setErrorBanner" | "setTurnBusy">;
}) {
  const { channel, enqueueMutation } = coordinator;
  const { setErrorBanner, setTurnBusy } = turn;
  const [, redrawProposalClock] = useState(0);
  const proposalNow = Date.now();
  const nextProposalExpiry = pendingProposals(conversation, proposalNow).reduce(
    (next, p) => Math.min(next, Date.parse(p.expiresAt)),
    Infinity,
  );
  useEffect(() => {
    if (nextProposalExpiry === Infinity) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refreshAtExpiry = () => {
      const remaining = nextProposalExpiry - Date.now();
      if (remaining <= 0) redrawProposalClock((tick) => tick + 1);
      else
        timer = setTimeout(refreshAtExpiry, Math.min(remaining, 2_147_483_647));
    };
    refreshAtExpiry();
    return () => clearTimeout(timer);
  }, [nextProposalExpiry]);

  const handleDecideProposal = async (
    proposal: Proposal,
    decision: "approve" | "decline" | "retry" | "settle",
    outcome?: "done" | "not_done",
  ) => {
    const client = clientRef.current;
    if (!client || !conversation) return;
    const ref = proposalRef(proposal);
    const canDecide = () =>
      canDecideProposal(coordinator.state, conversation.id, ref, decision);
    if (!canDecide()) return;
    const current = channel.conversation.isCurrent;
    setTurnBusy(true);
    setErrorBanner(null);
    try {
      invalidateVoiceTurn();
      let failed: PoppyApiError | undefined;
      const res = await enqueueMutation(async (signal) => {
        if (!current() || !canDecide()) return;
        const decisionResult = await withDecisionReadback(() =>
          client.decideProposal(
            conversation.id,
            proposal.id,
            {
              company: proposal.company.origin,
              revision: proposal.revision,
              decision,
              ...(outcome ? { outcome } : {}),
            },
            signal,
          ),
        );
        failed = decisionResult.error;
        return decisionResult;
      });
      if (failed) throw failed;
      if (
        current() &&
        res &&
        "proposal" in res &&
        !res.proposal.informational &&
        res.code !== "agent_approval_declined"
      ) {
        notifyVoice(
          `The user clicked ${decision} on the ${proposal.company.name} proposal. Result: ${res.proposal.result ?? res.proposal.state}. Inform the user briefly.`,
        );
      }
    } catch (err) {
      handleSessionError(err, client);
      if (current())
        setErrorBanner(
          err instanceof Error ? err.message : "Could not submit decision.",
        );
    } finally {
      if (current()) setTurnBusy(false);
    }
  };
  return { proposalNow, nextProposalExpiry, handleDecideProposal };
}
