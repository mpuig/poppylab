# Synthetic conversation benchmark

Compare three inference-only classifiers on the same synthetic English (`en`) and Spanish (`es`) conversation checkpoints. This is a benchmark simulation, **not** a test of a deployed agent or voice session. It never connects to a company, sends messages to users, changes conversation state, or executes or approves a payment. The company origins use `.invalid` and are only labels.

## Run

From the repository root with Node 22.18+ (no dependency install required):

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

## Compared designs

| Arm            | Readiness and signals                                                                            | Approval                                              | Routing                                                                                                                                         |
| -------------- | ------------------------------------------------------------------------------------------------ | ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `baseline`     | Tool-free generative JSON classifier; gets recent turns and classifies readiness and all signals | Shared strict approval rubric                         | Generative route label, including `multiple`                                                                                                    |
| `original-jev` | Original transcript/language-only voice classifier; no signals                                   | Legacy voice rubric and 0.82 threshold                | Original System One target and multi-company questions with the last company but no recent turn text, as called by the agent at the base commit |
| `enhanced-jev` | Shared readiness rubric and four signals batched against transcript and recent turns             | Shared strict approval rubric and same 0.82 threshold | Adds recent turns, tool metadata and explicit topic-switch guidance to the Jev routing request                                                  |

The replication targets are `apps/voice-demo/src/server/app.ts` and `packages/pap-agent/src/{jev,routing}.ts` at `d9f9cfb7`. Shared `COMPLETE`, `APPROVAL`, and `SIGNALS` are imported from `packages/pap-agent/src/system-one.ts`. All approval requests receive only the fictional proposal and latest words. Ground truth requires an explicit instruction to execute the exact payment, so a bare "yes", acknowledgment, question, interruption, or change request is negative. Readiness means ready to reply, not ready to act; a complete refusal can be ready. Readiness (0.80) and signal (0.75) cutoffs are benchmark choices, not production settings. Jev routing uses the original 0.55 cutoff for `none`, 0.60 for a company, and 0.75 for multi-company deferral; a known low-confidence choice becomes `unsure`.

A Jev routing deferral or failed/invalid routing response triggers a fresh generative routing call in full mode, with no model output passed to it. In Jev-only mode these results have missing route decisions. The `multi-company` primary outcome records the deferral itself; it does not award route correctness. The final route label can be a connected or catalog company, `none`, `unsure`, or `multiple`; ordered company sequences and production heuristics are not evaluated. Provider errors or missing classifier answers are never treated as approvals or invented negatives. Neither arm simulates any production fail-open approval behavior.

## Interpret the report

- Fixed, hand-labeled bilingual pairs include incomplete speech and filler, explicit and ambiguous payment wording, corrections, interruptions, follow-ups, topic changes, general chat, ambiguity, catalog and multi-company routing. History is scripted; no model response changes the next input. Approval and routing are evaluated only on their labeled subsets; readiness and signals use all checkpoints. No labels or fixture IDs are sent to providers.
- JSON rows contain decisions, expected labels, request timing, provider model and primary/fallback status. Summaries group by arm and by `all`, `en`, `es`. Accuracy uses valid decisions only (`scored`); check `eligible` and `missing` before comparing. `null` means no denominator, not zero accuracy. Original Jev intentionally has no signal scores. Routing `withoutFallback` scores primary decisions only; separate statuses show fallback reason, attempts, outcomes, and unavailable fallbacks.
- For binary metrics, false positives and false negatives are divided by scored negatives and scored positives respectively. For approval those are false approvals and missed explicit approvals; for readiness they are premature replies and missed ready turns. Corrections are classified, not applied; signal labels can overlap.
- Latency is client-observed request plus response parsing, not audio, dialog, or action latency. Nearest-rank p50/p95 are in milliseconds. Primary and fallback timings include failures; `resolvedLatencyMs` covers rows with a decision and sums both calls when fallback ran. Compare timing alongside coverage and remember enhanced readiness also predicts signals in the same call.
- Report hashes identify the fixed fixtures and classifier inputs. Record the Git revision, model versions, region/network conditions and repeats when comparing live runs. A small synthetic set, sequential calls, provider changes and repeated prompts limit conclusions; repetitions are not additional independent conversation examples.
