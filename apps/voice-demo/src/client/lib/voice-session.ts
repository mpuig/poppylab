import type { ServerConfig, SessionTokens } from "../../shared/types.ts";

export const SETTINGS_STORAGE_KEY = "poppy_voice_settings_v1";
export const VOICE_SESSION_STORAGE_KEY = "poppy_voice_tokens_v2";
export const VOICE_LOGOUT_STORAGE_KEY = "poppy_voice_logged_out_v2";
const LEGACY_TOKENS_KEY = "poppy_voice_tokens_v1";

type SessionStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export type VoiceSessionStorage = {
  local: () => SessionStorage;
  session: () => SessionStorage;
};

function discard(storage: () => SessionStorage, key: string): void {
  try {
    storage().removeItem(key);
  } catch {
    // Storage access can be denied even before calling removeItem.
  }
}

function forgetRejectedTarget(
  storage: VoiceSessionStorage,
  target: string,
): void {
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

export type StoredVoiceSession = { target: string; tokens: SessionTokens };

export function sameVoiceSession(
  a: StoredVoiceSession | null,
  b: StoredVoiceSession | null,
): boolean {
  if (!a || !b) return a === b;
  return a.target === b.target && a.tokens.session === b.tokens.session;
}

function sessionBinding(target: string, tokens: SessionTokens): string {
  return JSON.stringify([target, tokens.session]);
}

export function voiceSessionWasForgotten(
  storage: VoiceSessionStorage,
  target: string,
  tokens: SessionTokens,
): boolean {
  try {
    return (
      storage.local().getItem(VOICE_LOGOUT_STORAGE_KEY) ===
      sessionBinding(target, tokens)
    );
  } catch {
    return false;
  }
}

export function forgetVoiceSession(
  storage: VoiceSessionStorage,
  expected: StoredVoiceSession,
): void {
  const saved = readVoiceSession(storage);
  if (!saved || !sameVoiceSession(saved, expected)) return;
  // Logout bypasses the refresh lock. Keep the revoked identity (not its
  // credentials) so even a competing rotation cannot restore it on reload.
  // Replacing the shared binding with another login still requires the lock.
  try {
    storage
      .local()
      .setItem(
        VOICE_LOGOUT_STORAGE_KEY,
        sessionBinding(expected.target, expected.tokens),
      );
  } catch {
    // Best effort if the browser denies writes.
  }
  try {
    const raw = storage.local().getItem(VOICE_SESSION_STORAGE_KEY);
    const latest = raw ? (JSON.parse(raw) as StoredVoiceSession) : null;
    if (latest && sameVoiceSession(latest, expected))
      discard(storage.local, VOICE_SESSION_STORAGE_KEY);
  } catch {
    // The logout marker still prevents restoration when storage is readable.
  }
}

export function saveVoiceSession(
  storage: VoiceSessionStorage,
  target: string,
  tokens: SessionTokens,
): boolean {
  try {
    const local = storage.local();
    if (
      local.getItem(VOICE_LOGOUT_STORAGE_KEY) === sessionBinding(target, tokens)
    )
      return false;
    local.setItem(
      VOICE_SESSION_STORAGE_KEY,
      JSON.stringify({ target, tokens }),
    );
    return true;
  } catch {
    return false;
  }
}

export function removeVoiceSession(
  storage: VoiceSessionStorage,
  expected: StoredVoiceSession,
): void {
  const saved = readVoiceSession(storage);
  if (
    saved &&
    sameVoiceSession(saved, expected) &&
    saved.tokens.refreshToken === expected.tokens.refreshToken
  )
    discard(storage.local, VOICE_SESSION_STORAGE_KEY);
}

export function isSessionTokens(tokens: unknown): tokens is SessionTokens {
  const candidate = tokens as Partial<SessionTokens> | null;
  return (
    typeof candidate?.session === "string" &&
    !!candidate.session &&
    typeof candidate.accessToken === "string" &&
    !!candidate.accessToken &&
    typeof candidate.refreshToken === "string" &&
    !!candidate.refreshToken &&
    Number.isFinite(candidate.accessTokenExpiresAt) &&
    Number.isFinite(candidate.refreshTokenExpiresAt)
  );
}

// null is an empty or unusable record; undefined means storage is inaccessible.
export function readVoiceSession(
  storage: VoiceSessionStorage,
): StoredVoiceSession | null | undefined {
  let raw: string | null;
  let logout: string | null;
  try {
    const local = storage.local();
    raw = local.getItem(VOICE_SESSION_STORAGE_KEY);
    logout = local.getItem(VOICE_LOGOUT_STORAGE_KEY);
  } catch {
    return undefined;
  }
  try {
    const saved = raw
      ? (JSON.parse(raw) as Partial<StoredVoiceSession> | null)
      : null;
    if (
      typeof saved?.target === "string" &&
      isSessionTokens(saved.tokens) &&
      logout !== sessionBinding(saved.target, saved.tokens)
    )
      return { target: saved.target, tokens: saved.tokens };
  } catch {
    // An invalid record is not a restorable session.
  }
  return null;
}

export function voiceSessionLocks(): LockManager | undefined {
  return globalThis.navigator?.locks;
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
  const saved = readVoiceSession(storage);
  return { target, tokens: saved?.target === target ? saved.tokens : null };
}
