import { matchesDefaultGrant } from "./default-grant";
import { hasLiveServiceReadAccess } from "./native-admission";
import { blockedApiPaths } from "./openapi-runtime";
import type { Connection } from "./run-types";

const literalPath = /^(?:\/[a-z0-9._~-]+)+$/i;
const reservedSegment =
  /\/(?:\.well-known|agent|mcp|oauth|operations|poppy|site)(?:\/|$)/i;

type ApiDeclarations = NonNullable<Connection["company"]>["document"]["apis"];

export function signedReadApi(apis: ApiDeclarations, specUrl?: string) {
  if (
    !apis ||
    apis.some(({ type }) => type !== "openapi" && type !== "mcp") ||
    new Set(apis.map(({ url }) => url)).size !== apis.length
  )
    return;
  const matches = apis.filter(
    (api) =>
      api.type === "openapi" && (specUrl === undefined || api.url === specUrl),
  );
  if (matches.length === 1) return matches[0];
}

/** Local eligibility only. The caller must already have inspected the exact
 * scoped, parameterless OpenAPI GET and its explicit server (no overrides).
 * This does not establish token audience, session or dispatch authority. */
export function nativeDefaultResource(
  connection: Connection,
  apiBase: string,
  url: string,
  inspectedSpecUrl?: string,
): boolean {
  try {
    const now = Date.now();
    const address = new URL(connection.url);
    const { origin } = address;
    const target = new URL(url);
    const { pathname } = target;
    if (
      address.protocol !== "https:" ||
      /[?#]/.test(connection.url) ||
      address.username ||
      address.password ||
      (connection.url !== origin && connection.url !== address.href) ||
      apiBase !== origin ||
      connection.apiBase !== apiBase ||
      url !== origin + pathname ||
      !literalPath.test(pathname) ||
      reservedSegment.test(pathname) ||
      connection.accountUnavailable ||
      !hasLiveServiceReadAccess(connection, now) ||
      !matchesDefaultGrant(connection)
    )
      return false;

    const company = connection.company;
    if (!company) return false;
    const { document, metadata, profile } = company;
    const apis = document.apis ?? [];
    const openApis = apis.filter((api) => api.type === "openapi");
    const api =
      inspectedSpecUrl === undefined
        ? openApis.length === 1
          ? openApis[0]
          : undefined
        : signedReadApi(apis, inspectedSpecUrl);
    // §3.2: use the persisted verified discovery, not a domain-only fallback.
    // matchesDefaultGrant already requires the profile and issuer to agree.
    if (
      company.discoveryUrl !== `${origin}/.well-known/poppy.json` ||
      document.organization.domain.toLowerCase() !== address.host ||
      document.auth?.disabled ||
      (document.auth?.issuer !== undefined &&
        document.auth.issuer !== origin) ||
      !metadata?.protected_resources?.includes(origin) ||
      !api
    )
      return false;
    const description = new URL(api.url);
    if (
      description.origin !== origin ||
      api.url !== origin + description.pathname ||
      !literalPath.test(description.pathname)
    )
      return false;

    // §4.5: an absent (including negative) or stale cache entry is not proof.
    const services = connection.services;
    const cached =
      services && Object.hasOwn(services, apiBase) && services[apiBase];
    if (
      !cached ||
      !Object.hasOwn(cached, "resource") ||
      !Object.hasOwn(cached, "until") ||
      cached.resource !== origin ||
      !Number.isFinite(cached.until) ||
      cached.until <= now
    )
      return false;

    const path = pathname.toLowerCase();
    const overlaps = (base: string) => {
      const prefix = base.toLowerCase().replace(/\/$/, "");
      // An encoded or otherwise ambiguous service prefix is not comparable.
      return (
        (prefix !== "" && !literalPath.test(prefix)) ||
        path === prefix ||
        path.startsWith(prefix + "/")
      );
    };
    const otherEndpoint = (value: string | undefined) => {
      if (value === undefined) return false;
      const endpoint = new URL(value);
      return endpoint.origin === origin && overlaps(endpoint.pathname);
    };
    return (
      !blockedApiPaths(company).some(overlaps) &&
      ![
        ...apis.map((api) => api.url),
        ...(document.agent?.protocols.map((protocol) => protocol.endpoint) ??
          []),
        document.tasks?.endpoint,
        document.web?.browser_session_endpoint,
        profile.tasksEndpoint,
        profile.pushedAuthorization?.endpoint,
        metadata.authorization_endpoint,
        metadata.device_authorization_endpoint,
        metadata.pushed_authorization_request_endpoint,
        metadata.revocation_endpoint,
        metadata.token_endpoint,
        connection.conversation?.endpoint,
        ...metadata.protected_resources.filter(
          (resource) => resource !== origin,
        ),
        ...Object.keys(services).filter((service) => service !== apiBase),
        ...Object.keys(connection.resourceTokens ?? {}),
      ].some(otherEndpoint)
    );
  } catch {
    return false;
  }
}
