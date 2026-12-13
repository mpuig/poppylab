import type { ApiTool } from "./openapi.ts";

/**
 * Native adapter for the Personal Agent Protocol `ucp` v1 extension
 * (Universal Commerce Protocol, e.g. Shopify & Tiendanube stores).
 *
 * Reads the store's `/.well-known/ucp` profile, locates its HTTPS MCP
 * transport endpoint, and exposes bounded, read-first commerce tools
 * (`ucp_search_catalog`, `ucp_get_product`, `ucp_ask_business`,
 * `ucp_create_cart`, `ucp_get_cart`). Never completes payment without the
 * user; checkout stays on the merchant's own checkout URL.
 */

export const UCP_EXTENSION = "ucp";

const UCP_TIMEOUT_MS = 12_000;
const MAX_RESULT_CHARS = 8_000;

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json =>
  !!v && typeof v === "object" && !Array.isArray(v);

function isPublicHttpsUrl(raw: unknown): raw is string {
  if (typeof raw !== "string") return false;
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:") return false;
    const h = u.hostname.toLowerCase();
    if (
      h === "localhost" ||
      h.endsWith(".localhost") ||
      h === "127.0.0.1" ||
      h === "::1" ||
      /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.)/.test(h)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Extracts the UCP discovery profile URL from a Company's `poppy.json`
 * document, if the Company advertises the `ucp` extension or a `ucp` agent
 * protocol entry.
 */
export function discoverUcpProfileUrl(
  document: Record<string, unknown>,
  companyOrigin: string,
): string | null {
  const agent = isObj(document.agent) ? document.agent : null;
  const protocols = Array.isArray(agent?.protocols) ? agent.protocols : [];
  for (const entry of protocols) {
    if (
      isObj(entry) &&
      entry.type === "ucp" &&
      isPublicHttpsUrl(entry.endpoint)
    ) {
      return entry.endpoint;
    }
  }

  const extensions = isObj(document.extensions) ? document.extensions : null;
  if (extensions && "ucp" in extensions) {
    const fallback = `${companyOrigin.replace(/\/$/, "")}/.well-known/ucp`;
    if (isPublicHttpsUrl(fallback)) return fallback;
  }

  return null;
}

export type UcpServiceDiscovery = {
  profileUrl: string;
  version: string;
  mcpEndpoint: string;
  capabilities: string[];
};

/**
 * Fetches `<store>/.well-known/ucp` and locates the store's UCP MCP
 * transport endpoint.
 */
export async function discoverUcpService(
  profileUrl: string,
  fetchImpl: typeof fetch = fetch,
  trace?: (line: string) => void,
): Promise<UcpServiceDiscovery | null> {
  if (!isPublicHttpsUrl(profileUrl)) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), UCP_TIMEOUT_MS);
  try {
    const res = await fetchImpl(profileUrl, {
      method: "GET",
      headers: {
        accept: "application/json",
        "user-agent": "Poppy-Lab/0.1",
      },
      redirect: "follow",
      signal: controller.signal,
    });
    if (!res.ok) {
      trace?.(`UCP profile ${profileUrl} returned HTTP ${res.status}`);
      console.warn(
        JSON.stringify({
          event: "ucp_discovery_failed",
          url: profileUrl,
          status: res.status,
        }),
      );
      return null;
    }
    const raw = (await res.json().catch(() => null)) as unknown;
    if (!isObj(raw) || !isObj(raw.ucp)) {
      trace?.(`UCP profile ${profileUrl} did not contain a ucp object`);
      return null;
    }
    const ucp = raw.ucp;
    const version =
      typeof ucp.version === "string" && ucp.version.trim()
        ? ucp.version.trim()
        : "2026-08-25";

    const services = isObj(ucp.services) ? ucp.services : {};
    let mcpEndpoint: string | null = null;
    for (const entries of Object.values(services)) {
      if (!Array.isArray(entries)) continue;
      for (const entry of entries) {
        if (
          isObj(entry) &&
          entry.transport === "mcp" &&
          isPublicHttpsUrl(entry.endpoint)
        ) {
          mcpEndpoint = entry.endpoint;
          break;
        }
      }
      if (mcpEndpoint) break;
    }
    if (!mcpEndpoint) {
      trace?.(`UCP profile ${profileUrl} had no HTTPS MCP transport`);
      return null;
    }

    const capabilities = isObj(ucp.capabilities)
      ? Object.keys(ucp.capabilities)
      : [];

    return { profileUrl, version, mcpEndpoint, capabilities };
  } catch (err) {
    trace?.(
      `UCP profile ${profileUrl} fetch failed: ${err instanceof Error ? err.message : String(err)}`,
    );
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function truncateResult(value: unknown): unknown {
  const serialized = JSON.stringify(value);
  if (!serialized || serialized.length <= MAX_RESULT_CHARS) return value;
  return {
    truncated: true,
    preview: serialized.slice(0, MAX_RESULT_CHARS),
  };
}

async function callUcpMcpTool(
  mcpEndpoint: string,
  toolName: string,
  args: Record<string, unknown>,
  fetchImpl: typeof fetch,
  trace: (line: string) => void,
): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), UCP_TIMEOUT_MS);
  try {
    trace(`UCP MCP tools/call ${toolName} → ${mcpEndpoint}`);
    const res = await fetchImpl(mcpEndpoint, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "user-agent": "Poppy-Lab/0.1",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: Date.now(),
        method: "tools/call",
        params: {
          name: toolName,
          arguments: args,
        },
      }),
      signal: controller.signal,
    });

    const data = (await res.json().catch(() => null)) as unknown;
    if (!res.ok) {
      console.warn(
        JSON.stringify({
          event: "ucp_mcp_error",
          endpoint: mcpEndpoint,
          tool: toolName,
          status: res.status,
        }),
      );
      return {
        error: `UCP MCP HTTP ${res.status}`,
        detail: truncateResult(data),
      };
    }
    if (isObj(data) && data.error) {
      return { error: "ucp_error", detail: truncateResult(data.error) };
    }
    const result = isObj(data) ? data.result : data;
    if (isObj(result) && Array.isArray(result.content)) {
      const textParts = result.content
        .filter((c): c is Json => isObj(c) && typeof c.text === "string")
        .map((c) => String(c.text));
      if (textParts.length > 0) {
        const joined = textParts.join("\n");
        try {
          return truncateResult(JSON.parse(joined));
        } catch {
          return { text: joined.slice(0, MAX_RESULT_CHARS) };
        }
      }
    }
    return truncateResult(result);
  } catch (err) {
    return {
      error: err instanceof Error ? err.message : "UCP MCP request failed",
    };
  } finally {
    clearTimeout(timer);
  }
}

