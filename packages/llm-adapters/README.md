# @poppy-lab/llm-adapters

Provider-neutral LLM integration layer for Poppy Lab, wrapping Vercel AI SDK providers and the Cloudflare Workers AI binding with bounded tool loops, streaming, and answer-only recovery.

## Entry points

| Export                           | Purpose                                                                                                  |
| -------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `@poppy-lab/llm-adapters`        | Browser-safe provider metadata (`modelProviders`, `ModelProviderId`, `SanitizedToolCall`)                |
| `@poppy-lab/llm-adapters/server` | Server-side execution: `runModel`, `askModel`, `summarize`, `WORKERS_AI_MODEL`, system prompt and errors |

## Supported providers

- **Cloudflare Workers AI (`workers-ai`):** `@cf/google/gemma-4-26b-a4b-it` via the Worker `AI` binding (used for the playground's free model, tracking Neurons per call).
- **OpenAI-compatible (`openai-compatible`):** OpenAI Responses API (`reasoningEffort`, `store: false`) or custom OpenAI-compatible base URLs in local dev.
- **Anthropic (`anthropic`), Google (`google`), Ollama (`ollama`):** Supported in `@poppy-lab/llm-adapters/server` (the playground UI currently exposes Free, OpenAI-compatible, Anthropic and Demo mode).

## Key guarantees

- `runModel` stops on nonempty text without restarting tools from assistant prose (see [B0.1](../../docs/semantic-independence.md#b0-01--recovery-can-turn-a-refusal-into-another-invitation-to-use-tools)).
- When a step executes tools and produces no text, one answer-only recovery step runs with `toolChoice: "none"`.
- Caller-supplied `recheck` runs at most once per turn with tool access restricted by the caller.
- Browser-supplied API keys stay request-scoped and are never persisted or logged.

## Verify locally

```sh
pnpm --filter @poppy-lab/llm-adapters typecheck
pnpm --filter @poppy-lab/llm-adapters test
```
