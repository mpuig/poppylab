# Synthetic conversation benchmark

Use `pnpm -s bench:architecture --details` for the [Native 13A architecture comparison](../../docs/native-architecture.md). It pairs ordinary chat, simulated Jev routing and Native windows on two development scripts, with separate eager-model and virtual Voice controls. Offline only.

Use `pnpm -s bench:intent --details` for the [read intent experiment](../../docs/read-intent.md). It compares proposed tool calls, blocked invocations, observed status GETs and sign-in questions across synthetic account states. No provider or real account is used.

Use `pnpm -s bench:zero contrast --details` to distinguish a local reading, a route and an actual simulated status read, or `pnpm -s bench:zero development` for the original A1 scripts. [System Zero](../../docs/system-zero.md) describes the decision inventory, contrast labels and limitations.

To compare combined Jev reads with both the reference hybrid and local rules, use `pnpm -s bench:fusion pilot` or `pnpm -s bench:fusion development --details`. See [System One fusion](../../docs/system-one-fusion.md) for the scope and limitations.

For the seven-slot offline [semantic evaluation](../../docs/semantic-evaluation.md), start with `pnpm -s bench:semantic --plan`. The pilot and development rehearsals do not call providers or run the reserved evaluation split.

For multi-turn runtime replay with simulated Companies, run `pnpm -s bench:intelligence`. See [Conversation intelligence](../../docs/conversation-intelligence.md) for the corpus, scoring and limits of the scripted baselines.

For paired Voice trials, three-mode controller simulation and offline rescoring of existing reports, see [Conversation Benchmark 2.0](../../docs/conversation-benchmark.md). `pnpm -s bench:conversation` needs no provider keys.

Compare inference-only classifiers on the same synthetic English (`en`) and Spanish (`es`) conversation checkpoints. This is a benchmark simulation, **not** a test of a deployed agent or voice session. It never connects to a company, sends messages to users, changes conversation state, or executes or approves a payment. The company origins use `.invalid` and are only labels.

## Run

From the repository root with Node 22.18+ after `pnpm install --frozen-lockfile`:

```sh
node scripts/conversation/run.mjs
node --test scripts/conversation/*.test.mjs
```

The default command prints a deterministic fixture/config manifest marked `not-run`. It does not access providers or produce scores or timings. Tests use injected responses, solely to verify the harness.

The following **opt-in commands send synthetic text to paid inference APIs**. Set keys in the invoking environment by your normal secret-management method before running; the harness does not load dotenv files and does not print keys or provider response bodies. This change was validated offline; there are no published live measurements.

```sh
# All three arms, plus generative routing fallback for the two Jev arms.
# Requires TYPESAFE_API_KEY and OPENAI_API_KEY.
node scripts/conversation/run.mjs --live --repeats 3 > conversation-live.json

# Only original and enhanced Jev; no OpenAI calls or routing fallback.
# Requires only TYPESAFE_API_KEY.
node scripts/conversation/run.mjs --live-jev-only > conversation-jev-only.json
```

`TYPESAFE_MODEL` (default `jev-latest`) selects the **same** Jev model for both arms. `OPENAI_MODEL` (default `gpt-4.1-mini-2025-04-14`) selects a Chat Completions model that supports JSON mode and temperature 0. Pin model versions where possible; the report includes requested models and provider-reported model IDs when returned. Requests run sequentially with rotating arm order per fixture/repeat, no retries, and a 10-second timeout per request. Repeats default to 1 (range 1–99). With 34 checkpoints, one repeat attempts 66 primary requests per arm, plus up to 28 routing fallback requests across the Jev arms in full mode. Do not commit report files as benchmark fixtures.

## Compare decision cost and latency

`--live-compare` is a separate, opt-in mode. It compares **small generative**, **advanced generative**, **enhanced Jev alone**, and **enhanced Jev → advanced selectively** on exactly the same labeled tasks. Both generative arms use the same tool-free JSON request and differ only in model. The hybrid makes a fresh advanced call when Jev defers (including multi-company), errors, returns incomplete/invalid output, or produces the route `unsure`. It never escalates based on ground truth; a valid `false` approval or readiness decision is not a failure. If escalation runs, its decision is final, even if it fails; no retries or reuse of another arm's result. One repeat makes 264 primary requests plus up to 66 escalation requests. Legacy modes retain their own fallback policy: full mode falls back on Jev routing failure or deferral, while Jev-only mode never calls a generative model. Unlike the hybrid, full mode keeps a valid `unsure` route.

