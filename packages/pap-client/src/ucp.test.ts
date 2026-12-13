import { describe, expect, it, vi } from "vitest";
import {
  discoverUcpProfileUrl,
  discoverUcpService,
  ucpTools,
  type UcpFailure,
} from "./ucp.ts";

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

  it("names no private, loopback or credentialed endpoint", () => {
    for (const endpoint of [
      "https://[::1]:8443/.well-known/ucp",
      "https://127.0.0.2/.well-known/ucp",
      "https://0.0.0.0/.well-known/ucp",
      "https://[::ffff:10.0.0.1]/.well-known/ucp",
      "https://[fd00::1]/.well-known/ucp",
      "https://169.254.169.254/.well-known/ucp",
      "https://intranet/.well-known/ucp",
      "https://user:pass@store.example/.well-known/ucp",
      "http://store.example/.well-known/ucp",
    ])
      expect(
        discoverUcpProfileUrl(
          { agent: { protocols: [{ type: "ucp", endpoint }] } },
          "https://store.example",
        ),
        endpoint,
      ).toBeNull();
  });

  const service = {
    profileUrl: "https://store.example/.well-known/ucp",
    version: "2026-08-25",
    mcpEndpoint: "https://store.example/api/ucp/mcp?access_token=secret",
    capabilities: [],
  };
  const toolsWith = (
    fetchImpl: (input: RequestInfo | URL, init?: RequestInit) => unknown,
    report: (failure: UcpFailure) => void,
  ) =>
    ucpTools({
      service,
      agentProfileUrl: "https://poppylab.dev/.well-known/ucp",
      fetchImpl: fetchImpl as unknown as typeof fetch,
      report,
    });

  it("reads a store's answer sent as an event stream", async () => {
    const tools = toolsWith(
      async () =>
        new Response(
          `event: message\ndata: ${JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            result: { content: [{ type: "text", text: "Ships in 2 days." }] },
          })}\n\n`,
          { headers: { "content-type": "text/event-stream; charset=utf-8" } },
        ),
      () => {},
    );
    expect(
      await tools.ucp_ask_business!.execute({ query: "Shipping?" }),
    ).toEqual({ text: "Ships in 2 days." });
  });

  it("reports a failure by the store's origin, never its whole URL", async () => {
    const reports: UcpFailure[] = [];
    const report = (failure: UcpFailure) => reports.push(failure);
    const ask = (fetchImpl: () => unknown) =>
      toolsWith(fetchImpl, report).ucp_ask_business!.execute({ query: "Hi" });

    // An HTTP error.
    await ask(async () => new Response("no", { status: 503 }));
    // A JSON-RPC error, which comes with 200.
    expect(
      await ask(async () =>
        Response.json({
          jsonrpc: "2.0",
          id: 1,
          error: { code: -32602, message: "Unknown tool" },
        }),
      ),
    ).toMatchObject({ error: "ucp_error" });
    // A tool's own failure, which comes with 200 too, and is still returned.
    expect(
      await ask(async () =>
        Response.json({
          jsonrpc: "2.0",
          id: 1,
          result: {
            isError: true,
            content: [{ type: "text", text: "Closed" }],
          },
        }),
      ),
    ).toEqual({ text: "Closed" });
    // A body that is neither JSON nor an event stream.
    expect(await ask(async () => new Response("<html>"))).toEqual({
      error: "UCP MCP response could not be read",
    });
    // A timeout or a network failure: its class, and no message of its own.
    expect(
      await ask(async () => {
        throw new DOMException("10.0.0.7 timed out", "AbortError");
      }),
    ).toEqual({ error: "UCP MCP request failed" });
    // A code that is the store's free text is not kept.
    await ask(async () =>
      Response.json({
        jsonrpc: "2.0",
        id: 1,
        error: { code: "secret text of the store's choosing" },
      }),
    );

    expect(reports.slice(0, 5)).toEqual([
      {
        event: "ucp_mcp_error",
        origin: "https://store.example",
        tool: "ask_business",
        status: 503,
      },
      {
        event: "ucp_mcp_error",
        origin: "https://store.example",
        tool: "ask_business",
        status: 200,
        code: -32602,
      },
      {
        event: "ucp_mcp_error",
        origin: "https://store.example",
        tool: "ask_business",
        status: 200,
        code: "tool_error",
      },
      {
        event: "ucp_mcp_error",
        origin: "https://store.example",
        tool: "ask_business",
        status: 200,
        code: "unreadable",
      },
      {
        event: "ucp_mcp_error",
        origin: "https://store.example",
        tool: "ask_business",
        code: "AbortError",
      },
    ]);
    expect(reports.at(-1)).toEqual({
      event: "ucp_mcp_error",
      origin: "https://store.example",
      tool: "ask_business",
      status: 200,
      code: "jsonrpc_error",
    });
    reports.pop();
    expect(JSON.stringify(reports)).not.toContain("secret");
  });

  it("reports a profile that fails or can't be reached", async () => {
    const reports: UcpFailure[] = [];
    const report = (failure: UcpFailure) => reports.push(failure);
    const url = "https://store.example/.well-known/ucp?key=secret";
    expect(
      await discoverUcpService(
        url,
        (async () =>
          new Response("no", { status: 404 })) as unknown as typeof fetch,
        undefined,
        report,
      ),
    ).toBeNull();
    expect(
      await discoverUcpService(
        url,
        (async () => {
          throw new TypeError("fetch failed");
        }) as unknown as typeof fetch,
        undefined,
        report,
      ),
    ).toBeNull();
    // A profile with no `ucp` object, and one whose only MCP endpoint is
    // private: both are refused, and both are told apart in the log.
    expect(
      await discoverUcpService(
        url,
        (async () => Response.json({})) as unknown as typeof fetch,
        undefined,
        report,
      ),
    ).toBeNull();
    expect(
      await discoverUcpService(
        url,
        (async () =>
          Response.json({
            ucp: {
              services: {
                "dev.ucp.shopping": [
                  { transport: "mcp", endpoint: "https://[::1]:8443/mcp" },
                ],
              },
            },
          })) as unknown as typeof fetch,
        undefined,
        report,
      ),
    ).toBeNull();
    expect(
      await discoverUcpService(
        "https://127.0.0.2/.well-known/ucp",
        (async () => Response.json({})) as unknown as typeof fetch,
        undefined,
        report,
      ),
    ).toBeNull();
    const origin = "https://store.example";
    expect(reports).toEqual([
      { event: "ucp_discovery_failed", origin, status: 404 },
      { event: "ucp_discovery_failed", origin, code: "TypeError" },
      {
        event: "ucp_discovery_failed",
        origin,
        status: 200,
        code: "no_ucp_object",
      },
      {
        event: "ucp_discovery_failed",
        origin,
        status: 200,
        code: "no_mcp_transport",
      },
      {
        event: "ucp_discovery_failed",
        origin: "https://127.0.0.2",
        code: "not_public_https",
      },
    ]);
  });
});
