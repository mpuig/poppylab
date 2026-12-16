# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Stack

Delegated: a TypeScript monorepo using pnpm. Next.js (OpenNext on Cloudflare Workers, or Node) for the playground at poppylab.dev, backed by a channel-neutral Personal Agent core (`@poppy-lab/pap-agent`, whose agent is called Iris) exposing `/api/v1` (OpenAPI 3.1, Server-Sent Events, and passkey-backed agent accounts); a shared client coordination library (`@poppy-lab/pap-channel`) used by both the playground and the standalone OpenAI Realtime voice client (`apps/voice-demo`); a Hono Company gateway (`@poppy-lab/pap-company`) that runs five fictional Companies on Workers with Durable Objects or on Node; provider-neutral LLM adapters (`@poppy-lab/llm-adapters`) including Cloudflare Workers AI (`AI` binding) for the built-in free model. Public visitors are isolated: one Durable Object per visitor (`PoppyVisitor`) and per passkey account (`PoppyAccount`), sealed at rest, and one copy of each Company's fictional customers per agent user.

## Users

The public home (`/`), `/learn`, and `/posts` serve business readers, product leads, and curious end users: they explain what Personal Agent Protocol is, walk through real protocol exchanges step by step, and send visitors straight to the live demo. Protocol implementers and client builders are served by `/developers` (including `/developers/api` and `/developers/native-client`), `/playground`, and its Inspector, where they inspect discovery, identity, Sessions, authorization, approvals, and channel API behavior.

## Product Purpose

Provide a practical environment for learning, implementing, and testing Personal Agent Protocol 1.0 (published 14 November 2026; `pnpm spec:drift` reports changes to the pinned text). The product combines a Personal Agent playground, reusable agent, client and server libraries, protocol inspection, and five fictional Companies. Success means a developer can enter a Company URL, understand its advertised capabilities, run a task through a selected LLM, and inspect every safe, sanitized protocol step.

## Positioning

Unlike a generic chat client or browser agent, the playground treats Poppy discovery, scoped Sessions, sign-in, DPoP, channel selection, and human approval as first-class observable objects. Secrets and request signing remain in deterministic code rather than model context.

## Operating Context

Developers use the product locally while implementing or evaluating Poppy Companies and Personal Agents. The central workflow is URL discovery, capability inspection, task execution through OpenAPI, MCP, Company Agent conversations, or session-aware browsing, and review of a chronological protocol trace. The five included example Companies (a grocery, a noodle bar, a bank, an airline and an electricity utility) provide safe fictional scenarios for end-to-end testing, one at a time or up to six in one conversation (up to three in a single turn).

## Capabilities and Constraints

- Target Personal Agent Protocol 1.0 only, with the Operations extension version 3. Later 1.x versions promise not to break 1.0; earlier versions are not supported.
- Accept a Company URL and validate `/.well-known/poppy.json` plus OAuth issuer metadata.
- Support provider-neutral LLM integration: a built-in Cloudflare Workers AI free model gated by Turnstile and per-visitor, per-network, and daily Neuron budgets, a keyless deterministic demo mode, and bring-your-own-key adapters (OpenAI-compatible and Anthropic in the playground UI; Google and local/Ollama also supported in `@poppy-lab/llm-adapters`).
- Keep credentials, private keys, Session Tokens, Account Tokens, one-time codes, OAuth state, and DPoP material out of model context and user-visible traces.
- Prevent SSRF, unsafe redirects, private-network access, prompt-injection crossover, and unapproved consequential actions.
- Clearly distinguish Poppy-capable Companies from ordinary websites; generic browser automation is not Poppy.
- All five fictional Companies expose OpenAPI, Streamable HTTP MCP, Poppy conversations, read-only browser Session joining, Direct Sign-In (plus Device Sign-In at four of them), scopes, and Operations v3 approval-gated changes.
- Expose a channel-neutral HTTP API (`/api/v1`) documented in OpenAPI 3.1 with SSE updates, passkey-backed multi-device accounts, rotating bearer/refresh tokens, and single-use Company sign-in links for native apps.
- Keep security boundaries architectural rather than deferred UI warnings.

## Brand Commitments

The working product name is “Poppy Lab.” Its voice is precise without being austere: plain language on the home, developer-first on `/developers` and in the playground. The playground is clean and minimalist: the conversation comes first, a new one starts from the five fictional Companies, and the model settings, the Company address and the protocol details are available on demand. The interface should behave like a trustworthy instrument with an approachable chat layer. The site's look is serious, minimalist and aimed at professionals, in the register of personalagentprotocol.org without resembling it; its visual interest comes from precise diagrams, not from themed objects, metaphors or visual jokes. Refer to the protocol as “Personal Agent Protocol” or “Poppy” on public pages and product copy, as personalagentprotocol.org does; never “PAP” in user-facing text (internal design notes and package names retain `pap-*` / `PAP 1.0` where appropriate). “Personal Agent Protocol” and “Poppy” are names belonging to the protocol project; the product must not imply endorsement or affiliation. Poppy Lab's Personal Agent is called **Iris** (its `client_name`), never "Poppy", so the agent stays distinct from the protocol. Companies show it as "Iris from poppylab.dev": the name is self-asserted, the host is verified.

## Evidence on Hand

The authoritative protocol specification and Company implementation kit are published at personalagentprotocol.org. The community demos page lists other implementations and the protocol version each follows. No testimonials, customers, benchmarks, proprietary logos, or performance claims exist and none should be fabricated.

## Product Principles

1. Make the protocol legible: every important state transition should be inspectable.
2. Keep secrets below the model boundary.
3. Require human intent for identity, scope, and consequential changes.
4. Prefer standards-based deterministic machinery over model improvisation.
5. Treat protocol drift and interoperability findings as expected experimental output.

## Accessibility & Inclusion

The playground must be keyboard operable, responsive, compatible with reduced-motion preferences, and meet WCAG 2.2 AA contrast and focus requirements.