export function ucpTools(options: {
  service: UcpServiceDiscovery;
  agentProfileUrl: string;
  fetchImpl?: typeof fetch;
  trace?: (line: string) => void;
}): Record<string, ApiTool> {
  const { service, agentProfileUrl } = options;
  const fetchImpl = options.fetchImpl ?? fetch;
  const trace = options.trace ?? (() => {});
  const meta = () => ({
    "ucp-agent": { profile: agentProfileUrl },
  });

  const tools: Record<string, ApiTool> = {
    ucp_search_catalog: {
      readOnly: true,
      description:
        "Search the store's live UCP product catalog for items, variants, availability, and prices. Prices in minor units (e.g. 2500 USD = $25.00) must be converted to major units when quoting to the user.",
      schema: {
        type: "object",
        properties: {
          query: {
            type: "string",
            description:
              "Product search query (e.g. 'espresso', 'running shoes').",
          },
          limit: {
            type: "integer",
            description: "Maximum number of products to return (1-10).",
          },
          country: {
            type: "string",
            description:
              "Optional ISO 3166-1 alpha-2 country code (e.g. 'ES', 'US').",
          },
        },
        required: ["query"],
      },
      execute: async (input) => {
        const query =
          typeof input?.query === "string"
            ? input.query.trim().slice(0, 200)
            : "";
        if (!query) return { error: "query is required" };
        const limit =
          typeof input?.limit === "number" && Number.isFinite(input.limit)
            ? Math.min(10, Math.max(1, Math.trunc(input.limit)))
            : 6;
        const country =
          typeof input?.country === "string" &&
          /^[A-Za-z]{2}$/.test(input.country)
            ? input.country.toUpperCase()
            : undefined;
        return callUcpMcpTool(
          service.mcpEndpoint,
          "search_catalog",
          {
            meta: meta(),
            catalog: {
              query,
              limit,
              ...(country ? { context: { address_country: country } } : {}),
            },
          },
          fetchImpl,
          trace,
        );
      },
    },

    ucp_get_product: {
      readOnly: true,
      description:
        "Fetch full details, variants, and pricing for a specific product by its catalog ID.",
      schema: {
        type: "object",
        properties: {
          id: {
            type: "string",
            description: "Product identifier returned by ucp_search_catalog.",
          },
        },
        required: ["id"],
      },
      execute: async (input) => {
        const id = typeof input?.id === "string" ? input.id.trim() : "";
        if (!id) return { error: "id is required" };
        return callUcpMcpTool(
          service.mcpEndpoint,
          "get_product",
          {
            meta: meta(),
            id,
          },
          fetchImpl,
          trace,
        );
      },
    },

    ucp_ask_business: {
      readOnly: true,
      description:
        "Ask the store's UCP business assistant a question about what it sells, shipping, returns, policies, or services.",
      schema: {
        type: "object",
        properties: {
          query: {
            type: "string",
            description: "Natural-language question for the store.",
          },
        },
        required: ["query"],
      },
      execute: async (input) => {
        const query =
          typeof input?.query === "string"
            ? input.query.trim().slice(0, 1000)
            : "";
        if (!query) return { error: "query is required" };
        return callUcpMcpTool(
          service.mcpEndpoint,
          "ask_business",
          {
            meta: meta(),
            ask: { query },
          },
          fetchImpl,
          trace,
        );
      },
    },

    ucp_create_cart: {
      description:
        "Create a guest UCP shopping cart with one or more product variant line items so the user can review it or proceed to checkout on the merchant's site. Always present the FULL unmodified checkout/cart URL (never truncate with '...') as a Markdown link such as [Continue to checkout](https://...).",
      schema: {
        type: "object",
        properties: {
          line_items: {
            type: "array",
            description:
              "Items to add: [{ id: variant_or_product_id, quantity: 1 }].",
            items: {
              type: "object",
              properties: {
                id: { type: "string" },
                quantity: { type: "integer" },
              },
              required: ["id", "quantity"],
            },
          },
        },
        required: ["line_items"],
      },
      execute: async (input) => {
        const rawItems = Array.isArray(input?.line_items)
          ? input.line_items
          : [];
        const line_items = rawItems
          .filter(
            (item): item is { id: string; quantity: number } =>
              isObj(item) &&
              typeof item.id === "string" &&
              item.id.trim().length > 0 &&
              typeof item.quantity === "number" &&
              item.quantity > 0,
          )
          .slice(0, 20)
          .map((item) => ({
            item: { id: item.id.trim() },
            quantity: Math.trunc(item.quantity),
          }));
        if (line_items.length === 0) {
          return {
            error: "At least one valid line item (id, quantity) is required.",
          };
        }
        return callUcpMcpTool(
          service.mcpEndpoint,
          "create_cart",
          {
            meta: meta(),
            cart: { line_items },
          },
          fetchImpl,
          trace,
        );
      },
    },
  };

  return tools;
}
