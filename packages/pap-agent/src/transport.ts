import {
  approvalHeader,
  assertion,
  configureRetryStore,
  discoverCompany,
  newSessionId,
  onWorkers,
  proof,
  protocolRequest,
  ProtocolError,
  vault,
  type Approval,
  type EspiRequestOptions,
  type FdxRequestOptions,
  type RetryState,
} from "@poppy-lab/pap-client";
import type { JWK } from "jose";
import { clientFor, identity } from "./agent-keys";
import { ApprovalDeadlineExceeded } from "./approval-deadline";
import { approveInConversation } from "./conversations";
import { defaultGrantStamp, matchesDefaultGrant } from "./default-grant";
import { allowedLocalOrigins } from "./deployment";
import {
  hasLocalNativeTransport,
  isLocalNativeTransportOrigin,
} from "./local-native-transport";
import { validateHttpApprovalResult } from "./operation-validation";
import { activeAgentRuntime } from "./runtime-snapshot";
import type { Connection, Operation } from "./run-types";
import { accountConfiguration, newSession, sessionHeaders } from "./session";
import {
  AccountScopeReduced,
  scopeLossOwner,
  scopeLossSignal,
  signalScopeLoss,
} from "./scope-loss";
import { keepTokenFields, scopeReduced, tokenResponse } from "./token-response";
import { forgetReducedScope } from "./transcript";
import { UserFacingError } from "./user-error";

const globalState = globalThis as typeof globalThis & {
  papRetry?: ReturnType<typeof vault<RetryState>>;
  papRetryConfigured?: boolean;
};
// Retry-After cooldowns: durable in Node; per isolate in Workers. Initialized
// lazily before the first outgoing protocol or discovery request rather than
// at module load. Only marks configured once a store is actually installed so
// a test-mode call never permanently suppresses initialization.
export function ensureRetryStore() {
  if (globalState.papRetryConfigured) return;
  const nodeEnv = activeAgentRuntime()?.nodeEnv ?? process.env.NODE_ENV;
  if (onWorkers() || nodeEnv === "test" || process.env.VITEST) return;
  globalState.papRetryConfigured = true;
  configureRetryStore(
    (globalState.papRetry ??= vault<RetryState>("retry-after", () => ({
      until: 0,
      entries: [],
    }))),
  );
}

/** TEST ONLY: resets lazy Retry-After store initialization to simulate restart. */
export function resetRetryStoreForTest() {
  delete globalState.papRetryConfigured;
  delete globalState.papRetry;
}

function assertLocalNativeDestination(url: string): string | undefined {
  if (!hasLocalNativeTransport()) return;
  const target = new URL(url);
  if (
    !isLocalNativeTransportOrigin(target.origin) ||
    target.protocol !== "http:" ||
    target.username ||
    target.password
  )
    throw new Error("Request outside the Local Native transport origin");
  return target.origin;
}

/** Shared outgoing protocol request wrapper: ensures Retry-After persistence first. */
export async function outgoingProtocolRequest(
  url: string,
  init: Parameters<typeof protocolRequest>[1] = {},
  dpop?: Parameters<typeof protocolRequest>[3],
  options?: Parameters<typeof protocolRequest>[4],
) {
  const origin = assertLocalNativeDestination(url);
  ensureRetryStore();
  return protocolRequest(
    url,
    init,
    origin === undefined ? [...allowedLocalOrigins()] : [origin],
    dpop,
    options,
  );
}

/** Shared outgoing discovery wrapper: ensures Retry-After persistence first. */
export async function outgoingDiscoverCompany(
  url: string,
  options: Parameters<typeof discoverCompany>[1] = {},
) {
  const origin = assertLocalNativeDestination(url);
  ensureRetryStore();
  return discoverCompany(
    url,
    origin === undefined
      ? { allowedPrivateOrigins: [...allowedLocalOrigins()], ...options }
      : {
          requiredOrigin: origin,
          allowedPrivateOrigins: [origin],
          ...(options.timeoutMs === undefined
            ? {}
            : { timeoutMs: options.timeoutMs }),
        },
  );
}

