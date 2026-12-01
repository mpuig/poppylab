---
title: What is Poppy?
subtitle: Walking through one noodle order to see the four things Personal Agent Protocol actually settles.
date: 2026-11-28
tags: [personal-agent-protocol, oauth, customer-experience]
learn: /learn/one-task
---

If a customer's AI agent shows up at your website today, you only really have two options, and both are bad. You can treat it like a scraper and block it, which annoys a paying customer. Or the agent logs in with the customer's username and password, at which point it looks identical to the customer and can do anything the customer can do ([spec §10.5](https://personalagentprotocol.org/docs/1.0/spec#credentials)).

Personal Agent Protocol (Poppy for short, version 1.0 at [personalagentprotocol.org](https://personalagentprotocol.org)) is an attempt to build the middle ground between those two extremes. I did not write the spec; I build Poppy Lab to test how it behaves against realistic companies. Rather than starting with architecture boxes, the clearest way to explain what Poppy does is to follow one ordinary task across the wire.

## Moving one noodle order

In Poppy Lab, Robin Ito has a Saturday lunchtime order for miso vegetable ramen at Lantern Noodle Bar ([food-demo.poppylab.dev](https://food-demo.poppylab.dev)). Robin tells Iris: "Move my Saturday noodle order to Sunday."

In [One task, request by request](https://poppylab.dev/learn/one-task), I wrote out all nine requests that happen between Iris and Lantern. Boiled down, they fall into four steps.

First comes discovery ([spec §3](https://personalagentprotocol.org/docs/1.0/spec#discovery)). Iris starts with nothing except Lantern's domain and fetches [food-demo.poppylab.dev/.well-known/poppy.json](https://food-demo.poppylab.dev/.well-known/poppy.json). That file tells Iris what Lantern offers: an OpenAPI contract, an MCP server, a conversation endpoint, a tasks endpoint, and the permissions a customer can grant. Nothing about Lantern was hard-coded into Iris.

Second, Iris opens a signed-out session ([spec §5.1](https://personalagentprotocol.org/docs/1.0/spec#user-ids)–[§5.2](https://personalagentprotocol.org/docs/1.0/spec#session-header)). Before Robin signs in, Iris sends public requests carrying a `Poppy-Session` header, which is a short-lived signed JWT. It identifies Iris by its `client_id` URL ([spec §4.1](https://personalagentprotocol.org/docs/1.0/spec#agent-identity)), names a random session ID, and includes an opaque User ID generated specifically for Lantern. Because Iris generates a different User ID for every company, Lantern can recognize the same visitor across requests without being able to link Robin's activity with another store ([spec §5.1](https://personalagentprotocol.org/docs/1.0/spec#user-ids)).

Third, moving an order requires Robin's account, so Lantern answers with a standard OAuth challenge naming the scopes needed. Robin signs in on Lantern's own page ([spec §4.2](https://personalagentprotocol.org/docs/1.0/spec#direct-sign-in)), reads the scopes Lantern wrote, and clicks allow. Lantern issues a DPoP-bound access token tied to Iris's key ([spec §4.4](https://personalagentprotocol.org/docs/1.0/spec#refresh-tokens)–[§4.5](https://personalagentprotocol.org/docs/1.0/spec#access-tokens)). Robin's password never goes near Iris.

Fourth, Iris reads Robin's order and sends the request to move it to Sunday. Lantern refuses with `approval_required` and returns an operation spelling out the exact terms: the order ID, the old slot (Saturday 12:30–13:00), the new slot (Sunday 13:00–13:30), the total, and a revision string ([Operations v3, §4](https://personalagentprotocol.org/docs/1.0/extensions/operations#approval-required)). Iris shows those terms to Robin. Only after Robin approves that exact revision does Iris resend the request with a `Poppy-Approval` header, and Lantern moves the order once ([Operations v3, §6](https://personalagentprotocol.org/docs/1.0/extensions/operations#sending-approval)–[§7](https://personalagentprotocol.org/docs/1.0/extensions/operations#at-most-once)).

## What that actually buys a company

Once you strip away the JOSE headers and RFC numbers, Poppy only tries to settle four things for the company receiving the traffic.

![The request Iris sends to Lantern Noodle Bar to move Robin's order, POST /api/account/orders/ord_LNB2001/changes, sent again with Robin's approval. Four of its parts settle four things. The Poppy-Session header's issuer says who the agent is: Iris, by its client_id URL. The DPoP access token says which customer it acts for and what they allowed: Robin's account, with the scopes Robin allowed on Lantern's page. The Session header's Session ID and User ID tie the API, MCP, a conversation and the website into one Session, under a User ID only Lantern sees. The Poppy-Approval header says what the customer agreed to: this revision of Lantern's exact terms, approved by Robin.](../../public/posts/what-is-poppy/one-request.png "One request carries all four answers: who the agent is, whose account it acts on and with what permission, which Session it belongs to, and which terms the customer approved.")

The first is who the agent is. Every personal agent identifies itself with an HTTPS URL (`client_id`) that hosts its public keys and metadata ([spec §4.1](https://personalagentprotocol.org/docs/1.0/spec#agent-identity)). Your server fetches that document on demand instead of asking every agent developer to sign up in a portal. If one agent starts misbehaving, you know exactly which `client_id` sent the requests and can rate-limit or block it without locking out your customers.

The second is which customer the agent acts for and what they allowed. Account access stays plain OAuth 2.0 with strict modern defaults: PKCE S256, `private_key_jwt` client authentication, and DPoP key-bound tokens ([spec §4.8](https://personalagentprotocol.org/docs/1.0/spec#oauth-additions)). Your company keeps full control over the login screen, the consent wording, the scope boundaries, and the revocation button on your own site. A customer can kick an agent out in one click without resetting their password.

The third is continuity across channels. A `Poppy-Session` connects what happens on your REST API, your MCP server, a support conversation, and even a joined browser session on your website under one session ID ([spec §5](https://personalagentprotocol.org/docs/1.0/spec#sessions), [§6](https://personalagentprotocol.org/docs/1.0/spec#web-browsing)). When a customer browses signed out, logs in halfway through, and then hands off to support, it does not arrive on your backend as four unrelated anonymous hits.

The fourth is proof of what the customer agreed to. With Operations v3, your server authors the exact terms of any state change (price, dates, fees, resulting account balances) and binds them to a `revision` ([Operations v3, §3](https://personalagentprotocol.org/docs/1.0/extensions/operations#operation-object)–[§6](https://personalagentprotocol.org/docs/1.0/extensions/operations#sending-approval)). If a price or delivery slot changes while the customer thinks about it, the stale approval simply fails.

For a product or risk lead, those four pieces are what move you off the binary choice between blocking agents and pretending they are human browsers. You can let any agent browse public inventory, require scoped consent to read an account, and hold writes for explicit approval.

## The obvious pushback: will anyone adopt this?

Whenever a new open protocol appears, scepticism is healthy. Plenty of tidy specs sit unread while two big platforms build proprietary connectors and everyone else integrates with them anyway. PAP 1.0 was only recently published, and a design-partner list is not the same thing as live production traffic everywhere.

That said, this does not look like an isolated hobby spec. The [official introduction](https://personalagentprotocol.org/docs/introduction) already lists design partners spanning major banks, card networks, retailers, airlines, identity providers, and AI platforms (from Bank of America, Visa, and Stripe to Walmart, Shopify, Delta Air Lines, Cloudflare, Okta, and OpenAI). When that mix of companies starts lining up around a single 1.0 specification, it has a real chance of becoming a standard piece of the agentic stack.

What made me curious enough to actually build five demo companies in Poppy Lab is how little new machinery Poppy invents. Discovery is `.well-known` JSON and RFC 8414/9728 OAuth metadata. Auth is standard OAuth with PKCE and DPoP. APIs stay OpenAPI or MCP. Even approvals ride on ordinary HTTP status codes and headers. You do not rip out your identity stack to support it, and if a different protocol eventually carries the day, almost every engineering piece you built (granular scopes, key-bound tokens, revision-locked write confirmations) still holds up.

Where Poppy deliberately stops is business trust. Verifying a `client_id` proves which domain controls an agent's keys ([spec §10.3](https://personalagentprotocol.org/docs/1.0/spec#trust)); it does not tell you whether the operator is trustworthy, nor does it settle commercial terms, chargebacks, or support SLAs. Companies still have to make those calls themselves, just as they do on the open web today.

If you want to see every trimmed header and JSON payload from Robin's order change, read [One task, request by request](https://poppylab.dev/learn/one-task), with the [Glossary](https://poppylab.dev/learn/glossary) open next to it for the protocol terms.
