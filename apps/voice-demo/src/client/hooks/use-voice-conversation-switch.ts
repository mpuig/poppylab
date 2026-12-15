import { abortable } from "@poppy-lab/pap-channel";
import { useCallback, useEffect, useEffectEvent } from "react";
import type { Account, ConversationState } from "../../shared/types.ts";
import type { VoiceConversationCoordinator } from "../lib/voice-conversation-coordinator.ts";
import type { PoppyExternalClient } from "../lib/poppy-client.ts";
import type {
  VoiceClientRef,
  HandleSessionError,
  VoiceErrorSink,
} from "../lib/voice-coordinator-types.ts";

export function useVoiceConversationSwitch({
  account,
  verifiedAccountRef,
  clientRef,
  coordinator,
  isVoiceRunning,
  pendingConversationSwitch,
  clearConversation,
  setConversation,
  setVoiceStarting,
  startVoice,
  micMuted,
  setErrorBanner,
  handleSessionError,
}: {
  account: Account | null;
  verifiedAccountRef: { current: Account | null };
  clientRef: VoiceClientRef;
  coordinator: VoiceConversationCoordinator;
  isVoiceRunning: () => boolean;
  pendingConversationSwitch: { current: { resumeVoice: boolean } | null };
  clearConversation: () => void;
  setConversation: (state: ConversationState) => void;
  setVoiceStarting: (starting: boolean) => void;
  startVoice: (muted?: boolean) => Promise<void>;
  micMuted: boolean;
  setErrorBanner: VoiceErrorSink;
  handleSessionError: HandleSessionError;
}) {
  const { channel } = coordinator;
  const replaceConversation = useCallback(
    async (
      load: (
        client: PoppyExternalClient,
        signal: AbortSignal,
      ) => Promise<ConversationState>,
      fallbackError: string,
    ) => {
      const client = clientRef.current;
      if (!client || !verifiedAccountRef.current) return;
      const resumeVoice =
        isVoiceRunning() ||
        pendingConversationSwitch.current?.resumeVoice === true;
      pendingConversationSwitch.current = { resumeVoice };
      channel.switchConversation();
      clearConversation();
      setErrorBanner(null);
      setVoiceStarting(true);
      const attempt = channel.beginReplacement();
      try {
        const conv = await abortable(attempt.signal, () =>
          load(client, attempt.signal),
        );
        if (!attempt.commit(conv.id, conv.active ? "open" : "ended")) return;
        setConversation(conv);
        // Only reconnect once speech can be routed to the new conversation.
        pendingConversationSwitch.current = null;
        if (resumeVoice && conv.active) void startVoice(micMuted);
        else setVoiceStarting(false);
      } catch (err) {
        handleSessionError(err, client);
        if (!attempt.isCurrent()) return;
        pendingConversationSwitch.current = null;
        setVoiceStarting(false);
        setErrorBanner(err instanceof Error ? err.message : fallbackError);
      } finally {
        attempt.cancel();
      }
    },
    [
      channel,
      handleSessionError,
      micMuted,
      setConversation,
      startVoice,
      clearConversation,
      clientRef,
      verifiedAccountRef,
      isVoiceRunning,
      pendingConversationSwitch,
      setVoiceStarting,
      setErrorBanner,
    ],
  );

  const handleOpenPendingConversation = (convId: string) => {
    if (coordinator.state?.id === convId) return;
    return replaceConversation(
      (client, signal) => client.getConversation(convId, signal),
      "Could not load conversation.",
    );
  };

  const startFreshConversation = (companyUrl?: string) =>
    replaceConversation(
      (client, signal) => client.startConversation(companyUrl, signal),
      "Could not start conversation.",
    );

  const startInitialConversation = useEffectEvent(() => {
    if (!coordinator.state && !pendingConversationSwitch.current)
      void startFreshConversation();
  });

  // Auto-start once per authenticated session, not when switching conversations.
  useEffect(() => {
    if (account && verifiedAccountRef.current === account)
      startInitialConversation();
  }, [account]);

  return { handleOpenPendingConversation, startFreshConversation };
}
