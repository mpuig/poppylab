---
title: Why not just an API?
subtitle: A public REST API assumes a developer reads your docs in advance; a personal agent showing up cold needs five more things.
date: 2026-12-01
tags: [api-design, personal-agent-protocol, oauth]
learn: /learn/build-a-company
---

Every time I talk to an engineering team that already runs a solid REST API with OpenAPI and OAuth 2.0, the conversation hits the exact same pause: "We already have an API. Why can't an AI agent just call it?"

Once you actually point a general-purpose personal agent at an ordinary REST API, you discover very quickly who that API was built for. It was built for a human developer at a partner company who signs up in a developer portal, reads prose documentation, copies a `client_id` and `client_secret`, and hard-codes your base URLs and checkout screens. A customer's personal agent shows up cold, with no prior partner relationship and nothing except your domain name.

## What Iris does at Lantern with zero partner onboarding

In Poppy Lab, Iris has no company-specific adapter for Lantern Noodle Bar ([food-demo.poppylab.dev](https://food-demo.poppylab.dev)) or Juniper Market ([grocery-demo.poppylab.dev](https://grocery-demo.poppylab.dev)). When Robin Ito asks Iris to move a Saturday noodle order to Sunday (stepped through in [One task, request by request](https://poppylab.dev/learn/one-task)), Iris does not register in a portal or load a Lantern SDK.

It fetches `/.well-known/poppy.json` from Lantern's domain, reads the OAuth metadata and OpenAPI spec, proves its identity using its own hosted `client_id` document, sends Robin to Lantern's consent page, and calls Lantern's ordinary order endpoint.

Wiring both sides of that flow taught me that an ordinary REST API plus OAuth is missing five specific pieces the moment unannounced personal agents arrive.

![A comparison of a partner API with the same API under Poppy, in five rows. Finding you: with a partner API a developer reads your docs and copies your URLs; with Poppy one poppy.json on your domain lists every interface, scope and scope hint. Who is calling: a client ID and secret issued in your portal, against a client_id that is an HTTPS URL hosting the agent's keys, with no registration. Before and after sign-in: anonymous requests until a login, against a Session from the first request, with consent on your own page that can be revoked agent by agent. Changes: the partner API trusts that the caller's screen showed the real price; with Poppy the first request returns approval_required with your exact terms, and the change runs once, only for that revision. What you don't offer: a 404 or a workaround the agent guesses, against /poppy/tasks listing it with an alternative and /poppy/feedback reporting the gap.](../../public/posts/why-not-just-an-api/five-pieces.png "Five things a partner API leaves to a developer who reads the docs, and that Poppy gives an agent arriving with only a domain.")

## Five pieces a partner API leaves out

First is machine-readable discovery from a domain. With a traditional API, a human engineer finds your docs site, figures out where the OpenAPI file lives, and locates the OAuth server. With Poppy, one document at `https://{domain}/.well-known/poppy.json` ([spec §3](https://personalagentprotocol.org/docs/1.0/spec#discovery)) lists every interface you expose (OpenAPI, MCP, a conversation endpoint, website browser join) along with human-readable scope descriptions and `scope_hints` marking whether each scope is read-only, reversible, or irreversible.

Second is registration-free identity. Handing out static OAuth credentials works when you have twenty business partners. It falls apart when thousands of personal agents show up for individual customers. Poppy uses Client ID Metadata Documents ([spec §4.1](https://personalagentprotocol.org/docs/1.0/spec#agent-identity)): an agent's `client_id` is an HTTPS URL hosting its public keys and redirect URIs, and the agent signs assertions with `private_key_jwt`. Your server can identify who is calling without a manual partner queue, while still letting you block or allowlist specific agents if your risk policy requires it.

Third is per-agent consent and signed-out continuity. Plain OAuth only starts after a user logs in. Before login, your API sees anonymous requests with no clean way to tie a catalog browse to a later cart or support thread. Poppy's `Poppy-Session` header ([spec §5.1](https://personalagentprotocol.org/docs/1.0/spec#user-ids)–[§5.2](https://personalagentprotocol.org/docs/1.0/spec#session-header)) attaches the agent's identity and an opaque, per-company User ID even when signed out. Once the customer signs in on your consent page ([§4.2](https://personalagentprotocol.org/docs/1.0/spec#direct-sign-in)), your own customer portal can list every connected agent and let them revoke one without changing their password.

Fourth is company-authored approvals. A normal `POST /orders/{id}` endpoint assumes the caller built a trustworthy UI and showed the customer the real price. With an AI agent you did not build, a model can misread a field or act on a stale quote. Under Operations v3, the first `POST` returns `approval_required` with your server's exact terms and a `revision`, and the second `POST` executes at most once only if the approval matches that revision ([Operations v3, §3](https://personalagentprotocol.org/docs/1.0/extensions/operations#operation-object)–[§7](https://personalagentprotocol.org/docs/1.0/extensions/operations#at-most-once)).

Fifth is a structured way to say what you do not support. On a plain REST API, if a customer asks for something you do not expose, the agent either gets a 404 or hallucinates a workaround. Poppy's `/poppy/tasks` endpoint ([spec §9](https://personalagentprotocol.org/docs/1.0/spec#task-coverage)) lets you declare excluded tasks with concrete alternatives (like a webpage or phone line), and `/poppy/feedback` ([spec §9.3](https://personalagentprotocol.org/docs/1.0/spec#feedback)) lets an agent report what the customer tried to do. In Poppy Lab, Juniper Market even answers a feedback report with an actionable alternative right away: opening a support case through its API.

## You do not have to ship all five at once

One detail I like in [Build a Company](https://poppylab.dev/learn/build-a-company) is how cleanly this breaks into milestones. Milestone 0 is just a static `poppy.json` file pointing at public read-only endpoints, with no OAuth changes and no approvals. From there you add signed-out Sessions, then Direct Sign-In for account reads, and only at Milestone 4 do you turn on Operations v3 for writes.

For a product or engineering lead, that means you can learn how personal agents interact with your public catalog or flight status before letting any agent near a customer account.

## The obvious objection: why not OpenAPI plus Dynamic Client Registration?

Most API architects immediately point out that OAuth already has Dynamic Client Registration (RFC 7591), and they already publish OpenAPI 3.1. Why not just combine those two?

You can use RFC 7591 to drop manual onboarding, though accepting unbounded client registrations from the open internet forces you to store, expire, and defend a client database from spam. Fetching cached JSON from a `client_id` URL ([spec §4.1](https://personalagentprotocol.org/docs/1.0/spec#agent-identity)) is noticeably lighter to operate. More importantly, OpenAPI plus DCR still leaves you inventing your own headers for signed-out sessions, your own approval revision loop, your own idempotent retry contract, and your own excluded-task responses. Every personal agent would end up needing custom code for your company anyway.

That said, Poppy is not the right tool for every API. If you only integrate with a handful of named B2B partners under commercial contracts, a standard partner API with static OAuth credentials is simpler and easier to govern. Poppy is for the many-to-many consumer case where your customers bring agents you have never met.

If you want to see the incremental rollout, read [Build a Company](https://poppylab.dev/learn/build-a-company), or trace all nine requests in [One task, request by request](https://poppylab.dev/learn/one-task).
