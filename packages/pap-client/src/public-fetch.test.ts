import { afterEach, expect, it, vi } from "vitest";
import {
  discoverUcpService,
  publicFetch,
  ucpTools,
  type UcpFailure,
} from "./index.ts";

const lookup = vi.hoisted(() => vi.fn());
vi.mock("node:dns/promises", () => ({ lookup }));
// Node's pinned connection, with a `fetch` to stand in for undici's.
const pinnedFetch = vi.hoisted(() => vi.fn());
vi.mock("undici", () => ({
  Agent: class {
    destroy() {}
  },
  fetch: pinnedFetch,
}));

afterEach(() => {
  vi.unstubAllGlobals();
  lookup.mockReset();
  pinnedFetch.mockReset();
});

/** The Workers runtime: no DNS API, and a `fetch` to stand in for its own. */
function onWorkers(answer: (url: string, init?: RequestInit) => Response) {
  vi.stubGlobal("navigator", { userAgent: "Cloudflare-Workers" });
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
    answer(String(input), init),
  );
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

it.each([
  "http://store.example/.well-known/ucp",
  "https://localhost/.well-known/ucp",
  "https://intranet/.well-known/ucp",
  "https://127.0.0.2/.well-known/ucp",
  "https://[::1]:8443/.well-known/ucp",
  "https://[::ffff:10.0.0.1]/.well-known/ucp",
  "https://169.254.169.254/.well-known/ucp",
  "https://user:pw@store.example/.well-known/ucp",
])("refuses %s before any request", async (url) => {
  const fetch = onWorkers(() => new Response("{}"));
  await expect(publicFetch(url)).rejects.toThrow();
  expect(fetch).not.toHaveBeenCalled();
});

it("follows a GET's redirect to a public host, and none to a private one", async () => {
  const fetch = onWorkers((url) =>
    url === "https://store.example/.well-known/ucp"
      ? new Response(null, {
          status: 302,
          headers: { location: "https://www.store.example/.well-known/ucp" },
        })
      : url === "https://www.store.example/.well-known/ucp"
        ? Response.json({ ucp: {} })
        : new Response(null, {
            status: 302,
            headers: { location: "https://127.0.0.1/admin" },
          }),
  );
  const res = await publicFetch("https://store.example/.well-known/ucp");
  expect(await res.json()).toEqual({ ucp: {} });
  expect(fetch.mock.calls.map(([url]) => String(url))).toEqual([
    "https://store.example/.well-known/ucp",
    "https://www.store.example/.well-known/ucp",
  ]);
  expect(fetch.mock.calls[0]![1]).toMatchObject({ redirect: "manual" });

  fetch.mockClear();
  await expect(publicFetch("https://evil.example/ucp")).rejects.toThrow(
    "Private, loopback, and link-local destinations are blocked",
  );
  expect(fetch).toHaveBeenCalledOnce();
});

it("follows a POST's 307 with its text body, and no other POST redirect", async () => {
  const fetch = onWorkers((url) =>
    url === "https://store.example/api/ucp/mcp"
      ? new Response(null, {
          status: 307,
          headers: { location: "https://shop.store.example/api/ucp/mcp" },
        })
      : url === "https://shop.store.example/api/ucp/mcp"
        ? Response.json({ ok: true })
        : new Response(null, {
            status: 302,
            headers: { location: "https://elsewhere.example/mcp" },
          }),
  );
  const res = await publicFetch("https://store.example/api/ucp/mcp", {
    method: "POST",
    body: "{}",
  });
  expect(await res.json()).toEqual({ ok: true });
  expect(fetch.mock.calls[1]![1]).toMatchObject({ method: "POST", body: "{}" });

  fetch.mockClear();
  const moved = await publicFetch("https://other.example/api/ucp/mcp", {
    method: "POST",
    body: "{}",
  });
  expect(moved.status).toBe(302);
  expect(fetch).toHaveBeenCalledOnce();
});

it("keeps credentials in headers with the first origin", async () => {
  const fetch = onWorkers((url) =>
    url === "https://store.example/a"
      ? new Response(null, {
          status: 302,
          headers: { location: "https://cdn.example/a" },
        })
      : Response.json({}),
  );
  await publicFetch("https://store.example/a", {
    headers: { authorization: "Bearer secret", accept: "application/json" },
  });
  const sent = (call: number) =>
    new Headers(fetch.mock.calls[call]![1]!.headers);
  expect(sent(0).get("authorization")).toBe("Bearer secret");
  expect(sent(1).get("authorization")).toBeNull();
  expect(sent(1).get("accept")).toBe("application/json");
});

