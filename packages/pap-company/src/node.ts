/**
 * Drop-in Node host factory for a PAP 1.0 Company. Wires environment
 * resolution (`PORT`, `PUBLIC_DOMAIN`, `PUBLIC_ORIGIN`, `HOST`,
 * `COMPANY_ISOLATION`), local plain-HTTP agent opt-in, vault persistence,
 * and protocol fetch protection without depending on `@hono/node-server`.
 */
import type { Hono } from "hono";
import {
  LOCAL_AGENT_ORIGIN,
  protocolRequest,
  vault,
} from "@poppy-lab/pap-client";
import { createCompany } from "./gateway.ts";
import {
  emptyState,
  type CompanyDefinition,
  type CompanyState,
  type InitializableState,
  type Store,
} from "./gateway/types.ts";

export type CompanyIsolation = "shared" | "visitor";

/**
 * Resolve tenant isolation for a Node Company from `COMPANY_ISOLATION`,
 * falling back to `defaultMode` (default `"shared"`).
 */
export function resolveNodeIsolation(
  env: Readonly<Record<string, string | undefined>> = process.env,
  defaultMode: CompanyIsolation = "shared",
): CompanyIsolation {
  if (env.COMPANY_ISOLATION === "visitor") return "visitor";
  if (env.COMPANY_ISOLATION === "shared") return "shared";
  return defaultMode;
}

export type NodeCompanyOptions<
  State extends InitializableState<State> = CompanyState,
> = {
  /** Vault/storage key, e.g. `"acme"`. */
  key: string;
  /** Default local TCP port, e.g. `4800`. */
  defaultPort: number;
  /** Default local host name, e.g. `"acme.localhost"`. */
  defaultDomain: string;
  /** Default isolation when `COMPANY_ISOLATION` is unset (`"shared"` or `"visitor"`). */
  defaultIsolation?: CompanyIsolation;
  /** Plain-HTTP Personal Agent origin accepted when local. Defaults to `LOCAL_AGENT_ORIGIN`. */
  agentOrigin?: string;
  /** Optional env var name holding a salted scrypt password hash, e.g. `"ACME_PASSWORD_HASH"`. */
  passwordEnvVar?: string;
  /** Environment variables to read. Defaults to `process.env`. */
  env?: Readonly<Record<string, string | undefined>>;
  /** Optional store override; defaults to `vault(key, () => emptyState<State>())`. */
  store?: Store<State>;
  /** Optional DPoP nonce provider forwarded to `createCompany`. */
  dpopNonces?: NonNullable<Parameters<typeof createCompany>[1]>["dpopNonces"];
};

export type NodeCompanyResult = {
  app: Hono;
  origin: string;
  port: number;
  hostname: string;
  isolation: CompanyIsolation;
  local: boolean;
};

/**
 * Create a PAP 1.0 Company Hono app configured for Node (local development
 * or a VPS). Pass `{ fetch: app.fetch, port, hostname }` to `@hono/node-server`'s
 * `serve` (or any compatible HTTP server).
 */
export function createNodeCompany<
  State extends InitializableState<State> = CompanyState,
>(
  def:
    | CompanyDefinition<State>
    | ((context: {
        local: boolean;
        origin: string;
      }) => CompanyDefinition<State>),
  options: NodeCompanyOptions<State>,
): NodeCompanyResult {
  const env = options.env ?? process.env;
  const port = Number(env.PORT ?? options.defaultPort);
  const domain = env.PUBLIC_DOMAIN ?? options.defaultDomain;
  const origin = env.PUBLIC_ORIGIN ?? `http://${domain}:${port}`;
  const hostname = env.HOST ?? "127.0.0.1";
  const parsedHost = new URL(origin).hostname;
  const local = parsedHost.endsWith(".localhost") || parsedHost === "localhost";
  const agentOrigin = options.agentOrigin ?? LOCAL_AGENT_ORIGIN;
  const allowed = local ? [agentOrigin] : [];
  const isolation = resolveNodeIsolation(env, options.defaultIsolation);
  const passwordHash = options.passwordEnvVar
    ? env[options.passwordEnvVar]
    : undefined;
  const definition = typeof def === "function" ? def({ local, origin }) : def;
  const app = createCompany(definition, {
    origin,
    store: options.store ?? vault(options.key, () => emptyState<State>()),
    isolation,
    fetchJson: (url) => protocolRequest(url, {}, allowed),
    ...(local ? { httpClients: [`${agentOrigin}/agent/client.json`] } : {}),
    ...(passwordHash ? { passwordHash } : {}),
    ...(options.dpopNonces ? { dpopNonces: options.dpopNonces } : {}),
  });
  return { app, origin, port, hostname, isolation, local };
}
