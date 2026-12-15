# Paired semantic evaluation: offline rehearsal

`bench:semantic` prepares a future model comparison. It cannot call a provider, even with keys in the environment. A rehearsal checks the experiment, not the accuracy, latency or price of any real model. It shares the [conversation intelligence benchmark](conversation-intelligence.md) runtime and scoring rules. It does not exercise Voice, classify audio or evaluate generated prose.

```sh
pnpm -s bench:semantic --plan
pnpm -s bench:semantic --rehearse pilot
pnpm -s bench:semantic --rehearse development --details > /tmp/poppy-semantic.json
```

## Question and design

Does adding Jev to a fixed System Two model reduce routing work without increasing wrong-Company reads, dropping an interrupted task or changing a pending decision? Compare the hybrid with the matching GPT-only arm on the **same trial IDs**, not with a different model or a different sample. A full conversation passes only if every expected turn passes. Count first divergences separately from downstream failures. A change that saves requests but introduces a wrong-Company read is not a win.

| Slot          | Message reading | First routing attempt | On deferral                    |
| ------------- | --------------- | --------------------- | ------------------------------ |
| `abstain`     | Abstain         | Abstain               | Local rules                    |
| `lexical`     | Script          | Script                | Local rules                    |
| `jev`         | Abstain         | Jev                   | Local rules                    |
| `mini`        | GPT-4.1 mini    | GPT-4.1 mini          | Local rules                    |
| `advanced`    | GPT-4.1         | GPT-4.1               | Local rules                    |
| `jevMini`     | GPT-4.1 mini    | Jev when eligible     | GPT-4.1 mini, then local rules |
| `jevAdvanced` | GPT-4.1         | Jev when eligible     | GPT-4.1, then local rules      |

These are **planned roles**. During rehearsal both GPT slots return the same lexical interpretation on purpose. The harness constructs and hashes a proposed Chat Completions request from the runtime's actual system and user prompts. It does not invoke the production SDK. Jev's actual request builder, classifier, confidence checks and fallback code run against an in-memory response. The simulated classifier selects a single literally named Company, otherwise defers. The model IDs in the plan are candidates, not confirmation of availability or pricing. Other model questions abstain, tool execution is scripted, and the Company transport, approval dispatch and generated prose stay isolated in every slot.

`chatTurn` can start the message reading before the target is known. A Jev decision can avoid a **routing** call, not necessarily the reading. Some turns bypass Jev, including explicit corrections. A GPT route without a Jev batch is not a fallback. The `jev` arm tests routing in isolation, not a complete replacement for System Two or authorization. No approval is expected in these cases. A dispatch attempt invalidates rehearsal.

## Splits

| Split                 | Families | Bilingual corpus: scripts | Trials per slot | Turns per slot | Maximum semantic attempts across seven slots |
| --------------------- | -------: | ------------------------: | --------------: | -------------: | -------------------------------------------: |
| Pilot                 |        6 |                        12 |              24 |             84 |                                          924 |
| Development           |       25 |                       100 |             200 |            680 |                                        7,480 |
| Evaluation (reserved) |       12 |                        24 |              48 |            164 |                                        1,804 |

Pilot is a subset of development. Do not add them together as independent evidence. Each script runs twice, reversing the order of connections. The starting slot rotates by trial. Each slot starts a fresh memory backend; later prompts depend on its own prior turns. The script does not adapt its next user line to a failure. The experiment is paired, not a set of independent samples. For future uncertainty estimates, keep the orders, translations and paraphrases of a family together.

The evaluation scripts in `packages/pap-agent/src/semantic-holdout-fixture.ts` are separately authored. They include code switching, an interrupted comparison, an ambiguous payment date and quoted or conditional language in front of a proposal. CI checks their digest, pairing, task references and normalized utterance separation without running them. They are visible to maintainers, not a hidden third-party test set. Do not tune prompts or rules on them. There is no CLI path to run or export this split. Freeze model versions, prompts, scoring and a budget before unsealing it. If it informs changes, retire it from future independent evaluations.

