/**
 * The playground's configuration of the agent's core
 * (`@poppy-lab/pap-agent`). Every route that reaches the core runs inside
 * `withAgentRuntime` from here so the provider is evaluated once per
 * request into an immutable snapshot built from the Worker bindings
 * (`getCloudflareContext().env`) or `process.env` in Node.
 */
import { onWorkers } from "@poppy-lab/pap-client";
import {
  labCatalog,
  LOCAL_AGENT_ORIGIN,
  LOCAL_COMPANY_ORIGINS,
} from "@poppy-lab/pap-core";
import {
  configureAgentRuntime,
  withAgentRuntime,
  type AgentRuntimeConfig,
} from "@poppy-lab/pap-agent/deployment";
import { AGENT_NAME } from "./agent-name";
import {
  accountStorage,
  cloudflareEnv,
  visitorStorage,
  workersAi,
} from "./visitor-storage";

const str = (bag: Record<string, unknown>, key: string) => {
  const value = bag[key];
  return typeof value === "string" && value ? value : undefined;
};

const num = (bag: Record<string, unknown>, key: string) => {
  const raw = str(bag, key);
  if (raw === undefined) return undefined;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
};

function parseMcpReadTools(
  raw: string | undefined,
): Readonly<Record<string, readonly string[]>> | undefined {
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      return undefined;
    const out: Record<string, readonly string[]> = {};
    for (const [origin, tools] of Object.entries(parsed))
      if (Array.isArray(tools))
        out[origin] = tools.filter((t): t is string => typeof t === "string");
    return out;
  } catch {
    return undefined;
  }
}

/**
 * The Companies the playground offers: the lab's five, at their local
 * addresses when it runs on the developer's machine (Node, outside
 * production and public mode, as the agent allows plain-HTTP local
 * Companies), and at poppylab.dev's otherwise. Built once for each, so
 * the agent checks each catalog once.
 */
const LAB_CATALOG = {
  local: labCatalog(LOCAL_AGENT_ORIGIN),
  deployed: labCatalog("https://poppylab.dev"),
};

/** Builds one complete request-scoped configuration from Worker or Node env. */
export function buildPlaygroundRuntimeConfig(): AgentRuntimeConfig {
  const workers = onWorkers();
  const env: Record<string, unknown> = workers
    ? cloudflareEnv()
    : (process.env as Record<string, unknown>);
  const publicOrigin = str(env, "AGENT_PUBLIC_ORIGIN");
  const accountOrigins = (str(env, "PAP_ACCOUNT_ORIGINS") ?? "")
    .split(/[\s,]+/)
    .filter(Boolean);
  const localOrigins =
    !workers &&
    process.env.NODE_ENV === "development" &&
    str(env, "PAP_ALLOW_PRIVATE_NETWORK") === "true"
      ? [...LOCAL_COMPANY_ORIGINS]
      : [];
  const mcpReadTools = parseMcpReadTools(str(env, "PAP_MCP_READ_TOOLS"));
  const publicFlag = str(env, "POPPY_PUBLIC") === "true";
  const onThisMachine =
    !workers && process.env.NODE_ENV !== "production" && !publicFlag;

  return {
    agentName: AGENT_NAME,
    ...(str(env, "POPPY_CONVERSATION_METRICS") === "true"
      ? { observe: (sample) => console.info(JSON.stringify(sample)) }
      : {}),
    publicMode: publicFlag,
    publicOrigin,
    companies: onThisMachine ? LAB_CATALOG.local : LAB_CATALOG.deployed,
    localOrigins,
    accountOrigins,
    trustedProxyHeader: str(env, "POPPY_TRUSTED_PROXY_HEADER"),
    identity: str(env, "POPPY_IDENTITY"),
    ...(mcpReadTools ? { mcpReadTools } : {}),
    freeModel: {
      binding: workers ? workersAi() : undefined,
      turnstileSiteKey: str(env, "TURNSTILE_SITE_KEY"),
      turnstileSecretKey: str(env, "TURNSTILE_SECRET_KEY"),
      dailyNeurons: num(env, "FREE_MODEL_DAILY_NEURONS"),
      paidUsdPerDay: num(env, "FREE_MODEL_PAID_USD_PER_DAY"),
    },
    ...(workers
      ? {
          storage: visitorStorage(),
          accountStorage: accountStorage(),
        }
      : {}),
  };
}

configureAgentRuntime(buildPlaygroundRuntimeConfig);

export { withAgentRuntime };
