/**
 * Iris's UCP Platform/Agent profile (`/.well-known/ucp`), fetched by UCP
 * businesses (such as Shopify stores) to negotiate UCP capabilities when
 * Iris invokes their UCP MCP tools.
 */
export const dynamic = "force-dynamic";

const UCP_VERSION = "2026-08-25";

export function GET() {
  return Response.json(
    {
      ucp: {
        version: UCP_VERSION,
        services: {
          "dev.ucp.shopping": [
            {
              version: UCP_VERSION,
              spec: `https://ucp.dev/${UCP_VERSION}/specification/overview/`,
              transport: "mcp",
            },
          ],
          "dev.ucp.common": [
            {
              version: UCP_VERSION,
              spec: `https://ucp.dev/${UCP_VERSION}/specification/overview/`,
              transport: "mcp",
            },
          ],
        },
        capabilities: {
          "dev.ucp.shopping.catalog.search": [{ version: UCP_VERSION }],
          "dev.ucp.shopping.catalog.lookup": [{ version: UCP_VERSION }],
          "dev.ucp.common.ask": [{ version: UCP_VERSION }],
          "dev.ucp.shopping.cart": [{ version: UCP_VERSION }],
          "dev.ucp.shopping.checkout": [{ version: UCP_VERSION }],
          "dev.ucp.shopping.order": [{ version: UCP_VERSION }],
        },
        payment_handlers: {},
      },
    },
    {
      headers: {
        "cache-control": "public, max-age=60",
        "access-control-allow-origin": "*",
      },
    },
  );
}
