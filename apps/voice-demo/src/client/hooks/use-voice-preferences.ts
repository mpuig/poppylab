import { useState, useRef } from "react";
import type {
  AppSettings,
  VoiceSettingsDraft,
} from "../components/SettingsDrawer.tsx";
import { SETTINGS_STORAGE_KEY } from "../lib/voice-session.ts";

const KEYS_STORAGE_KEY = "poppy_voice_keys_v2";
const LEGACY_KEYS_STORAGE_KEY = "poppy_voice_keys_v1";
const credentialSlots = [
  "openai-compatible",
  "anthropic",
  "realtime",
  "jev",
] as const;
export type VoiceCredentialSlot = (typeof credentialSlots)[number];
export type VoiceCredential = { value: string; remember: boolean };

export function resolveVoiceSettings(draft: VoiceSettingsDraft): AppSettings {
  return {
    ...draft,
    modelApiKey:
      draft.modelProvider === "demo"
        ? ""
        : draft.credentials[draft.modelProvider].value,
    jevApiKey: draft.credentials.jev.value,
  };
}

function readRememberedKeys(
  legacyOptIn: boolean,
): Partial<Record<VoiceCredentialSlot, unknown>> {
  try {
    const raw = localStorage.getItem(KEYS_STORAGE_KEY);
    if (raw !== null) return JSON.parse(raw) ?? {};
    if (legacyOptIn) {
      const legacy = JSON.parse(
        localStorage.getItem(LEGACY_KEYS_STORAGE_KEY) ?? "null",
      );
      // The old model key has no trustworthy provider or purpose. Only Jev was unambiguous.
      return { jev: legacy?.jevApiKey };
    }
  } catch {
    // Key storage is independent of saved preferences.
  }
  return {};
}

export function loadInitialSettings(): {
  settings: AppSettings;
  savedTarget: string | null | undefined;
} {
  let parsed: Record<string, unknown> = {};
  let savedTarget: string | null | undefined = null;
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    const saved = raw ? JSON.parse(raw) : {};
    if (saved && typeof saved === "object" && !Array.isArray(saved)) {
      parsed = saved;
      if (parsed.target === undefined || typeof parsed.target === "string")
        savedTarget = parsed.target;
    }
  } catch {
    // Unreadable settings do not prevent restoring explicitly remembered keys.
  }
  const keys = readRememberedKeys(parsed.rememberKeys === true);
  const credential = (slot: VoiceCredentialSlot): VoiceCredential => {
    const key = keys[slot];
    const value = typeof key === "string" ? key : "";
    return { value, remember: !!value.trim() };
  };
  const modelProvider = parsed.modelProvider;
  return {
    savedTarget,
    settings: resolveVoiceSettings({
      target: "",
      realtimeVoice:
        typeof parsed.realtimeVoice === "string" && parsed.realtimeVoice
          ? parsed.realtimeVoice
          : "marin",
      useJev: parsed.useJev === true,
      jevTurnEnd: parsed.jevParallel !== true && parsed.jevTurnEnd === true,
      jevParallel: parsed.jevParallel === true,
      modelProvider:
        modelProvider === "anthropic" || modelProvider === "demo"
          ? modelProvider
          : "openai-compatible",
      modelName: typeof parsed.modelName === "string" ? parsed.modelName : "",
      credentials: {
        "openai-compatible": credential("openai-compatible"),
        anthropic: credential("anthropic"),
        realtime: credential("realtime"),
        jev: credential("jev"),
      },
    }),
  };
}

export function targetFromSettings(raw: string | null): string | undefined {
  try {
    const saved = raw ? (JSON.parse(raw) as { target?: unknown } | null) : null;
    return typeof saved?.target === "string" ? saved.target : undefined;
  } catch {
    return undefined;
  }
}

export function useVoicePreferences() {
  const [settings, setSettings] = useState(
    () => loadInitialSettings().settings,
  );
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  return { settings, settingsRef, setSettings };
}

export function persistVoiceSettings(next: AppSettings) {
  try {
    const remembered: Partial<Record<VoiceCredentialSlot, string>> = {};
    for (const slot of credentialSlots) {
      const { value, remember } = next.credentials[slot];
      if (remember && value.trim()) remembered[slot] = value;
    }
    // Write even an empty record so an old Jev key cannot be restored after revocation.
    localStorage.setItem(KEYS_STORAGE_KEY, JSON.stringify(remembered));
    localStorage.removeItem(LEGACY_KEYS_STORAGE_KEY);
    const {
      target,
      realtimeVoice,
      useJev,
      jevTurnEnd,
      jevParallel,
      modelProvider,
      modelName,
    } = next;
    localStorage.setItem(
      SETTINGS_STORAGE_KEY,
      JSON.stringify({
        target,
        realtimeVoice,
        useJev,
        jevTurnEnd,
        jevParallel,
        modelProvider,
        modelName,
      }),
    );
  } catch {
    // Ignore storage errors.
  }
}
