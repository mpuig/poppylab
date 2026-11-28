/**
 * A session for each device signed in to an agent account. A browser
 * holds it in a cookie; a client app (the iPhone app) holds an access
 * token for about 15 minutes and a refresh token that is replaced each
 * time it is used. A refresh token shown a second time means it was
 * copied: the whole session ends, on that device and wherever the copy
 * is.
 *
 * A token is `<kind>.<account>.<session>.<secret>`: the IDs find the
 * session and its account, read together, and the secret proves it. Only
 * SHA-256 hashes are kept, compared in constant time. Tokens travel in
 * headers, cookies and bodies, never in an address, and are never logged.
 *
 * A session holds only while the passkey it was started with is still on
 * its account: every check reads the account with the session and looks.
 * So removing a passkey revokes its sessions in the same write that
 * removes it, and deleting their records afterwards is cleanup that a
 * failure may leave half done: the next use of one, or the removal asked
 * again, finishes it.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import {
  isOpaqueId,
  listSessions,
  loadAccount,
  loadSession,
  opaqueId,
  putSession,
  removeSession,
  type AgentAccount,
  type ApiSession,
  type Passkey,
} from "./account-store";

const minute = 60000,
  day = 86400000;
/** An app's access token lives this long. */
export const ACCESS_MS = 15 * minute;
/** A session that isn't used for this long ends. */
export const IDLE_MS = 30 * day;
/** And every session ends after this long, used or not. */
export const SESSION_MS = 365 * day;
/** A browser's cookie lasts as long as its session may stay idle. */
export const BROWSER_MS = IDLE_MS;
/** A session's last use is written at most this often. */
const TOUCH_MS = 5 * minute;
/**
 * An account keeps at most this many sessions: signing in on one more
 * device ends the one used least recently.
 */
export const MAX_SESSIONS = 25;
/** The replaced refresh tokens a session remembers, to tell a reuse. */
const REMEMBERED = 16;

type Kind = "at" | "rt" | "bs";
const PREFIX: Record<Kind, string> = {
  at: "poppy_at",
  rt: "poppy_rt",
  bs: "poppy_bs",
};
const hash = (token: string) =>
  createHash("sha256").update(token).digest("base64url");
/** Two hashes, compared in constant time. */
export function sameHash(a: string, b: string) {
  const x = Buffer.from(a, "base64url"),
    y = Buffer.from(b, "base64url");
  return x.length === y.length && x.length > 0 && timingSafeEqual(x, y);
}
const mint = (kind: Kind, session: { account: string; id: string }) =>
  `${PREFIX[kind]}.${session.account}.${session.id}.${randomBytes(32).toString("base64url")}`;
/** The account and session a token names, before it is checked. */
function parse(kind: Kind, token: unknown) {
  if (typeof token !== "string" || token.length > 200) return undefined;
  const [prefix, account, session, secret] = token.split(".");
  if (
    prefix !== PREFIX[kind] ||
    !isOpaqueId(account) ||
    !isOpaqueId(session) ||
    !secret ||
    !/^[A-Za-z0-9_-]{43}$/.test(secret)
  )
    return undefined;
  return { account, session };
}

/** What an app is given when it signs in or refreshes. */
export type SessionTokens = {
  session: string;
  accessToken: string;
  /** Milliseconds since 1970. */
  accessTokenExpiresAt: number;
  refreshToken: string;
  /** The refresh token must be used before then. */
  refreshTokenExpiresAt: number;
};

/**
 * A new session for a device, after a passkey proved the person; none
 * when the passkey was removed in the meantime.
 */
export async function startSession(
  account: AgentAccount,
  input: { kind: "browser" | "app"; device: string; passkey: Passkey },
): Promise<
  | ({ session: ApiSession } & (
      | { kind: "browser"; cookie: string }
      | { kind: "app"; tokens: SessionTokens }
    ))
  | undefined
> {
  const now = Date.now();
  const base: ApiSession = {
    id: opaqueId(),
    account: account.id,
    user: account.user,
    kind: input.kind,
    device: { label: input.device },
    created: now,
    lastUsed: now,
    expires: now + IDLE_MS,
    until: now + SESSION_MS,
    passkey: input.passkey.id,
    verified: now,
  };
  if (input.kind === "browser") {
    const cookie = mint("bs", base);
    const session = {
      ...base,
      expires: now + BROWSER_MS,
      cookie: { hash: hash(cookie) },
    };
    if (!(await putSession(session, null))) throw new Error("Session conflict");
    if (!(await stillHeld(session))) return undefined;
    return { session, kind: "browser", cookie };
  }
  const access = mint("at", base),
    refresh = mint("rt", base);
  const session: ApiSession = {
    ...base,
    access: { hash: hash(access), expires: now + ACCESS_MS },
    refresh: { hash: hash(refresh), used: [] },
  };
  if (!(await putSession(session, null))) throw new Error("Session conflict");
  if (!(await stillHeld(session))) return undefined;
  return { session, kind: "app", tokens: tokensOf(session, access, refresh) };
}
/**
 * Whether the new session's passkey is still on the account, read after
 * the session is written: a sign-in that raced the passkey's removal ends
 * itself here (and would hold nothing anyway, since every check looks).
 */
