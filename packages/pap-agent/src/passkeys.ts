/**
 * Passkeys (WebAuthn): creating an account with one, signing in with
 * one, adding one to an account, and proving again, with one already on
 * the account, that its owner is there before its passkeys change (a
 * step-up, `step-up.ts`). Each ceremony is two requests: the
 * options, with a challenge kept here for five minutes and taken once,
 * then the authenticator's answer, verified against it by
 * `@simplewebauthn/server`.
 *
 * The relying party is the deployment's host (`poppylab.dev`). Every
 * passkey is discoverable, so signing in needs no username: the answer
 * names the account (its user handle is the account's ID). User
 * verification is required (a face, a fingerprint, the device's PIN);
 * attestation isn't asked for, so nothing about the device is learned.
 */
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type AuthenticatorTransport,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
  type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { createHash, randomBytes } from "node:crypto";
import { agentName } from "./agent";
import {
  accountBackend,
  createAccount,
  isOpaqueId,
  loadAccount,
  MAX_PASSKEYS,
  opaqueId,
  takeOnce,
  updateAccount,
  type AgentAccount,
  type Passkey,
} from "./account-store";
import { endRevoked } from "./api-sessions";
import {
  configuredPublicOrigin,
  isHttpsOrigin,
  publicMode,
} from "./deployment";
import { activeAgentRuntime } from "./runtime-snapshot";

/** Who the passkeys are for: this deployment's host and origin. */
export type RelyingParty = { id: string; origin: string };
/**
 * In public mode the deployment's configured HTTPS origin, whatever the
 * request says; elsewhere the request's own (`http://localhost:3991`).
 * Never falls back to the request origin when public mode is requested.
 */
export function relyingParty(requestOrigin: string): RelyingParty {
  const snapshot = activeAgentRuntime();
  const wantsPublic =
    snapshot?.publicFlag ??
    (publicMode() || process.env.POPPY_PUBLIC === "true");
  if (wantsPublic) {
    const configured = configuredPublicOrigin();
    if (!isHttpsOrigin(configured))
      throw new Error("Public mode requires an HTTPS AGENT_PUBLIC_ORIGIN.");
    return { id: new URL(configured).hostname, origin: configured };
  }
  const origin = new URL(requestOrigin).origin;
  return { id: new URL(origin).hostname, origin };
}

/**
 * Origins accepted by WebAuthn verification. In public mode the deployment's
 * own HTTPS origin is always accepted, plus any explicitly configured HTTPS
 * subdomains of `rp.id` in `PAP_PASSKEY_ORIGINS` (e.g.
 * `https://voice.poppylab.dev`). In local development, same-host sibling
 * origins listed in `PAP_DEV_PASSKEY_ORIGINS` (e.g. `http://localhost:4600`)
 * are also accepted.
 */
function allowedOrigins(rp: RelyingParty): string | string[] {
  const snapshot = activeAgentRuntime();
  const wantsPublic =
    snapshot?.publicFlag ??
    (publicMode() || process.env.POPPY_PUBLIC === "true");
  if (wantsPublic) {
    const extra = (process.env.PAP_PASSKEY_ORIGINS ?? "")
      .split(/[\s,]+/)
      .map((s) => s.trim())
      .filter((s) => {
        try {
          const u = new URL(s);
          return (
            u.protocol === "https:" &&
            u.origin === s &&
            !u.port &&
            u.hostname.endsWith(`.${rp.id}`)
          );
        } catch {
          return false;
        }
      });
    return extra.length > 0 ? [rp.origin, ...extra] : rp.origin;
  }
  const extra = (process.env.PAP_DEV_PASSKEY_ORIGINS ?? "")
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter((s) => s.startsWith(`http://${rp.id}:`));
  return extra.length > 0 ? [rp.origin, ...extra] : rp.origin;
}

/** A ceremony waits at most this long for the authenticator. */
const CEREMONY_MS = 5 * 60000;
type Ceremony = {
  kind: "create" | "sign-in" | "add" | "step-up";
  challenge: string;
  rp: string;
  expires: number;
  used?: true;
  /**
   * For `create`: the new account's ID and label; for `add` and `step-up`:
   * the account.
   */
  account?: string;
  label?: string;
  /** For `add` and `step-up`: the session that asked, the only one it serves. */
  session?: string;
  /** For `step-up`: what it is for (`StepUpFor`). */
  purpose?: StepUpFor;
};
/**
 * What a step-up is for: one operation, and for a removal the passkey it
 * removes.
 */
