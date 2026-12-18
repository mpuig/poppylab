import {
  extensionsHeader,
  operatorDirectory,
  operatorSignatureHeaders,
  POPPY_VERSION,
  proof,
  sessionKeyUsable,
  signSessionHeader,
  tokenHash,
  type OperatorKey,
} from "@poppy-lab/pap-client";
import { calculateJwkThumbprint, decodeJwt } from "jose";
import { isDeepStrictEqual } from "node:util";
import { hasNeed } from "./account-needs";
import { clientFor } from "./agent-keys";
import type { Connection } from "./run-types";
import { declaredExtensions } from "./session";
import type {
  OfflineDispatch,
  SignedRehearsal,
} from "./native-service-read-fixture";

/** Internal fixture evidence only. Neither a Connection nor discovery, service
 * metadata, or model output can attest to what an issuer bound to a token. */
export type SyntheticReadIssuance = Readonly<{
  kind: "synthetic-default-origin-issuance";
  issuer: string;
  clientId: string;
  resource: string;
  companyOrigin: string;
  apiBase: string;
  companyAccount: string;
  consentVersion: number;
  user: string;
  sessionId: string;
  sessionKeyThumbprint: string;
  scopes: string;
  accessTokenHash: string;
  dpopThumbprint: string;
  expires: number;
}>;

type InspectedRead = Readonly<{
  apiBase: string;
  url: string;
  scopes: readonly string[];
}>;

export function prepareSyntheticGrant(
  issuance: ReadonlyMap<string, SyntheticReadIssuance>,
  operator: OperatorKey,
): SignedRehearsal["prepare"] {
  return (input) =>
    nativeReadGrant({
      ...input,
      operator,
      issuance: issuance.get(input.target.apiBase),
    });
}

const denied = () => new Error("Native read not authorized");
const present = (value: unknown): value is string =>
  typeof value === "string" && value.trim().length > 0;
const scopeList = (scopes: readonly string[]) =>
  scopes.length &&
  [...scopes].every(
    (s) => typeof s === "string" && /^[\x21\x23-\x5b\x5d-\x7e]+$/.test(s),
  )
    ? [...new Set(scopes)].sort()
    : undefined;