/** The headers a DPoP nonce retry signs again: the Session JWT and its operator signature. */
const RESIGNED = [
  "Poppy-Session",
  "Signature",
  "Signature-Input",
  "Signature-Agent",
] as const;

/** The service a request URL belongs to: the conversation endpoint or the API base. */
function serviceFor(connection: Connection, url: string) {
  const endpoint = connection.conversation?.endpoint;
  const inside = (base: string) =>
    url === base ||
    url.startsWith(base.replace(/\/$/, "") + "/") ||
    url.startsWith(base + "?");
  if (endpoint && inside(endpoint)) return endpoint;
  if (connection.apiBase && inside(connection.apiBase))
    return connection.apiBase;
  return undefined;
}
const sameUrl = (a: string, b: string) => {
  try {
    const x = new URL(a),
      y = new URL(b);
    return (
      x.protocol === y.protocol &&
      x.host.toLowerCase() === y.host.toLowerCase() &&
      x.pathname.replace(/\/$/, "") === y.pathname.replace(/\/$/, "") &&
      !x.search &&
      !x.hash
    );
  } catch {
    return false;
  }
};

/**
 * §4.5: before the first signed-in call to a service, its protected resource
 * metadata (RFC 9728 §3.1), used only if its `resource` is the service URL.
 * A `resource` other than the domain's means the service takes only its own
 * tokens. Without usable metadata, the default token works there.
 */
async function serviceResource(connection: Connection, service: string) {
  const cached = connection.services?.[service];
  if (cached && cached.until > Date.now()) return cached.resource;
  const url = new URL(service);
  const path = url.pathname.replace(/\/$/, "");
  const metadata = `${url.origin}/.well-known/oauth-protected-resource${path}`;
  let resource: string | undefined;
  let ttl = 3600000;
  try {
    const value = (await outgoingProtocolRequest(metadata)) as {
      resource?: unknown;
    };
    if (typeof value?.resource === "string" && sameUrl(value.resource, service))
      resource = value.resource;
  } catch (error) {
    // A 404 means no metadata; other failures are retried sooner.
    if (!(error instanceof ProtocolError && error.status === 404)) ttl = 300000;
  }
  const services = (connection.services ??= {});
  for (const k of Object.keys(services).slice(0, -15)) delete services[k];
  services[service] = {
    ...(resource ? { resource } : {}),
    until: Date.now() + ttl,
  };
  return resource;
}

/**
 * §4.5: a token for one service's resource, from the refresh token (no new
 * sign-in), with the same DPoP key (§4.4). `invalid_target` means the
 * Company doesn't offer that service signed in.
 */
async function resourceToken(connection: Connection, resource: string) {
  const tokens = (connection.resourceTokens ??= {});
  const cached = tokens[resource];
  if (
    cached &&
    ("unavailable" in cached ? cached.until : cached.expires - 60000) >
      Date.now()
  )
    return cached;
  if (!connection.accountToken || !connection.scopes)
    throw new Error("Sign in required");
  const dpop = usesDpop(connection) ? connection.dpop : undefined;
  if (usesDpop(connection) && !dpop) throw new Error("Sign in required");
  const { companyAccount, consentVersion, accountToken, scopes } = connection;
  const sameGrant = () =>
    connection.companyAccount === companyAccount &&
    connection.consentVersion === consentVersion;
  const current = () =>
    sameGrant() &&
    connection.accountToken === accountToken &&
    connection.scopes === scopes &&
    connection.resourceTokens === tokens;
  try {
    const { response } = await tokenRequest(
      connection,
      {
        grant_type: "refresh_token",
        refresh_token: accountToken,
        resource,
      },
      dpop,
    );
    const result = tokenResponse(response, scopes, !!dpop, false);
    const run = scopeLossOwner(connection);
    if (run) scopeLossSignal(run).throwIfAborted();
    // A service rotation cannot attest which refresh token is live. Even a
    // late rotation invalidates continuity, but must not replace the winner.
    if (
      sameGrant() &&
      result.refreshToken &&
      result.refreshToken !== accountToken
    )
      delete connection.defaultGrantStamp;
    if (!current()) throw new Error("Account grant changed during renewal");
    if (result.refreshToken) connection.accountToken = result.refreshToken;
    return (tokens[resource] = {
      value: result.accessToken,
      type: result.tokenType,
      expires: result.expires,
    });
  } catch (error) {
    if (
      current() &&
      error instanceof ProtocolError &&
      error.code === "invalid_target"
    )
      return (tokens[resource] = {
        unavailable: true as const,
        until: Date.now() + 3600000,
      });
    throw error;
  }
}

