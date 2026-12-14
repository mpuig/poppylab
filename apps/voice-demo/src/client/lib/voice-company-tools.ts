import type {
  ConversationState,
  ModelChoice,
  OfferedCompany,
  SignInLink,
} from "../../shared/types.ts";
import { composeAbortSignals } from "@poppy-lab/pap-channel";
import type { VoiceConversationCoordinator } from "./voice-conversation-coordinator.ts";
import type {
  VoiceSettingsRef,
  VoiceLanguageRef,
  VoiceTurnState,
} from "./voice-coordinator-types.ts";
import type { PoppyExternalClient } from "./poppy-client.ts";
import type { VoiceToolCall } from "./voice-tools.ts";
import {
  canDecideProposal,
  canSendConversationMessage,
  canStartCompanySignIn,
  explicitApprovalPhrase,
  hasPendingProposal,
  pendingProposals,
  pendingVoiceProposal,
  proposalKey,
  proposalRef,
  voiceDecisionProblem,
} from "./voice-approval.ts";
import { REVIEW_PENDING, TAP_TO_DECIDE } from "./voice-tool-messages.ts";

export interface VoiceCompanyToolPorts {
  coordinator: VoiceConversationCoordinator;
  settingsRef: VoiceSettingsRef;
  languageRef: VoiceLanguageRef;
  companiesCatalogRef: { current: OfferedCompany[] };
  buildModelChoice: () => ModelChoice;
  openSignIn: (client: PoppyExternalClient, link: SignInLink) => void;
  turn: Pick<VoiceTurnState, "setTurnBusy" | "setErrorBanner">;
}

