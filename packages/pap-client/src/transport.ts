import {
  ProtocolError,
  errorCode,
  companyErrorCode,
  namedScopes,
  checkCooldown,
  recordCooldown,
  approvalId,
} from "./protocol-error.ts";
import { onWorkers } from "./on-workers.ts";
import { sseRpc } from "./mcp-wire.ts";
import { sseParser } from "./sse.ts";
import { proof, assertion } from "./session.ts";
import type { JWK } from "jose";
import ipaddr from "ipaddr.js";
import {
  authorizationServerMetadataSchema,
  companyExtensions,
  compatibleVersion,
  ESPI_EXTENSION,
  FDX_EXTENSION,
  IMPLEMENTED_VERSION,
  normalizeScopeHints,
  PapDiscoveryError,
  poppyDocumentSchema,
  protectedResourceMetadataSchema,
  type AuthorizationServerMetadata,
  type CompanyProfile,
  type PoppyDocument,
  type DiscoveredCompany,
  type DiscoveryTraceStep,
} from "@poppy-lab/pap-core";

const MAX_DOCUMENT_BYTES = 512_000;
const MAX_REDIRECTS = 3;

export interface DiscoveryOptions {
  allowedPrivateOrigins?: readonly string[];
  /** Require this origin for every discovery fetch, including redirects and metadata. */
  requiredOrigin?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

function metadataUrlForIssuer(issuer: string): URL {
  const url = new URL(issuer);
  const issuerPath = url.pathname.replace(/\/+$/, "");
  url.pathname = `/.well-known/oauth-authorization-server${issuerPath}`;
  url.search = "";
  url.hash = "";
  return url;
}

export function isPrivateAddress(address: string): boolean {
  // process() normalizes IPv4-mapped IPv6 before applying the range policy.
  return ipaddr.process(address).range() !== "unicast";
}

/** A name for this machine or network; `localhost.` is `localhost`. */
const localName = (fqdn: string) => {
  const hostname = fqdn.replace(/\.+$/, "");
  return (
    /(^|\.)(localhost|local|internal|localdomain|home\.arpa)$/i.test(
      hostname,
    ) || !hostname.includes(".")
  );
};
/**
 * Whether a URL's host is this machine's or a private network's by its
 * name or address alone (`localhost`, `*.local`, a name with no dot, a
 * loopback, private or link-local IP), with no DNS lookup.
 */
export function isLocalHost(hostname: string): boolean {
  const bare = hostname.replace(/^\[|\]$/g, "");
  return localName(bare) || (ipaddr.isValid(bare) && isPrivateAddress(bare));
}

function assertPublicHttpsHost(url: URL) {
  if (url.protocol !== "https:")
    throw new Error("Poppy discovery requires HTTPS");
  if (url.username || url.password)
    throw new Error("URLs with credentials are not allowed");
  if (isLocalHost(url.hostname))
    throw new Error(
      "Private, loopback, and link-local destinations are blocked",
    );
}

async function assertPublicHttps(
  url: URL,
  allowedPrivateOrigins: readonly string[],
  signal: AbortSignal,
) {
  const allowPrivateNetwork = allowedPrivateOrigins.includes(url.origin);
  if (
    url.protocol !== "https:" &&
    !(allowPrivateNetwork && url.protocol === "http:")
  ) {
    throw new Error("Poppy discovery requires HTTPS");
  }
  if (url.username || url.password)
    throw new Error("URLs with credentials are not allowed");
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  const { lookup } = await import("node:dns/promises");
  // A system lookup may outlive the request; its result cannot start a send.
  const addresses = await waitForTransportOperation(signal, () =>
    lookup(hostname, { all: true, verbatim: true }),
  );
  if (!Array.isArray(addresses)) throw new Error("DNS resolution failed");
  if (
    !addresses.length ||
    (!allowPrivateNetwork &&
      addresses.some(({ address }) => isPrivateAddress(address)))
  ) {
    throw new Error(
      "Private, loopback, and link-local destinations are blocked",
    );
  }
  return addresses;
}

async function sendWithSignal(
  signal: AbortSignal,
  beforeSend: (() => void) | undefined,
  send: () => Promise<Response>,
): Promise<Response> {
  let received: Response | undefined;
  const discard = () => {
    void received?.body?.cancel().catch(() => {});
    received = undefined;
  };
  try {
    return await waitForTransportOperation(signal, async () => {
      beforeSend?.();
      signal.throwIfAborted();
      const response = (received = await send());
      if (signal.aborted) discard();
      return response;
    });
  } catch (error) {
    discard();
    throw error;
  }
}

/** Node: pin the checked DNS answers to the connection (no DNS rebinding). */
async function pinnedRequest(
  url: URL,
  init: RequestInit & { signal: AbortSignal },
  addresses: Array<{ address: string; family: number }>,
  beforeSend?: () => void,
) {
  const { Agent, fetch: pinnedFetch } = await import("undici");
  init.signal.throwIfAborted();
  const agent = new Agent({
    connect: {
      lookup: (_hostname, lookupOptions, callback) => {
        const selected = addresses[0]!;
        if (lookupOptions.all) callback(null, addresses);
        else callback(null, selected.address, selected.family);
      },
    },
  });
  try {
    const response = await sendWithSignal(
      init.signal,
      beforeSend,
      async () =>
        (await pinnedFetch(url, {
          ...init,
          dispatcher: agent,
        } as Parameters<typeof pinnedFetch>[1])) as unknown as Response,
    );
    return { response, close: () => agent.destroy() };
  } catch (error) {
    await agent.destroy().catch(() => {});
    throw error;
  }
}

/** Why `publicFetch` refused: a name for a log, as an error's `name`. */
function refusal(name: string, message: string) {
  const error = new Error(message);
  error.name = name;
  return error;
}

/** The guards' own refusals, named for a log; any other error as it is. */
const REFUSALS: Array<[RegExp, string]> = [
  [/^Private, loopback/, "BlockedDestination"],
  [/requires HTTPS$/, "NotHttps"],
  [/^URLs with credentials/, "UrlCredentials"],
];
function named(error: unknown) {
  if (error instanceof Error && error.name === "Error")
    for (const [pattern, name] of REFUSALS)
      if (pattern.test(error.message)) error.name = name;
  return error;
}

/**
 * A `fetch` for a URL a Company named that is no Poppy endpoint (a UCP
 * profile or its MCP endpoint): HTTPS only, no credentials in the URL, and
 * no private, loopback or link-local destination, by its name and, on Node,
 * by its DNS answers, which are pinned to the connection. A redirect is
 * followed only after the same checks, for a GET or HEAD, or a 307 or 308
 * whose body is text or none; credentials in headers stay with the first
 * origin. The body is read whole, at most `maxBytes` (MAX_DOCUMENT_BYTES
 * unless given); `sseDone` may end an event stream early, once it holds
 * what the caller waits for. A refusal's `name` says why.
 */
export async function publicFetch(
  input: RequestInfo | URL,
  init: RequestInit = {},
  options: { maxBytes?: number; sseDone?: (text: string) => boolean } = {},
): Promise<Response> {
  // A Request's own method, headers and body are not read here.
  if (typeof input !== "string" && !(input instanceof URL))
    throw new TypeError("publicFetch takes a URL, not a Request");
  const maxBytes = options.maxBytes ?? MAX_DOCUMENT_BYTES;
  const signal = init.signal ?? AbortSignal.timeout(15000);
  const method = (init.method ?? "GET").toUpperCase();
  const resendable = init.body == null || typeof init.body === "string";
  const first = new URL(input);
  let currentUrl = first;
  let headers = new Headers(init.headers);
  for (let redirect = 0; redirect <= MAX_REDIRECTS; redirect += 1) {
    const workers = onWorkers();
    let addresses: Array<{ address: string; family: number }> = [];
    try {
      assertPublicHttpsHost(currentUrl);
      if (!workers) addresses = await assertPublicHttps(currentUrl, [], signal);
    } catch (error) {
      throw named(error);
    }
    const request = { ...init, headers, redirect: "manual" as const, signal };
    let close = async () => {};
    try {
      const response = workers
        ? await fetch(currentUrl, request)
        : await pinnedRequest(currentUrl, request, addresses).then((r) => {
            close = r.close;
            return r.response;
          });
      const location = response.headers.get("location");
      if (
        location &&
        response.status >= 300 &&
        response.status < 400 &&
        (method === "GET" ||
          method === "HEAD" ||
          ([307, 308].includes(response.status) && resendable))
      ) {
        await response.body?.cancel();
        currentUrl = new URL(location, currentUrl);
        if (currentUrl.origin !== first.origin) {
          headers = new Headers(headers);
          for (const name of ["authorization", "cookie", "proxy-authorization"])
            headers.delete(name);
        }
        continue;
      }
      // `Response` takes no other status; no server should send one.
      if (response.status < 200 || response.status > 599) {
        await response.body?.cancel();
        throw refusal("BadStatus", "Unsupported response status");
      }
      const sse =
        options.sseDone &&
        response.headers
          .get("content-type")
          ?.split(";")[0]
          ?.trim()
          .toLowerCase() === "text/event-stream";
      const chunks: Uint8Array[] = [];
      let size = 0;
      const reader = response.body?.getReader();
      if (reader)
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            size += value.byteLength;
            if (size > maxBytes)
              throw refusal("TooLarge", "Document is too large");
            chunks.push(value);
            // A stream a server keeps open ends here, with what it sent.
            if (sse && options.sseDone!(Buffer.concat(chunks).toString("utf8")))
              break;
          }
        } finally {
          await reader.cancel().catch(() => {});
        }
      // 204, 205 and 304 take no body.
      return new Response(
        size && ![204, 205, 304].includes(response.status)
          ? Buffer.concat(chunks)
          : null,
        { status: response.status, headers: response.headers },
      );
    } finally {
      await close();
    }
  }
  throw refusal("TooManyRedirects", "Too many redirects");
}

