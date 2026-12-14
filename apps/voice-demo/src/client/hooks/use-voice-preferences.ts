import { useState, useRef } from "react";
import type { AppSettings } from "../components/SettingsDrawer.tsx";
import { SETTINGS_STORAGE_KEY } from "../lib/voice-session.ts";

const KEYS_STORAGE_KEY = "poppy_voice_keys_v1";

export function loadInitialSettings(): {
  settings: AppSettings;
  savedTarget: string | null | undefined;
} {
  const defaults: AppSettings = {
    target: "",
    realtimeVoice: "marin",
    useJev: false,
    jevTurnEnd: false,
    jevParallel: false,
    jevApiKey: "",
    modelProvider: "openai-compatible",
    modelApiKey: "",
    modelName: "",
    rememberKeys: false,
  };
  let parsed: Partial<AppSettings>;
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    parsed = raw ? (JSON.parse(raw) as Partial<AppSettings>) : {};
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      return { settings: defaults, savedTarget: null };
  } catch {
    return { settings: defaults, savedTarget: null };
  }
  const savedTarget =
    parsed.target === undefined || typeof parsed.target === "string"
      ? parsed.target
      : null;
  const merged = { ...defaults, ...parsed, target: "" };
  if (!merged.realtimeVoice) merged.realtimeVoice = "marin";
  if (typeof merged.useJev !== "boolean") merged.useJev = false;
  merged.jevParallel = merged.jevParallel === true;
  merged.jevTurnEnd = !merged.jevParallel && merged.jevTurnEnd === true;
  merged.modelApiKey = "";
  merged.jevApiKey = "";
  if (merged.rememberKeys) {
    try {
      const rawKeys = localStorage.getItem(KEYS_STORAGE_KEY);
      if (rawKeys) {
        const keys = JSON.parse(rawKeys) as {
          modelApiKey?: string;
          jevApiKey?: string;
        };
        merged.modelApiKey = keys.modelApiKey ?? "";
        merged.jevApiKey = keys.jevApiKey ?? "";
      }
    } catch {
      // Key storage is independent of the saved server preference.
    }
  }
  return { settings: merged, savedTarget };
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
    const withoutKeys: AppSettings = {
      ...next,
      modelApiKey: "",
      jevApiKey: "",
    };
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(withoutKeys));
    if (next.rememberKeys) {
      localStorage.setItem(
        KEYS_STORAGE_KEY,
        JSON.stringify({
          modelApiKey: next.modelApiKey,
          jevApiKey: next.jevApiKey,
        }),
      );
    } else {
      localStorage.removeItem(KEYS_STORAGE_KEY);
    }
  } catch {
    // Ignore storage errors
  }
}
