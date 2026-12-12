import {
  discoverUcpProfileUrl,
  discoverUcpService,
  ucpTools,
  UCP_EXTENSION,
  type ApiTool,
} from "@poppy-lab/pap-client";
import type { Connection } from "./run-types";

const DEFAULT_UCP_AGENT_PROFILE = "https://poppylab.dev/.well-known/ucp";

/**
 * Resolves and connects the `ucp` v1 extension for a Company (e.g. Shopify or
 * Tiendanube stores publishing `/.well-known/ucp` with an MCP transport).
 */
export async function ucpConnect(
  connection: Connection,
  document: Record<string, unknown>,
  trace: string[],
): Promise<Record<string, ApiTool> | null> {
  const origin = new URL(connection.url).origin;
  const profileUrl = discoverUcpProfileUrl(document, origin);
  if (!profileUrl) return null;

  const service = await discoverUcpService(profileUrl);
  if (!service) {
    trace.push(
      `Extension ${UCP_EXTENSION} v1 · profile ${profileUrl} had no reachable MCP endpoint`,
    );
    return null;
  }

  const configuredOrigin = process.env.AGENT_PUBLIC_ORIGIN?.trim();
  const agentProfileUrl =
    configuredOrigin && configuredOrigin.startsWith("https://")
      ? `${configuredOrigin.replace(/\/$/, "")}/.well-known/ucp`
      : DEFAULT_UCP_AGENT_PROFILE;

  const tools = ucpTools({
    service,
    agentProfileUrl,
    trace: (line) => trace.push(line),
  });
  trace.push(
    `Extension ${UCP_EXTENSION} v1 · UCP ${service.version} MCP at ${service.mcpEndpoint} · ${Object.keys(tools).length} tools`,
  );
  return tools;
}
