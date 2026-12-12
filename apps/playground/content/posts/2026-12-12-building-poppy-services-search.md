---
title: Building Poppy Services Search
subtitle: Why Personal Agent Protocol leaves discovery decentralized, what a capability search engine for agents actually needs, and why we removed full listings.
date: 2026-12-12
tags: [discovery, search, personal-agent-protocol, engineering]
learn: /learn/how-it-works/connecting-to-a-company
---

Personal Agent Protocol 1.0 deliberately has no central registry. Any company can publish `/.well-known/poppy.json` on its own domain and any personal agent can read it directly. That is the right design for an open protocol: no gatekeeper decides who gets to participate.

In practice, it creates an immediate question the moment you sit down with an agent like Iris: if a person asks *"which banks let me check my balance over MCP?"* or *"find a coffee roaster I can buy from"*, where does the agent start? Typing exact URLs works in a developer test bench, not in a conversation.

That is why I built [Poppy Services Search](https://search.poppylab.dev) — a standalone capability search engine for services publishing `/.well-known/poppy.json`, running on Cloudflare Workers and D1, and wired into both the [Poppy Lab Playground](/playground) and [Poppy Voice](https://voice.poppylab.dev).

![Poppy Services Search homepage showing the Poppy Lab header, the search bar with capability, access type, and protocol version filters, and category preview cards for Travel, Banking & finance, and Shopping.](../../public/posts/building-poppy-services-search/search-home.png "Poppy Services Search: category previews on the homepage, full-text capability search behind the bar, and no bulk listings.")

## Why a flat directory table was not enough

My first prototype was a simple SQLite table: `name`, `domain`, `description`, `category`, and five booleans (`openapi`, `mcp`, `conversations`, `operationsV3`, `extensions`). After probing real domains, two problems showed up immediately.

First, almost nobody puts a marketing `description` at the top level of `poppy.json`. Out of the first few dozen custom company manifests I checked, most had an empty top-level description — while the *actual* explanation of what the service does was sitting inside `apis[].description`, `agent.protocols[].description`, and `auth.scopes`. Chime's manifest, for instance, has no top-level description, yet its MCP entry and `accounts:read:balances` scope say plainly: *"Read your Chime accounts and balances."*

Second, throwing away the raw JSON after probing meant every extractor bug silently corrupted the index. My first parser expected `apis` to be an object and missed array-shaped `apis` completely — which hid real MCP endpoints until I inspected the raw documents.

So I rebuilt the store around three layers:

1. **Raw manifest archive:** every verified `/.well-known/poppy.json` is stored verbatim with its SHA-256 hash and fetch timestamp in a `revisions` table. When a manifest changes, a new revision is recorded; if a later check fails, the last valid snapshot is preserved rather than overwritten.
2. **Structured declarations:** `auth.scopes`, `auth.scope_hints`, `apis`, `agent.protocols`, and `web` entries are extracted into a `declarations` table and indexed with SQLite FTS5 (`unicode61` with diacritics folded).
3. **Evidence-backed discovery (`POST /v1/discover`):** instead of returning only a list of company names, the API accepts a task intent and capability requirements (`protocol`, `channels`, `explicitApproval`) and returns the exact scopes or endpoints from the manifest that matched.

## Search, not a scrapeable dump

Once the index grew past a few thousand live domains, a different problem appeared: embedding the catalog in the frontend or exposing an unpaginated `GET /v1/services` endpoint turns a search engine into a one-command database dump.

I did not want to publish a bulk list of domains or expose inventory counts. So [Poppy Services Search](https://search.poppylab.dev) is intentionally search-only:

- **No full listings:** the homepage sends only a lightweight category preview (up to three featured services per category) and no "Browse all" view.
- **Query-required, capped API:** bare `GET /v1/services` and `GET /v1/search` requests return `400`. Searches and `POST /v1/discover` return only a small capped set of top matches, with no pagination cursors to walk the table.
- **Rate limits and `robots.txt`:** `/v1/*` endpoints enforce per-IP sliding-window rate limits on Cloudflare Workers, and `/robots.txt` disallows crawling query endpoints.
- **Moderated submissions:** anyone can submit a domain with **Add service**. The worker live-probes `/.well-known/poppy.json` (with Cloudflare's `global_fetch_strictly_public` guard against private-network SSRF) and saves valid manifests as `pending`, hidden from public search until reviewed.

## What real `poppy.json` files look like in the wild

Scanning live domains across the web makes one thing obvious right away: platform templates currently account for the vast majority of published `poppy.json` files. Store and website platforms such as Shopify (UCP), Wix (MCP), and Tiendanube publish a discovery file automatically for every site they host, while hand-written company manifests are still a much smaller, fast-moving group.

Those hand-written manifests span the full spectrum — from early placeholders with empty `apis: []` to rich multi-channel implementations advertising MCP, OpenAPI, Company Agents, and Operations v3. That is why every result from `POST /v1/discover` carries an explicit trust boundary: **advertised capabilities only**. Publishing a `poppy.json` tells you what a company *claims* to support, not whether its OAuth server or live session flow works.

## How Poppy Lab uses it without breaking trust boundaries

Both the [Playground](/playground) (**Search directory**) and [Poppy Voice](https://voice.poppylab.dev) call `POST /v1/discover` through their own server-side proxy. They forward only the task query — never the conversation history, cookies, or access tokens.

More importantly, the search engine never connects to a company on the user's behalf. Selecting a result simply fills in its origin; Iris still fetches the live `/.well-known/poppy.json` directly from that company, verifies it independently, and asks the user before signing in or approving any change.

A decentralized protocol does not need a central authority — it just needs good search engines that stay replaceable, verify what they index, and never get between the agent and the company.