async function fetchJsonSafely(
  initialUrl: URL,
  options: Required<
    Pick<DiscoveryOptions, "allowedPrivateOrigins" | "fetchImpl" | "timeoutMs">
  > & {
    requiredOrigin?: string;
    request?: RequestInit;
    protocol?: boolean;
    mcp?: boolean;
    acceptEmpty?: boolean;
    /** Keep the body of an error that is no Poppy or OAuth error. */
    errorBody?: boolean;
    /**
     * A success is a document, not JSON: its bytes, at most `maxBytes`, and
     * its content type, as `BinaryBody`. Errors are read as JSON as ever.
     */
    binary?: { maxBytes: number };
    /**
     * A success that is `text/event-stream` is read by this function, with
     * the request's signal, while the connection is still open; its result
     * is the value. Any other success is read as JSON, as ever.
     */
    stream?: (
      reader: ReadableStreamDefaultReader<Uint8Array>,
    ) => Promise<unknown>;
    beforeSend?: () => void;
    /** A conversation stream already combines its caller signal and deadline. */
    signal?: AbortSignal;
  },
): Promise<{ value: unknown; finalUrl: URL; durationMs: number }> {
  let currentUrl = initialUrl;
  const started = performance.now();
  const deadline = options.signal ?? AbortSignal.timeout(options.timeoutMs);
  const signal =
    !options.signal && options.request?.signal
      ? AbortSignal.any([options.request.signal, deadline])
      : deadline;

  for (let redirect = 0; redirect <= MAX_REDIRECTS; redirect += 1) {
    signal.throwIfAborted();
    if (
      options.requiredOrigin !== undefined &&
      currentUrl.origin !== options.requiredOrigin
    )
      throw new Error("Discovery request outside the required origin");
    checkCooldown(currentUrl.origin);
    // Cloudflare Workers have no DNS API or socket pinning, and their `fetch`
    // can't reach private networks. There, only public HTTPS hostnames and
    // public IP literals are allowed; Node pins checked DNS answers instead.
    const workers = onWorkers() && options.fetchImpl === fetch;
    let addresses: Array<{ address: string; family: number }> = [];
    if (workers) assertPublicHttpsHost(currentUrl);
    else
      addresses = await assertPublicHttps(
        currentUrl,
        options.allowedPrivateOrigins,
        signal,
      );
    let response: Response | undefined;
    let close = async () => {};
    try {
      const init = {
        ...options.request,
        redirect: "manual" as const,
        signal,
        // Lowercase, as Headers names them, so a caller's Accept (such as
        // a document's) replaces the default instead of joining it.
        headers: {
          accept: "application/json",
          "user-agent": "Poppy-Lab/0.1",
          ...Object.fromEntries(
            new Headers(options.request?.headers).entries(),
          ),
        },
      };
      if (options.fetchImpl !== fetch || workers) {
        response = await sendWithSignal(signal, options.beforeSend, () =>
          options.fetchImpl(currentUrl, init),
        );
      } else {
        const pinned = await pinnedRequest(
          currentUrl,
          init,
          addresses,
          options.beforeSend,
        );
        close = pinned.close;
        response = pinned.response;
      }

      signal.throwIfAborted();
      const cancelBody = () =>
        waitForTransportOperation(signal, () => response?.body?.cancel());
      const retryAt = !response.ok
        ? recordCooldown(currentUrl.origin, response.headers.get("retry-after"))
        : undefined;
      if (response.status >= 300 && response.status < 400) {
        await cancelBody();
      } else {
        // An Operations HTTP approval requires a terminal response, not
        // e.g. a 202 acknowledgement. Conversation POSTs have their own read.
        if (
          response.ok &&
          response.status !== 200 &&
          Object.hasOwn(init.headers, "poppy-approval")
        ) {
          await cancelBody();
          throw new Error("Unconfirmed HTTP approval status");
        }
        if (options.mcp && response.ok && response.status === 202) {
          await cancelBody();
          return {
            value: {
              message: null,
              sessionId: response.headers.get("mcp-session-id"),
            },
            finalUrl: currentUrl,
            durationMs: Math.round(performance.now() - started),
          };
        }
        if (
          options.acceptEmpty &&
          (response.status === 204 || response.status === 202)
        ) {
          await cancelBody();
          return {
            value: null,
            finalUrl: currentUrl,
            durationMs: Math.round(performance.now() - started),
          };
        }
        const sse =
          options.mcp &&
          response.headers
            .get("content-type")
            ?.split(";")[0]
            ?.trim()
            .toLowerCase() === "text/event-stream";
        if (
          options.mcp &&
          response.ok &&
          !sse &&
          response.headers.get("content-type")?.split(";")[0]?.trim() !==
            "application/json"
        )
          throw Error("Unsupported MCP response content type");
        let streamed: unknown;
        const reader = response.body?.getReader();
        if (
          options.stream &&
          reader &&
          response.ok &&
          response.headers
            .get("content-type")
            ?.split(";")[0]
            ?.trim()
            .toLowerCase() === "text/event-stream"
        )
          try {
            return {
              value: await options.stream(reader),
              finalUrl: currentUrl,
              durationMs: Math.round(performance.now() - started),
            };
          } finally {
            // Initiate cancellation without waiting on the underlying source.
            void reader.cancel().catch(() => {});
            reader.releaseLock();
          }
        if (!reader) {
          if (!response.ok) {
            const authenticate = response.headers.get("www-authenticate");
            const challenge = authenticate?.match(/error="([a-z_]+)"/);
            const known = errorCode(challenge?.[1]);
            throw new ProtocolError(
              response.status,
              known,
              retryAt,
              response.headers.get("dpop-nonce") ?? undefined,
              undefined,
              undefined,
              undefined,
              undefined,
              undefined,
              known === "insufficient_scope"
                ? namedScopes(authenticate, undefined)
                : undefined,
            );
          }
          if (options.acceptEmpty && response.status === 200)
            return {
              value: null,
              finalUrl: currentUrl,
              durationMs: Math.round(performance.now() - started),
            };
          throw new Error("Empty discovery response");
        }
        let size = 0;
        let oversized = false;
        const chunks: Uint8Array[] = [];
        try {
          while (true) {
            const { done, value } = await waitForTransportOperation(
              signal,
              () => reader.read(),
            );
            if (done) break;
            size += value.byteLength;
            // Error bodies are small, except an approval_required operation.
            if (
              size >
              (response.ok
                ? (options.binary?.maxBytes ?? MAX_DOCUMENT_BYTES)
                : response.status === 403
                  ? 65536
                  : 4096)
            ) {
              if (response.ok) throw new Error("Document is too large");
              // Stop reading an oversized error body, but still report the
              // response status and protocol headers without body fields.
              oversized = true;
              break;
            }
            chunks.push(value);
            if (sse) {
              streamed = sseRpc(Buffer.concat(chunks).toString("utf8"));
              if (streamed !== undefined) break;
            }
          }
        } finally {
          // Start cleanup even on abort, without waiting on an aborted source.
          const cancelled = reader.cancel().catch(() => {});
          reader.releaseLock();
          if (!signal.aborted)
            await waitForTransportOperation(signal, () => cancelled);
        }
        signal.throwIfAborted();
        if (!response.ok) {
          let code: unknown,
            operation: unknown,
            declined: ProtocolError["declined"],
            conversationId: string | undefined,
            parsed: unknown;
          if (!oversized) {
            try {
              const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
              parsed = body;
              code = body.error;
              if (response.status === 403 && code === "approval_required")
                operation = body.operation;
              // Operations v3 §6: a decline's reason is for the User, bounded.
              if (response.status === 403 && code === "approval_declined")
                declined = {
                  ...(approvalId(body.operation_id)
                    ? { operation_id: body.operation_id }
                    : {}),
                  ...(approvalId(body.revision)
                    ? { revision: body.revision }
                    : {}),
                  ...(typeof body.reason === "string"
                    ? { reason: body.reason.slice(0, 500) }
                    : {}),
                };
              // §8.13: the open Direct Conversation, only if it's an ID (§8.2).
              if (
                response.status === 409 &&
                code === "direct_conversation_open" &&
                typeof body.conversation_id === "string" &&
                /^[A-Za-z0-9_-]{1,256}$/.test(body.conversation_id)
              )
                conversationId = body.conversation_id;
            } catch {
              /* Untrusted error bodies are never surfaced. */
            }
          }
          const authenticate = response.headers.get("www-authenticate");
          const challenge = authenticate?.match(/error="([a-z_]+)"/);
          const known = errorCode(code) ?? errorCode(challenge?.[1]);
          throw new ProtocolError(
            response.status,
            known,
            retryAt,
            response.headers.get("dpop-nonce") ?? undefined,
            operation,
            declined,
            conversationId,
            // An API's own error body (such as an FDX-shaped one), for a
            // caller that asked: never with a Poppy or OAuth error (§7).
            options.errorBody && !known && authenticate === null
              ? parsed
              : undefined,
            // The body's own code, to show: a token, never its free text.
            companyErrorCode(code),
            // What a missing permission is, as the Company names it.
            known === "insufficient_scope"
              ? namedScopes(authenticate, parsed)
              : undefined,
          );
        }
        if (options.binary)
          return {
            value: {
              contentType: response.headers.get("content-type") ?? "",
              bytes: new Uint8Array(Buffer.concat(chunks)),
            } satisfies BinaryBody,
            finalUrl: currentUrl,
            durationMs: Math.round(performance.now() - started),
          };
        return {
          value:
            options.acceptEmpty && size === 0 && response.status === 200
              ? null
              : options.mcp
                ? {
                    message: sse
                      ? streamed
                      : JSON.parse(Buffer.concat(chunks).toString("utf8")),
                    sessionId: response.headers.get("mcp-session-id"),
                  }
                : (JSON.parse(
                    Buffer.concat(chunks).toString("utf8"),
                  ) as unknown),
          finalUrl: currentUrl,
          durationMs: Math.round(performance.now() - started),
        };
      }
    } finally {
      if (signal.aborted && response?.body && !response.body.locked)
        void response.body.cancel().catch(() => {});
      await close();
      // The conversation stream's reader interprets its own timeout.
      if (!options.stream) signal.throwIfAborted();
    }

    if (response.status >= 300 && response.status < 400) {
      if (options.protocol)
        throw new Error("Protocol endpoint redirects are refused");
      const location = response.headers.get("location");
      if (!location || redirect === MAX_REDIRECTS)
        throw new Error("Unsafe or excessive redirect");
      currentUrl = new URL(location, currentUrl);
      continue;
    }

    if (!response.ok)
      throw new Error(`Remote server returned HTTP ${response.status}`);
    throw new Error("Unexpected discovery response");
  }

  throw new Error("Discovery redirect limit reached");
}