function markAccountFailure(connection: Connection, error: unknown) {
  if (
    error instanceof ProtocolError &&
    error.status < 500 &&
    ["invalid_grant", "invalid_token"].includes(error.code ?? "")
  ) {
    connection.accountUnavailable = true;
    delete connection.defaultGrantStamp;
  }
}

/**
 * Sends one request to a Company API or protocol endpoint with the Session
 * header, `Poppy-Version` and, when signed in, the access token. Only
 * `session_ended` starts a new Session and resends, once (§5.5).
 * `invalid_session` isn't retried: a new Session would fail the same way.
 * `version_unsupported` stops: this client implements 1.0 only (§3.4).
 */
/**
 * One GET in the connection's Session as it is, with exactly this access
 * token: no renewal, no per-service token, and no new Session on
 * `session_ended`, which `papRequest` would start. For a check whose
 * answer is the Session's (§5.4), so its refusal is read, not retried.
 * `accepted` is a success; `session_ended` the Company refusing the token
 * in this Session; anything else, error or not, is `unknown`.
 */
export async function probeSession(
  connection: Connection,
  url: string,
  token: { value: string; type: "DPoP" | "Bearer"; key?: JWK | undefined },
): Promise<"accepted" | "session_ended" | "unknown"> {
  try {
    assertLocalNativeDestination(connection.url);
    assertLocalNativeDestination(url);
    const headers = await sessionHeaders(connection, url, "GET", token);
    await outgoingProtocolRequest(
      url,
      { method: "GET", headers },
      token.type === "DPoP"
        ? {
            key: token.key!,
            token: token.value,
            resign: async () => {
              const fresh = await sessionHeaders(connection, url, "GET", token);
              return Object.fromEntries(
                RESIGNED.flatMap((k) => (fresh[k] ? [[k, fresh[k]]] : [])),
              );
            },
          }
        : undefined,
    );
    return "accepted";
  } catch (error) {
    return error instanceof ProtocolError &&
      error.status === 400 &&
      error.code === "session_ended"
      ? "session_ended"
      : "unknown";
  }
}