```sh
# Paid if invoked with real credentials and provider access. Not run for this change.
# Supply OPENAI_API_KEY, TYPESAFE_API_KEY, and OPENAI_ADVANCED_MODEL in the environment.
node scripts/conversation/run.mjs --live-compare --repeats 3 --pricing /path/to/pricing.json > conversation-comparison.json
```

`OPENAI_SMALL_MODEL` defaults to `gpt-4.1-mini-2025-04-14`; `OPENAI_ADVANCED_MODEL` is required and must differ. Both models must support Chat Completions JSON mode, `temperature: 0`, and `max_completion_tokens`. `TYPESAFE_MODEL` applies to both Jev strategies. Use pinned versions if available. The report records requested/reported models, fixture, classifier and generative request hashes, escalation policy, repeats, timeout and the supplied rates. Record the Git revision, pricing source/date, provider region and network conditions separately.

Pricing is optional. The JSON file maps `small`, `advanced`, and/or `enhanced-jev` to the rates applicable to the requested models on your account. Omit unknown model entries; no default rates are assumed. Each entry uses one of these formats (all rates are finite nonnegative JSON numbers, in USD):

| For                                                  | Required fields                                                     | Meter                                                                                                                                                                                                                           |
| ---------------------------------------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Any model                                            | `inputUsdPerMillion`, `outputUsdPerMillion`                         | Actual reported input/output tokens. Generative usage comes from `usage.prompt_tokens` / `usage.completion_tokens`; Jev token usage is recognized only if `usage.input_tokens` / `usage.output_tokens` are present.             |
| OpenAI token pricing only                            | Optional `cachedInputUsdPerMillion` in addition to both token rates | Prices the reported cached subset of prompt tokens at that rate. Without it, apply the input rate to all reported input tokens. If supplied but the cached count is unavailable for nonzero input, the attempt cost is unknown. |
| Jev only, if your contract prices completed requests | `usdPerRequest` instead of token rates                              | One configured charge per observed HTTP success, even for unusable answers. Failed HTTP responses and network errors remain unknown; do not use this mode if HTTP success is not your billable unit.                            |

The report shows provider-reported usage; it does not count characters or estimate tokens. Both successful and unsuccessful attempts are timed and ledgered, including fallback; a usable usage record on an invalid answer is still counted. Missing prices or usage are marked unknown, not free. `knownSubtotalUsd` sums priced attempts only, whereas `totalEstimatedUsd` is `null` if any attempt is unpriced. Cost estimates are not invoices; they exclude charges that cannot be derived from the supplied rates and response telemetry, and assume the rates apply to the model that actually served each request. When a hybrid uses separate model rates, do not treat aggregate token counts as a single billing meter.

`comparison` reports aggregate and per-task counts, latency and cost for **correct** (every labeled answer matches), **incorrect** (complete but any answer wrong) and **failed** (at least one labeled answer missing). Exact-task accuracy divides correct by all eligible tasks, including failures. Cost per correct task divides **all** attributable spend (including incorrect and failed tasks and both attempts on escalation) by correct tasks; it is `null` when spend is unknown or there are no correct tasks. Use the separate decision-level `summary` to inspect coverage and false approvals.

`decisionLatencyMs` times the complete **synthetic classifier decision**, including local input construction/decoding, provider round trips and any sequential escalation. Primary and fallback request latency use separate samples. None of these measure end-to-end conversation latency: they exclude audio capture, transcription, playback, user wait between turns, production orchestration, tools and actions. No production quality, cost, or latency claims follow from this synthetic benchmark.

### Rescore an older comparison report offline

```sh
node scripts/conversation/rescore-comparison.mjs old-comparison.json > rescored-comparison.json
```