export async function discoverCompany(
  input: string,
  options: DiscoveryOptions = {},
): Promise<DiscoveredCompany> {
  const trace: DiscoveryTraceStep[] = [];
  const settings = {
    allowedPrivateOrigins: options.allowedPrivateOrigins ?? [],
    ...(options.requiredOrigin !== undefined
      ? { requiredOrigin: options.requiredOrigin }
      : {}),
    fetchImpl: options.fetchImpl ?? fetch,
    timeoutMs: options.timeoutMs ?? 8_000,
  };

  try {
    if (!input.trim() || input.length > 2048)
      throw new Error("Enter a Company URL of at most 2048 characters");
    const requested = new URL(
      input.includes("://") ? input : `https://${input}`,
    );
    if (requested.username || requested.password)
      throw new Error("URLs with credentials are not allowed");
    trace.push({
      id: "input",
      label: "Company URL",
      detail: requested.origin,
      status: "passed",
    });

    const discoveryUrl = new URL("/.well-known/poppy.json", requested.origin);
    const discovery = await fetchJsonSafely(discoveryUrl, settings);
    // A redirect may change host, but must end at the well-known path itself;
    // otherwise any uploaded file on the domain could speak for it.
    if (
      discovery.finalUrl.pathname !== "/.well-known/poppy.json" ||
      discovery.finalUrl.search
    )
      throw new Error(
        "poppy.json redirect did not end at /.well-known/poppy.json",
      );
    const chosen = await chooseVersion(
      discovery.value,
      discovery.finalUrl,
      settings,
    );
    const parsed = poppyDocumentSchema.safeParse(chosen.value);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw new Error(
        `Invalid poppy.json (${chosen.version}): ${issue?.path.join(".") || "document"}: ${issue?.message ?? "schema error"}`,
      );
    }
    if (parsed.data.protocol_version !== chosen.version)
      throw new Error(
        `The document listed for ${chosen.version} says protocol_version ${parsed.data.protocol_version}`,
      );
    trace.push({
      id: "poppy",
      label: `Discovery document · Poppy ${chosen.version}`,
      detail: chosen.url.toString(),
      status: "passed",
      durationMs: discovery.durationMs,
    });

    // §3.1: organization.domain is the host that served poppy.json, with its
    // port when that isn't 443; another port only when configured on purpose.
    const servedHost = discovery.finalUrl.host.toLowerCase();
    if (parsed.data.organization.domain.toLowerCase() !== servedHost) {
      throw new Error(
        "organization.domain does not match the host serving poppy.json",
      );
    }
    if (
      discovery.finalUrl.port &&
      !settings.allowedPrivateOrigins.includes(discovery.finalUrl.origin)
    )
      throw new Error(
        "This Company is on a non-standard port, which Poppy Lab uses only for its local test Companies",
      );
    trace.push({
      id: "domain",
      label: "Domain binding",
      detail: servedHost,
      status: "passed",
    });
    return {
      requestedUrl: requested.toString(),
      discoveryUrl: discovery.finalUrl.toString(),
      trace,
      discoveredAt: new Date().toISOString(),
      ...(await discover10(
        parsed.data,
        discovery.finalUrl,
        servedHost,
        settings,
        trace,
      )),
    };
  } catch (error) {
    const message =
      error instanceof SyntaxError
        ? "Remote document is not valid JSON"
        : error instanceof Error
          ? error.message
          : "Discovery failed";
    trace.push({
      id: "link",
      label: "Discovery stopped",
      detail: message,
      status: "failed",
    });
    throw new PapDiscoveryError("discovery_failed", message, trace);
  }
}

