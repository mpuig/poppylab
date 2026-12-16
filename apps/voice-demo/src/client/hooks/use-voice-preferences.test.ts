import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SETTINGS_STORAGE_KEY } from "../lib/voice-session.ts";
import {
  loadInitialSettings,
  persistVoiceSettings,
  resolveVoiceSettings,
} from "./use-voice-preferences.ts";

const legacyKeys = "poppy_voice_keys_v1";
const scopedKeys = "poppy_voice_keys_v2";
const blank = { value: "", remember: false };

describe("Voice preferences", () => {
  const storage = new Map<string, string>();

  beforeEach(() => {
    storage.clear();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("only restores explicitly remembered keys, in their respective slots", () => {
    const { settings } = loadInitialSettings();
    const draft = {
      ...settings,
      target: "https://poppy.example",
      modelProvider: "anthropic" as const,
      credentials: {
        "openai-compatible": { value: "fixture-openai-model", remember: true },
        anthropic: { value: "fixture-anthropic", remember: false },
        realtime: { value: "fixture-realtime", remember: true },
        jev: { value: "fixture-jev", remember: false },
      },
    };
    expect(resolveVoiceSettings(draft).modelApiKey).toBe("fixture-anthropic");
    expect(
      resolveVoiceSettings({ ...draft, modelProvider: "demo" }).modelApiKey,
    ).toBe("");
    persistVoiceSettings(resolveVoiceSettings(draft));

    expect(JSON.parse(storage.get(scopedKeys)!)).toEqual({
      "openai-compatible": "fixture-openai-model",
      realtime: "fixture-realtime",
    });
    expect(storage.get(SETTINGS_STORAGE_KEY)).not.toContain("fixture-");
    const reloaded = loadInitialSettings();
    expect(reloaded.savedTarget).toBe(draft.target);
    expect(reloaded.settings.modelProvider).toBe("anthropic");
    expect(reloaded.settings.modelApiKey).toBe("");
    expect(reloaded.settings.jevApiKey).toBe("");
    expect(reloaded.settings.credentials).toEqual({
      "openai-compatible": draft.credentials["openai-compatible"],
      anthropic: blank,
      realtime: draft.credentials.realtime,
      jev: blank,
    });
    expect(
      resolveVoiceSettings({
        ...reloaded.settings,
        modelProvider: "openai-compatible",
      }).modelApiKey,
    ).toBe("fixture-openai-model");
  });

  it("never adopts an ambiguous legacy model key and preserves a previously opted-in Jev key", () => {
    storage.set(
      SETTINGS_STORAGE_KEY,
      JSON.stringify({
        modelProvider: "anthropic",
        rememberKeys: true,
        modelApiKey: "fixture-inline",
      }),
    );
    const legacy = JSON.stringify({
      modelApiKey: "fixture-unknown",
      jevApiKey: "fixture-jev",
    });
    storage.set(legacyKeys, legacy);

    const { settings } = loadInitialSettings();
    expect(settings.credentials).toEqual({
      "openai-compatible": blank,
      anthropic: blank,
      realtime: blank,
      jev: { value: "fixture-jev", remember: true },
    });
    expect(settings.modelApiKey).toBe("");
    expect(settings.jevApiKey).toBe("fixture-jev");
    expect(storage.get(legacyKeys)).toBe(legacy);
    expect(storage.has(scopedKeys)).toBe(false);

    persistVoiceSettings(settings);
    expect(storage.has(legacyKeys)).toBe(false);
    expect(JSON.parse(storage.get(scopedKeys)!)).toEqual({
      jev: "fixture-jev",
    });
    persistVoiceSettings(
      resolveVoiceSettings({
        ...settings,
        credentials: {
          ...settings.credentials,
          jev: { value: "fixture-jev", remember: false },
        },
      }),
    );
    expect(loadInitialSettings().settings.jevApiKey).toBe("");
  });

  it("does not restore Jev without a strict legacy opt-in, or fall back from malformed current storage", () => {
    storage.set(legacyKeys, JSON.stringify({ jevApiKey: "fixture-jev" }));
    storage.set(SETTINGS_STORAGE_KEY, JSON.stringify({ rememberKeys: "true" }));
    expect(loadInitialSettings().settings.jevApiKey).toBe("");
    storage.set(SETTINGS_STORAGE_KEY, JSON.stringify({ rememberKeys: true }));
    storage.set(scopedKeys, "not JSON");
    expect(loadInitialSettings().settings.jevApiKey).toBe("");
  });
});