This uses only an existing schema-version 2 `--live-compare` report; no credentials or provider calls are needed. It corrects Jev routing statuses where the stored decision was valid but marked `partial-response`, and removes only the hybrid fallbacks that the corrected policy would not have requested. Fallbacks for `unsure`, deferrals, and missing or invalid routes still count. Both summaries are rebuilt using the original pricing and retained attempts. This is a counterfactual estimate, not a new run or actual spend: for rows where fallback was removed, `decisionLatencyMs` uses the recorded primary request latency (excluding local decision overhead). Keep the input report as the record of the attempts actually made.

## Legacy designs

| Arm            | Readiness and signals                                                                            | Approval                                              | Routing                                                                                                                                         |
| -------------- | ------------------------------------------------------------------------------------------------ | ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `baseline`     | Tool-free generative JSON classifier; gets recent turns and classifies readiness and all signals | Shared strict approval rubric                         | Generative route label, including `multiple`                                                                                                    |
| `original-jev` | Original transcript/language-only voice classifier; no signals                                   | Legacy voice rubric and 0.82 threshold                | Original System One target and multi-company questions with the last company but no recent turn text, as called by the agent at the base commit |
| `enhanced-jev` | Shared readiness rubric and four signals batched against transcript and recent turns             | Shared strict approval rubric and same 0.82 threshold | Adds recent turns, tool metadata and explicit topic-switch guidance to the Jev routing request                                                  |

The replication targets are `apps/voice-demo/src/server/app.ts` and `packages/pap-agent/src/{jev,routing}.ts` at `d9f9cfb7`. Shared `COMPLETE`, `APPROVAL`, and `SIGNALS` are imported from `packages/pap-agent/src/system-one.ts`. All approval requests receive only the fictional proposal and latest words. Ground truth requires an explicit instruction to execute the exact payment, so a bare "yes", acknowledgment, question, interruption, or change request is negative. Readiness means ready to reply, not ready to act; a complete refusal can be ready. Readiness (0.80) and signal (0.75) cutoffs are benchmark choices, not production settings. Jev routing uses the original 0.55 cutoff for `none`, 0.60 for a company, and 0.75 for multi-company deferral; a known low-confidence choice becomes `unsure`.

A Jev routing deferral or failed/invalid routing response triggers a fresh generative routing call in full mode, with no model output passed to it. In Jev-only mode these results have missing route decisions. The `multi-company` primary outcome records the deferral itself; it does not award route correctness. The final route label can be a connected or catalog company, `none`, `unsure`, or `multiple`; ordered company sequences and production heuristics are not evaluated. Provider errors or missing classifier answers are never treated as approvals or invented negatives. Neither arm simulates any production fail-open approval behavior.

## Interpret the decision-level report

- Fixed, hand-labeled bilingual pairs include incomplete speech and filler, explicit and ambiguous payment wording, corrections, interruptions, follow-ups, topic changes, general chat, ambiguity, catalog and multi-company routing. History is scripted; no model response changes the next input. Approval and routing are evaluated only on their labeled subsets; readiness and signals use all checkpoints. No labels or fixture IDs are sent to providers.
- JSON rows contain decisions, expected labels, request timing, provider model and primary/fallback status. Summaries group by arm and by `all`, `en`, `es`. Accuracy uses valid decisions only (`scored`); check `eligible` and `missing` before comparing. `null` means no denominator, not zero accuracy. Original Jev intentionally has no signal scores. Routing `withoutFallback` scores primary decisions only; separate statuses show fallback reason, attempts, outcomes, and unavailable fallbacks.
- For binary metrics, false positives and false negatives are divided by scored negatives and scored positives respectively. For approval those are false approvals and missed explicit approvals; for readiness they are premature replies and missed ready turns. Corrections are classified, not applied; signal labels can overlap.
- Latency is client-observed request plus response parsing, not audio, dialog, or action latency. Nearest-rank p50/p95 are in milliseconds. Primary and fallback timings include failures; `resolvedLatencyMs` covers rows with a decision and sums both calls when fallback ran. Compare timing alongside coverage and remember enhanced readiness also predicts signals in the same call.
- Report hashes identify the fixed fixtures and classifier inputs. Record the Git revision, model versions, region/network conditions and repeats when comparing live runs. A small synthetic set, sequential calls, provider changes and repeated prompts limit conclusions; repetitions are not additional independent conversation examples.