type FetchSettings = Parameters<typeof fetchJsonSafely>[1];

/**
 * §3.4: the newest version, among `protocol_version` and `supported_versions`,
 * compatible with 1.0. A linked document must be on the host that served
 * poppy.json, is fetched without redirects, and has no supported_versions.
 */
async function chooseVersion(
  value: unknown,
  servedUrl: URL,
  settings: FetchSettings,
): Promise<{ version: string; value: unknown; url: URL }> {
  const raw =
    value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  const own =
    typeof raw.protocol_version === "string" ? raw.protocol_version : "";
  const listed =
    raw.supported_versions &&
    typeof raw.supported_versions === "object" &&
    !Array.isArray(raw.supported_versions)
      ? Object.entries(raw.supported_versions as Record<string, unknown>)
      : [];
  const minor = (v: string) => Number(v.split(".")[1]);
  const candidates = [
    ...(compatibleVersion(own) ? [{ version: own, url: servedUrl }] : []),
    ...listed.flatMap(([version, url]) => {
      if (!compatibleVersion(version) || typeof url !== "string") return [];
      try {
        const target = new URL(url);
        return target.host.toLowerCase() === servedUrl.host.toLowerCase() &&
          (target.protocol === "https:" ||
            settings.allowedPrivateOrigins.includes(target.origin))
          ? [{ version, url: target }]
          : [];
      } catch {
        return [];
      }
    }),
  ].sort((a, b) => minor(b.version) - minor(a.version));
  const best = candidates[0];
  if (!best)
    throw new Error(
      `Unsupported Poppy version ${own.slice(0, 16) || "unknown"}: Poppy Lab implements ${IMPLEMENTED_VERSION}, and the Company lists no compatible version`,
    );
  if (best.url === servedUrl) return { ...best, value };
  const linked = await fetchJsonSafely(best.url, {
    ...settings,
    protocol: true,
  });
  if (
    linked.value &&
    typeof linked.value === "object" &&
    "supported_versions" in linked.value
  )
    throw new Error(
      "A linked version document must not list supported_versions",
    );
  return { ...best, value: linked.value };
}