export async function papRequest(
  connection: Connection,
  url: string,
  /**
   * PUT only for `poppylab.dev/fdx` consent revocation and DELETE only for
   * `poppylab.dev/espi` authorization revocation: the User's actions.
   */
  method: "GET" | "POST" | "PUT" | "DELETE",
  body?: unknown,
  options: {
    signedOut?: boolean;
    /** Interrupt only the final GET, never grant renewal or a mutation. */
    readSignal?: AbortSignal;
    approval?: Approval;
    beforeSend?: () => void;
    /** A success without a body (202 or 204) resolves to null. */
    acceptEmpty?: boolean;
    /**
     * An error that is no Poppy or OAuth error keeps its body (as
     * `ProtocolError.body`), for an API with error bodies of its own.
     */
    errorBody?: boolean;
    /**
     * A success is a document of this type, read as a `BinaryBody` of at
     * most `maxBytes` (a statement PDF, an ESPI-shaped Atom feed). Sent as
     * the request's Accept.
     */
    binary?: FdxRequestOptions | EspiRequestOptions;
  } = {},
) {
  assertLocalNativeDestination(connection.url);
  assertLocalNativeDestination(url);
  const run = scopeLossOwner(connection);
  const scope = run && scopeLossSignal(run);
  const read =
    method === "GET" && !options.approval ? options.readSignal : undefined;
  const signal =
    scope && read ? AbortSignal.any([scope, read]) : (scope ?? read);
  signal?.throwIfAborted();
  if (connection.accountToken && !options.signedOut)
    await renewIfNeeded(connection);
  signal?.throwIfAborted();
  let token =
    connection.token && !options.signedOut && !connection.accountUnavailable
      ? {
          value: connection.token,
          type: connection.tokenType ?? ("DPoP" as "DPoP" | "Bearer"),
          key: connection.dpop,
        }
      : undefined;
  // §4.5: a service with its own resource gets its own token.
  const service = token ? serviceFor(connection, url) : undefined;
  const resource = service
    ? await serviceResource(connection, service)
    : undefined;
  read?.throwIfAborted();
  if (
    token &&
    resource &&
    !sameUrl(resource, new URL(connection.company!.discoveryUrl).origin)
  ) {
    const own = await resourceToken(connection, resource);
    token =
      "unavailable" in own
        ? undefined
        : { value: own.value, type: own.type, key: connection.dpop };
  }
  const beforeSend = signal
    ? () => {
        signal.throwIfAborted();
        options.beforeSend?.();
      }
    : options.beforeSend;
  const send = async () => {
    read?.throwIfAborted();
    const headers = {
      ...(await sessionHeaders(connection, url, method, token)),
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      ...(options.binary ? { Accept: options.binary.accept } : {}),
      ...(options.approval
        ? { "Poppy-Approval": approvalHeader(options.approval) }
        : {}),
    };
    signal?.throwIfAborted();
    return outgoingProtocolRequest(
      url,
      {
        method,
        headers,
        ...(read && signal ? { signal } : {}),
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      },
      token?.type === "DPoP"
        ? {
            key: token.key!,
            token: token.value,
            resign: async () => {
              const fresh = await sessionHeaders(
                connection,
                url,
                method,
                token,
              );
              return Object.fromEntries(
                RESIGNED.flatMap((k) => (fresh[k] ? [[k, fresh[k]]] : [])),
              );
            },
          }
        : undefined,
      options.acceptEmpty || options.errorBody || options.binary || beforeSend
        ? {
            ...(options.acceptEmpty ? { acceptEmpty: true } : {}),
            ...(beforeSend ? { beforeSend } : {}),
            ...(options.errorBody ? { errorBody: true } : {}),
            ...(options.binary
              ? { binary: { maxBytes: options.binary.maxBytes } }
              : {}),
          }
        : undefined,
    );
  };
  try {
    try {
      return await send();
    } catch (error) {
      if (
        error instanceof ProtocolError &&
        error.status === 400 &&
        error.code === "session_ended"
      ) {
        read?.throwIfAborted();
        newSession(connection);
        return await send();
      }
      throw error;
    }
  } catch (error) {
    if (
      error instanceof ProtocolError &&
      error.status === 400 &&
      error.code === "version_unsupported"
    ) {
      read?.throwIfAborted();
      // §3.4: fetch poppy.json again, without a cached copy, and choose
      // again. Another version: a new Session and the request once more.
      // The same one: stop sending it.
      const before = connection.company!.profile.version;
      const fresh = await outgoingDiscoverCompany(connection.url);
      if (fresh.profile.version !== before) {
        connection.company = fresh;
        newSession(connection);
        try {
          return await send();
        } catch (again) {
          markAccountFailure(connection, again);
          throw again;
        }
      }
      throw new UserFacingError(
        "This Company no longer serves a protocol version Poppy Lab implements (1.x). The request wasn't sent again.",
      );
    }
    markAccountFailure(connection, error);
    throw error;
  }
}

