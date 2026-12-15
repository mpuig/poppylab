/**
 * Browser-safe handle to the active request's runtime configuration snapshot.
 * Server modules (`runtime-config.ts`) back this with `AsyncLocalStorage` from
 * `node:async_hooks`; browser bundles import only this file (through
 * `agent.ts`), pulling in no Node built-ins.
 */
import type { WorkersAiBinding } from "@poppy-lab/llm-adapters/server";
import type { CatalogCompany, CompanyCatalogEntry } from "./company-catalog";
import type { Backend } from "./runs";

/** Free-model settings supplied for one request. */
export type FreeModelRuntimeConfig = {
  binding?: WorkersAiBinding | undefined;
  turnstileSiteKey?: string | undefined;
  turnstileSecretKey?: string | undefined;
  dailyNeurons?: number | undefined;
  paidUsdPerDay?: number | undefined;
};

/**
 * Per-request runtime configuration returned by the provider registered with
 * `configureAgentRuntime`. There is no implicit inheritance from `process.env`
 * or global state when a provider is registered: omitted fields fail closed
 * (`publicMode: false`, empty `localOrigins`/`accountOrigins`, no free-model
 * binding, no storage on Workers, and `serving: false` outside development).
 */
export type AgentRuntimeConfig = {
  /** Optional request-local sink for closed, content-free metrics. */
  observe?: import("./conversation-metrics").ConversationObserver | undefined;
  /** How the agent is named to the User, as in "Mira connected it". */
  agentName?: string | undefined;
  /** Whether this deployment is in public mode. */
  publicMode?: boolean | undefined;
  /** Whether this deployment serves agent routes. */
  serving?: boolean | undefined;
  /** Public HTTPS origin of this deployment (`AGENT_PUBLIC_ORIGIN`). */
  publicOrigin?: string | undefined;
  /** Whether visitor/account cookies use the `Secure` / `__Host-` form. */
  secureCookies?: boolean | undefined;
  /** Local development Company origins allowed on private networks. */
  localOrigins?: readonly string[] | undefined;
  /** Exact HTTPS origins of test Companies trusted for sign-in and proposals. */
  accountOrigins?: readonly string[] | undefined;
  /** Per-visitor conversation storage backend. */
  storage?: Backend | undefined;
  /** Agent account storage backend (defaults to `storage` when omitted). */
  accountStorage?: Backend | undefined;
  /** Free-model Workers AI binding and Turnstile/Neuron settings. */
  freeModel?: FreeModelRuntimeConfig | undefined;
  /** Trusted proxy header name on Node (`POPPY_TRUSTED_PROXY_HEADER`). */
  trustedProxyHeader?: string | undefined;
  /** Exact-origin MCP read-only tool allowlist (`PAP_MCP_READ_TOOLS`). */
  mcpReadTools?: Readonly<Record<string, readonly string[]>> | undefined;
  /** Raw JSON agent signing identity (`POPPY_IDENTITY`). */
  identity?: string | undefined;
  /**
   * The Companies this deployment offers and lets the User name
   * (`company-catalog.ts`). Omitted or empty: none, and the User connects
   * a Company by its address. Each array is checked and copied the first
   * time a provider returns it, and that copy is used for as long as the
   * provider returns the same array: to change the catalog, return a new
   * array, never one changed in place.
   */
  companies?: readonly CompanyCatalogEntry[] | undefined;
};

/** Frozen, resolved configuration snapshot held for one in-flight request. */
export type AgentRuntimeSnapshot = {
  readonly observe?: AgentRuntimeConfig["observe"];
  readonly agentName: string;
  readonly nodeEnv: string | undefined;
  readonly publicOrigin: string | undefined;
  /** Whether public mode was requested (before requiring an HTTPS origin). */
  readonly publicFlag: boolean;
  readonly publicMode: boolean;
  readonly serving: boolean;
  readonly secureCookies: boolean;
  readonly localOrigins: readonly string[];
  readonly accountOrigins: readonly string[];
  readonly storage: Backend | undefined;
  readonly accountStorage: Backend | undefined;
  readonly freeModel: {
    readonly binding: WorkersAiBinding | undefined;
    readonly turnstileSiteKey: string | undefined;
    readonly turnstileSecretKey: string | undefined;
    readonly dailyNeurons: number | undefined;
    readonly paidUsdPerDay: number | undefined;
    readonly dailyNeuronsRaw: string | undefined;
    readonly paidUsdPerDayRaw: string | undefined;
  };
  readonly trustedProxyHeader: string | undefined;
  readonly mcpReadTools:
    Readonly<Record<string, readonly string[]>> | undefined;
  readonly mcpReadToolsRaw: string | undefined;
  readonly identity: string | undefined;
  /** The configured catalog, checked (`checkedCatalog`). */
  readonly companies: readonly CatalogCompany[];
};

const RUNTIME_READER = Symbol.for("poppy.papAgent.runtimeSnapshotReader");
type SnapshotReader = () => AgentRuntimeSnapshot | undefined;
const host = globalThis as typeof globalThis & {
  [RUNTIME_READER]?: SnapshotReader;
};

/** Connects the `AsyncLocalStorage`-backed reader (called by `runtime-config.ts`). */
export function registerRuntimeSnapshotReader(read: SnapshotReader) {
  host[RUNTIME_READER] = read;
}

/** The active request's immutable runtime snapshot, or undefined outside a request. */
export function activeAgentRuntime(): AgentRuntimeSnapshot | undefined {
  return host[RUNTIME_READER]?.();
}