export async function runCompanyTool(
  name: string,
  call: VoiceToolCall,
  ports: VoiceCompanyToolPorts,
  startToolConversation: (
    company: string,
  ) => Promise<ConversationState | undefined>,
) {
  const {
    client,
    args,
    context,
    current,
    currentConversation,
    interrupted,
    updateStepProgress,
    finishStep,
    handleSessionError,
  } = call;
  const {
    coordinator,
    settingsRef,
    languageRef,
    companiesCatalogRef,
    buildModelChoice,
    openSignIn,
  } = ports;
  const { setTurnBusy, setErrorBanner } = ports.turn;
  const { channel, enqueueMutation } = coordinator;
  const requireTap = () => {
    if (!current()) return interrupted;
    setErrorBanner(TAP_TO_DECIDE);
    return finishStep("error", {
      ok: false,
      requires_tap: true,
      message: TAP_TO_DECIDE,
    });
  };
  if (name === "ask_poppy_agent" && hasPendingProposal(coordinator.state)) {
    return finishStep("error", {
      ok: false,
      requires_tap: true,
      message: REVIEW_PENDING,
    });
  }
  if (name === "decide_proposal" && !coordinator.state) return requireTap();
  let activeConv = coordinator.state ?? undefined;

  if (name === "ask_poppy_agent") {
    const requestText =
      typeof args.request === "string" ? args.request.trim() : "";
    const companyHint =
      typeof args.company === "string" ? args.company.trim() : "";
    if (!requestText) {
      return finishStep("error", {
        ok: false,
        error: "request is required.",
      });
    }

    if (!activeConv?.active)
      return finishStep("error", {
        ok: false,
        error: "No active Poppy conversation.",
      });

    try {
      // Resolve company origin if a company name was given
      let companyOrigin: string | undefined;
      if (companyHint) {
        const lower = companyHint.toLowerCase();
        const match = activeConv.companies.find(
          (c) =>
            c.name.toLowerCase().includes(lower) ||
            c.origin.toLowerCase() === lower,
        );
        if (match) {
          companyOrigin = match.origin;
        } else if (activeConv.companies.length === 0) {
          const offered = companiesCatalogRef.current.find(
            (o) =>
              o.name.toLowerCase().includes(lower) ||
              o.url.toLowerCase() === lower,
          );
          if (offered) {
            activeConv = await startToolConversation(offered.url);
            if (!activeConv || !current()) return interrupted;
            companyOrigin = offered.url;
          }
        }
      }

      setTurnBusy(true);
      const convId = activeConv.id;
      const result = await enqueueMutation(async (signal) => {
        if (!current()) return;
        if (!canSendConversationMessage(coordinator.state, convId))
          throw new Error(REVIEW_PENDING);
        const model = buildModelChoice();
        return client.sendMessageStream(
          convId,
          {
            text: requestText,
            ...(companyOrigin ? { company: companyOrigin } : {}),
            model,
            language: languageRef.current,
          },
          (ev) => {
            if (ev.type === "message.delta" && ev.text.trim()) {
              updateStepProgress(ev.text);
            }
          },
          signal,
        );
      }, context.signal);
      if (!current() || !result) return interrupted;
      if (result.signIn) openSignIn(client, result.signIn);

      const agentReplies = result.messages
        .filter((m) => m.from === "agent")
        .map((m) => m.spoken || m.text);
      const nestedSteps = result.messages
        .flatMap((m) => m.steps ?? [])
        .map((s) => s.text)
        .filter(Boolean);
      const waiting = pendingProposals(coordinator.state).map((p) => ({
        id: p.id,
        company: p.company.name,
        spoken: p.spoken,
        terms: p.terms,
      }));
      const needsSignIn = result.messages.some((m) =>
        m.choices?.some((ch) => "signin" in ch.answer),
      );

      return finishStep(
        "done",
        {
          ok: true,
          reply: agentReplies.join(" "),
          signInOpened: Boolean(result.signIn),
          needsSignIn,
          pendingProposals: waiting,
          companies: result.state.companies.map((c) => ({
            name: c.name,
            signedIn: c.signedIn,
          })),
        },
        { nestedSteps },
      );
    } catch (err) {
      handleSessionError(err, client);
      return finishStep("error", {
        ok: false,
        error: err instanceof Error ? err.message : "Poppy tool call failed.",
      });
    } finally {
      if (currentConversation()) setTurnBusy(false);
    }
  }

  if (name === "decide_proposal") {
    const decision =
      args.decision === "approve" || args.decision === "decline"
        ? args.decision
        : null;
    if (!decision) {
      return finishStep("error", { ok: false, error: "Invalid decision." });
    }
    const pending = pendingVoiceProposal(activeConv ?? null);
    if (
      !activeConv ||
      !pending ||
      !context.proposalKey ||
      proposalKey(activeConv) !== context.proposalKey
    )
      return requireTap();
    const convId = activeConv.id;
    const settingsAtCheck = settingsRef.current;
    const decisionCurrent = () =>
      current() &&
      context.transcriptFresh() &&
      proposalKey(coordinator.state) === context.proposalKey &&
      settingsRef.current.useJev === settingsAtCheck.useJev &&
      settingsRef.current.jevApiKey === settingsAtCheck.jevApiKey;
    setTurnBusy(true);
    try {
      let rejection: Record<string, unknown> | undefined;
      const res = await enqueueMutation(async (signal) => {
        if (!current()) return;
        const problem = await voiceDecisionProblem({
          proposal: pending,
          decision,
          text: context.takeTranscript(),
          current: decisionCurrent,
          useJev: settingsAtCheck.useJev,
          jevKey: settingsAtCheck.jevApiKey,
        });
        if (!current()) return;
        if (
          problem === "tap" ||
          !decisionCurrent() ||
          !canDecideProposal(
            coordinator.state,
            convId,
            proposalRef(pending),
            decision,
          )
        ) {
          rejection = requireTap();
          return;
        }
        if (problem === "explicit") {
          rejection = finishStep("error", {
            ok: false,
            needs_confirmation: true,
            message:
              decision === "approve"
                ? `Ask the user to say “${explicitApprovalPhrase(pending, languageRef.current)}” or use the proposal card.`
                : "Ask the user to say ‘decline this proposal’ or ‘rechazo esta propuesta’, or use the proposal card.",
          });
          return;
        }
        return client.decideProposal(
          convId,
          pending.id,
          {
            company: pending.company.origin,
            revision: pending.revision,
            decision,
          },
          signal,
        );
      }, context.signal);
      if (!current()) return interrupted;
      if (!res) return rejection ?? interrupted;
      return finishStep("done", {
        ok: true,
        state: res.proposal.state,
        result: res.proposal.result ?? res.proposal.spoken,
      });
    } catch (err) {
      handleSessionError(err, client);
      return finishStep("error", {
        ok: false,
        error: err instanceof Error ? err.message : "Proposal decision failed.",
      });
    } finally {
      if (currentConversation()) setTurnBusy(false);
    }
  }

  if (name === "open_company_signin") {
    if (!activeConv?.active)
      return finishStep("error", {
        ok: false,
        error: "No active Poppy conversation.",
      });
    try {
      const companyHint =
        typeof args.company === "string" ? args.company.trim() : "";
      const access = args.access === "write" ? "write" : "read";
      const lower = companyHint.toLowerCase();

      let targetCompany = activeConv.companies.find(
        (c) =>
          !lower ||
          c.name.toLowerCase().includes(lower) ||
          c.origin.toLowerCase() === lower,
      );

      if (!targetCompany && lower) {
        const offered = companiesCatalogRef.current.find(
          (o) =>
            o.name.toLowerCase().includes(lower) ||
            o.url.toLowerCase() === lower,
        );
        if (offered) {
          activeConv = await startToolConversation(offered.url);
          if (!activeConv || !current()) return interrupted;
          targetCompany = activeConv.companies[0];
        }
      }

      if (!targetCompany) {
        return finishStep("error", {
          ok: false,
          error: "No matching connected Company found for sign-in.",
        });
      }

      const convId = activeConv.id;
      const origin = targetCompany.origin;
      const link = await channel.conversation.enqueue(async (signal) => {
        if (
          !current() ||
          !canStartCompanySignIn(coordinator.state, convId, origin)
        )
          return;
        const joined = composeAbortSignals([signal, context.signal]);
        try {
          return await client.startSignIn(
            convId,
            origin,
            access,
            joined.signal,
          );
        } finally {
          joined.dispose();
        }
      });
      if (!current() || !link) return interrupted;
      openSignIn(client, link);
      return finishStep("done", {
        ok: true,
        company: targetCompany.name,
        access,
        message:
          "One-time sign-in tab opened. Wait for the user to finish signing in.",
      });
    } catch (err) {
      handleSessionError(err, client);
      return finishStep("error", {
        ok: false,
        error: err instanceof Error ? err.message : "Could not start sign-in.",
      });
    }
  }

  return finishStep("error", { ok: false, error: `Unknown tool: ${name}` });
}