async function tokenRequest(
  connection: Connection,
  params: Record<string, string>,
  dpop?: JWK,
) {
  assertLocalNativeDestination(connection.url);
  const config = accountConfiguration(connection);
  const endpoint = config.token_endpoint;
  assertLocalNativeDestination(endpoint);
  const keys = await identity();
  const client = clientFor(connection);
  const body = new URLSearchParams({
    ...params,
    client_id: client,
    client_assertion_type:
      "urn:ietf:params:oauth:client-assertion-type:jwt-bearer",
    client_assertion: await assertion(
      keys.privateKey,
      client,
      client,
      config.issuer,
    ),
  });
  const response = (await outgoingProtocolRequest(
    endpoint,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        ...(dpop ? { DPoP: await proof(dpop, endpoint, "POST") } : {}),
      },
      body: body.toString(),
    },
    dpop
      ? {
          key: dpop,
          assertions: { key: keys.privateKey, client, issuer: config.issuer },
        }
      : undefined,
  )) as Record<string, unknown>;
  return { response, issuer: config.issuer, clientId: client };
}

/**
 * RFC 9126 (§4.2): pushes the authorization request with the client
 * assertion, and a DPoP proof when tokens are DPoP-bound, so the Company can
 * bind the code to that key. Returns the `request_uri` to open.
 */
export async function pushAuthorizationRequest(
  connection: Connection,
  params: Record<string, string>,
  dpop?: JWK,
) {
  assertLocalNativeDestination(connection.url);
  const config = accountConfiguration(connection);
  const endpoint = config.pushed_authorization_request_endpoint!;
  assertLocalNativeDestination(endpoint);
  const keys = await identity();
  const client = clientFor(connection);
  const result = (await outgoingProtocolRequest(
    endpoint,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        ...(dpop ? { DPoP: await proof(dpop, endpoint, "POST") } : {}),
      },
      body: new URLSearchParams({
        ...params,
        client_assertion_type:
          "urn:ietf:params:oauth:client-assertion-type:jwt-bearer",
        client_assertion: await assertion(
          keys.privateKey,
          client,
          client,
          config.issuer,
        ),
      }).toString(),
    },
    dpop
      ? {
          key: dpop,
          assertions: { key: keys.privateKey, client, issuer: config.issuer },
        }
      : undefined,
  )) as { request_uri?: unknown };
  if (
    typeof result?.request_uri !== "string" ||
    result.request_uri.length > 512 ||
    // RFC 9126 §2.2: its format is the server's choice; a printable URI.
    !/^[A-Za-z][A-Za-z0-9+.-]*:[\x21-\x7e]+$/.test(result.request_uri)
  )
    throw new Error("Invalid pushed authorization response");
  return result.request_uri;
}

/** Whether the issuer binds access tokens with DPoP (RFC 9449 §5.1). */
export const usesDpop = (connection: Connection) =>
  !!connection.company?.metadata?.dpop_signing_alg_values_supported?.includes(
    "ES256",
  );

async function renewIfNeeded(connection: Connection) {
  if (
    connection.accountToken &&
    (!connection.token || (connection.tokenExpires ?? 0) < Date.now() + 60000)
  )
    await renewAccount(connection);
}

/**
 * refresh_token grant (§4.4) within the current scopes. A refresh that
 * omits refresh_token keeps the existing one. No Session is involved.
 */
export async function renewAccount(connection: Connection): Promise<void> {
  const origin = assertLocalNativeDestination(connection.url);
  let exchanges = renewing.get(connection);
  if (!exchanges) renewing.set(connection, (exchanges = new Map()));
  const existing = exchanges.get(origin);
  if (existing) return existing;
  const pending = refreshAccount(connection).finally(() =>
    exchanges.delete(origin),
  );
  exchanges.set(origin, pending);
  return pending;
}

// Parallel refreshes may share an exchange only under the same transport policy.
const renewing = new WeakMap<
  Connection,
  Map<string | undefined, Promise<void>>
>();

