import { tokenHash } from "@poppy-lab/pap-client";
import { clientFor } from "./agent-keys";
import type { Connection } from "./run-types";

/** Local continuity of a validated default-resource exchange, not proof of
 * OAuth subject/audience or permission to dispatch. Only Direct Sign-In may
 * establish a new stamp. Never reconstruct one for a legacy row. */
export function defaultGrantStamp(
  c: Connection,
  issuer: string,
  clientId: string,
): string | undefined {
  try {
    const origin = new URL(c.url).origin;
    const key = c.dpop;
    if (
      !origin.startsWith("https://") ||
      issuer !== origin ||
      c.company?.metadata?.issuer !== issuer ||
      c.company.profile.issuer !== issuer ||
      c.company.profile.identifier !== origin ||
      clientFor(c) !== clientId ||
      !c.company.metadata.dpop_signing_alg_values_supported?.includes(
        "ES256",
      ) ||
      !c.incarnation ||
      !c.user ||
      !c.companyAccount ||
      !Number.isSafeInteger(c.consentVersion) ||
      !(c.consentVersion! > 0) ||
      c.tokenType !== "DPoP" ||
      !c.token ||
      !c.accountToken ||
      !c.scopes?.trim() ||
      !Number.isSafeInteger(c.tokenExpires) ||
      !(c.tokenExpires! > 0) ||
      key?.kty !== "EC" ||
      key.crv !== "P-256" ||
      !key.x ||
      !key.y ||
      !key.d
    )
      return undefined;
    // No tokens or key material are copied into the persisted metadata.
    return tokenHash(
      JSON.stringify([
        "default-dpop-v1",
        origin,
        issuer,
        clientId,
        c.incarnation,
        c.user,
        c.companyAccount,
        c.consentVersion,
        c.scopes,
        c.tokenExpires,
        c.token,
        c.accountToken,
        key.x,
        key.y,
        key.d,
      ]),
    );
  } catch {
    // A missing binding disables only the experimental read path.
    return undefined;
  }
}

/** Expiry and PAP session/lease checks belong at use time. An expired access
 * token can still be the predecessor of a valid refresh. */
export function matchesDefaultGrant(c: Connection): boolean {
  try {
    return (
      !!c.defaultGrantStamp &&
      c.defaultGrantStamp ===
        defaultGrantStamp(c, new URL(c.url).origin, clientFor(c))
    );
  } catch {
    return false;
  }
}
