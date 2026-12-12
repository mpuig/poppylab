---
title: How I built Poppy Lab with coding agents
subtitle: What worked well, what broke, and why an independent validator mattered more than clever prompts.
date: 2026-12-11
tags: [engineering, coding-agents, personal-agent-protocol]
learn: /learn/validator
---

Every time someone looks at Poppy Lab (one personal agent, five separate fictional companies, two experimental domain extensions, customer websites for each company, and a Learn hub running on both Node and Cloudflare Workers), they assume a small team built it. It is just me, working in spare hours, using coding agents heavily.

Writing a build story about coding agents without sounding like either a hype thread or a cynic is surprisingly hard. The truth from building this repo is much more mundane: coding agents changed the economics of what one engineer can take on, _provided_ you give them hard mechanical ground truth to push against and keep a tight grip on architecture and security boundaries yourself.

## Why one gateway and five companies was feasible at all

The codebase is a TypeScript monorepo with five shared packages (`pap-core`, `pap-client`, `pap-company`, `pap-agent`, and `llm-adapters`) and six apps: `playground` (Iris on Next.js + OpenNext on Cloudflare Workers) plus Juniper Market, Lantern Noodle Bar, Harborline Bank, Northwind Air, and Fernwick Power & Light. Each company runs on the same Hono-based portable gateway (`packages/pap-company`) backed by a single-writer Durable Object on Cloudflare Workers or local files in Node.

Without coding agents, I would have stopped at Juniper Market. Building realistic fictional datasets, five distinct customer portals, a hand-written PDF statement generator for Harborline, hourly electricity usage curves for Fernwick, deterministic Company Agents for all five, and end-to-end tests across every flow would have taken months of weekends I do not have.

Coding agents are genuinely good at that kind of bounded breadth. Once the shared gateway pattern was solid, telling an agent "build an airline on the same `createCompany` contract with seat maps, paid Business upgrades behind Operations v3, and a customer portal that shows agent activity" gets you most of the way there in an evening, with Vitest suites covering the happy paths and edge cases.

## What kept the codebase honest: the validator and strict boundaries

The moment you build with coding agents at speed, the real danger is subtle self-deception. An agent writing both the client (`pap-client`) and the server (`pap-company`) will happily invent matching quirks on both sides so every local test passes while silently drifting from the real specification.

Three things stopped that from happening here.

![On one side, written with coding agents: pap-client, the agent's side, and pap-company, the companies' side, with tests written alongside both that can agree on the same mistake. On the other, three checks from outside that loop bear on it: the official validator, a test agent someone else wrote, run against the five live companies; the spec pinned in the repository as spec/1.0, with pnpm spec:drift against the published text; and security rules in code, a strict XML parser, pinned DNS, and a build that refuses a bundle holding a local secret.](../../public/posts/how-i-built-poppy-lab-with-coding-agents/outside-checks.png "When one agent writes both sides, their tests can agree on the same mistake; checks from outside the loop catch it.")

The first was the official Company implementation kit's validator ([Validator results](https://poppylab.dev/learn/validator)). Running an external test Personal Agent I did not write against all five live `poppylab.dev` domains caught real bugs immediately: small `Poppy-Version` / `Poppy-Extensions` edge cases, exact RFC 9728 protected-resource metadata details, and error status codes that my own tests had quietly agreed to get wrong. All five companies now pass 125 to 127 checks, with no failures or warnings and only the skips for parts they don't offer.

The second was pinning a local copy of the PAP 1.0 specification in `spec/1.0/` with a `pnpm spec:drift` script. Because the spec evolved while I built the lab, checking drift against upstream let me treat protocol updates like normal code reviews instead of guessing what changed.

The third was keeping security invariants strict and mechanical rather than trusting generated code. Coding agents will cheerfully parse untrusted XML with a heavy dependency, forget to pin DNS against SSRF rebinding, or let `.env` secrets slip into a Cloudflare Worker bundle. So those boundaries had to be explicit: a zero-dependency strict XML 1.0 parser (`packages/pap-client/src/xml.ts`), DNS-pinned undici requests on Node plus `global_fetch_strictly_public` on Workers, AES-256-GCM sealing of visitor state in Durable Objects, and a build script (`build-worker.mjs`) that literally scans the compiled bundle for local secrets and refuses to finish if any leak through.

## Where coding agents still stumble

Even with strong tests, two failure modes kept showing up whenever I stopped paying close attention.

One is gradual architectural sprawl. Left to add one feature at a time, coding agents naturally append to the nearest working file. By the time I stepped back to review the playground, `lib/runtime.ts` had grown past 2,200 lines and both `api/chat/route.ts` and `api/account/route.ts` had crossed 1,300 lines. Similarly, small pieces like `fetchJson` and portal boilerplate got copy-pasted across all five companies instead of being lifted into `@poppy-lab/pap-company`. The code works and passes tests, yet auditing a 2,200-line orchestration file is much harder than auditing four focused modules. They have since been split into `@poppy-lab/pap-agent`; the two routes are now a dozen lines each.

The other is subtle protocol-security omissions that unit tests rarely assert unless you specifically ask for them. For example, during a dedicated security review of the repo, I caught that the gateway passed its replay cache to `verifySessionHeader` only for Bearer tokens, so a signed-out request's Session JWT could be reused within its window, and `redirect_uris` from remote client metadata needed stricter same-domain and loopback validation per [§4.1](https://personalagentprotocol.org/docs/1.0/spec#agent-identity). Coding agents rarely notice a missing defensive check that nothing breaks on in a happy-path test.

## The obvious objection: does using coding agents mean the code isn't trustworthy?

That is a fair question, and the honest answer is that the _author_ (human or agent) matters less than the verification loop around the code. Hand-written code without strict TypeScript settings (`noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`), without an external conformance validator, and without regular security reviews ships plenty of bugs too.

At the same time, coding agents do not replace knowing the domain. I still had to read the RFCs (OAuth 2.1 drafts, DPoP, RFC 9421, RFC 9700, RFC 10027), read PAP 1.0 end to end, decide what Harborline should refuse, and audit where trust boundaries actually sit. Coding agents compressed the typing; they did not compress the thinking.

If you want to see how the five live companies score against the independent conformance suite, check [Validator results](https://poppylab.dev/learn/validator).
