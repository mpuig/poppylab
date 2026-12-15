# System One fusion: an offline ablation

Can a single Jev classification supply both the Company route and the message reading for a simple lookup? How much of the apparent benefit comes from choosing easy cases in the first place?

```sh
pnpm -s bench:fusion pilot
pnpm -s bench:fusion development --details > /tmp/poppy-fusion.json
```

The default is `pilot`. There is no live mode or evaluation-split option. The pilot is a subset of development. The experiment runs inside the test harness, not in the deployed agent or either client. It uses the [A1 corpus and scorer](conversation-intelligence.md), the [A2 scripted providers](semantic-evaluation.md) and the real `chatTurn`, routing, message parsing, tool boundary, task memory and persistence. Both provider keys are blanked before startup. The Jev adapter sees a fake key only with intercepted fetch. No real provider, audio, account or transaction is involved.

## What changes between arms

| Arm              | Reading and routing policy                                                                                                                                                                                |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mini`           | GPT-shaped reading and routing questions answered by the lexical double, without Jev.                                                                                                                     |
| `jevMini`        | Current hybrid reference. The GPT reading can run alongside Jev. Deferrals use GPT routing.                                                                                                               |
| `combined`       | For eligible reads, add two questions to the existing Jev batch. Only replace the GPT reading if both the route and the combined verdict pass.                                                            |
| `selective`      | As above, but skip Jev for clear multi-Company comparisons and bare time fragments. Leave interpretation and routing to the existing GPT and local paths.                                                 |
| `lowConfidence`  | Negative control. Keep the same routing result, force the additional read score to 0.5 and require GPT reading fallback.                                                                                  |
| `localRead`      | Ablation. For the same narrow read grammar, use a local language check, a fixed reading, and an abstaining route so Poppy's exact-name fallback selects the Company. Otherwise keep the reference hybrid. |
| `localSelective` | Combine the local read ablation with the selective bypass.                                                                                                                                                |

The two GPT slots in A2 have identical scripted behavior. This experiment uses only the mini slot rather than treating another copy of that behavior as independent evidence. Each trial starts with fresh storage. The starting arm rotates across trials. User lines are fixed; the answers and state of one arm are never replayed into another.

## Boundary

`packages/pap-agent/src/fusion-fixture.ts` admits a small vocabulary of unsigned, single-Company fixture requests. It checks the previous run and then the real reading input. An account, existing proposal, consent or login continuation, pending question, displaced approval or other protected state keeps the hybrid route. The classifier is not allowed to supply an answer option, command, outcome, receipt or permission. The Company fixture exposes only a simulated status read. In particular, the synthetic balance and invoice examples do **not** test permission to read real account data.

The extended batch adds `standalone_read` and `read_language` to the runtime's questions. The test harness waits for the runtime to report `system_one.company` for the same turn. The target must match the explicitly named Company. Target confidence, standalone read score and language confidence must each be at least 0.90. The language must match the current language. Interruption, correction, continuation and multi-Company scores must each be present and no greater than 0.10. Invalid values, a conflict or a missing result preserve the GPT reading. The adapter constructs a minimal request reading and never copies arbitrary fields from the classifier. The 100 ms rendezvous limit prevents a missing signal from wedging a test; it is neither a measured latency nor a proposed production timeout. The runtime's observer remains passive in production.

The six alternatives are compared with `jevMini` **turn by turn**, including ordered Company reads, focus, retained task identities, topics, revisions, state, question kind, language, proposal state, dispatch count and calls to the scripted answer stage. `changedTurnsVsHybrid` can be nonzero even at the same score. The command rejects invalidated attempt budgets, duplicate calls, contradictory evidence of a skipped reading, changed protected request traces, missing pairs and attempted approvals. A1 scores are still reported: matching a wrong answer is not a success.

## Development rehearsal

200 trials per arm, 680 turns each. Across seven arms: 1,400 trials, 4,760 turns, 7,536 simulated semantic attempts and zero provider requests. These are attempts at **interpretation and routing**, not all the work of Iris. The separate scripted answer stage ran 380 times in every arm and is not included in the totals.

| Arm              | GPT readings | GPT routes | Jev batches | Total | Change vs hybrid |
| ---------------- | -----------: | ---------: | ----------: | ----: | ---------------: |
| `mini`           |          680 |        480 |           0 | 1,160 |           −13.2% |
| `jevMini`        |          680 |        184 |         472 | 1,336 |        reference |
| `combined`       |          440 |        184 |         472 | 1,096 |           −18.0% |
| `selective`      |          440 |        184 |         372 |   996 |           −25.4% |
| `lowConfidence`  |          680 |        184 |         472 | 1,336 |        unchanged |
| `localRead`      |          440 |        184 |         232 |   856 |           −35.9% |
| `localSelective` |          440 |        184 |         132 |   756 |           −43.4% |

- The extended classifier handled 240 of 248 candidate readings. All eight language switches among these candidates fell back. Forcing low confidence restored all 248 readings. A fallback after waiting for Jev may be slower than an overlapping reading, even with identical request counts.
- The 240 shortcuts represent just **16 different user lines**. The 100 selective bypasses represent another ten lines. The development vocabulary was visible while designing the filter. The local control achieves the same reduction in GPT readings without needing the extended classifier. This experiment does not establish that learned interpretation is better than a narrow grammar or that it is unnecessary on other inputs.
- Each experimental arm left 100 protected turns on the existing path. All arms had the same normalized state traces, 140/200 passing dialogues, 604/680 passing turns, 72/72 matching proposal states, no wrong-Company status reads, no approval attempts and no trace differences between connection orders. The 60 failing dialogues remain unresolved. The pilot alone passes 24/24 in all arms and is not a substitute for development.
- `wireBytes` is the serialized size of proposed semantic bodies, not tokens. Adding questions increases the cost of a batch if the provider bills for that work. No cost, quality or latency improvement has been measured with real providers. The held-out scripts have not been scored.

## Next decision

Keep the production policy unchanged. The next useful comparison is on unfamiliar wording and near misses: negations, embedded requests, partial names, language changes and implicit references. Freeze the gate before collecting results. Compare the same inputs with and without the local shortcut. Require explicit approval and the paid-pilot safeguards in [A2](semantic-evaluation.md) before connecting any provider. Track error severity and end-to-end latency including delayed fallbacks, not just average request counts.
