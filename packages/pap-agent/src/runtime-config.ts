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
import type { WorkersAiBinding } from "@poppy-lab/llm-adapters/server";
import { LOCAL_COMPANY_ORIGINS } from "@poppy-lab/pap-core";
import { DEFAULT_AGENT_NAME } from "./agent";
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
export { activeAgentRuntime };

type RuntimeProvider = () => AgentRuntimeConfig;

const RUNTIME_STORE = Symbol.for("poppy.papAgent.runtimeStore");
const RUNTIME_PROVIDER = Symbol.for("poppy.papAgent.runtimeProvider");

const host = globalThis as typeof globalThis & {
  [RUNTIME_STORE]?: AsyncLocalStorage<AgentRuntimeSnapshot>;
  [RUNTIME_PROVIDER]?: RuntimeProvider;
  papAgentProfile?: { name?: string };
  papFreeModel?: () => WorkersAiBinding | undefined;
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

/** Keeps only exact HTTPS origins (`https://host[:port]`, no path/query/hash). */
export function filterAccountOrigins(origins: readonly string[]): string[] {
  return origins.filter((o) => {
    try {
      const u = new URL(o);
      return u.protocol === "https:" && u.origin === o;
    } catch {
      return false;
    }
  });
}

/** Parses whitespace- or comma-separated exact HTTPS account Company origins. */
export function parseAccountOrigins(raw: string | undefined): string[] {
  return filterAccountOrigins((raw ?? "").split(/[\s,]+/).filter(Boolean));
}

function legacyFreeModelBinding(): WorkersAiBinding | undefined {
  try {
    return host.papFreeModel?.();
  } catch {
    return undefined;
  }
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
): AgentRuntimeSnapshot {
  const nodeEnv = readEnv("NODE_ENV");
  const publicOrigin =
    provided?.publicOrigin !== undefined
      ? provided.publicOrigin
      : readEnv("AGENT_PUBLIC_ORIGIN");
  const isHttpsPublicOrigin = (publicOrigin ?? "").startsWith("https://");
  const isPublicMode =
    provided?.publicMode !== undefined
      ? provided.publicMode &&
        (provided.publicOrigin === undefined || isHttpsPublicOrigin)
      : readEnv("POPPY_PUBLIC") === "true" && isHttpsPublicOrigin;
  const isServing =
    provided?.serving !== undefined
      ? provided.serving
      : nodeEnv === "development" || isPublicMode;
  const isSecureCookies =
    provided?.secureCookies !== undefined
      ? provided.secureCookies
      : isHttpsPublicOrigin && nodeEnv === "production";
  const resolvedLocalOrigins = Object.freeze(
    provided?.localOrigins !== undefined
      ? [...provided.localOrigins]
      : nodeEnv === "development" &&
          readEnv("PAP_ALLOW_PRIVATE_NETWORK") === "true"
        ? [...LOCAL_COMPANY_ORIGINS]
        : [],
  );
  const resolvedAccountOrigins = Object.freeze(
    provided?.accountOrigins !== undefined
      ? filterAccountOrigins(provided.accountOrigins)
      : parseAccountOrigins(readEnv("PAP_ACCOUNT_ORIGINS")),
  );
  const providedFreeModel = provided?.freeModel;
  const freeModelBinding =
    providedFreeModel && "binding" in providedFreeModel
      ? providedFreeModel.binding
      : legacyFreeModelBinding();
  const freeModel = Object.freeze({
    binding: freeModelBinding,
    turnstileSiteKey:
      providedFreeModel?.turnstileSiteKey !== undefined
        ? providedFreeModel.turnstileSiteKey || undefined
        : nonEmptyEnv("TURNSTILE_SITE_KEY"),
    turnstileSecretKey:
      providedFreeModel?.turnstileSecretKey !== undefined
        ? providedFreeModel.turnstileSecretKey || undefined
        : nonEmptyEnv("TURNSTILE_SECRET_KEY"),
    dailyNeurons: providedFreeModel?.dailyNeurons,
    paidUsdPerDay: providedFreeModel?.paidUsdPerDay,
    dailyNeuronsRaw: nonEmptyEnv("FREE_MODEL_DAILY_NEURONS"),
    paidUsdPerDayRaw: nonEmptyEnv("FREE_MODEL_PAID_USD_PER_DAY"),
  });
  const resolvedAgentName =
    provided?.agentName ??
    host.papAgentProfile?.name ??
    readEnv("AGENT_NAME") ??
    DEFAULT_AGENT_NAME;
  const trustedProxyHeader =
    provided?.trustedProxyHeader !== undefined
      ? provided.trustedProxyHeader.trim() || undefined
      : readEnv("POPPY_TRUSTED_PROXY_HEADER")?.trim() || undefined;
  const mcpReadTools =
    provided?.mcpReadTools !== undefined
      ? freezeMcpReadTools(provided.mcpReadTools)
      : undefined;

  return Object.freeze({
    agentName: resolvedAgentName,
    nodeEnv,
    publicOrigin,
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
    mcpReadToolsRaw: readEnv("PAP_MCP_READ_TOOLS"),
  });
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
  const provided = host[RUNTIME_PROVIDER]?.();
  const snapshot = buildSnapshot(provided);
  return runtimeStore.run(snapshot, fn);
}
