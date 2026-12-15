/**
 * Request-scoped runtime configuration for `@poppy-lab/pap-agent`.
 *
 * A channel registers a provider once with `configureAgentRuntime(provide)`
 * and wraps each request entry point in `withAgentRuntime(...)`. The provider
 * runs once at request entry, and its result is frozen into one immutable
 * snapshot held in `AsyncLocalStorage` for the entire request (including
 * across async hops and concurrent overlapping requests).
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { onWorkers } from "@poppy-lab/pap-client";
import { LOCAL_COMPANY_ORIGINS } from "@poppy-lab/pap-core";
import { DEFAULT_AGENT_NAME } from "./agent";
import { checkedCatalog, type CatalogCompany } from "./company-catalog";
import {
  activeAgentRuntime,
  registerRuntimeSnapshotReader,
  type AgentRuntimeConfig,
  type AgentRuntimeSnapshot,
} from "./runtime-snapshot";

export type {
  AgentRuntimeConfig,
  FreeModelRuntimeConfig,
} from "./runtime-snapshot";
export type { CompanyCatalogEntry } from "./company-catalog";
export { activeAgentRuntime };

type RuntimeProvider = () => AgentRuntimeConfig;

const RUNTIME_STORE = Symbol.for("poppy.papAgent.runtimeStore");
const RUNTIME_PROVIDER = Symbol.for("poppy.papAgent.runtimeProvider");

const host = globalThis as typeof globalThis & {
  [RUNTIME_STORE]?: AsyncLocalStorage<AgentRuntimeSnapshot>;
  [RUNTIME_PROVIDER]?: RuntimeProvider;
};

const runtimeStore = (host[RUNTIME_STORE] ??=
  new AsyncLocalStorage<AgentRuntimeSnapshot>());

registerRuntimeSnapshotReader(() => runtimeStore.getStore());

/**
 * Registers the per-request runtime configuration provider. Called once by the
 * host channel before handling requests; evaluated once per request when
 * entering `withAgentRuntime`.
 */
export function configureAgentRuntime(provide: RuntimeProvider): void {
  host[RUNTIME_PROVIDER] = provide;
}

/** TEST ONLY: clears any registered runtime configuration provider. */
export function clearAgentRuntime(): void {
  delete host[RUNTIME_PROVIDER];
}

const readEnv = (name: string): string | undefined =>
  typeof process === "undefined" ? undefined : process.env[name];

const nonEmptyEnv = (name: string): string | undefined => {
  const value = readEnv(name);
  return value ? value : undefined;
};

/** True only for an exact HTTPS origin without credentials, path, query or fragment. */
export function isHttpsOrigin(value: string | undefined): value is string {
  if (!value) return false;
  try {
    const u = new URL(value);
    return u.protocol === "https:" && u.origin === value;
  } catch {
    return false;
  }
}

/** Keeps only exact HTTPS origins (`https://host[:port]`, no path/query/hash). */
export function filterAccountOrigins(origins: readonly string[]): string[] {
  return origins.filter((o) => isHttpsOrigin(o));
}

/** Parses whitespace- or comma-separated exact HTTPS account Company origins. */
export function parseAccountOrigins(raw: string | undefined): string[] {
  return filterAccountOrigins((raw ?? "").split(/[\s,]+/).filter(Boolean));
}

function freezeMcpReadTools(
  policies: Readonly<Record<string, readonly string[]>>,
): Readonly<Record<string, readonly string[]>> {
  const copy: Record<string, readonly string[]> = {};
  for (const [origin, tools] of Object.entries(policies)) {
    copy[origin] = Object.freeze([...tools]);
  }
  return Object.freeze(copy);
}

