import { useCallback } from "react";
import type { VoiceConversationCoordinator } from "../lib/voice-conversation-coordinator.ts";
import type {
  VoiceTurnState,
  VoiceClientRef,
  VoiceLanguageRef,
  HandleSessionError,
} from "../lib/voice-coordinator-types.ts";

import type {
  Answer,
  ConversationState,
  ModelChoice,
  SignInLink,
} from "../../shared/types.ts";
import type { PoppyExternalClient } from "../lib/poppy-client.ts";
import { signInContinuation } from "../lib/signin-continuation.ts";
import {
  canChooseAnswer,
  canSendConversationMessage,
  canStartCompanySignIn,
  hasPendingProposal,
} from "../lib/voice-approval.ts";
import { REVIEW_PENDING } from "../lib/voice-tool-messages.ts";

export function useVoiceTurns({
  coordinator,
  conversation,
  clientRef,
  languageRef,
  buildModelChoice,
  handleSessionError,
  turn,
}: {
  coordinator: VoiceConversationCoordinator;
  conversation: ConversationState | null;
  clientRef: VoiceClientRef;
  languageRef: VoiceLanguageRef;
  buildModelChoice: () => ModelChoice;
  handleSessionError: HandleSessionError;
  turn: Pick<
    VoiceTurnState,
    "setPendingSignIn" | "setTurnBusy" | "setErrorBanner" | "setStreamingText"
  >;
}) {
  const { channel, enqueueMutation } = coordinator;
  const { setPendingSignIn, setTurnBusy, setErrorBanner, setStreamingText } =
    turn;
  const openSignIn = useCallback(
    (client: PoppyExternalClient, link: SignInLink) => {
      setPendingSignIn(link);
      window.open(
        client.resolveSignInUrl(link.url),
        "_blank",
        "noopener,noreferrer",
      );
    },
    [setPendingSignIn],
  );

  const runAnswerChoice = useCallback(
    async (convId: string, answer: Answer, continuationKey?: string) => {
      const client = clientRef.current;
      const canChoose = () =>
        canChooseAnswer(coordinator.state, convId, answer);
      if (!client || !canChoose()) return;
      const current = channel.conversation.isCurrent;
      setTurnBusy(true);
      setErrorBanner(null);
      setStreamingText("");
      try {
        const model = buildModelChoice();
        const result = await enqueueMutation(async (signal) => {
          if (!current() || !canChoose()) return;
          if (continuationKey) {
            const view = coordinator.state;
            const offer = signInContinuation(view);
            if (
              offer?.key !== continuationKey ||
              !coordinator.continuation?.claim(offer, {
                signedIn:
                  view?.companies
                    .filter((c) => c.signedIn && !c.accessLost)
                    .map((c) => c.origin) ?? [],
                pendingProposal: hasPendingProposal(view),
              })
            )
              return;
          }
          return client.answerChoiceStream(
            convId,
            { answer, model, language: languageRef.current },
            (ev) => {
              if (current() && !signal.aborted && ev.type === "message.delta")
                setStreamingText((prev) => prev + ev.text);
            },
            signal,
          );
        });
        if (!current() || !coordinator.state?.active || !result) return;
        if (result.signIn) openSignIn(client, result.signIn);
      } catch (err) {
        handleSessionError(err, client);
        if (current())
          setErrorBanner(
            err instanceof Error ? err.message : "Could not send answer.",
          );
      } finally {
        if (current()) {
          setStreamingText("");
          setTurnBusy(false);
        }
      }
    },
    [
      buildModelChoice,
      clientRef,
      coordinator,
      languageRef,
      setTurnBusy,
      setErrorBanner,
      setStreamingText,
      enqueueMutation,
      channel,
      handleSessionError,
      openSignIn,
    ],
  );

  const handleSendText = useCallback(
    async (text: string) => {
      const clean = text.trim();
      const client = clientRef.current;
      const activeConv = coordinator.state;
      if (!clean || !client || !activeConv?.active) return;
      const current = channel.conversation.isCurrent;
      setTurnBusy(true);
      setErrorBanner(null);
      setStreamingText("");
      try {
        const model = buildModelChoice();
        const result = await enqueueMutation(async (signal) => {
          if (!current()) return;
          if (!canSendConversationMessage(coordinator.state, activeConv.id))
            throw new Error(REVIEW_PENDING);
          return client.sendMessageStream(
            activeConv.id,
            { text: clean, model, language: languageRef.current },
            (ev) => {
              if (current() && !signal.aborted && ev.type === "message.delta")
                setStreamingText((prev) => prev + ev.text);
            },
            signal,
          );
        });
        if (current() && result?.signIn) openSignIn(client, result.signIn);
      } catch (err) {
        handleSessionError(err, client);
        if (current())
          setErrorBanner(
            err instanceof Error ? err.message : "Could not send message.",
          );
      } finally {
        if (current()) {
          setStreamingText("");
          setTurnBusy(false);
        }
      }
    },
    [
      buildModelChoice,
      clientRef,
      coordinator,
      languageRef,
      setTurnBusy,
      setErrorBanner,
      setStreamingText,
      enqueueMutation,
      channel,
      handleSessionError,
      openSignIn,
    ],
  );
  const handleCompanySignIn = async (companyOrigin: string) => {
    const client = clientRef.current;
    if (!client || !conversation) return;
    const { id } = conversation;
    const canSignIn = () =>
      canStartCompanySignIn(coordinator.state, id, companyOrigin);
    if (!canSignIn()) return;
    const scope = channel.conversation;
    setErrorBanner(null);
    try {
      const link = await scope.enqueue((signal) => {
        if (canSignIn())
          return client.startSignIn(id, companyOrigin, "read", signal);
      });
      if (scope.isCurrent() && link) openSignIn(client, link);
    } catch (err) {
      handleSessionError(err, client);
      if (scope.isCurrent())
        setErrorBanner(
          err instanceof Error ? err.message : "Could not start sign-in.",
        );
    }
  };

  return { openSignIn, runAnswerChoice, handleSendText, handleCompanySignIn };
}
