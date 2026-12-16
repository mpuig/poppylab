import { conversationLanguage } from "../../shared/conversation-language.ts";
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
import {
  withDecisionReadback,
  type PoppyExternalClient,
  type PoppyApiError,
} from "./poppy-client.ts";
import type { VoiceToolCall } from "./voice-tools.ts";
import {
  canDecideProposal,
  canSendConversationMessage,
  canStartCompanySignIn,
  explicitApprovalPhrase,
  explicitDeclinePhrase,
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

type CompanyTarget = { name: string; origin: string; url: string };

function resolveCompany(
  hint: string,
  connected: ConversationState["companies"],
  offered: OfferedCompany[],
) {
  const query = hint.toLowerCase();
  // Canonical spelling belongs to display names only, never to origin IDs.
  const nameKey = (name: string) => name.toLowerCase().normalize("NFC");
  const wanted = nameKey(hint);
  const candidates = [
    ...connected,
    ...offered.flatMap(({ name, url }) => {
      try {
        return [{ name, url, origin: new URL(url).origin }];
      } catch {
        return [];
      }
    }),
  ];
  const matchPriority: ((candidate: CompanyTarget) => boolean)[] = [
    ({ origin, url }) =>
      origin.toLowerCase() === query || url.toLowerCase() === query,
    ({ name }) => nameKey(name) === wanted,
    ({ name }) => nameKey(name).includes(wanted),
  ];
  for (const matches of matchPriority) {
    const byOrigin = new Map<string, CompanyTarget>();
    for (const candidate of candidates) {
      if (matches(candidate) && !byOrigin.has(candidate.origin))
        byOrigin.set(candidate.origin, candidate);
    }
    if (byOrigin.size > 0) return [...byOrigin.values()];
  }
  return [];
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
  const companyHint =
    typeof args.company === "string" ? args.company.trim() : "";
  const clarifyCompany = ():
    | { target: CompanyTarget; clarification?: never }
    | { target?: never; clarification: Record<string, unknown> } => {
    const candidates = companyHint
      ? resolveCompany(
          companyHint,
          activeConv?.companies ?? [],
          companiesCatalogRef.current,
        )
      : [];
    const [target] = candidates;
    if (target && candidates.length === 1) return { target };
    return {
      clarification: finishStep("error", {
        ok: false,
        needs_clarification: true,
        error: candidates.length
          ? "More than one Company matches. Ask the user for the full name or origin."
          : "No Company matched. Ask the user for the full name or origin.",
        companies: candidates.map(({ name, origin }) => ({ name, origin })),
      }),
    };
  };
  const unavailableCompany = () =>
    finishStep("error", {
      ok: false,
      error:
        "That Company is not connected in this conversation. Ask the user to connect it first.",
    });

  if (name === "ask_poppy_agent") {
    const requestText =
      typeof args.request === "string" ? args.request.trim() : "";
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
      let companyOrigin: string | undefined;
      if (args.company !== undefined) {
        const { target, clarification } = clarifyCompany();
        if (!target) return clarification;
        if (activeConv.companies.length === 0) {
          activeConv = await startToolConversation(target.url);
          if (!activeConv || !current()) return interrupted;
        }
        if (!activeConv.companies.some((c) => c.origin === target.origin))
          return unavailableCompany();
        companyOrigin = target.origin;
      }

      setTurnBusy(true);
      const convId = activeConv.id;
      const result = await enqueueMutation(async (signal) => {
        if (!current()) return;
        if (!canSendConversationMessage(coordinator.state, convId))
          throw new Error(REVIEW_PENDING);
        if (
          companyOrigin &&
          !coordinator.state?.companies.some((c) => c.origin === companyOrigin)
        )
          throw new Error("The requested Company is no longer connected.");
        const model = buildModelChoice();
        return client.sendMessageStream(
          convId,
          {
            text: requestText,
            // Realtime supplies this text, not the User's decision transcript.
            noDecisions: true,
            ...(companyOrigin ? { company: companyOrigin } : {}),
            model,
            language: conversationLanguage(args.language, languageRef.current),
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
            signedIn: c.signedIn && !c.accessLost,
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
      let failed: PoppyApiError | undefined;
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
          const spokenPhraseLanguage =
            languageRef.current === "es" ? "es" : "en";
          rejection = finishStep("error", {
            ok: false,
            needs_confirmation: true,
            message:
              decision === "approve"
                ? `Ask the user to say “${explicitApprovalPhrase(pending, spokenPhraseLanguage)}” or use the proposal card.`
                : `Ask the user to say “${explicitDeclinePhrase(spokenPhraseLanguage)}” or use the proposal card.`,
          });
          return;
        }
        const decisionResult = await withDecisionReadback(() =>
          client.decideProposal(
            convId,
            pending.id,
            {
              company: pending.company.origin,
              revision: pending.revision,
              decision,
            },
            signal,
          ),
        );
        failed = decisionResult.error;
        return decisionResult;
      }, context.signal);
      if (!current()) return interrupted;
      if (failed) throw failed;
      if (!res || !("proposal" in res)) return rejection ?? interrupted;
      if (res.proposal.informational)
        return finishStep("done", { ok: true, state: res.proposal.state });
      return finishStep("done", {
        ok: true,
        state: res.proposal.state,
        result: res.proposal.result ?? res.proposal.spoken,
      });
    } catch (err) {
      handleSessionError(err, client);
      if (!current()) return interrupted;
      const error =
        err instanceof Error ? err.message : "Proposal decision failed.";
      setErrorBanner(error);
      return finishStep("error", { ok: false, error });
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
      const access = args.access === "write" ? "write" : "read";
      const { target, clarification } = clarifyCompany();
      if (!target) return clarification;
      const { origin } = target;
      if (!activeConv.companies.some((c) => c.origin === origin)) {
        activeConv = await startToolConversation(target.url);
        if (!activeConv || !current()) return interrupted;
      }
      const targetCompany = activeConv.companies.find(
        (c) => c.origin === origin,
      );
      if (!targetCompany) return unavailableCompany();
      const convId = activeConv.id;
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
