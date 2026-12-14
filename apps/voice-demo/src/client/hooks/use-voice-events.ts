import { useEffect } from "react";
import type {
  Account,
  ConversationState,
  PendingItem,
} from "../../shared/types.ts";
import type { useVoiceTurns } from "./use-voice-turns.ts";
import type { AccountReceiptSession } from "../lib/account-receipts.ts";
import type { VoiceConversationCoordinator } from "../lib/voice-conversation-coordinator.ts";
import type {
  VoiceClientRef,
  VoiceLanguageRef,
  VoiceTurnState,
} from "../lib/voice-coordinator-types.ts";
import { affectsPendingInbox } from "../lib/pending-inbox.ts";
import { newSignInContinuation } from "../lib/signin-continuation.ts";
import { repeatLocally } from "../lib/local-repeat.ts";

export function useVoiceEvents({
  account,
  verifiedAccountRef,
  conversation,
  coordinator,
  clientRef,
  receiptSessionRef,
  isVoiceRunning,
  languageRef,
  refreshPendingInbox,
  runAnswerChoice,
  setPendingSignIn,
  onConversationUnavailable,
}: {
  account: Account | null;
  verifiedAccountRef: { current: Account | null };
  conversation: ConversationState | null;
  coordinator: VoiceConversationCoordinator;
  clientRef: VoiceClientRef;
  receiptSessionRef: { current: AccountReceiptSession | null };
  isVoiceRunning: () => boolean;
  languageRef: VoiceLanguageRef;
  refreshPendingInbox: (
    defer?: boolean,
  ) => Promise<PendingItem[] | undefined> | undefined;
  runAnswerChoice: ReturnType<typeof useVoiceTurns>["runAnswerChoice"];
  setPendingSignIn: VoiceTurnState["setPendingSignIn"];
  onConversationUnavailable: () => void;
}) {
  const { channel } = coordinator;
  // Only /events advances the transcript. New pending proposals can block the queue immediately.
  const convId = conversation?.id;
  const subscribedScope = channel.conversation;
  useEffect(() => {
    const client = clientRef.current;
    if (
      !client ||
      !account ||
      verifiedAccountRef.current !== account ||
      !convId ||
      coordinator.state?.id !== convId
    )
      return;
    const scope = subscribedScope;
    const observer = coordinator.observe(scope, convId);
    if (!observer) return;
    let active = true;
    const unsubscribe = client.subscribeConversationEvents(
      convId,
      (ev) => {
        if (!active) return;
        const update = observer.receive(ev);
        if (!update) return;
        const { previous, next, authoritative } = update;
        if (
          ev.type === "state" ||
          ev.type === "messages.replaced" ||
          ev.type === "proposal.created" ||
          ev.type === "proposal.updated" ||
          ev.type === "proposal.expired" ||
          ev.type === "proposal.replaced"
        )
          void receiptSessionRef.current?.record(authoritative);
        if (affectsPendingInbox(ev)) void refreshPendingInbox(true);
        if (ev.type === "signin.completed" || ev.type === "signin.failed") {
          setPendingSignIn((link) =>
            link?.company === ev.company.origin ? null : link,
          );
          if (ev.type === "signin.completed" && isVoiceRunning()) {
            // Local speech cannot ask the model to make another tool call.
            repeatLocally(
              languageRef.current === "es"
                ? "Sesión iniciada."
                : "Sign-in complete.",
              languageRef.current,
            );
          }
        }
        const continuation = newSignInContinuation(previous, next);
        if (continuation) {
          void runAnswerChoice(convId, continuation.answer, continuation.key);
        }
      },
      scope.signal,
      () => {
        if (active && observer.unavailable()) onConversationUnavailable();
      },
    );
    return () => {
      active = false;
      unsubscribe();
    };
  }, [
    account,
    convId,
    subscribedScope,
    coordinator,
    clientRef,
    languageRef,
    isVoiceRunning,
    receiptSessionRef,
    setPendingSignIn,
    onConversationUnavailable,
    verifiedAccountRef,
    refreshPendingInbox,
    runAnswerChoice,
  ]);
}
