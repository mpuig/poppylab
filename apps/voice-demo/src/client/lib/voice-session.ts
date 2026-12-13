import type { ServerConfig, SessionTokens } from "../../shared/types.ts";

export const SETTINGS_STORAGE_KEY = "poppy_voice_settings_v1";
const TOKENS_KEY = "poppy_voice_tokens_v2";
const LEGACY_TOKENS_KEY = "poppy_voice_tokens_v1";

type SessionStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

type VoiceSessionStorage = {
  local: () => SessionStorage;
  session: () => SessionStorage;
};

function discard(storage: () => SessionStorage, key: string): boolean {
  try {
    storage().removeItem(key);
    return true;
  } catch {
    // Storage access can be denied even before calling removeItem.
    return false;
  }
}

function forgetRejectedTarget(
  storage: VoiceSessionStorage,
  target: string,
): void {
  if (!discard(storage.local, TOKENS_KEY)) return;
  try {
    const local = storage.local();
    const raw = local.getItem(SETTINGS_STORAGE_KEY);
    const saved = raw ? (JSON.parse(raw) as { target?: unknown }) : null;
    if (saved?.target !== target) return;
    // Keep unrelated settings and let subsequent sign-ins use the server default.
    delete saved.target;
    local.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(saved));
  } catch {
    // A rejected preference remains ineligible if it cannot be updated.
  }
}

function discardLegacy(storage: VoiceSessionStorage): void {
  discard(storage.local, LEGACY_TOKENS_KEY);
  discard(storage.session, LEGACY_TOKENS_KEY);
}

export function clearVoiceSession(storage: VoiceSessionStorage): void {
  discard(storage.local, TOKENS_KEY);
  discardLegacy(storage);
}

export function saveVoiceSession(
  storage: VoiceSessionStorage,
  target: string,
  tokens: SessionTokens,
): void {
  try {
    storage.local().setItem(TOKENS_KEY, JSON.stringify({ target, tokens }));
  } catch {
    // Authentication can still proceed in memory.
  }
}

function readTokens(
  storage: VoiceSessionStorage,
  target: string,
): SessionTokens | null {
  try {
    const raw = storage.local().getItem(TOKENS_KEY);
    if (!raw) return null;
    const saved = JSON.parse(raw) as {
      target?: unknown;
      tokens?: SessionTokens;
    };
    const tokens = saved?.tokens;
    if (
      saved?.target === target &&
      typeof tokens?.session === "string" &&
      tokens.session &&
      typeof tokens.accessToken === "string" &&
      tokens.accessToken &&
      typeof tokens.refreshToken === "string" &&
      tokens.refreshToken &&
      Number.isFinite(tokens.accessTokenExpiresAt) &&
      Number.isFinite(tokens.refreshTokenExpiresAt)
    )
      return tokens;
  } catch {
    // Unavailable storage or a malformed record is not a restorable session.
  }
  return null;
}

export function resolveVoiceSession(
  config: ServerConfig,
  // undefined means no saved preference; null means it could not be read.
  savedTarget: string | null | undefined,
  storage: VoiceSessionStorage,
): { target: string; tokens: SessionTokens | null } | null {
  if (
    typeof config?.defaultTarget !== "string" ||
    !config.defaultTarget ||
    !Array.isArray(config.allowedTargets) ||
    !config.allowedTargets.includes(config.defaultTarget)
  )
    return null;

  // Old tokens have no issuer binding. Neither a saved preference nor today's
  // allowlist proves where they were issued (the old app could fall back silently).
  discardLegacy(storage);
  if (savedTarget === null)
    return { target: config.defaultTarget, tokens: null };
  if (
    savedTarget !== undefined &&
    !config.allowedTargets.includes(savedTarget)
  ) {
    forgetRejectedTarget(storage, savedTarget);
    return { target: config.defaultTarget, tokens: null };
  }
  const target = savedTarget ?? config.defaultTarget;
  return { target, tokens: readTokens(storage, target) };
}
