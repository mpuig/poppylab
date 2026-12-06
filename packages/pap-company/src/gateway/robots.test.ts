/**
 * What search engines may index: the website's pages are public, and the
 * sign-in, consent, device, account and API paths are kept out, by
 * robots.txt and by a header on every response under them.
 */
import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { client, redirect, setup } from "./test-company.ts";
import { NOINDEX } from "./robots.ts";

/** A Company with a website, a portal's login and account page, and its own API. */
const website = () =>
  setup(
    {},
    {
      landing: () => "<!doctype html><title>Home</title>",
      pages: { "/for-agents": () => "<!doctype html><title>Agents</title>" },
      privatePaths: ["/fdx/v6"],
      mount: (app) => {
        app.get("/site/login", (c) => c.html("<form></form>"));
        app.get("/account", (c) => c.html("<h1>Your account</h1>"));
        app.get("/api/products", (c) => c.json({ products: [] }));
        app.get("/fdx/v6/accounts", (c) => c.json({ accounts: [] }));
      },
    },
  );

const authorize = () =>
  `/oauth/authorize?${new URLSearchParams({
    client_id: client,
    redirect_uri: redirect,
    response_type: "code",
    scope: "things:read",
    state: "s".repeat(32),
    code_challenge: createHash("sha256")
      .update("v".repeat(64))
      .digest("base64url"),
    code_challenge_method: "S256",
  })}`;

it("serves robots.txt that allows the website and keeps crawlers out of the rest", async () => {
  const x = await website();
  const res = await x.app.request("/robots.txt");
  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toContain("text/plain");
  expect(res.headers.get("x-robots-tag")).toBeNull();
  const lines = (await res.text()).split("\n");
  expect(lines).toContain("User-agent: *");
  expect(lines.filter((l) => l.startsWith("Allow:"))).toEqual([
    "Allow: /",
    "Allow: /for-agents",
  ]);
  expect(lines.filter((l) => l.startsWith("Disallow:"))).toEqual([
    "Disallow: /oauth/",
    "Disallow: /device",
    "Disallow: /poppy/",
    "Disallow: /mcp",
    "Disallow: /site/",
    "Disallow: /account",
    "Disallow: /api/",
    "Disallow: /openapi",
    // The Company's own, after the gateway's.
    "Disallow: /fdx/v6",
  ]);
});

it("allows no page when the Company has no website", async () => {
  const x = await setup();
  const text = await (await x.app.request("/robots.txt")).text();
  expect(text).not.toContain("Allow:");
  expect(text).toContain("Disallow: /oauth/");
});

it("marks every sign-in, consent, device and account response noindex", async () => {
  const x = await website();
  const consent = await x.app.request(authorize());
  expect(consent.status).toBe(200);
  for (const res of [
    consent,
    await x.app.request("/device"),
    await x.app.request("/poppy/browser-session"),
    await x.app.request("/site/login"),
    await x.app.request("/account"),
    await x.app.request("/api/products"),
    await x.app.request("/fdx/v6/accounts"),
    await x.app.request("/openapi.json"),
    // An error is no more for search engines than the page.
    await x.app.request("/oauth/authorize"),
  ])
    expect(res.headers.get("x-robots-tag")).toBe(NOINDEX);
});

it("says so in the head of the pages the gateway draws itself", async () => {
  const x = await website();
  for (const path of ["/device", "/poppy/browser-session"])
    expect(await (await x.app.request(path)).text()).toContain(
      '<meta name="robots" content="noindex">',
    );
});

it("keeps the website's own pages indexable", async () => {
  const x = await website();
  for (const path of ["/", "/for-agents", "/health"]) {
    const res = await x.app.request(path);
    expect(res.status).toBe(200);
    expect(res.headers.get("x-robots-tag")).toBeNull();
  }
});
