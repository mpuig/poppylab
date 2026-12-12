---
title: Connecting Iris to live stores with Poppy + UCP
subtitle: How one small adapter in pap-client lets Iris search real product catalogs, ask store policies, and prepare guest carts across thousands of UCP stores.
date: 2026-12-14
tags: [ucp, extensions, ecommerce, personal-agent-protocol]
learn: /learn/extensions
---

When we started indexing live `/.well-known/poppy.json` manifests for [Poppy Services Search](https://search.poppylab.dev), one pattern jumped off the screen immediately: thousands of real Shopify and Tiendanube stores already publish a valid PAP 1.0 discovery file — yet Iris could not talk to a single one of them.

The reason was simple. Those stores do not expose a custom OpenAPI spec or a Poppy Company Agent. Instead, they advertise the optional [`ucp` v1 extension](https://personalagentprotocol.org/docs/1.0/extensions/ucp) and hand the actual shopping workflow to the **Universal Commerce Protocol (UCP)** at `/.well-known/ucp`.

Today, Iris speaks UCP natively.

![Three-step diagram showing how Iris talks to live UCP stores: 1. PAP 1.0 Discovery reads /.well-known/poppy.json and finds the ucp v1 extension; 2. UCP Profile fetches /.well-known/ucp to locate the store's MCP transport endpoint; 3. Negotiated Call sends ucp_search_catalog, ucp_ask_business, or ucp_create_cart with Iris's profile URI at poppylab.dev/.well-known/ucp.](../../public/posts/connecting-iris-to-ucp-stores/ucp-flow.png "PAP 1.0 handles discovery and trust boundaries; UCP carries catalog search, store Q&A, and guest carts over MCP.")

## What a live Shopify `poppy.json` actually points to

Open `/.well-known/poppy.json` on a real store such as Allbirds or Detour Coffee Roasters and you will see two signals:

- `extensions.ucp: [{ "version": "1" }]`
- `agent.protocols: [{ "type": "ucp", "endpoint": "https://<store>/.well-known/ucp" }]`

Follow that `/.well-known/ucp` link and the store publishes its UCP profile (`version: "2026-08-25"`), including a live **MCP transport endpoint** (`https://<shop>.myshopify.com/api/ucp/mcp`) exposing standard commerce tools: `search_catalog`, `get_product`, `lookup_catalog`, `ask_business`, `create_cart`, and checkout operations.

## The one detail that broke on the first live test

Reading `tools/list` worked on the first try. Calling `search_catalog` did not — Shopify's UCP server rejected the call until our personal agent published its own reachable UCP agent profile URI in `meta["ucp-agent"].profile`.

Even then, testing against a live store caught two strict schema checks that a mocked unit test would have missed: the agent profile at [`https://poppylab.dev/.well-known/ucp`](https://poppylab.dev/.well-known/ucp) had to include not only `version` and `capabilities`, but also explicit `services` and `payment_handlers` objects. Once those were in place, `search_catalog` returned live products, variants, and prices immediately — with no per-store API keys and no custom scraper.

## Read-first tools and clear boundaries

The new adapter (`packages/pap-client/src/ucp.ts` and `packages/pap-agent/src/ucp-runtime.ts`) follows the same pattern we used for our FDX and ESPI domain extensions, with a deliberately narrow scope:

- **`ucp_search_catalog`:** searches the store's live catalog and returns bounded product results and prices.
- **`ucp_get_product`:** fetches full details and variants for a specific product ID.
- **`ucp_ask_business`:** asks the store's own UCP assistant about shipping, returns, or policies.
- **`ucp_create_cart`:** builds a guest cart so the person can review items and complete checkout on the merchant's own site.

Iris never submits a payment or completes a checkout silently; buying stays on the merchant's checkout page under the user's control.

## One protocol for discovery, domain standards for commerce

This is why PAP 1.0's extension model is worth paying attention to. One 350-line adapter in `pap-client` unlocked thousands of live retail stores in both the [Poppy Lab Playground](/playground) and [Poppy Voice](https://voice.poppylab.dev) — without hardcoding a single merchant, scraping brittle HTML, or reinventing commerce inside the core protocol.

To try it yourself, open [the Playground](/playground), click **Search directory**, pick a UCP store such as Detour Coffee Roasters or Allbirds, and ask Iris what they sell.
