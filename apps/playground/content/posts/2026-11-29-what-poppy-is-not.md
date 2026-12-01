---
title: What Poppy is not
subtitle: No agent framework, no payments rail, no marketplace, no chatbot, and no replacement for your existing APIs.
date: 2026-11-29
tags: [personal-agent-protocol, architecture, product-strategy]
learn: /learn/compared
---

Whenever I show Poppy Lab to a product or digital lead, the second question is almost always some variation of "Okay, so do we have to rebuild our checkout, put our catalog in someone else's marketplace, or buy into a specific AI framework?"

No. One of the things I came to appreciate while implementing PAP 1.0 is how much it refuses to own. Understanding what Poppy stays out of usually clarifies whether it belongs in your stack much faster than a feature list.

## Look at what Juniper and Harborline keep

Try Juniper Market ([grocery-demo.poppylab.dev](https://grocery-demo.poppylab.dev)) and Harborline Bank ([bank-demo.poppylab.dev](https://bank-demo.poppylab.dev)) in Poppy Lab. Elena Maren can ask Iris to move her weekly grocery delivery to Saturday at Juniper, or to pay a saved supplier at Harborline.

Notice what neither company gives up. Juniper keeps its own catalog, delivery slots, pricing logic, inventory checks, and customer website. Harborline keeps its own ledger, per-recipient limits, saved-payee rules, and refusals. When Elena tries to pay an amount her checking balance does not cover, Harborline rejects the request using its own banking rules.

In both cases, Poppy sits strictly in the thin middle layer drawn on [Poppy compared](https://poppylab.dev/learn/compared). One file at `/.well-known/poppy.json` ([spec §3](https://personalagentprotocol.org/docs/1.0/spec#discovery)) points Iris at interfaces the company already controls, while Poppy handles agent identity, customer consent, session continuity, and operation approvals around them.

That boundary rules out five things people regularly assume an "agent protocol" is trying to be.

![A stack of three layers, with what Poppy is not beside each. At the top, the Personal Agent runs any model, prompt loop or SDK; Iris runs OpenAI, Anthropic, Google, Ollama or no model at all, so Poppy is not an agent framework. In the middle, Poppy covers discovery, identity, consent, Sessions and approvals. It is not a marketplace or directory, because poppy.json and each agent's client_id live on their owners' own domains, and it is not a chatbot, because Conversations is a channel and the company's agent can be plain code. At the bottom, the company keeps its own API, MCP server, support and website, and its catalog, ledger and payments. Poppy is not a payments network, since payments, fraud checks and settlement stay in the company's stack, and it replaces none of the company's interfaces: it wraps the ones already there.](../../public/posts/what-poppy-is-not/stays-out.png "Poppy is the thin middle of the stack: the agent keeps its model and framework, and the company keeps its interfaces and its payments.")

## Not an agent framework

Poppy has no opinion on which model, prompt loop, or orchestration SDK runs inside a personal agent. In Poppy Lab, Iris works with OpenAI, Anthropic, Google, local Ollama models, or no LLM at all in keyless demo mode. On the company side, you never import an agent vendor's SDK. You serve HTTP, OAuth, and JSON (or Atom XML where a sector already uses it). You do not have to guess which AI lab or agent runtime wins two years from now.

## Not a payments network

Poppy does not move money. When Elena asks Iris to pay Beacon Studio LLC at Harborline, or upgrade her flight to Business on Northwind Air ([airline-demo.poppylab.dev](https://airline-demo.poppylab.dev)), the protocol only carries the request, your company's exact terms, and the customer's approval of those terms ([Operations v3, §3](https://personalagentprotocol.org/docs/1.0/extensions/operations#operation-object)–[§6](https://personalagentprotocol.org/docs/1.0/extensions/operations#sending-approval)). Card processing, bank transfers, fraud scoring, and settlement stay inside your existing payment stack, with no new intermediary taking a percentage at checkout.

## Not a marketplace or directory

There is no central registry of companies, no central app store of approved agents, and no aggregator sitting in the middle of the customer relationship. A company publishes `/.well-known/poppy.json` on its own domain ([spec §3](https://personalagentprotocol.org/docs/1.0/spec#discovery)); an agent publishes its `client_id` metadata on its own domain ([spec §4.1](https://personalagentprotocol.org/docs/1.0/spec#agent-identity)). Your customer signs in on your own consent page, under your own brand, reading your own permission copy. If you only want to accept a short allowlist of agents at first, the protocol lets you do that too.

## Not a chatbot

Poppy does define a Conversations channel ([spec §8](https://personalagentprotocol.org/docs/1.0/spec#conversations)) so a personal agent can talk to a company's support agent and escalate to a human when needed ([§8.9](https://personalagentprotocol.org/docs/1.0/spec#handoff)). Even there, nothing requires you to run an LLM on your own servers. In Poppy Lab, all five company agents are plain deterministic code taking structured inputs and returning fixed sentences. They cost zero model tokens per turn and cannot be talked into inventing a refund policy you never approved.

## Not a replacement for your APIs or website

This is the part engineering teams seem most relieved to hear. Poppy wraps interfaces you already have: OpenAPI 3.0/3.1 REST APIs ([spec §7](https://personalagentprotocol.org/docs/1.0/spec#apis)), remote MCP servers ([spec §7](https://personalagentprotocol.org/docs/1.0/spec#apis)), conversation endpoints ([spec §8](https://personalagentprotocol.org/docs/1.0/spec#conversations)), and your regular customer website through browser join ([spec §6](https://personalagentprotocol.org/docs/1.0/spec#web-browsing)). You do not throw away a REST API or an MCP server to adopt it. You can even start with a single static `poppy.json` pointing at read-only public endpoints and stop there until you want more (Milestone 0 in [Build a Company](https://poppylab.dev/learn/build-a-company)).

## The honest objection: doesn't that leave all the hard work to us?

A sharp engineering or product lead will hear those five "nots" and push back: "So Poppy doesn't standardize checkout schemas, payment settlement, or domain models. Doesn't that mean every company still has to do the hard domain work?"

Yes, and I think that is a good tradeoff. Protocols that try to define one universal schema for grocery baskets, airline fare rules, utility tariffs, and bank transfers either stall in committee or turn into lowest-common-denominator compromises nobody wants to ship. Keeping the core narrow (discovery, identity, OAuth consent, sessions, approvals) lets open APIs keep their own domain shapes, while specific industries can add extensions when standardized data models actually help (I will walk through FDX banking and ESPI energy later in this series).

It also means Poppy will not paper over a messy backend. If your order-modification endpoint lacks idempotency, has no clean way to preview a price before charging, or mixes authentication into session cookies in ways you cannot untangle, you still have to fix those fundamentals before letting external agents call it. Poppy gives you a clean outer contract; it cannot supply domain discipline you have not built yet.

Take a look at [Poppy compared](https://poppylab.dev/learn/compared) for the side-by-side table across public APIs, MCP servers, browser automation, and Poppy.
