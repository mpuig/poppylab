import { afterEach, expect, it, vi } from "vitest";
import { publicFetch } from "./index.ts";

const lookup = vi.hoisted(() => vi.fn());
vi.mock("node:dns/promises", () => ({ lookup }));

afterEach(() => {
  vi.unstubAllGlobals();
  lookup.mockReset();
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

it("returns a POST's redirect as it is, unfollowed", async () => {
  const fetch = onWorkers(
    () =>
      new Response(null, {
        status: 307,
        headers: { location: "https://elsewhere.example/mcp" },
      }),
  );
  const res = await publicFetch("https://store.example/api/ucp/mcp", {
    method: "POST",
    body: "{}",
  });
  expect(res.status).toBe(307);
  expect(fetch).toHaveBeenCalledOnce();
});

it("refuses a body over the size limit", async () => {
  onWorkers(() => new Response("x".repeat(600_000)));
  await expect(publicFetch("https://store.example/big")).rejects.toThrow(
    "Document is too large",
  );
  const res = await publicFetch("https://store.example/big", undefined, {
    maxBytes: 700_000,
  });
  expect((await res.text()).length).toBe(600_000);
});

it("on Node, refuses a public name that resolves to a private address", async () => {
  lookup.mockResolvedValue([{ address: "10.0.0.7", family: 4 }]);
  await expect(
    publicFetch("https://rebind.example/.well-known/ucp"),
  ).rejects.toThrow(
    "Private, loopback, and link-local destinations are blocked",
  );
  expect(lookup).toHaveBeenCalledWith("rebind.example", expect.anything());
});
