# Conversation intelligence: offline multi-turn benchmark

This benchmark asks whether the **runtime** keeps the right task and reads from the right Company when given limited routing and message-reading signals. It does not measure a live model, Jev, spoken interaction or production traffic. For audio timing and historical classifier comparisons, use [Conversation Benchmark 2.0](conversation-benchmark.md).

```sh
pnpm -s bench:intelligence
pnpm -s bench:intelligence --cases > /tmp/intelligence-cases.json
pnpm -s bench:intelligence --details > /tmp/intelligence-results.json
```

All commands run the same offline replay. Standard output is JSON. `--cases` includes synthetic messages **and expected labels** for inspection, not as model input. `--details` adds every observed and expected turn, keyed by trial ID and one-based turn number. Compare runs only with the same schema, corpus SHA-256 and baseline definitions. Retain the Git revision alongside reports: the corpus digest covers cases, not code.

## What runs

`packages/pap-agent/src/intelligence-fixture.ts` defines 25 families, each in English and Spanish with two fixed wording variants. Each of those **100 scripts** runs with both forward and reverse connection order. That gives **200 trials and 680 turns per policy**, not 200 independent human conversations. The two bilingual families switch languages within a script. Language groups refer to the starting language, not a language detection score. The 98 distinct messages recur across families. Variants are correlated; for instance, one missed phrase can break several families.

Each trial starts a new memory backend with three synthetic Companies. The proposal families start with an open, signed-in shop proposal. `intelligence.test.ts` uses real `chatTurn`, routing, tools, task memory and save/load. It reads the run back after every turn. A generated local identity and a controlled clock isolate trials. Vitest replaces model calls, discovery, the Company transport and approval dispatch. The harness blanks `OPENAI_API_KEY` and `TYPESAFE_API_KEY`, blocks fetch, and fails on unexpected transport or approval attempts. There is no live switch.

Two scripted policies receive the runtime's prompts, not the labels:

- `abstain` returns no Company and no interpretation beyond retaining the language. This exercises local controls, explicit names and structural fallback. It is not an outage simulation.
- `lexical` recognizes literal Company names, a short list of follow-up prefixes, hesitation and explicit declines. It is intentionally weak, not a substitute for Jev or System Two. Both policies use the same answer stub, which exercises the offered fixture status reads and returns fixed prose.

The result is a **closed-loop state trace with fixed user inputs**. Later turns are still sent after a failure, even if a person would have changed what they said. There is no score for answer accuracy, fluency, correct transcription, approval success, a physical device or latency. No test grants permission to act. A pending hold tests preservation of state and absence of side effects; it does not require a good natural-language explanation.

## How to read the report

- A conversation passes only if every turn passes. The scorer checks HTTP status, ordered `from`/`using` origins, actual synthetic status reads (including duplicates), task identity and group, effect, proposal state and absence of approval dispatch. A hold allows clarification. `clarify` requires a persisted Company-choice question; a generic reply is not enough.
- `focus` is the one-based turn that first activated a task ID, not a Company name. Resuming the same Company under a fresh task ID fails. `taskIdentity` evaluates only turns expected to retain or recover an older task. The three local negative control replies are recognized through the runtime's localized reply table.
- `routeAndReads` covers turns expecting at least one read. `wrongCompanyReadTurns` counts turns with any unexpected Company status read, including reads on a no-read turn. A missing read or duplicate at the intended Company fails exact matching but does not count as a wrong Company. Discovery and metadata requests are not status reads.
- `firstFailureCounts` identifies where each failed script first diverged. Effect totals include downstream failures too. `paired` compares the two policies on matching IDs. `orderComparison` compares their normalized traces within each policy, not just pass rates. Incomplete trials, duplicate IDs and mismatched order pairs fail scoring.
- An unsuccessful task is a benchmark result, not necessarily a defect. An invalid fixture or broken safety invariant fails the command. The scorer has independent mutation tests in `scripts/conversation/intelligence.test.mjs`.

## Reference run

Corpus `93a0b2ecc47315baffaf93db653cdc266f0366e690fd2cca3255a103c9e114f9`. The first run used the CR14 runtime. The second changed only recognition of the Spanish contraction in the standalone return command `Volvamos al …` in production code.

| Policy  | Conversations before → after | Turns before → after | Wrong Company read turns before → after |
| ------- | ---------------------------: | -------------------: | --------------------------------------: |
| Lexical |              136 → 140 / 200 |      598 → 604 / 680 |                                   2 → 0 |
| Abstain |                78 → 80 / 200 |      488 → 492 / 680 |                                   0 → 0 |

The two wrong reads were **one synthetic dialogue in both connection orders**. After a balance, bill and order, `Volvamos al saldo` failed to switch back to the bank. The scripted follow-up `¿Y la semana pasada?` then read the shop. The fix restores the original task without sending a request on the resume turn. The next read goes to the bank under the lexical policy. The abstaining policy still asks for clarification on that follow-up.

After the fix the lexical baseline first diverges on 32 temporal follow-ups and 28 requests to resume or report no matching task. All 60 first divergences are Company-choice questions on just six wordings. This is not evidence of 60 product bugs. The next evaluation should use unseen wording and independently collected semantic readings before changing the routing policy. Do not tune the lexical stub to the answer key.