async function refreshAccount(connection: Connection) {
  if (!connection.accountToken || !connection.scopes) {
    delete connection.defaultGrantStamp;
    throw new Error("Sign in required");
  }
  const run = scopeLossOwner(connection);
  const signal = run && scopeLossSignal(run);
  signal?.throwIfAborted();
  // §4.4: refresh with the DPoP key the refresh token was issued with.
  if (usesDpop(connection) && !connection.dpop) {
    delete connection.defaultGrantStamp;
    throw new Error("Sign in required");
  }
  const dpop = usesDpop(connection) ? connection.dpop : undefined;
  const scopes = connection.scopes;
  const refreshToken = connection.accountToken;
  const {
    companyAccount,
    consentVersion,
    defaultGrantStamp: priorStamp,
  } = connection;
  const matchedBefore =
    !connection.accountUnavailable && matchesDefaultGrant(connection);
  const sameGrant = () =>
    connection.companyAccount === companyAccount &&
    connection.consentVersion === consentVersion;
  let exchange;
  let result;
  try {
    exchange = await tokenRequest(
      connection,
      {
        grant_type: "refresh_token",
        refresh_token: refreshToken,
        scope: scopes,
      },
      dpop,
    );
    result = tokenResponse(exchange.response, scopes, !!dpop, false);
  } catch (error) {
    signal?.throwIfAborted();
    if (sameGrant()) markAccountFailure(connection, error);
    throw error instanceof ProtocolError
      ? error
      : new Error("Invalid account renewal");
  }
  const stampUnchanged = connection.defaultGrantStamp === priorStamp;
  const matchedAfter =
    !connection.accountUnavailable && matchesDefaultGrant(connection);
  if (!sameGrant() || (!stampUnchanged && matchedAfter)) {
    if (stampUnchanged && !matchedAfter) delete connection.defaultGrantStamp;
    throw new Error("Account grant changed during renewal");
  }
  const reduced = scopeReduced(scopes, result.scope);
  if (
    connection.accountToken !== refreshToken ||
    connection.scopes !== scopes
  ) {
    // A resource-specific token exchange can have rotated the refresh token.
    // Do not overwrite it, but still honor an observed reduction of this grant.
    if (!matchedAfter || reduced) delete connection.defaultGrantStamp;
    if (run && reduced && connection.accountToken) {
      delete connection.token;
      delete connection.tokenExpires;
      delete connection.resourceTokens;
      forgetReducedScope(run, connection);
      // The next request uses the rotated token, within the remaining scopes.
      connection.scopes = result.scope;
      throw signalScopeLoss(run, connection);
    }
    throw new Error("Account grant changed during renewal");
  }
  if (!reduced) signal?.throwIfAborted();
  const carryStamp =
    !!dpop && !reduced && matchedBefore && matchedAfter && stampUnchanged;
  delete connection.defaultGrantStamp;
  if (reduced) {
    delete connection.resourceTokens;
    if (!run) {
      // No live conversation to purge: never use the old access token or
      // proceed under the new grant without invalidating its context.
      connection.accountUnavailable = true;
      delete connection.token;
      delete connection.tokenExpires;
      delete connection.accountToken;
      delete connection.scopes;
      throw new AccountScopeReduced();
    }
    forgetReducedScope(run, connection);
  }
  delete connection.accountUnavailable;
  connection.token = result.accessToken;
  connection.tokenType = result.tokenType;
  connection.accountToken = result.refreshToken ?? refreshToken;
  connection.scopes = result.scope;
  connection.tokenExpires = result.expires;
  // poppylab.dev/fdx v1: the grant's consent id comes again on refresh, and
  // poppylab.dev/espi v1: its subscription and authorization URIs.
  keepTokenFields(connection, result, false);
  if (carryStamp) {
    const stamp = defaultGrantStamp(
      connection,
      exchange.issuer,
      exchange.clientId,
    );
    if (stamp) connection.defaultGrantStamp = stamp;
  }
  if (reduced && run) {
    throw signalScopeLoss(run, connection);
  }
}