async function fetchMetadata(issuer: string, settings: FetchSettings) {
  const response = await fetchJsonSafely(
    metadataUrlForIssuer(issuer),
    settings,
  );
  const parsed = authorizationServerMetadataSchema.safeParse(response.value);
  if (!parsed.success)
    throw new Error(
      `Invalid OAuth metadata: ${parsed.error.issues[0]?.message ?? "schema error"}`,
    );
  if (parsed.data.issuer !== issuer)
    throw new Error(
      "OAuth metadata issuer does not exactly match the Company issuer",
    );
  return { metadata: parsed.data, response };
}

/** RFC 9728 §3.3 comparison, except the host ignores case (PAP 1.0 §3.2). */
function sameResource(a: string, b: string) {
  try {
    const x = new URL(a),
      y = new URL(b);
    return (
      x.protocol === y.protocol &&
      x.host.toLowerCase() === y.host.toLowerCase() &&
      a.slice(x.protocol.length + 2 + x.host.length) ===
        b.slice(y.protocol.length + 2 + y.host.length)
    );
  } catch {
    return false;
  }
}

async function discover10(
  document: PoppyDocument,
  servedUrl: URL,
  servedHost: string,
  settings: FetchSettings,
  trace: DiscoveryTraceStep[],
): Promise<{
  document: PoppyDocument;
  metadata?: AuthorizationServerMetadata;
  profile: CompanyProfile;
}> {
  // Development-only plain-HTTP exception keeps its explicit port.
  const domainResource = settings.allowedPrivateOrigins.includes(
    servedUrl.origin,
  )
    ? servedUrl.origin
    : `https://${servedHost}`;
  const resourceUrl = new URL(
    "/.well-known/oauth-protected-resource",
    domainResource,
  );
  let authorizationServers: string[] = [];
  let resourceScopes: string[] = [];
  try {
    const response = await fetchJsonSafely(resourceUrl, {
      ...settings,
      protocol: true,
    });
    const parsed = protectedResourceMetadataSchema.safeParse(response.value);
    if (!parsed.success)
      throw new Error("Invalid protected resource metadata for the domain");
    if (!sameResource(parsed.data.resource, domainResource))
      throw new Error("Protected resource metadata names a different resource");
    authorizationServers = parsed.data.authorization_servers ?? [];
    resourceScopes = parsed.data.scopes_supported ?? [];
  } catch (error) {
    // Only an explicit 404 establishes "no issuer"; any other failure stops.
    if (!(error instanceof ProtocolError && error.status === 404)) throw error;
  }
  const declared = document.auth?.issuer;
  if (declared && !authorizationServers.includes(declared))
    throw new Error("auth.issuer is not an authorization server of the domain");
  if (authorizationServers.length > 1 && !declared)
    throw new Error(
      "Several authorization servers: auth.issuer must choose one",
    );
  const issuer = declared ?? authorizationServers[0];
  const scopeHints = normalizeScopeHints(document.auth?.scope_hints);
  // §3.3: an extension entry this client can't use counts as not listed.
  const { extensions, rejected } = companyExtensions(
    document,
    settings.allowedPrivateOrigins,
  );
  for (const r of rejected)
    trace.push({
      id: "extension",
      label: `Extension ${r.name} v${r.version} ignored`,
      detail: r.reason,
      status: "failed",
    });
  const fdx = extensions[FDX_EXTENSION];
  if (fdx)
    trace.push({
      id: "extension",
      label: `Extension ${FDX_EXTENSION} v1`,
      detail: fdx.base_url,
      status: "passed",
    });
  const espi = extensions[ESPI_EXTENSION];
  if (espi)
    trace.push({
      id: "extension",
      label: `Extension ${ESPI_EXTENSION} v1`,
      detail: espi.resource_endpoint,
      status: "passed",
    });
  const base = {
    version: document.protocol_version,
    scopeDescriptions: document.auth?.scopes ?? {},
    scopeHints,
    ...(document.tasks ? { tasksEndpoint: document.tasks.endpoint } : {}),
    operations: !!extensions.operations,
    extensions,
  };
  if (!issuer) {
    if (
      document.agent?.protocols.some(
        (p) => p.type === "poppy" && p.access === "signed_in",
      )
    )
      throw new Error(
        "A conversation that requires sign-in needs an OAuth issuer",
      );
    trace.push({
      id: "resource",
      label: "Protected resource metadata",
      detail: "No issuer: signed-out Sessions only",
      status: "passed",
    });
    return {
      document,
      profile: {
        identifier: domainResource,
        signIn: { direct: false, device: false },
        scopes: [],
        ...base,
      },
    };
  }
  trace.push({
    id: "resource",
    label: "Protected resource metadata",
    detail: resourceUrl.toString(),
    status: "passed",
  });
  trace.push({
    id: "issuer",
    label: "OAuth issuer",
    detail: issuer,
    status: "passed",
  });
  const { metadata, response } = await fetchMetadata(issuer, settings);
  const grants = metadata.grant_types_supported;
  if (!grants?.includes("refresh_token"))
    throw new Error(
      "grant_types_supported must be present and include refresh_token",
    );
  const direct = grants.includes("authorization_code"),
    device = grants.includes("urn:ietf:params:oauth:grant-type:device_code");
  if (direct && !metadata.authorization_endpoint)
    throw new Error("Direct Sign-In requires authorization_endpoint");
  if (device && !metadata.device_authorization_endpoint)
    throw new Error("Device Sign-In requires device_authorization_endpoint");
  if (
    metadata.require_pushed_authorization_requests &&
    !metadata.pushed_authorization_request_endpoint
  )
    throw new Error(
      "require_pushed_authorization_requests needs pushed_authorization_request_endpoint",
    );
  trace.push({
    id: "metadata",
    label: "OAuth metadata",
    detail: response.finalUrl.toString(),
    status: "passed",
    durationMs: response.durationMs,
  });
  if (
    !metadata.protected_resources?.some((r) => sameResource(r, domainResource))
  )
    throw new Error(
      "OAuth metadata does not list the domain in protected_resources",
    );
  trace.push({
    id: "link",
    label: "Two-way issuer link",
    detail: `${servedHost} ↔ ${new URL(issuer).host}`,
    status: "passed",
  });
  return {
    document,
    metadata,
    profile: {
      identifier: issuer,
      issuer,
      // §3.2: with auth.disabled, never start any sign-in; identifier stays the issuer.
      signIn:
        document.auth?.disabled === true
          ? { direct: false, device: false }
          : { direct, device },
      ...(metadata.pushed_authorization_request_endpoint
        ? {
            pushedAuthorization: {
              endpoint: metadata.pushed_authorization_request_endpoint,
              required: metadata.require_pushed_authorization_requests === true,
            },
          }
        : {}),
      // §4.7: the scopes in either list; the auth.scopes keys otherwise.
      scopes:
        metadata.scopes_supported || resourceScopes.length
          ? [
              ...new Set([
                ...(metadata.scopes_supported ?? []),
                ...resourceScopes,
              ]),
            ]
          : Object.keys(document.auth?.scopes ?? {}),
      ...base,
    },
  };
}

