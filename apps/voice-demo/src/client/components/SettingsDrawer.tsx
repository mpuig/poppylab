import React, { useState } from "react";
import { X } from "lucide-react";
import type { ModelProvider } from "../../shared/types.ts";
import type {
  VoiceCredential,
  VoiceCredentialSlot,
} from "../hooks/use-voice-preferences.ts";
import type { Copy } from "../lib/i18n.ts";

export type VoiceSettingsDraft = {
  target: string;
  realtimeVoice: string;
  useJev: boolean;
  jevTurnEnd: boolean;
  jevParallel: boolean;
  modelProvider: ModelProvider;
  modelName: string;
  credentials: Record<VoiceCredentialSlot, VoiceCredential>;
};

export type AppSettings = VoiceSettingsDraft & {
  modelApiKey: string;
  jevApiKey: string;
};

type SettingsDrawerProps = {
  open: boolean;
  copy: Copy;
  settings: AppSettings;
  allowedTargets: string[];
  hasServerOpenAiKey: boolean;
  hasServerJevKey: boolean;
  onClose: () => void;
  onSave: (next: VoiceSettingsDraft) => void;
};

export function SettingsDrawer({
  open,
  copy,
  settings,
  hasServerOpenAiKey,
  hasServerJevKey,
  onClose,
  onSave,
}: SettingsDrawerProps): React.JSX.Element | null {
  const [draft, setDraft] = useState<VoiceSettingsDraft>(settings);

  React.useEffect(() => {
    if (open) setDraft(settings);
  }, [open, settings]);

  if (!open) return null;

  const credentialField = (
    slot: VoiceCredentialSlot,
    id: string,
    label: string,
    placeholder: string,
    configured: boolean,
  ) => {
    const credential = draft.credentials[slot];
    const update = (next: VoiceCredential) =>
      setDraft((current) => ({
        ...current,
        credentials: { ...current.credentials, [slot]: next },
      }));
    return (
      <div key={slot} className="field-group">
        <label className="field-label" htmlFor={id}>
          {label}
        </label>
        <input
          id={id}
          className="input mono"
          type="password"
          autoComplete="off"
          value={credential.value}
          onChange={(e) => update({ value: e.target.value, remember: false })}
          placeholder={placeholder}
        />
        {configured && (
          <p className="field-hint">
            Configured on server (you can leave this blank).
          </p>
        )}
        <label className="checkbox-row">
          <input
            id={`${id}-remember`}
            type="checkbox"
            checked={credential.remember}
            disabled={!credential.value.trim()}
            onChange={(e) =>
              update({ ...credential, remember: e.target.checked })
            }
          />
          <span>{copy.rememberKeyLabel}</span>
        </label>
      </div>
    );
  };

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
            <h3>Full-Duplex Voice (OpenAI Realtime)</h3>
            {credentialField(
              "realtime",
              "set-realtime-key",
              "OpenAI Realtime API key",
              "sk-…",
              hasServerOpenAiKey,
            )}
            <div className="field-group">
              <label className="field-label" htmlFor="set-rt-voice">
                Iris voice
              </label>
              <select
                id="set-rt-voice"
                className="input"
                value={draft.realtimeVoice}
                onChange={(e) =>
                  setDraft({ ...draft, realtimeVoice: e.target.value })
                }
              >
                <option value="marin">Marin (natural, recommended)</option>
                <option value="cedar">Cedar (warm, masculine)</option>
                <option value="coral">Coral (expressive)</option>
                <option value="sage">Sage (clear)</option>
                <option value="shimmer">Shimmer (soft)</option>
              </select>
            </div>

            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={draft.useJev}
                onChange={(e) =>
                  setDraft({ ...draft, useJev: e.target.checked })
                }
              />
              <span>Enable Jev (calibrated guardrail for voice approvals)</span>
            </label>
            <div className="field-group">
              <label className="field-label" htmlFor="set-voice-mode">
                Voice turn mode
              </label>
              <select
                id="set-voice-mode"
                className="input"
                value={
                  draft.jevParallel
                    ? "parallel"
                    : draft.jevTurnEnd
                      ? "jev"
                      : "vad"
                }
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    jevTurnEnd: e.target.value === "jev",
                    jevParallel: e.target.value === "parallel",
                  })
                }
              >
                <option value="vad">Semantic VAD (A)</option>
                <option value="jev">Jev turn end (B, experimental)</option>
                <option value="parallel">Parallel Jev (experimental)</option>
              </select>
              <p className="field-hint">
                Restart voice after changing modes. Parallel Jev checks the
                transcript before running tools, without holding speech.
              </p>
            </div>
            {(draft.useJev || draft.jevTurnEnd || draft.jevParallel) &&
              credentialField(
                "jev",
                "set-jev-key",
                "TypeSafe AI (Jev) API key",
                "ts_…",
                hasServerJevKey,
              )}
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
                {credentialField(
                  draft.modelProvider,
                  "set-model-key",
                  copy.modelApiKeyLabel,
                  draft.modelProvider === "anthropic" ? "sk-ant-…" : "sk-…",
                  draft.modelProvider === "openai-compatible" &&
                    hasServerOpenAiKey,
                )}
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
                        : "gpt-4.1-mini"
                    }
                  />
                </div>
              </>
            )}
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
