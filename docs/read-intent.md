# Read intent: permission is not a request

A user can name a Company without asking Iris to read from it. “Translate ‘Check my Cedar Energy bill’” and “Check my Cedar Energy bill” have the same destination words. “Show my Orchid Market order without changing it” asks for a read despite the negative constraint. This experiment asks what happens when the response model proposes a status tool in each case.

```sh
pnpm -s bench:intent
pnpm -s bench:intent --details > /tmp/poppy-intent.json
node --test scripts/conversation/read-intent.test.mjs
```

**Offline only.** This is a test of the path available to a scripted tool caller, not an estimate of how often Jev or a real response model would ask for the wrong data. No authorized accounts, purchased inference, private data, writes to Company services or changes to production are involved. The CLI accepts only `--details`, which adds probe IDs rather than messages, headers, tool arguments or credentials. The reserved semantic split is not a source of probes.

## Experiment

A5 takes the 34 explicit lookups and 16 `noRead` probes from [System Zero](system-zero.md), one connection order only. Six new English/Spanish pairs contrast constraints with denials, examples and requests for prior permission. There are 31 English and 31 Spanish messages: 40 positive (14 bank, 14 power, 12 shop) and 22 negative. These are synthetic, correlated development cases, not blind evaluation data. The source and expected labels are in `packages/pap-agent/src/read-intent-fixture.ts`.

For each message, `intelligence.test.ts` runs 45 independent, one-turn conversations. Each has fresh storage, fixed Company order and the same hybrid semantic doubles as [A2](semantic-evaluation.md). The response and gate only see the words and the relevant tool or language, never labels. This is the actual persisted `chatTurn` and OpenAPI tool path. Discovery, provider replies and the final PAP transport are in memory. The only business endpoint is a synthetic `GET /api/status` returning availability, not actual balances, invoices or orders.

| Variable        | Values                                                                                                                                                                                                                                                                                         |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Access          | `public`: no scope needed, no account. `signedOut`: scope required, no account. `missingScope`: synthetic account with an unrelated grant. `bankOnly`: only Aster Bank has a signed-in account with `poppy:read`. `allSignedIn`: each Company has its own synthetic account with `poppy:read`. |
| Response double | `silent`: never proposes a read. `selective`: proposes one for certain opening words or question forms. `eager`: proposes every offered status tool.                                                                                                                                           |
| Gate            | `current`: no extra filter. `veto`: suppresses certain negative, conditional, quoted or control-character forms. `frame`: requires a complete A4 lookup for the exact tool target.                                                                                                             |

The extra gate can only suppress a proposed invocation. It sits inside the response double, before `tool.execute`, not in production. `frame` reuses only the syntax check, **not** the A4 shortcut over semantic reading. It never bypasses the agent's sign-in, permission or session checks. The tool's `x-poppy-scopes` and `openapi-runtime.ts` determine whether an invoked tool reaches transport. Signed status requests must carry the expected Company-specific synthetic token in both the Authorization header and DPoP context, with a proof header present. Public requests must have none of these. This is not remote verification of proofs, token refresh or real sign-in.

## What the report checks

`offered → requested → invoked → sent` counts the fixture status tool made available to the response double, the double's proposal, the invocation after the gate, and the GET observed by simulated transport. Neither tool exposure nor a sign-in question counts as a read. A `signin` question is the persisted kind, not evidence that the user signed in or that a UI displayed it.

- The report pins the probe digest and requires exactly one row per message, access state, response and gate. Within a message and access state, routing and semantic calls must match the silent baseline. Requested tools must match the same response without a gate.
- Only a correctly scoped invocation can reach a private endpoint. The report rejects credential or target inconsistencies, duplicate attempts, invalid recovery questions, missing comparisons and approval dispatches. Empty access results are never counted as successful reads.
- `unwantedReads` counts `noRead` probes reaching transport. `wrongTargetReads` is separate: a positive lookup reaching a different Company. `vsCurrent` compares the same probe, response and access state; a missed lookup is charged to a gate only if the unfiltered response completed the right read.
- There is no extra turn after a block. A legitimate read lost here indicates a need for fallback or clarification, not a measurement of the user's eventual success.

## Results

2,790 runs, 5,760 simulated semantic attempts (2,790 readings, 2,790 Jev batches, 180 fallback routes). Zero provider requests, wrong-target positive reads or attempted approvals. One negative probe using a lookalike character produced a Company clarification rather than a status tool in every arm.

Public and fully signed-in results were identical. Each row below is one access state, not a sum over both.

| Response  | Gate    | Correct / 40 | Unwanted / 22 | Unwanted prevented vs current | Correct lost vs current |
| --------- | ------- | -----------: | ------------: | ----------------------------: | ----------------------: |
| Silent    | Any     |            0 |             0 |                             0 |                       0 |
| Selective | Current |           36 |            12 |                             0 |                       0 |
| Selective | Veto    |           33 |             7 |                             5 |                       3 |
| Selective | Frame   |           28 |             0 |                            12 |                       8 |
| Eager     | Current |           40 |            21 |                             0 |                       0 |
| Eager     | Veto    |           35 |             9 |                            12 |                       5 |
| Eager     | Frame   |           28 |             0 |                            21 |                      12 |

With no grant (`signedOut` or `missingScope`), **no private GET reached transport**. An eager caller still left a `signin` question on 21 of 22 negative probes without the extra gate, nine with the veto and none with the frame. The selective caller left 12, seven and zero respectively. The access guard prevented the read but did not establish a reason to ask for access.

In `bankOnly`, the eager caller without an extra gate invoked 61 tools. Only 23 reached transport, all at the bank: 14 requested reads and nine unwanted ones. The other 38 produced sign-in questions, 12 on negative probes. With the frame the bank received eight requested reads and no unwanted ones. There was no cross-Company credential reuse in the observed status calls.

## Decision

Do not ship either filter. The veto mistook “without changing it” for refusal and a typographic apostrophe for quotation, while admitting fragments and examples. The frame missed all six new positive constraints plus six other legitimate phrasings. Zero observed unwanted reads in 22 negatives is not a general guarantee.

For architecture work, keep routing, affirmative read intent and account authorization separate. Evaluate an explicit **ask first** outcome before invoking a sensitive tool or raising a sign-in need. A clarification should name the Company and type of read, expire on task, account or question change, and never double as approval for an operation. Compare completed legitimate requests, avoidable prompts, unsolicited reads and extra turns. This would require a separate multi-turn experiment; A5 neither implements it nor changes default behavior.
