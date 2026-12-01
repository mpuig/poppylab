---
title: Why not just MCP?
subtitle: MCP connects a model to tools; Poppy handles the customer, their consent, the session, and the approval.
date: 2026-11-30
tags: [mcp, personal-agent-protocol, api-design]
learn: /learn/compared
---

"We already built an MCP server." That is almost always the first pushback I get when I show Poppy Lab to an engineering or product team.

You do not throw it away. Every one of the five fictional companies in Poppy Lab (Juniper Market, Lantern Noodle Bar, Harborline Bank, Northwind Air, and Fernwick Power & Light) runs a live MCP server at `/mcp`, advertised right inside its `poppy.json`. Treating Poppy and MCP as competitors misses the fact that they sit on different layers.

## How MCP actually runs inside Poppy Lab

If you open [Lantern Noodle Bar's page for agents](https://food-demo.poppylab.dev/for-agents), you will see Lantern's OpenAPI contract and its Streamable HTTP MCP server ([food-demo.poppylab.dev/mcp](https://food-demo.poppylab.dev/mcp), MCP 2025-06-18) listed together. Both are declared in `/.well-known/poppy.json` ([spec §7](https://personalagentprotocol.org/docs/1.0/spec#apis)).

In the lab's shared gateway, there is no second implementation of Lantern's business logic for MCP. Each MCP tool dispatches into the exact same route and tenant as the corresponding OpenAPI operation, behind the exact same scopes and Operations v3 approval gate (`packages/pap-company/src/gateway/mcp.ts`). When Elena asks a personal agent to add matcha ice cream and move her Friday delivery to Sunday, Lantern holds the change behind the same approval terms whether the agent spoke REST or MCP.

There is also a clean token boundary between them. Under [PAP 1.0 §4.5](https://personalagentprotocol.org/docs/1.0/spec#access-tokens) and [§7](https://personalagentprotocol.org/docs/1.0/spec#apis), an agent calling `/mcp` requests an access token with RFC 8707 `resource` set to the MCP server's URL. Lantern rejects that token on any other endpoint. Lantern also publishes standard RFC 9728 protected resource metadata at `/.well-known/oauth-protected-resource/mcp` so ordinary MCP clients can discover its authorization server and list its tools, while tool calls themselves still require a `Poppy-Session` header.

So when I wired `/mcp` into all five companies, the whole thing took one gateway module because Poppy had already settled everything around the tool call. Which raises the practical question: what did plain MCP leave unsettled?

## What plain MCP leaves on a company's plate

MCP was built to connect a model to tools, and it works well for that. The friction appears the moment you expose a consumer-facing service to arbitrary customers bringing agents you did not build.

![A comparison of MCP alone with MCP inside Poppy. The tools are the same MCP server either way; with Poppy it is listed in poppy.json, and all five Poppy Lab companies serve one at /mcp. Alone, someone pastes the server's URL into a config; with Poppy the agent finds it from the company's domain, beside its OpenAPI, conversation and website entries. Alone, there is no standard signed-out identity; with Poppy a Session header names the agent and a User ID for this company only. Alone, a tool call stands alone; with Poppy one Session ID runs across the API, MCP, conversations and a joined browser. Alone, approving a change is a local Allow tool prompt the server never sees; with Poppy the company writes the terms and a revision, and runs the change at most once.](../../public/posts/why-not-just-mcp/mcp-and-poppy.png "The same MCP server either way; Poppy adds how it is found, who is calling before sign-in, one Session across channels, and approvals the company writes.")

First, discovery and expectations. With plain MCP, someone has to know your server URL and paste it into a config file. With Poppy, an agent starts from your domain (`/.well-known/poppy.json`, [spec §3](https://personalagentprotocol.org/docs/1.0/spec#discovery)) and finds every channel you publish (OpenAPI, MCP, a conversation endpoint, website browser join), alongside human-readable scope descriptions, `scope_hints` distinguishing read-only from irreversible actions, and a `/poppy/tasks` document saying what you deliberately do not support ([spec §9](https://personalagentprotocol.org/docs/1.0/spec#task-coverage)).

Second, signed-out identity. Customers browse menus, check flight times, or compare plans before they ever log in. Plain MCP has no standard signed-out identity. Poppy's `Poppy-Session` header ([spec §5.1](https://personalagentprotocol.org/docs/1.0/spec#user-ids)–[§5.2](https://personalagentprotocol.org/docs/1.0/spec#session-header)) authenticates the calling agent and attaches an opaque, per-company User ID. Your backend can keep a cart or rate-limit abusive agents cleanly without creating a cross-site tracking ID.

Third, channel continuity. Real customer journeys rarely stay inside one protocol. Someone inspects an order over MCP, signs in on your consent page, opens your website to check the result, or escalates to a human support agent when something goes wrong. Poppy ties APIs, MCP calls, support conversations, and joined browser sessions together under one Session ID ([spec §5](https://personalagentprotocol.org/docs/1.0/spec#sessions)–[§8](https://personalagentprotocol.org/docs/1.0/spec#conversations)).

Fourth, company-authored approvals. An MCP client can pop up a local "Allow tool `update_order`?" confirmation, but your server has no protocol contract over what price the user actually saw, whether inventory changed before they clicked yes, or whether a retried tool call fires twice. Under Operations v3, your server writes the exact terms and `revision`, refuses execution until an approval matches that revision, and runs the change at most once ([Operations v3, §3](https://personalagentprotocol.org/docs/1.0/extensions/operations#operation-object)–[§7](https://personalagentprotocol.org/docs/1.0/extensions/operations#at-most-once)). For a product or risk lead, that is usually the difference between an interesting hackathon demo and something legal will let near real orders.

Running the official Company implementation kit validator against all five live companies bears out how cleanly the two layers fit: as documented in [Validator results](https://poppylab.dev/learn/validator) (27 November 2026), with `/mcp` live on all five, they pass 125 to 127 checks with zero failures, including the MCP discovery, metadata, and token-challenge checks. (Iris itself still prefers OpenAPI when a company publishes both.)

## The strongest objection: won't MCP just grow into all of this?

It is a fair engineering question. MCP already has OAuth authorization, tool annotations, and interactive confirmations. Why layer another spec on top instead of waiting for MCP to cover consumer commerce too?

Parts of MCP may well expand in that direction. Today, though, MCP is focused on connecting a model to a tool server, not on cross-channel consumer sessions, pairwise signed-out identity, company-authored approval revisions, or human support handoff. And because PAP 1.0 treats MCP as a first-class API type inside `poppy.json` ([spec §7](https://personalagentprotocol.org/docs/1.0/spec#apis)), supporting Poppy does not ask you to abandon MCP or bet against it.

It is also worth saying plainly where Poppy is unnecessary. If your MCP server is an internal tool for engineers on company laptops (querying logs, reading internal tickets, kicking off builds), plain MCP is enough. You already know who your employees are and you control their clients. Poppy starts paying off at the outer boundary, where external customers show up with personal agents you have never met.

You can compare the layers side by side on [Poppy compared](https://poppylab.dev/learn/compared), or check [Build a Company](https://poppylab.dev/learn/build-a-company) to see how MCP fits alongside OpenAPI.