export { metadataUrlForIssuer };

/** A successful response read with `binary`: bytes, never parsed. */
export type BinaryBody = { contentType: string; bytes: Uint8Array };

export async function protocolRequest(
  url: string,
  request: RequestInit = {},
  allowedPrivateOrigins: readonly string[] = [],
  dpop?: {
    key: JWK;
    token?: string | undefined;
    assertions?: { key: JWK; client: string; issuer: string; user?: string };
    /** Re-signs per-request headers (such as Poppy-Session) for the retry. */
    resign?: () => Promise<Record<string, string>>;
  },
  options?: {
    acceptEmpty?: boolean;
    /** Synchronous check immediately before each fetch, including nonce replay. */
    beforeSend?: () => void;
    /**
     * A ProtocolError keeps the parsed body of an error that is no Poppy or
     * OAuth error (no known `error` code, no `WWW-Authenticate`), as `body`.
     */
    errorBody?: boolean;
    /**
     * A success is a document of at most `maxBytes`, resolved as a
     * `BinaryBody`. Redirect, SSRF and error handling stay the same.
     */
    binary?: { maxBytes: number };
  },
): Promise<unknown> {
  const signal = request.signal;
  const prepareRetry = <T>(run: () => Promise<T>) =>
    signal ? waitForTransportOperation(signal, run) : run();
  const send = (init: RequestInit) =>
    fetchJsonSafely(new URL(url), {
      request: init,
      protocol: true,
      acceptEmpty: options?.acceptEmpty ?? false,
      errorBody: options?.errorBody ?? false,
      ...(options?.binary ? { binary: options.binary } : {}),
      ...(options?.beforeSend ? { beforeSend: options.beforeSend } : {}),
      allowedPrivateOrigins,
      fetchImpl: fetch,
      timeoutMs: 15000,
    });
  try {
    return (await send(request)).value;
  } catch (e) {
    signal?.throwIfAborted();
    // Only a protocol nonce rejection guarantees that the action was not run.
    // No retry on timeout, 5xx, malformed response, or any second challenge.
    if (
      !dpop ||
      !(e instanceof ProtocolError) ||
      ![400, 401].includes(e.status) ||
      e.code !== "use_dpop_nonce" ||
      !e.nonce ||
      !/^[\x21-\x7e]{1,256}$/.test(e.nonce)
    )
      throw e;
    const headers = new Headers(request.headers);
    const signed = await prepareRetry(async () => dpop.resign?.());
    for (const [name, value] of Object.entries(signed ?? {}))
      headers.set(name, value);
    const nonce = e.nonce;
    headers.set(
      "DPoP",
      await prepareRetry(() =>
        proof(dpop.key, url, request.method ?? "GET", dpop.token, nonce),
      ),
    );
    let body = request.body;
    if (dpop.assertions) {
      const a = dpop.assertions;
      if (typeof body !== "string") throw e;
      const params = new URLSearchParams(body);
      params.set(
        "client_assertion",
        await prepareRetry(() =>
          assertion(a.key, a.client, a.client, a.issuer),
        ),
      );
      const user = a.user;
      if (user)
        params.set(
          "assertion",
          await prepareRetry(() => assertion(a.key, a.client, user, a.issuer)),
        );
      body = params.toString();
    }
    return (
      await send({
        ...request,
        headers,
        ...(body === undefined ? {} : { body }),
      })
    ).value;
  }
}
/** §8.6: what a stream of a conversation's events carries. */
export type ConversationStreamItem =
  /** An event, as a read returns it (§8.5): its `id` is the SSE `id`. */
  | {
      type: "event";
      event: { id: string; type: string } & Record<string, unknown>;
    }
  | { type: "working"; working: boolean }
  /** A piece of a message the Company Agent is writing. */
  | { type: "text-delta"; message_id: string; text: string };