/**
 * Operations v3 §6: this revision's approval, as first sent. `user`: the
 * User clicked Approve (`tap`). `agent`: Iris approved on a standing
 * instruction the User wrote, with no `input_type`. The reference names
 * this playground's ledger entry, never shared across Companies. A retry
 * sends the very same approval (§7); a different approver is a new one.
 */
export function approvalFor(
  op: Operation,
  approver: "user" | "agent" = "user",
  /**
   * How the User gave their answer (Operations v3 §6): `tap` for a button,
   * `typed` for their own words in the chat. Kept with the approval, so a
   * retry says the same.
   */
  input: "tap" | "typed" = "tap",
): Approval {
  if (!op.approval || (op.approval.approver ?? "user") !== approver)
    op.approval = {
      approver,
      approved_at: Math.floor(Date.now() / 1000),
      reference: `apr_${newSessionId().slice(0, 24)}`,
      ...(approver === "user" && input !== "tap" ? { input_type: input } : {}),
    };
  return {
    operation_id: op.operation_id,
    revision: op.revision,
    approver,
    approved_at: op.approval.approved_at,
    ...(approver === "user"
      ? { input_type: op.approval.input_type ?? "tap" }
      : {}),
    reference: op.approval.reference,
  };
}
/** The User's own approval (kept for callers that only ever send that). */
export const userApproval = (op: Operation) => approvalFor(op, "user");

/**
 * Operations v3 §6: resends the exact request with the User's approval in
 * Poppy-Approval, or sends it in a message of the operation's conversation.
 */
export async function sendApproval(
  connection: Connection,
  op: Operation,
  approver: "user" | "agent" = "user",
  input: "tap" | "typed" = "tap",
  deadline?: number,
) {
  const beforeSend =
    deadline === undefined
      ? undefined
      : () => {
          if (!(Date.now() < deadline)) throw new ApprovalDeadlineExceeded();
        };
  const approval = approvalFor(op, approver, input);
  if (op.request?.conversation) {
    const receipt = await approveInConversation(
      connection,
      op,
      approval,
      (c, url, method, body) =>
        papRequest(
          c,
          url,
          method,
          body,
          beforeSend && method === "POST" ? { beforeSend } : undefined,
        ),
    );
    // Only a drained, correlated receipt for this approval reaches here.
    return { operation_id: approval.operation_id, ...receipt };
  }
  if (!op.request) throw new Error("Operation request unavailable");
  // As for the request itself: a refusal's own body is kept on the error,
  // so the card can show a number from it (never its words).
  const result = await papRequest(
    connection,
    op.request.url,
    "POST",
    op.request.body,
    {
      approval,
      ...(beforeSend ? { beforeSend } : {}),
      errorBody: true,
    },
  ).catch((error: unknown) => {
    if (
      error instanceof ProtocolError &&
      error.code === "approval_declined" &&
      (error.status !== 403 ||
        error.declined?.operation_id !== approval.operation_id ||
        error.declined.revision !== approval.revision)
    )
      // Not a refusal of this approval, so the send's outcome is unknown.
      throw new Error("Unconfirmed approval decline");
    throw error;
  });
  validateHttpApprovalResult(approval, result);
  return result;
}

/** RFC 7009 revocation of one refresh token (§4.6). */
export async function revokeRefreshToken(
  connection: Connection,
  token: string,
) {
  assertLocalNativeDestination(connection.url);
  const config = accountConfiguration(connection);
  assertLocalNativeDestination(config.revocation_endpoint);
  const client = clientFor(connection);
  const keys = await identity();
  await outgoingProtocolRequest(
    config.revocation_endpoint,
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        token,
        token_type_hint: "refresh_token",
        client_id: client,
        client_assertion_type:
          "urn:ietf:params:oauth:client-assertion-type:jwt-bearer",
        client_assertion: await assertion(
          keys.privateKey,
          client,
          client,
          config.issuer,
        ),
      }).toString(),
    },
    undefined,
    { acceptEmpty: true },
  );
}
