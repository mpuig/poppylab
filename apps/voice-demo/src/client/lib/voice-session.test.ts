import { describe, expect, it } from "vitest";
import type { ServerConfig, SessionTokens } from "../../shared/types.ts";
import {
  clearVoiceSession,
  resolveVoiceSession,
  saveVoiceSession,
  SETTINGS_STORAGE_KEY,
} from "./voice-session.ts";

const production = "https://poppylab.dev";
const localhost = "http://localhost:3000";
const productionOnly: ServerConfig = {
  defaultTarget: production,
  allowedTargets: [production],
  hasServerOpenAiKey: false,
  hasServerJevKey: false,
};
const bothTargets = {
  ...productionOnly,
  allowedTargets: [production, localhost],
};
const tokens: SessionTokens = {
  session: "session",
  accessToken: "access",
  accessTokenExpiresAt: 1000,
  refreshToken: "refresh",
  refreshTokenExpiresAt: 2000,
};

function memoryStorage() {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
  };
}

function fixture() {
  const local = memoryStorage();
  const session = memoryStorage();
  return { local: () => local, session: () => session };
}

const legacyKey = "poppy_voice_tokens_v1";

describe("Voice startup session", () => {
  it("restores production tokens without ever saving Settings", () => {
    const storage = fixture();
    expect(resolveVoiceSession(productionOnly, undefined, storage)).toEqual({
      target: production,
      tokens: null,
    });
    saveVoiceSession(storage, production, tokens);
    expect(storage.local().getItem(SETTINGS_STORAGE_KEY)).toBeNull();
    expect(resolveVoiceSession(productionOnly, undefined, storage)).toEqual({
      target: production,
      tokens,
    });
  });

  it("uses an allowed explicit server but never restores another server's tokens", () => {
    const storage = fixture();
    saveVoiceSession(storage, localhost, tokens);
    expect(resolveVoiceSession(bothTargets, undefined, storage)).toEqual({
      target: production,
      tokens: null,
    });
    expect(resolveVoiceSession(bothTargets, localhost, storage)).toEqual({
      target: localhost,
      tokens,
    });
  });

  it("discards credentials on a rejected preference and can restore a new fallback login", () => {
    const storage = fixture();
    storage.local().setItem(
      SETTINGS_STORAGE_KEY,
      JSON.stringify({
        target: localhost,
        realtimeVoice: "cedar",
      }),
    );
    saveVoiceSession(storage, production, tokens);
    expect(resolveVoiceSession(productionOnly, localhost, storage)).toEqual({
      target: production,
      tokens: null,
    });
    const prefs = JSON.parse(storage.local().getItem(SETTINGS_STORAGE_KEY)!);
    expect(prefs).toEqual({ realtimeVoice: "cedar" });
    expect(
      resolveVoiceSession(productionOnly, prefs.target, storage)?.tokens,
    ).toBeNull();
    const newTokens = {
      ...tokens,
      accessToken: "new access",
      refreshToken: "new refresh",
    };
    saveVoiceSession(storage, production, newTokens);
    expect(
      resolveVoiceSession(productionOnly, prefs.target, storage)?.tokens,
    ).toEqual(newTokens);
  });

  it.each([undefined, production])(
    "does not trust legacy credentials with saved target %s",
    (savedTarget) => {
      const storage = fixture();
      storage.local().setItem(legacyKey, JSON.stringify(tokens));
      storage.session().setItem(legacyKey, JSON.stringify(tokens));
      expect(
        resolveVoiceSession(productionOnly, savedTarget, storage)?.tokens,
      ).toBeNull();
      expect(storage.local().getItem(legacyKey)).toBeNull();
      expect(storage.session().getItem(legacyKey)).toBeNull();
    },
  );

  it("does not restore when the saved preference or the server configuration is unusable", () => {
    const storage = fixture();
    saveVoiceSession(storage, production, tokens);
    expect(
      resolveVoiceSession(productionOnly, null, storage)?.tokens,
    ).toBeNull();
    expect(
      resolveVoiceSession(
        { ...productionOnly, allowedTargets: [] },
        undefined,
        storage,
      ),
    ).toBeNull();
    expect(
      resolveVoiceSession(productionOnly, undefined, storage)?.tokens,
    ).toEqual(tokens);
  });

  it("continues without persistence and cleans up legacy session storage when local storage is denied", () => {
    const session = memoryStorage();
    const storage = {
      local: () => {
        throw new Error("Storage denied");
      },
      session: () => session,
    };
    session.setItem(legacyKey, JSON.stringify(tokens));
    clearVoiceSession(storage);
    expect(session.getItem(legacyKey)).toBeNull();
    expect(() => saveVoiceSession(storage, production, tokens)).not.toThrow();
    expect(resolveVoiceSession(productionOnly, undefined, storage)).toEqual({
      target: production,
      tokens: null,
    });
  });

  it("does not retain a previous account's credentials on a session reset", () => {
    const storage = fixture();
    saveVoiceSession(storage, production, tokens);
    clearVoiceSession(storage);
    expect(
      resolveVoiceSession(productionOnly, undefined, storage)?.tokens,
    ).toBeNull();
  });
});