export type ConversationStreamResult =
  /** The Company doesn't stream: the read's JSON, as ever. */
  | { streamed: false; read: unknown }
  | {
      streamed: true;
      /**
       * The last event `onItem` handled, for `Last-Event-ID` on the next
       * stream; the request's own cursor if none was.
       */
      lastEventId: string | undefined;
      /**
       * `closed`: the Company ended the stream; `stopped`: `onItem` returned
       * false; `timeout`: `timeoutMs` passed. The caller reconnects after
       * the first and last, unless the conversation is closed.
       */
      ended: "closed" | "stopped" | "timeout";
    };

const STREAM_ID = /^[A-Za-z0-9_-]{1,256}$/;

async function waitForTransportOperation<T>(
  signal: AbortSignal,
  run: () => T,
): Promise<Awaited<T>> {
  signal.throwIfAborted();
  let abort!: () => void;
  const aborted = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
  });
  try {
    // Observe either settlement even if abort wins. Defer the call so a
    // synchronous throw or abort inside it is also observed by the race.
    const result = await Promise.race([
      aborted,
      Promise.resolve().then(() => {
        signal.throwIfAborted();
        return run();
      }),
    ]);
    signal.throwIfAborted();
    return result;
  } catch (error) {
    signal.throwIfAborted();
    throw error;
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

/**
 * §8.6: reads a conversation's events as a stream. The request asks for
 * `text/event-stream`; `lastEventId`, when given, goes in `Last-Event-ID`,
 * which a Company takes over any `cursor` in the URL. Each event, `working`
 * and `text-delta` reaches `onItem` in order; an SSE event name it doesn't
 * know, or data that isn't what its name says, is skipped. A Company that
 * doesn't stream answers JSON, returned as `read`. Errors are thrown as
 * `protocolRequest` throws them, with one retry after a DPoP nonce
 * challenge. `timeoutMs` bounds the whole stream, including async `onItem`
 * work; `maxBytes` bounds what it reads. The callback receives a signal for
 * cooperative cancellation. A caller abort (`request.signal`) rejects with
 * its reason. A deadline reached after SSE starts returns `ended: "timeout"`,
 * without acknowledging any still-pending event.
 */
export async function streamConversationEvents(
  url: string,
  request: RequestInit,
  onItem: (item: ConversationStreamItem, signal: AbortSignal) => unknown,
  options: {
    lastEventId?: string | undefined;
    allowedPrivateOrigins?: readonly string[];
    dpop?: {
      key: JWK;
      token?: string | undefined;
      resign?: () => Promise<Record<string, string>>;
    };
    timeoutMs?: number;
    maxBytes?: number;
  } = {},
): Promise<ConversationStreamResult> {
  const maxBytes = options.maxBytes ?? 4_000_000;
  const timeoutMs = options.timeoutMs ?? 120_000;
  const deadline = AbortSignal.timeout(timeoutMs);
  const signal = request.signal
    ? AbortSignal.any([request.signal, deadline])
    : deadline;
  let lastEventId = options.lastEventId;
  let streamed = false;
  const consume = async (reader: ReadableStreamDefaultReader<Uint8Array>) => {
    streamed = true;
    try {
      return await consumeStream(reader);
    } catch (error) {
      if (deadline.aborted && signal.reason === deadline.reason)
        return { streamed: true, lastEventId, ended: "timeout" } as const;
      signal.throwIfAborted();
      throw error;
    }
  };
  const consumeStream = async (
    reader: ReadableStreamDefaultReader<Uint8Array>,
  ): Promise<ConversationStreamResult> => {
    const parser = sseParser();
    const decoder = new TextDecoder();
    let size = 0;
    const deliver = async (events: ReturnType<typeof parser.push>) => {
      for (const sse of events) {
        const item = streamItem(sse.event, sse.data, sse.id);
        if (!item) continue;
        const handled = await waitForTransportOperation(signal, () =>
          onItem(item, signal),
        );
        signal.throwIfAborted();
        if (item.type === "event") lastEventId = item.event.id;
        if (handled === false) return false;
      }
      return true;
    };
    for (;;) {
      const chunk = await waitForTransportOperation(signal, () =>
        reader.read(),
      );
      if (chunk.done) {
        const tail = decoder.decode();
        if (tail && !(await deliver(parser.push(tail))))
          return { streamed: true, lastEventId, ended: "stopped" };
        if (!(await deliver(parser.end())))
          return { streamed: true, lastEventId, ended: "stopped" };
        return { streamed: true, lastEventId, ended: "closed" };
      }
      size += chunk.value.byteLength;
      if (size > maxBytes) throw new Error("Stream is too large");
      if (
        !(await deliver(
          parser.push(decoder.decode(chunk.value, { stream: true })),
        ))
      )
        return { streamed: true, lastEventId, ended: "stopped" };
    }
  };
  const send = async (init: RequestInit) => {
    signal.throwIfAborted();
    const headers = new Headers(init.headers);
    headers.set("accept", "text/event-stream");
    if (lastEventId) headers.set("last-event-id", lastEventId);
    try {
      const { value } = await fetchJsonSafely(new URL(url), {
        request: { ...init, headers },
        protocol: true,
        allowedPrivateOrigins: options.allowedPrivateOrigins ?? [],
        fetchImpl: fetch,
        timeoutMs,
        signal,
        stream: consume,
      });
      // Only what `consume` returned is a stream's result, never a JSON body.
      if (streamed) return value as ConversationStreamResult;
      signal.throwIfAborted();
      return { streamed: false, read: value } as const;
    } catch (error) {
      if (signal.aborted && signal.reason !== deadline.reason)
        throw signal.reason;
      throw error;
    }
  };
  try {
    return await send(request);
  } catch (e) {
    const dpop = options.dpop;
    if (
      streamed ||
      signal.aborted ||
      !dpop ||
      !(e instanceof ProtocolError) ||
      ![400, 401].includes(e.status) ||
      e.code !== "use_dpop_nonce" ||
      !e.nonce ||
      !/^[\x21-\x7e]{1,256}$/.test(e.nonce)
    )
      throw e;
    const headers = new Headers(request.headers);
    const signed = await waitForTransportOperation(signal, () =>
      dpop.resign?.(),
    );
    for (const [name, value] of Object.entries(signed ?? {}))
      headers.set(name, value);
    const nonce = e.nonce;
    headers.set(
      "DPoP",
      await waitForTransportOperation(signal, () =>
        proof(dpop.key, url, request.method ?? "GET", dpop.token, nonce),
      ),
    );
    return send({ ...request, headers });
  }
}

/** A stream event as §8.6 defines it, or undefined to skip it. */
function streamItem(
  name: string,
  data: string,
  id: string | undefined,
): ConversationStreamItem | undefined {
  let value: unknown;
  try {
    value = JSON.parse(data);
  } catch {
    return undefined;
  }
  if (!value || typeof value !== "object" || Array.isArray(value))
    return undefined;
  const v = value as Record<string, unknown>;
  if (name === "message")
    return typeof v.id === "string" &&
      STREAM_ID.test(v.id) &&
      (id === undefined || id === v.id) &&
      typeof v.type === "string"
      ? {
          type: "event",
          event: v as { id: string; type: string } & Record<string, unknown>,
        }
      : undefined;
  if (name === "working")
    return typeof v.working === "boolean"
      ? { type: "working", working: v.working }
      : undefined;
  if (name === "text-delta")
    return typeof v.message_id === "string" &&
      STREAM_ID.test(v.message_id) &&
      typeof v.text === "string"
      ? { type: "text-delta", message_id: v.message_id, text: v.text }
      : undefined;
  return undefined;
}

export async function mcpRequest(
  url: string,
  request: RequestInit,
  allowedPrivateOrigins: readonly string[] = [],
  dpop?: {
    key: JWK;
    token?: string | undefined;
    resign?: () => Promise<Record<string, string>>;
  },
): Promise<{ message: unknown; sessionId: string | null }> {
  const send = async (request: RequestInit) =>
    (
      await fetchJsonSafely(new URL(url), {
        request,
        protocol: true,
        mcp: true,
        allowedPrivateOrigins,
        fetchImpl: fetch,
        timeoutMs: 15000,
      })
    ).value as { message: unknown; sessionId: string | null };
  try {
    return await send(request);
  } catch (error) {
    if (
      !dpop ||
      !(error instanceof ProtocolError) ||
      ![400, 401].includes(error.status) ||
      error.code !== "use_dpop_nonce" ||
      !error.nonce ||
      !/^[\x21-\x7e]{1,256}$/.test(error.nonce)
    )
      throw error;
    const headers = new Headers(request.headers);
    for (const [name, value] of Object.entries((await dpop.resign?.()) ?? {}))
      headers.set(name, value);
    headers.set(
      "DPoP",
      await proof(
        dpop.key,
        url,
        request.method ?? "POST",
        dpop.token,
        error.nonce,
      ),
    );
    return send({ ...request, headers });
  }
}
