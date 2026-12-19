# Poppy Lab

[![CI](https://github.com/mpuig/poppylab/actions/workflows/check.yml/badge.svg)](https://github.com/mpuig/poppylab/actions/workflows/check.yml)
[![Spec Drift](https://github.com/mpuig/poppylab/actions/workflows/spec-drift.yml/badge.svg)](https://github.com/mpuig/poppylab/actions/workflows/spec-drift.yml)
[![License: Apache 2.0](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE)

Poppy Lab is an open-source test bench for [Personal Agent Protocol 1.0](https://personalagentprotocol.org). Follow **Iris**, a personal agent, as it discovers a service, requests access, and proposes a change for your approval. The Inspector shows the protocol requests behind each step.

[Live playground](https://poppylab.dev/playground) · [Learn the protocol](https://poppylab.dev/learn) · [Developer guide](https://poppylab.dev/developers) · [API reference](https://poppylab.dev/developers/api) · [Validator results](docs/learn/validator.md)

<p align="center">
  <img src="apps/playground/public/posts/what-is-poppy-lab/harborline-approval.webp" alt="Iris waiting for approval of a simulated $500 transfer at Harborline Bank" width="560" />
</p>

## Try it without an API key

1. Open the [playground](https://poppylab.dev/playground), select **Demo mode**, and choose **Juniper Market**.
2. Sign in as **Elena**, allow read access, and ask `my deliveries`.
3. Select **Request change permission**, allow proposals, then ask `Move my recurring delivery to Saturday.`
4. Find `approval_required` in the Inspector. The delivery day hasn’t changed yet. Review the terms and approve or decline on the card.

The five lab Companies are fictional. Use the demo accounts, never real credentials or payment details.

## Quick start

Requires Node.js 22.18+ and pnpm 11+.

```sh
git clone https://github.com/mpuig/poppylab.git
cd poppylab
pnpm install
pnpm dev
```

Open [localhost:3000/playground](http://localhost:3000/playground). `pnpm dev` starts the playground and all five Companies.

- **Demo mode** runs [guided examples](docs/chat-workspace.md#demo-mode) without a model or `.env` file.
- **Free model** accepts your own wording on [poppylab.dev](https://poppylab.dev/playground) via Cloudflare Workers AI, subject to [usage limits](docs/chat-workspace.md#the-free-model).
- **Your own model:** enter an OpenAI-compatible or Anthropic key in **Model settings**. For local configuration, see [`.env.example`](apps/playground/.env.example).

## Search and voice

**Directory search** finds Companies by name or task, such as `flights`. In the playground, choose **Search directory** and select a result to fill in its address. Check the domain before connecting. External services may be real.

The [voice client](apps/voice-demo/README.md) uses OpenAI Realtime over WebRTC and connects to Iris through `/api/v1`. It also supports **live web search** and reading public pages. Payments require on-screen approval. See [spoken approval rules and optional Jev checks](apps/voice-demo/README.md#voice-approval-and-experimental-turn-end).

With `pnpm dev` running, start the voice client in another terminal:

```sh
pnpm dev:voice
```

Open [localhost:4600](http://localhost:4600) and enter your provider API key in **Settings** (BYOK). Server-side keys in `.env.local` are disabled for browsers unless gated behind a trusted proxy sending `X-Voice-Access` matching `VOICE_ACCESS_SECRET`; see [server-funded access](apps/voice-demo/README.md#server-funded-access). In the playground, `/conversation-lab` also lets you record or replay a speech clip, compare turn-taking policies, and inspect timing captures imported from Voice Lab.

## Demo Companies

| Company                                                    | Local address                     | Example                               |
| ---------------------------------------------------------- | --------------------------------- | ------------------------------------- |
| [Juniper Market](https://grocery-demo.poppylab.dev)        | `http://juniper.localhost:4100`   | Reschedule a recurring delivery       |
| [Lantern Noodle Bar](https://food-demo.poppylab.dev)       | `http://noodles.localhost:4200`   | Review a refund proposal              |
| [Harborline Bank](https://bank-demo.poppylab.dev)          | `http://harbor.localhost:4300`    | Pay a bill from checking              |
| [Northwind Air](https://airline-demo.poppylab.dev)         | `http://northwind.localhost:4400` | Search flights and request an upgrade |
| [Fernwick Power & Light](https://energy-demo.poppylab.dev) | `http://fernwick.localhost:4500`  | Compare hourly meter readings         |

To try [two Companies in one request](docs/chat-workspace.md#several-companies-in-one-turn), connect Fernwick and Harborline and ask `Pay my Fernwick bill from checking.`

## How it works

Follow a bill request from speech or text through sign-in and approval in the [architecture guide](docs/architecture.md). It explains what Jev and the language model can suggest, what the runtime checks, and how Iris remembers a task across turns.

```mermaid
flowchart LR
  subgraph Personal["Personal Agent side (Iris)"]
    UI["apps/playground<br/>apps/voice-demo"] --> Channel["pap-channel<br/>/api/v1"]
    Channel --> Agent["pap-agent<br/>+ llm-adapters"]
    Agent --> Client["pap-client<br/>Discovery · Auth · DPoP"]
  end
  subgraph Companies["Company side (PAP 1.0)"]
    Gateway["pap-company<br/>Gateway · Operations v3 · MCP"] --> Apps["Juniper · Lantern · Harborline<br/>Northwind · Fernwick · your demo"]
  end
  Client <-->|"PAP 1.0 + Operations v3"| Gateway
```

- **Discovery and access.** The [protocol client](packages/pap-client) discovers Company endpoints and handles signed Sessions, OAuth, and DPoP-bound tokens. Sign-in starts with read access. Permission to propose changes is separate from approval.
- **Approvals.** Under [Operations v3](spec/1.0/extensions-operations.md), the Company supplies the terms and revision. Iris asks for approval unless an account-specific standing instruction covers the change. If the outcome is unknown, retry the same approval instead of requesting a new change.
- **Privacy.** Direct Conversation messages stay out of model prompts. If an account changes during an unresolved approval, Iris can still check the outcome without exposing the previous account’s details to the model. See [data retention](https://poppylab.dev/privacy).

## Repository

| Path                                           | Purpose                                                                                     |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------- |
| [apps/playground](apps/playground)             | Next.js playground, Inspector, docs, and `/api/v1`                                          |
| [apps/voice-demo](apps/voice-demo)             | Standalone voice client                                                                     |
| [packages/pap-agent](packages/pap-agent)       | Iris, conversations, approvals, and the [OpenAPI contract](packages/pap-agent/openapi.json) |
| [packages/pap-channel](packages/pap-channel)   | Shared client lifecycle, consent, proposal ordering and stream coordination                 |
| [packages/pap-company](packages/pap-company)   | Shared gateway and visitor isolation for the five [Company apps](apps)                      |
| [packages/pap-client](packages/pap-client)     | Protocol transport, discovery, OpenAPI and MCP tools                                        |
| [packages/pap-core](packages/pap-core)         | Shared schemas, types, and specification references                                         |
| [packages/llm-adapters](packages/llm-adapters) | Model provider integrations                                                                 |

## Development

Before opening a pull request, run:

```sh
pnpm lint
pnpm format:check
pnpm learn:diagrams:check
pnpm typecheck
pnpm test
pnpm build
```

Additional checks:

```sh
pnpm scenarios                              # Protocol scenarios
pnpm e2e                                    # Chromium walkthrough with Playwright
pnpm --filter @poppy-lab/lantern check:storage # Local Durable Object restart and recovery
pnpm spec:drift                             # Compare the pinned spec with upstream
```

See the [documentation index](docs/README.md) for implementation notes, [adding a Company](docs/adding-a-company.md) to build a new PAP 1.0 Company or demo with `@poppy-lab/pap-company`, and the [Cloudflare deployment guide](docs/portable-runtime.md#deployment-notes-when-ready) for hosting. Pushing to `main` does not deploy the lab. Run [production checks](.github/workflows/production-checks.yml) after deployment.

## License

[Apache 2.0](LICENSE) · [NOTICE](NOTICE)

Poppy Lab is independent of the Personal Agent Protocol authors. The [pinned specification](spec/1.0/) belongs to its authors and is distributed under the same license.