async function stillHeld(session: ApiSession) {
  const found = await loadAccount(session.account);
  if (found && holds(found.account, session)) {
    await endLeastRecent(session, found.account);
    return true;
  }
  await removeSession(session.account, session.id);
  return false;
}
/**
 * Over `MAX_SESSIONS`, the ones used least recently end, never `kept`.
 * Only sessions that hold count: one a removed passkey left behind is
 * deleted, and takes no device's place.
 */
async function endLeastRecent(kept: ApiSession, account: AgentAccount) {
  const others = (await listSessions(kept.account)).filter(
    (s) => s.id !== kept.id,
  );
  const held = others.filter((s) => holds(account, s));
  if (held.length < others.length) await endRevoked(kept.account);
  for (const session of held.slice(MAX_SESSIONS - 1))
    await removeSession(kept.account, session.id);
}
const tokensOf = (
  session: ApiSession,
  accessToken: string,
  refreshToken: string,
): SessionTokens => ({
  session: session.id,
  accessToken,
  accessTokenExpiresAt: session.access!.expires,
  refreshToken,
  refreshTokenExpiresAt: Math.min(session.expires, session.until),
});

const live = (session: ApiSession, now = Date.now()) =>
  session.expires > now && session.until > now;

/** The session's passkey is still on its account. */
const holds = (account: AgentAccount, session: ApiSession) =>
  account.id === session.account &&
  account.passkeys.some((p) => p.id === session.passkey);

/**
 * The session a token names, read with its account: `revoked` when the
 * passkey it was started with has left the account, and its record is
 * deleted then, as the removal meant to (a failure there is left for the
 * next time).
 */
async function loadHeld(named: {
  account: string;
  session: string;
}): Promise<{ session: ApiSession; version: number } | "revoked" | undefined> {
  const [found, owner] = await Promise.all([
    loadSession(named.account, named.session),
    loadAccount(named.account),
  ]);
  if (!found) return undefined;
  if (owner && holds(owner.account, found.session)) return found;
  await removeSession(named.account, named.session).catch(() => {});
  return "revoked";
}

/**
 * The account's session `id`, while it lasts and its passkey is still on
 * the account; for a record that names a session (an app's sign-in link,
 * a link code) and is checked when it is used.
 */
export async function heldSession(account: string, id: string) {
  const found = await loadHeld({ account, session: id });
  return typeof found === "object" && live(found.session)
    ? found.session
    : undefined;
}

/**
 * Writes the session's last use, at most every few minutes. Its end
 * stays: a browser's cookie has a fixed life, and an app's session is
 * kept going by its refreshes.
 */
async function touch(session: ApiSession, version: number) {
  const now = Date.now();
  if (now - session.lastUsed < TOUCH_MS) return;
  await putSession({ ...session, lastUsed: now }, version).catch(() => false);
}

/** The session a browser's cookie holds, if it is still one. */
export async function sessionOfCookie(cookie: unknown) {
  const named = parse("bs", cookie);
  if (!named) return undefined;
  const found = await loadHeld(named);
  if (typeof found !== "object") return undefined;
  const session = found.session;
  if (
    session.kind !== "browser" ||
    !session.cookie ||
    !live(session) ||
    !sameHash(hash(cookie as string), session.cookie.hash)
  )
    return undefined;
  await touch(session, found.version);
  return session;
}

/** The session an app's access token belongs to, while the token lasts. */
export async function sessionOfAccessToken(token: unknown) {
  const named = parse("at", token);
  if (!named) return undefined;
  const found = await loadHeld(named);
  if (typeof found !== "object") return undefined;
  const session = found.session;
  if (
    session.kind !== "app" ||
    !session.access ||
    !live(session) ||
    session.access.expires <= Date.now() ||
    !sameHash(hash(token as string), session.access.hash)
  )
    return undefined;
  await touch(session, found.version);
  return session;
}

/**
 * Why a credential no longer signs its request in, or undefined while it
 * does: for a stream opened with it, which outlasts the check at its
 * start. An app's access token that ran out or was replaced is
 * `invalid_token` (it refreshes); a session that ended, or whose passkey
 * was removed, is `session_revoked`.
 */
export async function stillSignedIn(
  via: "cookie" | "bearer",
  credential: unknown,
): Promise<"invalid_token" | "session_revoked" | undefined> {
  if (via === "cookie")
    return (await sessionOfCookie(credential)) ? undefined : "session_revoked";
  if (await sessionOfAccessToken(credential)) return undefined;
  const named = parse("at", credential);
  const found = named && (await loadHeld(named));
  return typeof found === "object" && live(found.session)
    ? "invalid_token"
    : "session_revoked";
}