it("takes a URL, not a Request", async () => {
  const fetch = onWorkers(() => Response.json({}));
  await expect(
    publicFetch(new Request("https://store.example/", { method: "POST" })),
  ).rejects.toThrow(TypeError);
  expect(fetch).not.toHaveBeenCalled();
});

it("refuses a body over the size limit, and names why", async () => {
  onWorkers(() => new Response("x".repeat(600_000)));
  await expect(publicFetch("https://store.example/big")).rejects.toMatchObject({
    name: "TooLarge",
  });
  const res = await publicFetch("https://store.example/big", undefined, {
    maxBytes: 700_000,
  });
  expect((await res.text()).length).toBe(600_000);
});

it("ends an event stream the server keeps open, once it has the answer", async () => {
  const frame = 'data: {"jsonrpc":"2.0","id":1,"result":{}}\n\n';
  onWorkers(
    () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(frame));
            // Never closed.
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      ),
  );
  const res = await publicFetch("https://store.example/mcp", undefined, {
    sseDone: (text) => text.includes("\n\n"),
  });
  expect(await res.text()).toBe(frame);
});

it("on Node, refuses a public name that resolves to a private address", async () => {
  lookup.mockResolvedValue([{ address: "10.0.0.7", family: 4 }]);
  await expect(
    publicFetch("https://rebind.example/.well-known/ucp"),
  ).rejects.toMatchObject({
    name: "BlockedDestination",
    message: "Private, loopback, and link-local destinations are blocked",
  });
  expect(lookup).toHaveBeenCalledWith("rebind.example", expect.anything());
  expect(pinnedFetch).not.toHaveBeenCalled();
});

it("on Node, checks a redirect's target before it connects to it", async () => {
  lookup.mockImplementation(async (hostname: string) => [
    hostname === "store.example"
      ? { address: "93.184.216.34", family: 4 }
      : { address: "192.168.1.10", family: 4 },
  ]);
  pinnedFetch.mockResolvedValue(
    new Response(null, {
      status: 302,
      headers: { location: "https://internal.example/admin" },
    }),
  );
  await expect(
    publicFetch("https://store.example/.well-known/ucp"),
  ).rejects.toMatchObject({ name: "BlockedDestination" });
  expect(pinnedFetch).toHaveBeenCalledOnce();
  expect(String(pinnedFetch.mock.calls[0]![0])).toBe(
    "https://store.example/.well-known/ucp",
  );
});

it("on Node, answers with the pinned connection's status, headers and body", async () => {
  lookup.mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
  pinnedFetch.mockResolvedValue(
    Response.json({ ucp: {} }, { status: 200, headers: { "x-shop": "1" } }),
  );
  const res = await publicFetch("https://store.example/.well-known/ucp");
  expect(res.status).toBe(200);
  expect(res.headers.get("x-shop")).toBe("1");
  expect(await res.json()).toEqual({ ucp: {} });
});

it("UCP uses this fetch unless it's given another", async () => {
  lookup.mockResolvedValue([{ address: "10.0.0.7", family: 4 }]);
  const reports: UcpFailure[] = [];
  const report = (failure: UcpFailure) => reports.push(failure);
  expect(
    await discoverUcpService(
      "https://rebind.example/.well-known/ucp",
      undefined,
      undefined,
      report,
    ),
  ).toBeNull();
  const tools = ucpTools({
    service: {
      profileUrl: "https://rebind.example/.well-known/ucp",
      version: "2026-08-25",
      mcpEndpoint: "https://rebind.example/api/ucp/mcp",
      capabilities: [],
    },
    agentProfileUrl: "https://poppylab.dev/.well-known/ucp",
    report,
  });
  expect(await tools.ucp_ask_business!.execute({ query: "Hi" })).toEqual({
    error: "UCP MCP request failed",
  });
  expect(reports).toEqual([
    {
      event: "ucp_discovery_failed",
      origin: "https://rebind.example",
      code: "BlockedDestination",
    },
    {
      event: "ucp_mcp_error",
      origin: "https://rebind.example",
      tool: "ask_business",
      code: "BlockedDestination",
    },
  ]);
  expect(pinnedFetch).not.toHaveBeenCalled();
});