export type StepUpFor = {
  operation: StepUpOperation;
  passkey?: string;
};
export const STEP_UP_OPERATIONS = [
  "addPasskey",
  "removePasskey",
  "createLinkCode",
] as const;
export type StepUpOperation = (typeof STEP_UP_OPERATIONS)[number];
const ceremonyBucket = (id: string) => `ceremony:${id}`;
async function begin(ceremony: Omit<Ceremony, "expires">) {
  const id = opaqueId();
  const expires = Date.now() + CEREMONY_MS;
  // Kept no longer than it can be answered: options anyone may ask for
  // leave nothing behind for long.
  if (
    !(await accountBackend().put(
      ceremonyBucket(id),
      "ceremony",
      { ...ceremony, expires },
      null,
      expires,
    ))
  )
    throw new Error("Ceremony conflict");
  return id;
}
/** The ceremony, once: a second answer to the same challenge finds nothing. */
async function take(id: unknown, kind: Ceremony["kind"], rp: RelyingParty) {
  if (!isOpaqueId(id)) return undefined;
  const ceremony = await takeOnce<Ceremony>(ceremonyBucket(id), "ceremony");
  return ceremony?.kind === kind && ceremony.rp === rp.id
    ? ceremony
    : undefined;
}

export type CeremonyOptions<T> = { ceremony: string; options: T };
export type Refusal = { status: number; code: string; error: string };
const refusal = (status: number, code: string, error: string): Refusal => ({
  status,
  code,
  error,
});
const NOT_VERIFIED = refusal(
  400,
  "passkey_not_verified",
  "The passkey couldn't be verified. Nothing changed; try again.",
);
/**
 * A sign-in that didn't prove an account, for whatever reason: a passkey
 * no account has, one removed, a signature or counter that fails. One
 * answer for all, so the answer doesn't tell whether an account or a
 * passkey exists.
 */
export const SIGN_IN_REFUSED = refusal(
  400,
  "passkey_not_verified",
  "This passkey couldn't be verified for an account here. If it was removed, or its account deleted, sign in with another one; otherwise try again.",
);
const EXPIRED = refusal(
  400,
  "ceremony_expired",
  "That took too long or was already used. Try again.",
);

const challenge = () => randomBytes(32).toString("base64url");
const label = (value: unknown) =>
  typeof value === "string" && value.trim()
    ? value.trim().replace(/\s+/g, " ").slice(0, 60)
    : undefined;