## Rehearsal evidence

`--details` includes per-turn state checks and semantic request metadata (kind, provider slot, body hash, byte size, timeout and output limit), not prompts, responses, identities or credentials. `experimentSha256` covers the plan including splits, models and strategies; `traceSha256` includes ordered observed traces and request hashes. Record the Git revision separately. Provider usage and measured latency are null. A simulated call is not a provider request.

Reference development run: 1,400 trials, 4,760 turns, 5,472 simulated semantic attempts and **zero provider requests**. These counts depend on the doubles. They need not hold with real classifications.

| Per slot | GPT readings | GPT routes | Jev batches | Total simulated attempts |
| -------- | -----------: | ---------: | ----------: | -----------------------: |
| GPT only |          680 |        480 |           0 |                    1,160 |
| Hybrid   |          680 |        184 |         472 |                    1,336 |

Of those 472 Jev batches, 296 select a Company and 176 defer. All 296 direct decisions also have a GPT reading. The other eight GPT routes bypass Jev. The hybrid makes 296 fewer GPT calls but 176 more total attempts. With the same assumed cost per GPT call, break-even would require a Jev batch to cost at most 296/472 of a GPT call. In practice a reading and a routing prompt need not cost the same; measure both. Do not infer time saved from request counts because the two paths overlap.

## Optional budget scenario

Supply a local JSON file with the exact `models` object from `--plan`, the selected split, prices and explicit **per-call** token assumptions. The numbers below are invented for testing the calculator. They are not vendor prices or authorization to spend.

```json
{
  "dataset": "pilot",
  "models": {
    "small": "gpt-4.1-mini-2025-04-14",
    "advanced": "gpt-4.1-2025-04-14",
    "enhanced-jev": "jev-1.14.0"
  },
  "maxRequests": 924,
  "maxUsd": 1,
  "pricing": {
    "small": { "inputUsdPerMillion": 1, "outputUsdPerMillion": 2 },
    "advanced": { "inputUsdPerMillion": 1, "outputUsdPerMillion": 2 },
    "enhanced-jev": { "usdPerRequest": 0.001 }
  },
  "tokens": {
    "small": { "inputTokens": 800, "outputTokens": 100 },
    "advanced": { "inputTokens": 800, "outputTokens": 100 },
    "enhanced-jev": null
  }
}
```

```sh
pnpm -s bench:semantic --rehearse pilot --quote /tmp/scenario.json
```

The quote uses uncached input. Jev can instead use token rates and explicit token assumptions. The preflight rejects incomplete assumptions, model or split drift, and an allowance below the projection at maximum request counts. With these fictional inputs it projects $0.924 at the ceiling and $0.732 at the rehearsal count. Both numbers are scenarios, not bills or guaranteed limits. The request ledger reserves synchronously by provider, only once per kind per turn; no retries, no refunds on uncertain outcomes. Bodies over 65,536 bytes fail closed.

## Gate for a future paid pilot

There is intentionally no `--live` flag. The next operation requires an explicit operator decision on models, current rates, request limits and USD budget. Before attaching a separate paid transport:

1. Verify exact provider/model availability, freeze the experiment and review the synthetic wire data. Keep fixture secrets, labels, Company traffic and approval dispatch outside the transport. Do not enable real network access in Vitest.
2. Reserve a conservative cost **before** each attempt, including concurrent reads and fallbacks. Enforce the approved hard limit using verified per-request bounds, not average scenario tokens. Stop on uncertain spend, pricing/model drift or a missing account of a previous attempt. Do not retry an ambiguous request.
3. Capture requested and reported models, prompt hash, HTTP outcome, latency, input/output/cached tokens, unknown-cost coverage and end-to-end wall time. Never impute zero for missing data. Separate provider failure from a wrong interpretation. Keep unscored and failed trials in the manifest.
4. Run only the pilot first. Review safety, pairing, cost and latency before requesting separate approval for the larger evaluation. Preserve Native VAD and the existing deterministic authorization rules.
