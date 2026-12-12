import React, { useState } from "react";
import { X, RefreshCw } from "lucide-react";
import type {
  ElevenLabsVoice,
  ModelProvider,
  VoiceMode,
} from "../../shared/types.ts";
import type { Copy } from "../lib/i18n.ts";

export type AppSettings = {
  target: string;
  voiceMode: VoiceMode;
  realtimeVoice: string;
  useJev: boolean;
  elevenLabsApiKey: string;
  voiceId: string;
  ttsModelId: string;
  modelProvider: ModelProvider;
  modelApiKey: string;
  modelName: string;
  vadSensitivity: number;
  rememberKeys: boolean;
};

type SettingsDrawerProps = {
  open: boolean;
  copy: Copy;
  settings: AppSettings;
  allowedTargets: string[];
  hasServerElevenLabsKey: boolean;
  hasServerJevKey: boolean;
  voices: ElevenLabsVoice[];
  loadingVoices: boolean;
  voicesError: string | null;
  onClose: () => void;
  onLoadVoices: (apiKey: string) => void;
  onSave: (next: AppSettings) => void;
};

const DEFAULT_VOICES: ElevenLabsVoice[] = [
  { voice_id: "gD1IexrzCvsXPHUuT0s3", name: "Sara Martin (Español)" },
  { voice_id: "Nh2zY9kknu6z4pZy6FhD", name: "David Martin (Español)" },
  { voice_id: "FGY2WhTYpPnrIDTdsKH5", name: "Laura (Multilingüe)" },
  { voice_id: "EXAVITQu4vr4xnSDxMaL", name: "Sarah (English / Multilingüe)" },
  { voice_id: "XB0fDUnXU5powFXDhCwa", name: "Charlotte (Multilingüe)" },
];

