---
title: Why personal agents need a search layer
subtitle: Decentralized protocols need no gatekeepers — but to become an open agent web, people and agents still need a way to find what businesses can do.
date: 2026-12-12
tags: [discovery, search, personal-agent-protocol, strategy]
learn: /learn/how-it-works/connecting-to-a-company
---

The early web had HTML and URLs years before it had search engines. Decentralization was the whole point: anyone could put a page on a domain without asking permission from a central directory. Yet the web did not become truly useful to everyday people until search turned a scattered collection of addresses into something you could navigate by intent.

Personal Agent Protocol 1.0 is at that exact inflection point.

PAP 1.0 deliberately has no central registry. Any business can publish `/.well-known/poppy.json` on its own domain and any personal agent can read it directly. That is the right foundation for an open ecosystem. No platform should decide which banks, airlines, utilities, or independent shops are allowed to talk to your agent.

But decentralized publishing solves only half the problem.

![Poppy Services Search homepage showing the Poppy Lab header, the search bar with capability, access type, and protocol version filters, and category preview cards for Travel, Banking & finance, and Shopping.](../../public/posts/building-poppy-services-search/search-home.png "Poppy Services Search: finding agent-ready businesses by what they can do, not by memorizing URLs.")

## Nobody will paste URLs into their personal agent

In a developer playground, typing `https://airline-demo.poppylab.dev` is fine. In real life, nobody is going to memorize domains and check whether a company supports Personal Agent Protocol before asking for help.

People think in tasks, not endpoints: *"find a coffee roaster I can buy from"*, *"which banks let my agent check my balance?"*, or *"find a travel service that asks for my explicit approval before changing a booking."*

Without a discovery layer, personal agents fall back to one of two bad outcomes: either they stay locked inside a single vendor's curated app store of approved integrations, or they fall back to brittle web scraping that breaks the moment a website changes its layout. Neither outcome delivers the open agent web PAP was designed for.

## From indexing pages to indexing capabilities

Classic search engines were built for human attention: they rank web pages by links, keywords, and readability. A search layer for personal agents has to answer a different question: **what can this business actually do with an agent, and under what rules?**

That is what [Poppy Services Search](https://search.poppylab.dev) is designed to explore. Instead of treating a business as a marketing page, it indexes the capabilities a company declares in its discovery manifest:

- **How an agent can talk to it:** OpenAPI, MCP, UCP, Company Agents, or browser sessions.
- **What permissions it asks for:** read-only scopes versus actions that move money or change orders.
- **What safeguards it supports:** such as explicit human approval flows under Operations v3.

When an agent queries a capability search engine, the answer is not just a brand name — it is a match backed by what the company itself advertises.

## Why discovery should stay open, replaceable, and lightweight

A search layer for an open protocol has to be careful not to turn into the very bottleneck the protocol avoided.

Two principles matter here:

1. **Search recommends; the agent verifies.** A search engine should never sit in the middle of the conversation, hold user credentials, or vouch for a company's live behavior. In both the [Poppy Lab Playground](/playground) and [Poppy Voice](https://voice.poppylab.dev), selecting a service from [Poppy Services Search](https://search.poppylab.dev) only hands the domain to Iris. Iris still fetches the live `/.well-known/poppy.json` directly from the company and asks the person before signing in or approving anything.
2. **Search is not a scrapeable phonebook.** As the number of participating businesses grows from thousands into millions, publishing static lists stops making sense anyway. A modern discovery service should answer specific intent queries — for humans and for agents — rather than act as a bulk directory dump.

## From the first wave to an agent web

Today, the live PAP ecosystem is already taking shape in two distinct waves. Large commerce and website platforms — Shopify, Wix, Tiendanube — are bringing thousands of real stores online automatically, while independent companies are beginning to publish richer, bespoke agent experiences alongside them.

As those numbers grow, discovery will become one of the most important layers of the stack: connecting user intent to verified, open capabilities without locking anyone into a walled garden. Just like web search did thirty years ago, there should not be only one of them — [Poppy Services Search](https://search.poppylab.dev) is simply our first step toward showing what that layer can look like.
