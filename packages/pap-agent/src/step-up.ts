/**
 * A step-up: before a passkey is added to an account or removed from it,
 * or a channel is linked to it with a code, the session asking must show
 * that its owner is there now, with a passkey already on the account.
 * A session alone (a cookie or a token someone copied) can't then add a
 * passkey of its own and keep the account, or remove the owner's.
 *
 * It is a WebAuthn assertion (`stepUpOptions` and `verifyStepUp` in
 * `passkeys.ts`): the options name the operation (and for a removal, the
 * passkey), the challenge is kept for five minutes and taken once, and
 * only the session that asked can answer it. The answer is a grant: 32
 * random bytes, kept only as a hash, for two minutes, taken once, and
 * good only for that account, that session and that operation. The
 * client sends it with the operation in the `Poppy-Step-Up` header.
 *
 * Creating an account needs none (there is no passkey yet to prove), and
 * neither does ending sessions, signing out or reading: they take access
 * away or change nothing.
 */
import { createHash, randomBytes } from "node:crypto";
import {
  accountBackend,
  loadSession,
  putSession,
  takeOnce,
} from "./account-store";
import type { StepUpFor } from "./passkeys";

/** A grant is good this long after the passkey answered. */
export const STEP_UP_MS = 2 * 60000;

type Grant = StepUpFor & {
  account: string;
  session: string;
  expires: number;
  used?: true;
};
const grantBucket = (grant: string) =>
  `step-up:${createHash("sha256").update(grant).digest("base64url")}`;
const isGrant = (grant: unknown): grant is string =>
  typeof grant === "string" && /^[A-Za-z0-9_-]{43}$/.test(grant);

/** What a client is answered after a step-up: the grant and its end. */
export type StepUpGrant = {
  stepUp: string;
  operation: StepUpFor["operation"];
  /** Milliseconds since 1970: use it before then. */
  expiresAt: number;
};

/**
 * A new grant for `purpose`, after a passkey on the account answered the
 * session's step-up; the session notes when its owner last proved they
 * were there (`ApiSession.verified`).
 */
export async function grantStepUp(
  account: string,
  session: string,
  purpose: StepUpFor,
): Promise<StepUpGrant> {
  const stepUp = randomBytes(32).toString("base64url");
  const expires = Date.now() + STEP_UP_MS;
  const grant: Grant = {
    account,
    session,
    operation: purpose.operation,
    ...(purpose.passkey ? { passkey: purpose.passkey } : {}),
    expires,
  };
  if (
    !(await accountBackend().put(
      grantBucket(stepUp),
      "grant",
      grant,
      null,
      expires,
    ))
  )
    throw new Error("Step-up conflict");
  const found = await loadSession(account, session);
  if (found)
    await putSession(
      { ...found.session, verified: Date.now() },
      found.version,
    ).catch(() => false);
  return { stepUp, operation: purpose.operation, expiresAt: expires };
}

/**
 * Takes the grant a request carries for `purpose`: `missing` when it
 * carries none, `invalid` when it is unknown, used, expired, or another
 * session's, account's, operation's or passkey's (spent all the same).
 */
export async function takeStepUp(
  grant: string | null | undefined,
  account: string,
  session: string,
  purpose: StepUpFor,
): Promise<"ok" | "missing" | "invalid"> {
  if (!grant) return "missing";
  if (!isGrant(grant)) return "invalid";
  const taken = await takeOnce<Grant>(grantBucket(grant), "grant");
  return taken &&
    taken.account === account &&
    taken.session === session &&
    taken.operation === purpose.operation &&
    taken.passkey === purpose.passkey
    ? "ok"
    : "invalid";
}
