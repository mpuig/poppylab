---
title: What Poppy Lab built against the spec
subtitle: An honest coverage map of PAP 1.0 and Operations v3 across five live companies, one agent, and an independent validator.
date: 2026-12-12
tags: [personal-agent-protocol, conformance, api-design]
learn: /learn/validator
---

Whenever someone says their project "implements Spec X," the only sensible follow-up is: which parts, verified by whom, and what did you leave out?

Specs like PAP 1.0 have mandatory core requirements, optional sign-in flows, multiple interface types, and extensions that evolve on their own schedule. Claiming "100% compliant" on a personal test bench would be dishonest. Instead, from early on in Poppy Lab, I kept two public receipts: a capability-by-capability coverage matrix in the repository (`docs/coverage.md`) and live runs of the official Company implementation kit's validator ([Validator results](https://poppylab.dev/learn/validator)).

## What the independent validator actually tests

The Company implementation kit at `personalagentprotocol.org/kit/company` ships a command-line validator: an independent test Personal Agent I did not write that hits a live deployment and checks each requirement against the specification text.

In the latest run documented on [Validator results](https://poppylab.dev/learn/validator), on 27 November 2026 with the `/mcp` Streamable HTTP server on at all five, every live Poppy Lab company (`grocery-demo`, `food-demo`, `bank-demo`, `airline-demo`, and `energy-demo` on `poppylab.dev`) passed 125 to 127 checks with zero failures and zero warnings, skipping 6 to 8 checks for optional parts it does not offer.

What I like about keeping that table public is that it also spells out what the validator _does not_ test. The CLI validator never signs a human in through a consent screen, so Direct Sign-In and Device Sign-In consent pages still have to be tested with the lab's own automated suites and manual walkthroughs. Its extension checks also run without declaring domain extensions, so Harborline's `poppylab.dev/fdx` v1 and Fernwick's `poppylab.dev/espi` v1 are verified by the lab's own integration tests rather than the upstream CLI.

## What is implemented across both sides

Looking across `docs/coverage.md`, the core protocol surface works end to end between Iris and all five companies:

![What Poppy Lab built against PAP 1.0 and Operations v3. Built in Iris and all five companies: discovery, agent identity, Direct Sign-In, DPoP tokens, revocation, Sessions, OpenAPI, MCP, Conversations, handoff, Direct Conversations, tasks and feedback, Operations v3, standing instructions, and the FDX-shaped and ESPI-shaped extensions. Built on the companies' side only: browser join, on all five websites, while Iris drives no browser; skills, published by all five, which Iris lists without loading; and Device Sign-In, at every company but Harborline, while the playground uses Direct Sign-In. Left out on both sides: Mediated Sign-In, which retires on 17 March 2027; operations on website forms, since joined browsers only read; and several protocol versions, since the companies serve 1.0 only. The official implementation kit's validator checks the live companies, and the lab's own suites cover what it doesn't reach, such as consent pages and the extensions.](../../public/posts/what-we-built-against-the-spec/coverage-map.png "What works end to end, what only the companies' side has, and what neither side has, as the coverage map records it.")

- **Discovery and versions ([§3](https://personalagentprotocol.org/docs/1.0/spec#discovery)):** `/.well-known/poppy.json`, RFC 9728 protected-resource metadata without fallback on errors, `Poppy-Version`, `Poppy-Extensions`, `scope_hints`, and HTTPS plus private-address blocking (DNS-pinned undici on Node, `global_fetch_strictly_public` on Cloudflare Workers).
- **OAuth ([§4](https://personalagentprotocol.org/docs/1.0/spec#oauth)):** HTTPS `client_id` metadata documents, `private_key_jwt` (ES256 and PS384), Direct Sign-In with PKCE S256 and Pushed Authorization Requests (RFC 9126), DPoP-bound access and refresh tokens, RFC 7009 revocation, per-resource token targeting (RFC 8707), and scope-dependent grant lifetimes at Harborline and Fernwick.
- **Sessions ([§5](https://personalagentprotocol.org/docs/1.0/spec#sessions)):** Signed `Poppy-Session` JWTs with `poppy_dlg` delegation, sliding 1-hour idle lifetime, pairwise HMAC-derived User IDs per company, and RFC 9421 Web Bot Auth operator signatures on Iris.
- **Interfaces ([§7](https://personalagentprotocol.org/docs/1.0/spec#apis)–[§9](https://personalagentprotocol.org/docs/1.0/spec#task-coverage)) and Operations v3:** OpenAPI tools, Streamable HTTP MCP servers at `/mcp` on all five companies, deterministic Company Agents with Conversations ([§8](https://personalagentprotocol.org/docs/1.0/spec#conversations)), handoff ([§8.9](https://personalagentprotocol.org/docs/1.0/spec#handoff)) and Direct Conversations ([§8.10](https://personalagentprotocol.org/docs/1.0/spec#direct-conversations)), `/poppy/tasks` excluded tasks, `/poppy/feedback` reports, `skill_index` publication ([§9.4](https://personalagentprotocol.org/docs/1.0/spec#agent-context)), Operations v3 revision-bound approvals with at-most-once execution and standing instructions (`approver: "agent"`), plus experimental FDX-shaped and ESPI-shaped read-only domain extensions.

## What I deliberately left out (or only built on one side)

Just as important for any engineering or product lead evaluating PAP 1.0 is the honest list of what is _not_ built in Poppy Lab:

- **Mediated Sign-In:** Not implemented on either side. Passkeys cannot work with it, and the PAP 1.0 guides already schedule it for retirement on 17 March 2027.
- **Browser browsing in Iris ([§6](https://personalagentprotocol.org/docs/1.0/spec#web-browsing)):** All five companies implement Browser Join on their websites (strictly scoped and read-only), and automated suites verify it, while Iris itself does not drive a browser and never requests `poppy:browser-sign-in`.
- **Website `Poppy-Operation` headers:** Neither side implements Operations v3 on website forms, since joined browsers in Poppy Lab are read-only.
- **Runtime skill loading in Iris ([§9.4](https://personalagentprotocol.org/docs/1.0/spec#agent-context)):** All five companies serve `SKILL.md` files with SHA-256 digests in `/poppy/tasks`, and Iris links to them in the Inspector, while not yet injecting them into LLM prompts.
- **Device Sign-In in the playground UI ([§4.3](https://personalagentprotocol.org/docs/1.0/spec#device-sign-in)):** All companies except Harborline implement Device Sign-In and `pap-client` supports it, while the web playground prefers Direct Sign-In per [§4](https://personalagentprotocol.org/docs/1.0/spec#oauth).
- **Multi-version serving and distributed storage:** The companies serve version 1.0 only, and each company runs on a single-writer Durable Object (or local encrypted vault in Node) rather than a multi-region distributed database.

## The obvious objection: if it is not certified and leaves parts out, what is it good for?

That is a fair challenge. Poppy Lab is explicitly _not_ a certification program, and passing a validator does not replace an independent security audit or production load testing.

What an honest coverage map _does_ give a company team is a realistic scoping tool. Reading a 1,600-line specification makes everything look equally mandatory and intimidating. Seeing which pieces actually matter for a working multi-sector implementation (and which optional pieces like Mediated Sign-In or multi-version negotiation you can safely skip on day one) turns a vague standards discussion into an actionable engineering plan.

You can inspect the live pass/skip breakdown on [Validator results](https://poppylab.dev/learn/validator), and read the full capability-by-capability table in `docs/coverage.md` in the repository.