export function SettingsDrawer({
  open,
  copy,
  settings,
  allowedTargets,
  hasServerElevenLabsKey,
  hasServerJevKey,
  voices,
  loadingVoices,
  voicesError,
  onClose,
  onLoadVoices,
  onSave,
}: SettingsDrawerProps): React.JSX.Element | null {
  const [draft, setDraft] = useState<AppSettings>(settings);

  React.useEffect(() => {
    if (open) setDraft(settings);
  }, [open, settings]);

  if (!open) return null;

  const voiceOptions = voices.length > 0 ? voices : DEFAULT_VOICES;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onSave(draft);
    onClose();
  };

  return (
    <div className="drawer-backdrop" onClick={onClose}>
      <aside
        className="drawer-panel"
        onClick={(e) => e.stopPropagation()}
        aria-label={copy.settingsTitle}
      >
        <div className="drawer-header">
          <h2>{copy.settingsTitle}</h2>
          <button
            type="button"
            className="icon-btn"
            onClick={onClose}
            aria-label={copy.close}
          >
            <X size={18} />
          </button>
        </div>

        <form className="drawer-body" onSubmit={handleSubmit}>
          <section className="settings-section">
            <h3>{copy.sectionPoppy}</h3>
            <div className="field-group">
              <label className="field-label" htmlFor="set-target">
                {copy.targetServer}
              </label>
              <select
                id="set-target"
                className="input"
                value={draft.target}
                onChange={(e) => setDraft({ ...draft, target: e.target.value })}
              >
                {allowedTargets.map((origin) => (
                  <option key={origin} value={origin}>
                    {origin}
                  </option>
                ))}
              </select>
            </div>
          </section>

          <section className="settings-section">
            <h3>Modo de voz</h3>
            <div className="field-group">
              <label className="field-label" htmlFor="set-voice-mode">
                Motor de voz
              </label>
              <select
                id="set-voice-mode"
                className="input"
                value={draft.voiceMode}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    voiceMode: e.target.value as VoiceMode,
                  })
                }
              >
                <option value="realtime">
                  Full-Duplex WebRTC (OpenAI gpt-realtime · recomendado)
                </option>
                <option value="elevenlabs">
                  ElevenLabs Realtime STT + PCM TTS
                </option>
              </select>
            </div>

            {draft.voiceMode === "realtime" && (
              <div className="field-group">
                <label className="field-label" htmlFor="set-rt-voice">
                  Voz Full-Duplex
                </label>
                <select
                  id="set-rt-voice"
                  className="input"
                  value={draft.realtimeVoice}
                  onChange={(e) =>
                    setDraft({ ...draft, realtimeVoice: e.target.value })
                  }
                >
                  <option value="marin">Marin (natural, recomendada)</option>
                  <option value="cedar">Cedar (cálida, masculina)</option>
                  <option value="coral">Coral (expresiva)</option>
                  <option value="sage">Sage (clara)</option>
                  <option value="shimmer">Shimmer (suave)</option>
                </select>
              </div>
            )}

            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={draft.useJev && hasServerJevKey}
                disabled={!hasServerJevKey}
                onChange={(e) =>
                  setDraft({ ...draft, useJev: e.target.checked })
                }
              />
              <span>
                Activar Jev (System One: fin de turno semántico y guardrail de
                aprobaciones)
              </span>
            </label>
            <p className="field-hint">
              {hasServerJevKey
                ? "TYPESAFE_API_KEY detectada en .env.local."
                : "Añade TYPESAFE_API_KEY en apps/voice-demo/.env.local para habilitar Jev."}
            </p>
          </section>

          <section className="settings-section">
            <h3>{copy.sectionElevenLabs}</h3>
            <div className="field-group">
              <label className="field-label" htmlFor="set-el-key">
                {copy.elevenLabsKeyLabel}
              </label>
              <input
                id="set-el-key"
                className="input mono"
                type="password"
                value={draft.elevenLabsApiKey}
                onChange={(e) =>
                  setDraft({ ...draft, elevenLabsApiKey: e.target.value })
                }
                placeholder="sk_…"
              />
              {hasServerElevenLabsKey && (
                <p className="field-hint">{copy.serverKeyConfigured}</p>
              )}
            </div>

            <div className="field-group">
              <div className="field-label-row">
                <label className="field-label" htmlFor="set-voice">
                  {copy.voiceLabel}
                </label>
                <button
                  type="button"
                  className="link-btn"
                  disabled={loadingVoices}
                  onClick={() => onLoadVoices(draft.elevenLabsApiKey)}
                >
                  <RefreshCw
                    size={13}
                    className={loadingVoices ? "spin" : ""}
                  />
                  {copy.loadVoices}
                </button>
              </div>
              <select
                id="set-voice"
                className="input"
                value={draft.voiceId}
                onChange={(e) =>
                  setDraft({ ...draft, voiceId: e.target.value })
                }
              >
                {voiceOptions.map((v) => (
                  <option key={v.voice_id} value={v.voice_id}>
                    {v.name}
                  </option>
                ))}
              </select>
              {voicesError && <p className="field-error">{voicesError}</p>}
            </div>

            <div className="field-group">
              <label className="field-label" htmlFor="set-tts-model">
                {copy.ttsModelLabel}
              </label>
              <select
                id="set-tts-model"
                className="input"
                value={draft.ttsModelId}
                onChange={(e) =>
                  setDraft({ ...draft, ttsModelId: e.target.value })
                }
              >
                <option value="eleven_flash_v2_5">
                  eleven_flash_v2_5 (Low latency · 32 languages)
                </option>
                <option value="eleven_multilingual_v2">
                  eleven_multilingual_v2 (High expressiveness)
                </option>
              </select>
            </div>
          </section>

          <section className="settings-section">
            <h3>{copy.sectionModel}</h3>
            <div className="field-group">
              <label className="field-label" htmlFor="set-provider">
                {copy.providerLabel}
              </label>
              <select
                id="set-provider"
                className="input"
                value={draft.modelProvider}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    modelProvider: e.target.value as ModelProvider,
                  })
                }
              >
                <option value="openai-compatible">
                  OpenAI / OpenAI-compatible
                </option>
                <option value="anthropic">Anthropic (Claude)</option>
                <option value="demo">Demo mode (scripted, no key)</option>
              </select>
            </div>

            {draft.modelProvider !== "demo" && (
              <>
                <div className="field-group">
                  <label className="field-label" htmlFor="set-model-key">
                    {copy.modelApiKeyLabel}
                  </label>
                  <input
                    id="set-model-key"
                    className="input mono"
                    type="password"
                    value={draft.modelApiKey}
                    onChange={(e) =>
                      setDraft({ ...draft, modelApiKey: e.target.value })
                    }
                    placeholder={
                      draft.modelProvider === "anthropic" ? "sk-ant-…" : "sk-…"
                    }
                  />
                </div>
                <div className="field-group">
                  <label className="field-label" htmlFor="set-model-name">
                    {copy.modelNameLabel}
                  </label>
                  <input
                    id="set-model-name"
                    className="input mono"
                    type="text"
                    value={draft.modelName}
                    onChange={(e) =>
                      setDraft({ ...draft, modelName: e.target.value })
                    }
                    placeholder={
                      draft.modelProvider === "anthropic"
                        ? "claude-sonnet-4-5"
                        : "gpt-4o-mini"
                    }
                  />
                </div>
              </>
            )}

            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={draft.rememberKeys}
                onChange={(e) =>
                  setDraft({ ...draft, rememberKeys: e.target.checked })
                }
              />
              <span>{copy.rememberKeysLabel}</span>
            </label>
          </section>

          <section className="settings-section">
            <h3>{copy.sectionVad}</h3>
            <div className="field-group">
              <div className="field-label-row">
                <label className="field-label" htmlFor="set-vad">
                  {copy.vadSensitivityLabel}
                </label>
                <span className="mono-pill">
                  {Math.round(draft.vadSensitivity * 100)}%
                </span>
              </div>
              <input
                id="set-vad"
                type="range"
                min={0.1}
                max={0.95}
                step={0.05}
                value={draft.vadSensitivity}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    vadSensitivity: Number(e.target.value),
                  })
                }
              />
            </div>
          </section>

          <div className="drawer-footer">
            <button
              type="button"
              className="btn btn-secondary"
              onClick={onClose}
            >
              {copy.close}
            </button>
            <button type="submit" className="btn btn-primary">
              {copy.saveSettings}
            </button>
          </div>
        </form>
      </aside>
    </div>
  );
}
