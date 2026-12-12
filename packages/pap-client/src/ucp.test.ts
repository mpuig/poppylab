import { describe, expect, it, vi } from "vitest";
import { discoverUcpProfileUrl, discoverUcpService, ucpTools } from "./ucp.ts";

describe("UCP extension adapter", () => {
  it("discovers UCP profile URL from agent.protocols or extensions.ucp", () => {
    expect(
      discoverUcpProfileUrl(
        {
          agent: {
            protocols: [
              {
                type: "ucp",
                endpoint: "https://store.example/.well-known/ucp",
              },
            ],
          },
        },
        "https://store.example",
      ),
    ).toBe("https://store.example/.well-known/ucp");

    expect(
      discoverUcpProfileUrl(
        { extensions: { ucp: [{ version: "1" }] } },
        "https://store.example",
      ),
    ).toBe("https://store.example/.well-known/ucp");

    expect(discoverUcpProfileUrl({}, "https://store.example")).toBeNull();
  });

  it("resolves UCP MCP endpoint and executes search_catalog & ask_business", async () => {
    const fetchMock = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === "https://store.example/.well-known/ucp") {
          return Response.json({
            ucp: {
              version: "2026-08-25",
              services: {
                "dev.ucp.shopping": [
                  {
                    transport: "mcp",
                    endpoint: "https://store.myshopify.com/api/ucp/mcp",
                  },
                ],
              },
              capabilities: {
                "dev.ucp.shopping.catalog.search": [{ version: "2026-08-25" }],
                "dev.ucp.common.ask": [{ version: "2026-08-25" }],
              },
            },
          });
        }
        if (url === "https://store.myshopify.com/api/ucp/mcp") {
          const body = JSON.parse(String(init?.body)) as {
            params: { name: string; arguments: Record<string, unknown> };
          };
          expect(body.params.arguments.meta).toEqual({
            "ucp-agent": { profile: "https://poppylab.dev/.well-known/ucp" },
          });
          if (body.params.name === "search_catalog") {
            return Response.json({
              jsonrpc: "2.0",
              id: 1,
              result: {
                content: [
                  {
                    type: "text",
                    text: JSON.stringify({
                      products: [
                        { id: "p1", title: "House Espresso", price: 1800 },
                      ],
                    }),
                  },
                ],
              },
            });
          }
          return Response.json({
            jsonrpc: "2.0",
            id: 2,
            result: {
              content: [{ type: "text", text: "Free shipping over $50." }],
            },
          });
        }
        return new Response("Not Found", { status: 404 });
      },
    );

    const service = await discoverUcpService(
      "https://store.example/.well-known/ucp",
      fetchMock as unknown as typeof fetch,
    );
    expect(service).toMatchObject({
      version: "2026-08-25",
      mcpEndpoint: "https://store.myshopify.com/api/ucp/mcp",
    });

    const tools = ucpTools({
      service: service!,
      agentProfileUrl: "https://poppylab.dev/.well-known/ucp",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    const catalog = await tools.ucp_search_catalog!.execute({
      query: "espresso",
    });
    expect(catalog).toMatchObject({
      products: [{ id: "p1", title: "House Espresso", price: 1800 }],
    });

    const ask = await tools.ucp_ask_business!.execute({
      query: "What is your shipping policy?",
    });
    expect(ask).toEqual({ text: "Free shipping over $50." });
  });
});