/** A device's own words for itself, short and plain. */
export const deviceLabel = (value: unknown, fallback = "A device") =>
  label(value)?.replace(/[^\p{L}\p{N} .,()'’-]/gu, "") || fallback;

/** ES256 and RS256: what platform authenticators and password managers use. */
const ALGORITHMS = [-7, -257];
const OPTIONS = {
  attestationType: "none" as const,
  authenticatorSelection: {
    residentKey: "required" as const,
    userVerification: "required" as const,
  },
  supportedAlgorithmIDs: ALGORITHMS,
  timeout: CEREMONY_MS,
};

const userOptions = (id: string, name: string) => ({
  userID: new Uint8Array(Buffer.from(id, "base64url")),
  userName: name,
  userDisplayName: name,
});
const accountName = (account: { label?: string }) =>
  account.label ?? `${agentName()} account`;

/** Options for a new account's first passkey. */
export async function createOptions(
  rp: RelyingParty,
  input: { label?: unknown },
): Promise<CeremonyOptions<PublicKeyCredentialCreationOptionsJSON>> {
  const account = opaqueId();
  const chosen = label(input.label);
  const options = await generateRegistrationOptions({
    rpName: rp.id,
    rpID: rp.id,
    ...userOptions(
      account,
      accountName({ ...(chosen ? { label: chosen } : {}) }),
    ),
    challenge: challenge(),
    ...OPTIONS,
  });
  const ceremony = await begin({
    kind: "create",
    challenge: options.challenge,
    rp: rp.id,
    account,
    ...(chosen ? { label: chosen } : {}),
  });
  return { ceremony, options };
}

const TOO_MANY = refusal(
  409,
  "too_many_passkeys",
  `An account keeps at most ${MAX_PASSKEYS} passkeys. Remove one to add another.`,
);

/**
 * Options for one more passkey on an account the request is signed in
 * to, answered only by the same session (`session`).
 */
export async function addOptions(
  rp: RelyingParty,
  account: AgentAccount,
  session: string,
): Promise<CeremonyOptions<PublicKeyCredentialCreationOptionsJSON> | Refusal> {
  if (account.passkeys.length >= MAX_PASSKEYS) return TOO_MANY;
  const options = await generateRegistrationOptions({
    rpName: rp.id,
    rpID: rp.id,
    ...userOptions(account.id, accountName(account)),
    challenge: challenge(),
    // The authenticator says so when it holds one of these already.
    excludeCredentials: account.passkeys.map((p) => ({
      id: p.credentialId,
      transports: p.transports as AuthenticatorTransport[],
    })),
    ...OPTIONS,
  });
  const ceremony = await begin({
    kind: "add",
    challenge: options.challenge,
    rp: rp.id,
    account: account.id,
    session,
  });
  return { ceremony, options };
}

/** Verifies a new passkey's answer to a ceremony of `kind`. */
async function registered(
  rp: RelyingParty,
  ceremony: Ceremony,
  credential: unknown,
  device: string,
): Promise<Passkey | Refusal> {
  try {
    const verified = await verifyRegistrationResponse({
      response: credential as RegistrationResponseJSON,
      expectedChallenge: ceremony.challenge,
      expectedOrigin: allowedOrigins(rp),
      expectedRPID: rp.id,
      requireUserVerification: true,
      supportedAlgorithmIDs: ALGORITHMS,
    });
    if (!verified.verified || !verified.registrationInfo) return NOT_VERIFIED;
    const info = verified.registrationInfo;
    return {
      id: opaqueId(),
      credentialId: info.credential.id,
      publicKey: Buffer.from(info.credential.publicKey).toString("base64url"),
      counter: info.credential.counter,
      transports: [
        ...((credential as RegistrationResponseJSON).response?.transports ??
          []),
      ]
        .filter((t) => typeof t === "string")
        .slice(0, 8),
      backedUp: info.credentialBackedUp,
      name: device,
      created: Date.now(),
    };
  } catch {
    return NOT_VERIFIED;
  }
}

/** A new account, with the passkey that answered the ceremony. */
export async function createWithPasskey(
  rp: RelyingParty,
  input: { ceremony: unknown; credential: unknown; device: string },
): Promise<{ account: AgentAccount; passkey: Passkey } | Refusal> {
  const ceremony = await take(input.ceremony, "create", rp);
  if (!ceremony?.account) return EXPIRED;
  const passkey = await registered(
    rp,
    ceremony,
    input.credential,
    input.device,
  );
  if ("status" in passkey) return passkey;
  const account = await createAccount({
    id: ceremony.account,
    ...(ceremony.label ? { label: ceremony.label } : {}),
    // Its conversations' key, as a visitor's is the hash of its cookie.
    user: createHash("sha256").update(randomBytes(32)).digest("base64url"),
    passkey,
  });
  return { account, passkey };
}

/**
 * The session a passkey change is asked `by`: its ID, and the passkey it
 * was started with, which must still be on the account when the change
 * is written. A session whose passkey is removed while its request is
 * under way changes nothing.
 */
export type ChangedBy = { session: string; passkey: string };
const SIGNED_OUT = refusal(
  401,
  "session_revoked",
  "The passkey this device signed in with was removed, so it is signed out. Nothing changed; sign in again with a passkey on the account.",
);
/** A removal without a step-up: see `step-up.ts`. */
export const STEP_UP_REQUIRED = refusal(
  403,
  "step_up_required",
  "Confirm it's you with a passkey already on this account first: ask for a step-up, then send its grant with this request.",
);

/**
 * One more passkey on the account the ceremony was started for, by the
 * session that started it, while that session's own passkey is still on
 * the account.
 */
export async function addPasskey(
  rp: RelyingParty,
  account: AgentAccount,
  by: ChangedBy,
  input: { ceremony: unknown; credential: unknown; device: string },
): Promise<{ account: AgentAccount; passkey: Passkey } | Refusal> {
  const ceremony = await take(input.ceremony, "add", rp);
  if (
    !ceremony ||
    ceremony.account !== account.id ||
    ceremony.session !== by.session
  )
    return EXPIRED;
  const passkey = await registered(
    rp,
    ceremony,
    input.credential,
    input.device,
  );
  if ("status" in passkey) return passkey;
  const next = await updateAccount<Refusal>(account.id, (current) => {
    if (!current.passkeys.some((p) => p.id === by.passkey))
      return { refused: SIGNED_OUT };
    if (current.passkeys.some((p) => p.credentialId === passkey.credentialId))
      return {
        refused: refusal(
          409,
          "passkey_exists",
          "This passkey is on the account already.",
        ),
      };
    if (current.passkeys.length >= MAX_PASSKEYS) return { refused: TOO_MANY };
    return { ...current, passkeys: [...current.passkeys, passkey] };
  });
  if (!next) return EXPIRED;
  if ("refused" in next) return next.refused;
  return { account: next, passkey };
}

const NO_SUCH_PASSKEY = refusal(
  404,
  "passkey_not_found",
  "There is no such passkey on this account.",
);
const LAST_PASSKEY = refusal(
  409,
  "last_passkey",
  "An account keeps at least one passkey. Add another before you remove this one.",
);

/**
 * Removes a passkey; the account keeps at least one. Everything is
 * decided in the account's compare-and-set, on the account as it is
 * written: the session asking (`by`) must still hold its own passkey, and
 * a passkey that is there to remove needs the session's step-up
 * (`steppedUp`), whatever an earlier read of the account suggested.
 *
 * Its sessions stop working in the same write, since every session check
 * looks for its passkey on the account (`api-sessions.ts`); their records
 * are deleted afterwards (`ended`, by ID). If that fails halfway, each
 * one's next use finishes it, and so does asking to remove the same
 * passkey again, which answers `passkey_not_found`.
 */
export async function removePasskey(
  account: string,
  passkey: string,
  by: ChangedBy & { steppedUp: boolean },
): Promise<{ account: AgentAccount; ended: string[] } | Refusal> {
  const next = await updateAccount<Refusal>(account, (current) => {
    if (!current.passkeys.some((p) => p.id === by.passkey))
      return { refused: SIGNED_OUT };
    if (!current.passkeys.some((p) => p.id === passkey))
      return { refused: NO_SUCH_PASSKEY };
    if (current.passkeys.length <= 1) return { refused: LAST_PASSKEY };
    if (!by.steppedUp) return { refused: STEP_UP_REQUIRED };
    return {
      ...current,
      passkeys: current.passkeys.filter((p) => p.id !== passkey),
    };
  });
  if (!next)
    return refusal(404, "account_not_found", "There is no such account.");
  if ("refused" in next) {
    // Removed already, maybe by a request whose cleanup didn't finish:
    // that cleanup is finished here, and the answer stays the same.
    if (next.refused === NO_SUCH_PASSKEY) await endRevoked(account);
    return next.refused;
  }
  return { account: next, ended: await endRevoked(account) };
}

/**
 * Why a passkey change can't be asked for now, whatever a step-up would
 * prove: there is no such passkey to remove, or it is the last one, or
 * there is no room for another. Checked before the step-up too, so the
 * person isn't asked for a passkey for nothing.
 */
export function changeRefused(
  account: AgentAccount,
  purpose: StepUpFor,
): Refusal | undefined {
  if (purpose.operation === "addPasskey")
    return account.passkeys.length >= MAX_PASSKEYS ? TOO_MANY : undefined;
  if (purpose.operation !== "removePasskey") return undefined;
  if (!account.passkeys.some((p) => p.id === purpose.passkey))
    return NO_SUCH_PASSKEY;
  return account.passkeys.length <= 1 ? LAST_PASSKEY : undefined;
}

/** Options for signing in: no username, any of the site's passkeys. */
export async function signInOptions(
  rp: RelyingParty,
): Promise<CeremonyOptions<PublicKeyCredentialRequestOptionsJSON>> {
  const options = await generateAuthenticationOptions({
    rpID: rp.id,
    challenge: challenge(),
    userVerification: "required",
    timeout: CEREMONY_MS,
  });
  const ceremony = await begin({
    kind: "sign-in",
    challenge: options.challenge,
    rp: rp.id,
  });
  return { ceremony, options };
}

/** The account named by a sign-in's answer, before it is verified. */
export function claimedAccount(credential: unknown) {
  const handle = (credential as AuthenticationResponseJSON | undefined)
    ?.response?.userHandle;
  return typeof handle === "string" && isOpaqueId(handle) ? handle : undefined;
}

/**
 * Whether `credential` is `passkey`'s answer to `challenge`, with user
 * verification: its new counter if so (one that went back is refused).
 */
async function asserted(
  rp: RelyingParty,
  challenge: string,
  passkey: Passkey,
  credential: AuthenticationResponseJSON,
): Promise<number | undefined> {
  try {
    const verified = await verifyAuthenticationResponse({
      response: credential,
      expectedChallenge: challenge,
      expectedOrigin: allowedOrigins(rp),
      expectedRPID: rp.id,
      requireUserVerification: true,
      credential: {
        id: passkey.credentialId,
        publicKey: new Uint8Array(Buffer.from(passkey.publicKey, "base64url")),
        counter: passkey.counter,
        transports: passkey.transports as AuthenticatorTransport[],
      },
    });
    return verified.verified
      ? verified.authenticationInfo.newCounter
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Writes a passkey's new counter and last use, unless it was removed in
 * the meantime (on another device, say): then it proves nothing.
 */
async function used(account: string, passkey: string, counter: number) {
  const next = await updateAccount<true>(account, (current) =>
    current.passkeys.some((p) => p.id === passkey)
      ? {
          ...current,
          passkeys: current.passkeys.map((p) =>
            p.id === passkey ? { ...p, counter, lastUsed: Date.now() } : p,
          ),
        }
      : { refused: true },
  );
  return next && !("refused" in next) ? next : undefined;
}

/**
 * The account a sign-in's answer proves, and the passkey it used, with
 * the passkey's counter and last use written back.
 */
export async function verifySignIn(
  rp: RelyingParty,
  input: { ceremony: unknown; credential: unknown },
): Promise<{ account: AgentAccount; passkey: Passkey } | Refusal> {
  const ceremony = await take(input.ceremony, "sign-in", rp);
  if (!ceremony) return EXPIRED;
  const response = input.credential as AuthenticationResponseJSON;
  const id = claimedAccount(response);
  const found = id ? await loadAccount(id) : undefined;
  const passkey = found?.account.passkeys.find(
    (p) => typeof response?.id === "string" && p.credentialId === response.id,
  );
  if (!found || !passkey) return SIGN_IN_REFUSED;
  const counter = await asserted(rp, ceremony.challenge, passkey, response);
  if (counter === undefined) return SIGN_IN_REFUSED;
  const next = await used(found.account.id, passkey.id, counter);
  return next ? { account: next, passkey } : SIGN_IN_REFUSED;
}

// ---- Step-up ---------------------------------------------------------------

/**
 * Options for a step-up: an assertion from one of the account's own
 * passkeys (only those are offered), with user verification, for one
 * operation and answered only by the session that asked.
 */
export async function stepUpOptions(
  rp: RelyingParty,
  account: AgentAccount,
  session: string,
  purpose: StepUpFor,
): Promise<CeremonyOptions<PublicKeyCredentialRequestOptionsJSON>> {
  const options = await generateAuthenticationOptions({
    rpID: rp.id,
    challenge: challenge(),
    userVerification: "required",
    timeout: CEREMONY_MS,
    allowCredentials: account.passkeys.map((p) => ({
      id: p.credentialId,
      transports: p.transports as AuthenticatorTransport[],
    })),
  });
  const ceremony = await begin({
    kind: "step-up",
    challenge: options.challenge,
    rp: rp.id,
    account: account.id,
    session,
    purpose,
  });
  return { ceremony, options };
}

const STEP_UP_REFUSED = refusal(
  400,
  "passkey_not_verified",
  "That passkey couldn't be verified for this account. Use a passkey already on it, and try again.",
);

/**
 * What a step-up's answer proves: that a passkey already on the account
 * answered the ceremony this session started, with user verification;
 * with what it was for, and the passkey's counter and last use written
 * back.
 */
export async function verifyStepUp(
  rp: RelyingParty,
  account: string,
  session: string,
  input: { ceremony: unknown; credential: unknown },
): Promise<{ account: AgentAccount; purpose: StepUpFor } | Refusal> {
  const ceremony = await take(input.ceremony, "step-up", rp);
  if (
    !ceremony?.purpose ||
    ceremony.account !== account ||
    ceremony.session !== session
  )
    return EXPIRED;
  const response = input.credential as AuthenticationResponseJSON;
  const handle = response?.response?.userHandle;
  if (handle && handle !== account) return STEP_UP_REFUSED;
  const found = await loadAccount(account);
  const passkey = found?.account.passkeys.find(
    (p) => typeof response?.id === "string" && p.credentialId === response.id,
  );
  if (!found || !passkey) return STEP_UP_REFUSED;
  const counter = await asserted(rp, ceremony.challenge, passkey, response);
  if (counter === undefined) return STEP_UP_REFUSED;
  const next = await used(account, passkey.id, counter);
  return next ? { account: next, purpose: ceremony.purpose } : STEP_UP_REFUSED;
}