function buildSnapshot(
  provided: AgentRuntimeConfig | undefined,
  fromProvider: boolean,
): AgentRuntimeSnapshot {
  // On Workers without a registered provider, fail closed: serve no routes
  // and allow no implicit env/global fallback.
  if (!fromProvider && onWorkers()) {
    return Object.freeze({
      agentName: DEFAULT_AGENT_NAME,
      nodeEnv: readEnv("NODE_ENV"),
      publicOrigin: undefined,
      publicFlag: false,
      publicMode: false,
      serving: false,
      secureCookies: true,
      localOrigins: Object.freeze([]),
      accountOrigins: Object.freeze([]),
      storage: undefined,
      accountStorage: undefined,
      freeModel: Object.freeze({
        binding: undefined,
        turnstileSiteKey: undefined,
        turnstileSecretKey: undefined,
        dailyNeurons: undefined,
        paidUsdPerDay: undefined,
        dailyNeuronsRaw: undefined,
        paidUsdPerDayRaw: undefined,
      }),
      trustedProxyHeader: undefined,
      mcpReadTools: undefined,
      mcpReadToolsRaw: undefined,
      identity: undefined,
      companies: EMPTY_CATALOG,
    });
  }

  const nodeEnv = readEnv("NODE_ENV");
  const publicOrigin = fromProvider
    ? provided?.publicOrigin
    : readEnv("AGENT_PUBLIC_ORIGIN");
  const isHttpsPublicOrigin = isHttpsOrigin(publicOrigin);
  // Public mode always requires a valid HTTPS publicOrigin; never trust
  // plain HTTP or fall back to the request origin.
  const publicFlag = fromProvider
    ? provided?.publicMode === true
    : readEnv("POPPY_PUBLIC") === "true";
  const isPublicMode = publicFlag && isHttpsPublicOrigin;
  // A misconfigured public deployment (publicMode requested without a valid
  // HTTPS publicOrigin) must never serve, even if serving: true was passed.
  const misconfiguredPublic = publicFlag && !isHttpsPublicOrigin;
  const isServing = misconfiguredPublic
    ? false
    : provided?.serving !== undefined
      ? provided.serving
      : nodeEnv === "development" || isPublicMode;
  const isSecureCookies =
    provided?.secureCookies !== undefined
      ? provided.secureCookies
      : isHttpsPublicOrigin && nodeEnv === "production";
  const resolvedLocalOrigins = Object.freeze(
    fromProvider
      ? [...(provided?.localOrigins ?? [])]
      : nodeEnv === "development" &&
          readEnv("PAP_ALLOW_PRIVATE_NETWORK") === "true"
        ? [...LOCAL_COMPANY_ORIGINS]
        : [],
  );
  const resolvedAccountOrigins = Object.freeze(
    fromProvider
      ? filterAccountOrigins(provided?.accountOrigins ?? [])
      : parseAccountOrigins(readEnv("PAP_ACCOUNT_ORIGINS")),
  );
  const providedFreeModel = provided?.freeModel;
  const freeModel = Object.freeze({
    binding: fromProvider ? providedFreeModel?.binding : undefined,
    turnstileSiteKey: fromProvider
      ? providedFreeModel?.turnstileSiteKey || undefined
      : nonEmptyEnv("TURNSTILE_SITE_KEY"),
    turnstileSecretKey: fromProvider
      ? providedFreeModel?.turnstileSecretKey || undefined
      : nonEmptyEnv("TURNSTILE_SECRET_KEY"),
    dailyNeurons: providedFreeModel?.dailyNeurons,
    paidUsdPerDay: providedFreeModel?.paidUsdPerDay,
    dailyNeuronsRaw: fromProvider
      ? undefined
      : nonEmptyEnv("FREE_MODEL_DAILY_NEURONS"),
    paidUsdPerDayRaw: fromProvider
      ? undefined
      : nonEmptyEnv("FREE_MODEL_PAID_USD_PER_DAY"),
  });
  const resolvedAgentName = fromProvider
    ? (provided?.agentName ?? DEFAULT_AGENT_NAME)
    : (readEnv("AGENT_NAME") ?? DEFAULT_AGENT_NAME);
  const trustedProxyHeader = fromProvider
    ? provided?.trustedProxyHeader?.trim() || undefined
    : readEnv("POPPY_TRUSTED_PROXY_HEADER")?.trim() || undefined;
  const mcpReadTools =
    provided?.mcpReadTools !== undefined
      ? freezeMcpReadTools(provided.mcpReadTools)
      : undefined;

  // Checked here, once for each catalog a provider returns: a wrong one
  // fails every request with an error that says what is wrong, rather
  // than offering Companies nobody meant to.
  const companies = catalogOf(
    fromProvider ? provided?.companies : undefined,
    nodeEnv !== "production" && !publicFlag,
  );

  return Object.freeze({
    agentName: resolvedAgentName,
    ...(provided?.observe ? { observe: provided.observe } : {}),
    nodeEnv,
    publicOrigin,
    publicFlag,
    publicMode: isPublicMode,
    serving: isServing,
    secureCookies: isSecureCookies,
    localOrigins: resolvedLocalOrigins,
    accountOrigins: resolvedAccountOrigins,
    storage: provided?.storage,
    accountStorage: provided?.accountStorage,
    freeModel,
    trustedProxyHeader,
    mcpReadTools,
    mcpReadToolsRaw: fromProvider ? undefined : readEnv("PAP_MCP_READ_TOOLS"),
    identity: fromProvider ? provided?.identity : nonEmptyEnv("POPPY_IDENTITY"),
    companies,
  });
}

const EMPTY_CATALOG: readonly CatalogCompany[] = Object.freeze([]);
const checkedCatalogs = new WeakMap<
  object,
  { local: boolean; catalog: readonly CatalogCompany[] }
>();

/**
 * The provider's catalog, checked once for each array it returns (a
 * provider that keeps one array is checked once), with plain-HTTP local
 * origins allowed only outside production and public mode.
 */
function catalogOf(
  companies: AgentRuntimeConfig["companies"],
  local: boolean,
): readonly CatalogCompany[] {
  if (companies === undefined) return EMPTY_CATALOG;
  const known =
    typeof companies === "object" && companies !== null
      ? checkedCatalogs.get(companies)
      : undefined;
  if (known && known.local === local) return known.catalog;
  const catalog = checkedCatalog(companies, local);
  if (typeof companies === "object" && companies !== null)
    checkedCatalogs.set(companies, { local, catalog });
  return catalog;
}

/**
 * Runs `fn` with an explicit one-request configuration snapshot (for lightweight
 * routes such as metadata/JWKS that do not load full storage/model providers).
 */
export function runWithAgentRuntime<T>(
  config: AgentRuntimeConfig,
  fn: () => T,
): T {
  if (runtimeStore.getStore()) return fn();
  return runtimeStore.run(buildSnapshot(config, true), fn);
}

/**
 * Runs `fn` inside a request-scoped runtime configuration snapshot.
 *
 * When already inside a `withAgentRuntime` scope, reuses the active snapshot
 * without re-evaluating the provider so nested entry points still evaluate the
 * provider exactly once per request.
 */
export function withAgentRuntime<T>(fn: () => T): T {
  if (runtimeStore.getStore()) return fn();
  const provider = host[RUNTIME_PROVIDER];
  const snapshot = buildSnapshot(provider?.(), provider !== undefined);
  return runtimeStore.run(snapshot, fn);
}