/** The account a refresh token names, for its budget, before it is checked. */
export const refreshAccount = (token: unknown) => parse("rt", token)?.account;

/**
 * New tokens for an app, in exchange for its refresh token, which stops
 * working. One that was replaced already ends the whole session, and so
 * does a session whose passkey was removed (`session_revoked`), even if
 * the removal is under way while it refreshes.
 */
export async function refreshSession(
  token: unknown,
): Promise<
  | { ok: true; tokens: SessionTokens; session: ApiSession }
  | { ok: false; code: "invalid_token" | "session_revoked" }
> {
  const named = parse("rt", token);
  if (!named) return { ok: false, code: "invalid_token" };
  for (let attempt = 0; attempt < 3; attempt++) {
    const found = await loadHeld(named);
    if (found === "revoked") return { ok: false, code: "session_revoked" };
    if (!found?.session.refresh || found.session.kind !== "app")
      return { ok: false, code: "invalid_token" };
    const session = found.session;
    const refreshing = session.refresh!;
    const presented = hash(token as string);
    if (refreshing.used.some((used) => sameHash(presented, used))) {
      // Copied: whoever holds the newer token isn't to be trusted either.
      await removeSession(session.account, session.id);
      return { ok: false, code: "session_revoked" };
    }
    if (!live(session) || !sameHash(presented, refreshing.hash))
      return { ok: false, code: "invalid_token" };
    const now = Date.now();
    const access = mint("at", session),
      refresh = mint("rt", session);
    const next: ApiSession = {
      ...session,
      lastUsed: now,
      expires: now + IDLE_MS,
      access: { hash: hash(access), expires: now + ACCESS_MS },
      refresh: {
        hash: hash(refresh),
        used: [refreshing.hash, ...refreshing.used].slice(0, REMEMBERED),
      },
    };
    // Two refreshes at once: one wins, and the other finds its token used.
    if (await putSession(next, found.version)) {
      // Its passkey removed while it was written: the new tokens would
      // hold nothing, so none are given.
      const owner = await loadAccount(next.account);
      if (!owner || !holds(owner.account, next)) {
        await removeSession(next.account, next.id).catch(() => {});
        return { ok: false, code: "session_revoked" };
      }
      return {
        ok: true,
        tokens: tokensOf(next, access, refresh),
        session: next,
      };
    }
  }
  return { ok: false, code: "invalid_token" };
}

/** What the account's owner sees of a session: no hash, no token. */
export type SessionView = {
  id: string;
  kind: "browser" | "app";
  device: string;
  created: number;
  lastUsed: number;
  expires: number;
  /** The session this request is made with. */
  current: boolean;
};
export const viewOf = (session: ApiSession, current?: string): SessionView => ({
  id: session.id,
  kind: session.kind,
  device: session.device.label,
  created: session.created,
  lastUsed: session.lastUsed,
  expires: Math.min(session.expires, session.until),
  current: session.id === current,
});

/**
 * The account's sessions, the ones a removed passkey started left out
 * (and ended, if they weren't yet).
 */
export async function sessionsOf(account: string, current?: string) {
  const [sessions, owner] = await Promise.all([
    listSessions(account),
    loadAccount(account),
  ]);
  const held = owner ? sessions.filter((s) => holds(owner.account, s)) : [];
  if (held.length < sessions.length) await endRevoked(account);
  return held.map((s) => viewOf(s, current));
}

/** Ends one session; true when there was one. */
export async function revokeSession(account: string, id: string) {
  if (!isOpaqueId(id)) return false;
  const found = await loadSession(account, id);
  if (!found) return false;
  await removeSession(account, id);
  return true;
}

/**
 * Deletes every session whose passkey is no longer on the account: a
 * lost phone's cookie and tokens, after its passkey was removed. They
 * stopped working when it was removed; this is the cleanup, which a
 * storage failure may leave half done and any later call finishes. It
 * never throws, and answers the sessions it deleted.
 */
export async function endRevoked(account: string) {
  const ended: string[] = [];
  try {
    const [sessions, owner] = await Promise.all([
      listSessions(account),
      loadAccount(account),
    ]);
    for (const session of sessions)
      if (!owner || !holds(owner.account, session))
        try {
          await removeSession(account, session.id);
          ended.push(session.id);
        } catch {
          // Left for the next use of the session, or the next removal.
        }
  } catch {
    // The same.
  }
  return ended;
}

/** Ends every session of the account, this one too. */
export async function revokeAll(account: string) {
  const sessions = await listSessions(account);
  for (const session of sessions) await removeSession(account, session.id);
  return sessions.length;
}
