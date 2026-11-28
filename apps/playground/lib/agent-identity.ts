/**
 * Lightweight per-request identity configuration for metadata and key
 * directory routes (`client.json`, `jwks.json`, and the HTTP Message
 * Signatures directory). Kept separate from `lib/agent.ts` so these routes
 * do not bundle Durable Object storage, sealing, or model adapters.
 */
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { onWorkers } from "@poppy-lab/pap-client";
import { runWithAgentRuntime } from "@poppy-lab/pap-agent/deployment";
import { AGENT_NAME } from "./agent-name";

const str = (bag: Record<string, unknown>, key: string) => {
  const value = bag[key];
  return typeof value === "string" && value ? value : undefined;
};

function envBag(): Record<string, unknown> {
  if (onWorkers()) {
    try {
      return getCloudflareContext().env as Record<string, unknown>;
    } catch {
      return {};
    }
  }
  return process.env as Record<string, unknown>;
}

/** Runs a metadata/key-directory handler inside a minimal request snapshot. */
export function withAgentIdentity<T>(fn: () => T): T {
  const env = envBag();
  return runWithAgentRuntime(
    {
      agentName: AGENT_NAME,
      publicMode: str(env, "POPPY_PUBLIC") === "true",
      publicOrigin: str(env, "AGENT_PUBLIC_ORIGIN"),
      identity: str(env, "POPPY_IDENTITY"),
    },
    fn,
  );
}