function httpsUrl(value: string) {
  const url = new URL(value);
  if (
    url.protocol !== "https:" ||
    url.href !== value ||
    url.username ||
    url.password ||
    /[?#]/.test(value)
  )
    throw denied();
  return url;
}

/** A turn-local guard, not an issuer or transport. The host has already
 * inspected a parameterless GET at a default-resource API. Only the host may
 * supply synthetic issuance, the existing operator key, and offline dispatch.
 * The trusted dispatcher must call beforeSend synchronously at the final
 * send boundary after any async preparation. No live adapter, redirect or
 * retry is provided here. `current` must check
 * the live connection/turn, including lease, scope loss and inspected contract.
 * This cannot order remote dispatch against revocation in another process. */
export function nativeReadGrant({
  connection,
  target,
  issuance,
  operator,
  signal,
  current,
  dispatch,
  retainCheck,
}: {
  connection: Connection;
  target: InspectedRead;
  issuance: SyntheticReadIssuance | undefined;
  operator: OperatorKey;
  signal: AbortSignal;
  current: () => boolean;
  dispatch: OfflineDispatch;
  /** Keep the same grant checks through the synchronous record boundary. */
  retainCheck?: (check: () => void) => void;
}) {
  const { url, apiBase } = target;
  const required = scopeList(target.scopes);
  const evidence = issuance && { ...issuance };
  const { token, sessionId, user } = connection;
  const sessionKey = structuredClone(connection.sessionKey);
  const dpop = structuredClone(connection.dpop);
  let spent = false;

  return async function send(
    requestedUrl: string,
    method: string,
    body: unknown,
    scopes: readonly string[],
  ) {
    if (spent) throw denied();
    spent = true;
    try {
      const endpoint = httpsUrl(url);
      // Connection.apiBase, like openApiConnect's value, omits the final slash.
      const base = httpsUrl(apiBase.endsWith("/") ? apiBase : apiBase + "/");
      const origin = endpoint.origin;
      const granted = present(evidence?.scopes)
        ? scopeList(evidence.scopes.split(" "))
        : undefined;
      if (
        !evidence ||
        evidence.kind !== "synthetic-default-origin-issuance" ||
        !required ||
        !granted ||
        !required.every((scope) => granted.includes(scope)) ||
        !isDeepStrictEqual(required, scopeList(scopes)) ||
        requestedUrl !== url ||
        method !== "GET" ||
        body !== undefined ||
        base.origin !== origin ||
        !(
          endpoint.href === base.href.slice(0, -1) ||
          endpoint.href.startsWith(base.href)
        ) ||
        evidence.companyOrigin !== origin ||
        evidence.resource !== origin ||
        // The existing direct account flow only supports same-origin issuers.
        evidence.issuer !== origin ||
        evidence.apiBase !== apiBase ||
        !present(evidence.clientId) ||
        !present(evidence.companyAccount) ||
        !Number.isSafeInteger(evidence.consentVersion) ||
        evidence.consentVersion <= 0 ||
        !present(user) ||
        user !== evidence.user ||
        !present(sessionId) ||
        sessionId !== evidence.sessionId ||
        typeof token !== "string" ||
        !/^[A-Za-z0-9._~+/-]+=*$/.test(token) ||
        tokenHash(token) !== evidence.accessTokenHash ||
        !sessionKey ||
        !present(evidence.sessionKeyThumbprint) ||
        sessionKey.kid !== evidence.sessionKeyThumbprint ||
        !dpop ||
        dpop.kty !== "EC" ||
        dpop.crv !== "P-256" ||
        !present(dpop.d) ||
        !present(evidence.dpopThumbprint)
      )
        throw denied();

      const { clientId } = evidence;
      // The preexisting PAP key is trusted session state, not evidence of
      // OAuth issuance. Its stored expiry must agree with its delegation.
      const delegation = decodeJwt(sessionKey.delegation);
      if (
        delegation.iss !== clientId ||
        typeof delegation.exp !== "number" ||
        delegation.exp * 1000 !== sessionKey.expires
      )
        throw denied();
      const extensions = () => extensionsHeader(declaredExtensions(connection));
      const declared = extensions();
      const check = () => {
        if (signal.aborted || current() !== true || signal.aborted)
          throw denied();
        const company = connection.company;
        const service = connection.services?.[apiBase];
        if (
          !company ||
          new URL(connection.url).origin !== origin ||
          new URL(company.discoveryUrl).origin !== origin ||
          company.profile.identifier !== origin ||
          company.profile.issuer !== evidence.issuer ||
          company.metadata?.issuer !== evidence.issuer ||
          clientFor(connection) !== clientId ||
          connection.apiBase !== apiBase ||
          (service?.resource !== undefined && service.resource !== origin) ||
          connection.accountUnavailable ||
          hasNeed(connection) ||
          connection.companyAccount !== evidence.companyAccount ||
          connection.consentVersion !== evidence.consentVersion ||
          connection.user !== user ||
          connection.sessionId !== sessionId ||
          extensions() !== declared ||
          connection.scopes !== evidence.scopes ||
          connection.tokenType !== "DPoP" ||
          connection.token !== token ||
          connection.tokenExpires !== evidence.expires ||
          !Number.isFinite(evidence.expires) ||
          evidence.expires <= Date.now() ||
          !Number.isFinite(sessionKey.expires) ||
          !sessionKeyUsable(sessionKey, 0) ||
          !isDeepStrictEqual(connection.sessionKey, sessionKey) ||
          !isDeepStrictEqual(connection.dpop, dpop)
        )
          throw denied();
      };

      check();
      if (
        (await calculateJwkThumbprint(dpop)) !== evidence.dpopThumbprint ||
        (await calculateJwkThumbprint(sessionKey.privateKey)) !==
          evidence.sessionKeyThumbprint
      )
        throw denied();
      if (signal.aborted) throw denied();
      const authorization = `DPoP ${token}`;
      const poppySession = await signSessionHeader({
        key: sessionKey,
        clientId,
        audience: origin,
        sessionId,
        userId: user,
        method,
        url,
        accessToken: token,
      });
      const headers = {
        "Poppy-Version": POPPY_VERSION,
        ...(declared ? { "Poppy-Extensions": declared } : {}),
        "Poppy-Session": poppySession,
        Authorization: authorization,
        ...(await operatorSignatureHeaders({
          key: operator,
          agent: operatorDirectory(new URL(clientId).origin),
          method,
          url,
          poppySession,
          authorization,
        })),
        DPoP: await proof(dpop, url, method, token),
      };
      check();
      let open = true;
      let authorized = false;
      const beforeSend = () => {
        if (!open) throw denied();
        open = false;
        check();
        authorized = true;
      };
      try {
        const result = await dispatch(
          url,
          { method, headers, signal },
          beforeSend,
        );
        if (!authorized) throw denied();
        check();
        retainCheck?.(check);
        return result;
      } finally {
        open = false;
      }
    } catch {
      // Do not surface callback, signing, or transport errors carrying secrets.
      throw denied();
    }
  };
}
