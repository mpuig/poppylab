import { useCallback, useEffect, useState, useRef } from "react";
import type { ConversationState } from "../../shared/types.ts";
import { RealtimeWebRtcController } from "../lib/realtime-voice.ts";
import { checkJev } from "../lib/jev.ts";
import { VoiceLabCapture } from "../lib/voice-lab.ts";
import { pendingProposals, proposalKey } from "../lib/voice-approval.ts";
import type {
  VoiceTurnState,
  VoiceLanguageRef,
  VoiceSettingsRef,
  VoiceToolHandler,
} from "../lib/voice-coordinator-types.ts";
import type { VoiceConversationCoordinator } from "../lib/voice-conversation-coordinator.ts";

export function useVoiceRealtime({
  settingsRef,
  languageRef,
  turn,
}: {
  settingsRef: VoiceSettingsRef;
  languageRef: VoiceLanguageRef;
  turn: Pick<
    VoiceTurnState,
    | "setStreamingText"
    | "setPartialTranscript"
    | "setRealtimeMessages"
    | "setErrorBanner"
    | "pendingTraceRef"
    | "clearTrace"
  >;
}) {
  const {
    setStreamingText,
    setPartialTranscript,
    setRealtimeMessages,
    setErrorBanner,
    pendingTraceRef,
    clearTrace,
  } = turn;
  const [voiceActive, setVoiceActive] = useState(false);
  const [voiceStarting, setVoiceStarting] = useState(false);
  const [gateWaiting, setGateWaiting] = useState(false);
  const [interruption, setInterruption] = useState<"speech" | "stop" | null>(
    null,
  );
  const [labEnabled, setLabEnabled] = useState(false);
  const labCaptureRef = useRef<VoiceLabCapture | null>(null);
  const [micMuted, setMicMuted] = useState(false);
  const [capturing, setCapturing] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const realtimeRef = useRef<RealtimeWebRtcController | null>(null);
  const clearVoice = useCallback(() => {
    realtimeRef.current = null;
    setVoiceActive(false);
    setVoiceStarting(false);
    setCapturing(false);
    setSpeaking(false);
    setGateWaiting(false);
    setInterruption(null);
    setPartialTranscript("");
    setStreamingText("");
    setMicLevel(0);
    clearTrace();
  }, [clearTrace, setPartialTranscript, setStreamingText]);

  const stopVoice = useCallback(() => {
    const rt = realtimeRef.current;
    clearVoice();
    rt?.stop();
  }, [clearVoice]);
  const startVoice = useCallback(
    async (
      getConversation: () => ConversationState | null,
      handleRealtimeToolCall: VoiceToolHandler,
      muted = false,
    ) => {
      if (realtimeRef.current) return;
      setErrorBanner(null);
      window.speechSynthesis?.cancel();
      setVoiceStarting(true);
      const voiceCurrent = (): boolean => realtimeRef.current === rt;
      const rt: RealtimeWebRtcController = new RealtimeWebRtcController({
        getOpenAiKey: () =>
          settingsRef.current.modelProvider === "openai-compatible"
            ? settingsRef.current.modelApiKey
            : "",
        getLanguage: () => languageRef.current,
        getVoice: () => settingsRef.current.realtimeVoice || "marin",
        jevTurnEnd: settingsRef.current.jevTurnEnd,
        jevParallel: settingsRef.current.jevParallel,
        checkTurnEnd: async (text, signal) => {
          const result = await checkJev(
            "turn-end",
            settingsRef.current.jevApiKey,
            {
              text,
              language: languageRef.current,
            },
            signal,
          );
          return result?.enabled === true &&
            typeof result.complete === "number" &&
            Number.isFinite(result.complete) &&
            result.complete >= 0 &&
            result.complete <= 1
            ? result.complete
            : undefined;
        },
        getProposalKey: () => proposalKey(getConversation()),
        onLevel: (rms) => {
          if (voiceCurrent()) setMicLevel(rms);
        },
        onUserSpeaking: (isCap) => {
          if (!voiceCurrent()) return;
          setCapturing(isCap);
          if (isCap) setStreamingText("");
        },
        onAssistantSpeaking: (isSpk) => {
          if (voiceCurrent()) setSpeaking(isSpk);
        },
        onGateWaiting: (waiting) => {
          if (voiceCurrent()) setGateWaiting(waiting);
        },
        onInterruption: (source) => {
          if (!voiceCurrent()) return;
          setInterruption(source);
          if (source) setStreamingText("");
        },
        beginLabTurn: (mode) =>
          voiceCurrent() ? labCaptureRef.current?.beginTurn(mode) : undefined,
        onUserPartialTranscript: (text) => {
          if (voiceCurrent()) setPartialTranscript(text);
        },
        onUserTranscript: (text) => {
          if (!voiceCurrent()) return;
          setRealtimeMessages((prev) => [...prev, { from: "user", text }]);
        },
        onAssistantPartialCleared: () => {
          if (voiceCurrent()) setStreamingText("");
        },
        onAssistantDelta: (delta) => {
          if (voiceCurrent()) setStreamingText((prev) => prev + delta);
        },
        onAssistantTranscript: (text) => {
          if (!voiceCurrent()) return;
          setStreamingText("");
          const attachedTrace = pendingTraceRef.current;
          clearTrace();
          setRealtimeMessages((prev) => [
            ...prev,
            {
              from: "agent",
              text,
              ...(attachedTrace.length > 0 ? { trace: attachedTrace } : {}),
            },
          ]);
        },
        onToolCall: (name, args, context) =>
          voiceCurrent()
            ? handleRealtimeToolCall(name, args, context)
            : Promise.resolve({
                ok: false,
                error: "Voice turn was interrupted.",
              }),
        onError: (msg) => {
          if (voiceCurrent()) setErrorBanner(msg);
        },
        onTransportFailure: (msg) => {
          if (!voiceCurrent()) return;
          clearVoice();
          setErrorBanner(msg);
        },
      });

      realtimeRef.current = rt;
      try {
        rt.setMuted(muted);
        await rt.start();
        if (!voiceCurrent()) return;
        setVoiceActive(true);
        setMicMuted(muted);
        setVoiceStarting(false);
      } catch (err) {
        if (!voiceCurrent()) return;
        clearVoice();
        setErrorBanner(
          err instanceof Error ? err.message : "WebRTC Realtime failed.",
        );
      }
    },
    [
      clearVoice,
      clearTrace,
      languageRef,
      pendingTraceRef,
      setErrorBanner,
      setPartialTranscript,
      setRealtimeMessages,
      setStreamingText,
      settingsRef,
    ],
  );
  const exportLabCapture = () => {
    const capture = labCaptureRef.current;
    if (!capture) return;
    const url = URL.createObjectURL(
      new Blob([capture.exportJson()], { type: "application/json" }),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = "voice-lab-turns.json";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  };

  const resetLab = useCallback(() => {
    labCaptureRef.current = null;
    setLabEnabled(false);
  }, []);
  const changeLabEnabled = (enabled: boolean) => {
    realtimeRef.current?.discardMeasurements();
    labCaptureRef.current = enabled ? new VoiceLabCapture() : null;
    setLabEnabled(enabled);
  };
  const toggleMute = () => {
    const next = !micMuted;
    realtimeRef.current?.setMuted(next);
    setMicMuted(next);
  };
  const isVoiceRunning = useCallback(() => realtimeRef.current !== null, []);
  const disposeVoice = useCallback(() => {
    const rt = realtimeRef.current;
    realtimeRef.current = null;
    rt?.stop();
  }, []);
  const invalidateVoiceTurn = useCallback(
    () => realtimeRef.current?.invalidateTurn(),
    [],
  );
  const notifyVoice = useCallback(
    (message: string) => realtimeRef.current?.notifyEvent(message),
    [],
  );
  const updateLiveState = useCallback(
    (state: string) => realtimeRef.current?.updateLiveState(state),
    [],
  );
  const interruptVoice = () => realtimeRef.current?.interrupt();
  const { jevParallel, jevTurnEnd } = settingsRef.current;
  const voiceMode =
    realtimeRef.current?.mode ??
    (jevParallel ? "parallel" : jevTurnEnd ? "jev" : "vad");

  return {
    isVoiceRunning,
    disposeVoice,
    invalidateVoiceTurn,
    notifyVoice,
    updateLiveState,
    interruptVoice,
    voiceMode,
    voiceActive,
    voiceStarting,
    setVoiceStarting,
    gateWaiting,
    interruption,
    labEnabled,
    changeLabEnabled,
    resetLab,
    micMuted,
    toggleMute,
    capturing,
    speaking,
    micLevel,
    startVoice,
    stopVoice,
    exportLabCapture,
  };
}

export function useRealtimeLiveState(
  updateLiveState: (state: string) => void,
  coordinator: VoiceConversationCoordinator,
  conversation: ConversationState | null,
  nextProposalExpiry: number,
  voiceActive: boolean,
) {
  useEffect(() => {
    if (coordinator.state !== conversation) return;
    if (!conversation) {
      updateLiveState(
        "Connected companies: none yet.\nPending approvals: none.",
      );
      return;
    }
    const companiesLine =
      conversation.companies.length > 0
        ? `Connected companies: ${conversation.companies
            .map(
              (c) =>
                `${c.name} (${c.signedIn ? "signed in" : c.signingIn ? "signing in" : "signed out"})`,
            )
            .join(", ")}.`
        : "Connected companies: none yet.";
    const waiting = pendingProposals(conversation);
    const proposalsLine =
      waiting.length > 0
        ? `Pending approvals: ${waiting.map((p) => `${p.company.name}: ${p.spoken}`).join(" | ")}.`
        : "Pending approvals: none.";
    updateLiveState(`${companiesLine}\n${proposalsLine}`);
  }, [
    conversation,
    coordinator,
    nextProposalExpiry,
    updateLiveState,
    voiceActive,
  ]);
}
