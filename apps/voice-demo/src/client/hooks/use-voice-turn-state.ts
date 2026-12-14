import { useCallback, useRef, useState } from "react";
import type {
  AgentMessage,
  SignInLink,
  ToolTraceStep,
} from "../../shared/types.ts";

export function useVoiceTurnState() {
  const [realtimeMessages, setRealtimeMessages] = useState<AgentMessage[]>([]);
  const [liveTrace, setLiveTrace] = useState<ToolTraceStep[]>([]);
  const [pendingSignIn, setPendingSignIn] = useState<SignInLink | null>(null);
  const [streamingText, setStreamingText] = useState("");
  const [turnBusy, setTurnBusy] = useState(false);
  const [directoryOrigins, setDirectoryOrigins] = useState<string[]>([]);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [partialTranscript, setPartialTranscript] = useState("");
  const pendingTraceRef = useRef<ToolTraceStep[]>([]);

  const clearTrace = useCallback(() => {
    pendingTraceRef.current = [];
    setLiveTrace([]);
  }, []);
  const clearTransient = useCallback(() => {
    setPendingSignIn(null);
    setStreamingText("");
    setTurnBusy(false);
  }, []);
  const clearTurn = useCallback(() => {
    clearTransient();
    clearTrace();
    setPartialTranscript("");
  }, [clearTransient, clearTrace]);
  const clearHistory = useCallback(() => {
    setRealtimeMessages([]);
    clearTransient();
    setDirectoryOrigins([]);
    setErrorBanner(null);
  }, [clearTransient]);
  return {
    realtimeMessages,
    setRealtimeMessages,
    liveTrace,
    setLiveTrace,
    pendingTraceRef,
    clearTrace,
    pendingSignIn,
    setPendingSignIn,
    streamingText,
    setStreamingText,
    turnBusy,
    setTurnBusy,
    directoryOrigins,
    setDirectoryOrigins,
    errorBanner,
    setErrorBanner,
    partialTranscript,
    setPartialTranscript,
    clearTurn,
    clearHistory,
  };
}
