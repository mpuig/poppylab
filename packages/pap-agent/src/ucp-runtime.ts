import {
  discoverUcpProfileUrl,
  discoverUcpService,
  ucpTools,
  UCP_EXTENSION,
  type ApiTool,
  type UcpFailure,
} from "@poppy-lab/pap-client";
import type { Connection } from "./run-types";

const DEFAULT_UCP_AGENT_PROFILE = "https://poppylab.dev/.well-known/ucp";

/**
 * Operator log: the store's origin, the tool, the status and an error code
 * or class; never a URL's path or query, a body or an error's message.
 */
const report = (failure: UcpFailure) => console.error(failure);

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

  // No `fetch` of its own: the client's checks each destination (SSRF).
  const service = await discoverUcpService(
    profileUrl,
    undefined,
    (line) => trace.push(line),
    report,
  );
  if (!service) {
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
    report,
  });
  trace.push(
    `Extension ${UCP_EXTENSION} v1 · UCP ${service.version} MCP at ${service.mcpEndpoint} · ${Object.keys(tools).length} tools`,
  );
  return tools;
}
