import type { ConversationLanguage } from "../../shared/conversation-language.ts";
import { useMemo } from "react";
import { AlertTriangle, Mic, MicOff, VolumeX } from "lucide-react";
import type {
  AgentMessage,
  Language,
  ServerConfig,
} from "../../shared/types.ts";
import type { useVoiceRealtime } from "../hooks/use-voice-realtime.ts";
import { COPY } from "../lib/i18n.ts";
import { repeatLocally } from "../lib/local-repeat.ts";
import type { VoiceMode } from "../lib/voice-lab.ts";
import { VoiceOrb, type VoicePhase } from "./VoiceOrb.tsx";
import type { AppSettings } from "./SettingsDrawer.tsx";
const VOICE_MODE_LABELS: Record<VoiceMode, string> = {
  vad: "VAD (A)",
  jev: "Jev (B)",
  parallel: "Parallel Jev (experimental)",
};

export function VoiceControls({
  voice,
  language,
  voiceLanguage,
  settings,
  serverConfig,
  hasOpenAiKey,
  realtimeMessages,
  turnBusy,
  handleToggleVoice,
  openSettings,
  setErrorBanner,
}: {
  voice: Pick<
    ReturnType<typeof useVoiceRealtime>,
    | "isVoiceRunning"
    | "interruptVoice"
    | "voiceMode"
    | "voiceActive"
    | "voiceStarting"
    | "capturing"
    | "speaking"
    | "micMuted"
    | "toggleMute"
    | "micLevel"
    | "gateWaiting"
    | "interruption"
    | "labEnabled"
    | "changeLabEnabled"
    | "exportLabCapture"
  >;
  language: Language;
  voiceLanguage: ConversationLanguage;
  settings: AppSettings;
  serverConfig: ServerConfig | null;
  hasOpenAiKey?: boolean;
  realtimeMessages: AgentMessage[];
  turnBusy: boolean;
  handleToggleVoice: () => Promise<void>;
  openSettings: () => void;
  setErrorBanner: (message: string) => void;
}) {
  const copy = COPY[language];
  const {
    isVoiceRunning,
    interruptVoice,
    voiceMode,
    voiceActive,
    voiceStarting,
    capturing,
    speaking,
    micMuted,
    toggleMute,
    micLevel,
    gateWaiting,
    interruption,
    labEnabled,
    changeLabEnabled,
    exportLabCapture,
  } = voice;
  const lastVoiceReply = useMemo(
    () =>
      realtimeMessages.filter((message) => message.from === "agent").at(-1)
        ?.text,
    [realtimeMessages],
  );
  const waitingForTurnEnd = voiceMode === "jev" && gateWaiting;
  const voicePhase: VoicePhase = useMemo(() => {
    if (!voiceActive) return "idle";
    if (micMuted) return "muted";
    if (capturing) return "capturing";
    if ((turnBusy || waitingForTurnEnd) && !speaking) return "thinking";
    if (speaking) return "speaking";
    return "listening";
  }, [voiceActive, micMuted, capturing, turnBusy, waitingForTurnEnd, speaking]);

  const voiceStatusLabel = useMemo(() => {
    switch (voicePhase) {
      case "idle":
        return copy.stateIdle;
      case "listening":
        return copy.stateListening;
      case "capturing":
        return copy.stateCapturing;
      case "thinking":
        return copy.stateThinking;
      case "speaking":
        return copy.stateSpeaking;
      case "muted":
        return copy.stateMuted;
    }
  }, [voicePhase, copy]);
  return (
    <div className="voice-card">
      <VoiceOrb
        phase={voicePhase}
        level={micLevel}
        statusLabel={voiceStatusLabel}
        onClick={() => void handleToggleVoice()}
      />

      <p className="voice-hint">{copy.voiceHint}</p>

      <div className="voice-controls">
        <button
          type="button"
          className={`btn ${voiceActive || voiceStarting ? "btn-danger-outline" : "btn-primary"}`}
          disabled={voiceStarting && !isVoiceRunning()}
          onClick={() => void handleToggleVoice()}
        >
          {voiceActive || voiceStarting ? (
            <MicOff size={16} />
          ) : (
            <Mic size={16} />
          )}
          {voiceActive
            ? copy.stopContinuous
            : voiceStarting
              ? copy.cancelVoiceStartup
              : copy.startContinuous}
        </button>

        {voiceActive && (
          <div className="voice-subcontrols">
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={toggleMute}
            >
              {micMuted ? <Mic size={14} /> : <MicOff size={14} />}
              {micMuted ? copy.unmuteMic : copy.muteMic}
            </button>
            {speaking && (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => interruptVoice()}
              >
                <VolumeX size={14} />
                {copy.interruptSpeech}
              </button>
            )}
          </div>
        )}
      </div>

      {!voiceActive && lastVoiceReply && (
        <div className="voice-subcontrols">
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={voiceStarting}
            onClick={() => {
              if (isVoiceRunning()) return;
              if (!repeatLocally(lastVoiceReply, voiceLanguage))
                setErrorBanner(
                  language === "es"
                    ? "No hay una voz local para este idioma."
                    : "No local voice is available for this language.",
                );
            }}
          >
            {language === "es" ? "Repetir localmente" : "Repeat locally"}
          </button>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => window.speechSynthesis?.cancel()}
          >
            {language === "es" ? "Detener repetición" : "Stop repeat"}
          </button>
        </div>
      )}

      <div className="voice-hint" role="status">
        {voiceActive &&
          waitingForTurnEnd &&
          (language === "es"
            ? "Jev: esperando el final del turno."
            : "Jev: waiting for the turn to finish.")}
        {voiceActive &&
          interruption === "speech" &&
          (language === "es"
            ? "Respuesta interrumpida al hablar."
            : "Reply interrupted by speech.")}
        {voiceActive &&
          interruption === "stop" &&
          (language === "es" ? "Respuesta detenida." : "Reply stopped.")}
      </div>

      <details className="voice-hint">
        <summary>
          {language === "es" ? "Laboratorio de voz" : "Voice lab"} ·{" "}
          {VOICE_MODE_LABELS[voiceMode]}
        </summary>
        <label>
          <input
            type="checkbox"
            checked={labEnabled}
            onChange={(event) => changeLabEnabled(event.target.checked)}
          />
          {language === "es"
            ? "Medir turnos localmente (sin texto ni audio)"
            : "Measure turns locally (no text or audio)"}
        </label>
        {labEnabled && (
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={exportLabCapture}
          >
            {language === "es" ? "Descargar JSON" : "Download JSON"}
          </button>
        )}
      </details>

      {!hasOpenAiKey && (
        <div className="notice-amber compact">
          <AlertTriangle size={15} />
          <div>
            <p>
              Add an OpenAI API key in Settings to enable Full-Duplex WebRTC
              voice.
            </p>
            <button type="button" className="link-btn" onClick={openSettings}>
              {copy.openSettings}
            </button>
          </div>
        </div>
      )}

      {settings.modelProvider !== "demo" &&
        !settings.modelApiKey.trim() &&
        !(
          settings.modelProvider === "openai-compatible" &&
          serverConfig?.hasServerOpenAiKey
        ) && (
          <div className="notice-amber compact">
            <AlertTriangle size={15} />
            <div>
              <p>{copy.missingModelKey}</p>
              <button type="button" className="link-btn" onClick={openSettings}>
                {copy.openSettings}
              </button>
            </div>
          </div>
        )}
    </div>
  );
}
