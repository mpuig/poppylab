# Offline Generalization Benchmark

Run `pnpm -s bench:generalization` with the workspace dependencies already installed. It takes no arguments and has no live mode. Standard output is one JSON document. On a failed assertion, subprocess failure, or missing/invalid report, the command exits nonzero with `passed: false`. For assertion details, run the replay directly:

```sh
export OPENAI_API_KEY='' TYPESAFE_API_KEY='' NEXT_TELEMETRY_DISABLED=1
pnpm --filter @poppy-lab/pap-agent exec vitest run src/generalization.test.ts --maxWorkers=1
```

For a matched comparison of Current and Native Direct, see the [paired evaluation protocol](direct-evaluation.md). `pnpm -s bench:direct --plan` verifies the frozen files without running either arm. `pnpm -s bench:direct` replays both arms offline. A nonzero exit with paired counts means the parity gate failed; an error without counts means the replay or its evidence could not be verified. Neither measures model comprehension.

## Paired baseline (Direct v1)

Frozen inputs and criteria: `c946ef02`. Runtime: `d990e09c`. The offline replay returned exit 1 with complete evidence: all six pairs were Native-only exact. No protected read was extra, missing, repeated or attributed to the wrong service. No writes or unrecognized effects were observed. The table counts scripted host outcomes, not provider requests.

| Outcome             | Current | Native Direct |
| ------------------- | ------: | ------------: |
| Selected reads      |   18/18 |         18/18 |
| Local recall        |   12/12 |         12/12 |
| Local hypothetical  |     0/6 |           6/6 |
| Exact turns         |   30/36 |         36/36 |
| Exact dialogues     |     0/6 |           6/6 |
| Logical model calls |      84 |            36 |

All six misses replicate the **same** turn-four condition. The scripted reading classifies a hypothetical as `request` (neither a note nor a question about prior dialogue), while routing says `none`. In `routing.ts`, a request prevents that result from being accepted as local. Current safely asks which service instead of producing the scripted answer. Native has no such preliminary decision. These were successful HTTP responses but not successful task answers. The unit test allows this bounded clarification as safe behavior; the comparative gate counts it as a miss. Do not relax the routing guard based on these cases alone: a mistaken `none` on an actual service request is a different risk.

Both arms receive explicit service selection on every read. The model doubles know the target operation and recall subject. They obtain values from actual fixture reads and prior messages, but produce scripted text, not translations. This does not demonstrate autonomous routing, multilingual understanding, useful hypothetical advice, production savings or grounds for deleting Current. The next independent test is stratum B in the protocol, not a rerun with revised expectations.

## Convergence replay (Direct v1)

With the same frozen protocol, inputs and scorer, both arms now complete 36/36 turns and 6/6 dialogues, with no extra or missed reads and no writes. Current makes 90 logical model calls instead of 84 because it now generates the six previously missing answers. Native Direct still makes 36. No provider requests were made.

A request is not by itself a service target. An explicit `none` without contradictory target or decision evidence allows a local answer; `unsure` still requires the ordinary fallbacks. An incorrect `none` for an unnamed service request can now produce a local answer instead of clarification. The local path exposes no Company tools, but that does not guarantee the answer is correct or current. This replay verifies the fix against known cases, not independent model performance.

## What this measures

Four persisted conversations use invented `.invalid` participants outside the deployment catalog. Their protected OpenAPI reads cover insurance, healthcare, logistics, retail, banking, utilities, education, government, hospitality, airlines, and telecom. Inputs span English, Spanish, Chinese, Japanese, Arabic, Hindi, Portuguese, Russian, German, French, and Korean. This is coverage across the suite, not a language-by-sector grid. Languages outside the runtime's built-in reply locales are passed through as user text; the script uses the model contract's `other` reading for those languages.

The benchmark runs the real chat routing, task memory, multi-Company tool dispatch, native admission, and account sign-out code with in-memory storage. It substitutes the model adapter and the Company discovery/request boundaries. Model choices are scripted per turn, not inferred from keywords, sector labels, or language labels. The replay checks the real tool invocations and Company requests rather than crediting a scripted choice as a successful read. It verifies:

- A switch in task focus matches the Company actually read, and reads use that Company's credential. A retail refund and a bank deposit can be checked together, without contacting the third connected service.
- An ambiguous resume does not pick one of two suspended tasks. An explicit previous-task resume is local, and the next routing request sees the restored context. An unresolved non-Latin reference opens a Company-choice question without Company contact.
- A local draft invokes only the scripted draft tool and sends nothing. Real sign-out sends exactly the fixture refresh-token revocation; afterward, the stale disclosure ticket and read selection fail before model use or Company contact. The blocked reply does not contain the draft's synthetic payload canary.

The report lists observed model stages, offered and invoked tools, Company contacts (including discovery and metadata), and persisted focus and question state per turn. Contact arrays are sorted for stable output and retain duplicates; they are not timelines. Read order is checked before sorting. Credentials, prompts, payloads, generated IDs, and timings are not emitted. Unexpected model requests, transport paths, raw fetches, or approval dispatches fail the replay, even if the runtime catches their errors.

## Limits

This is a regression benchmark for runtime invariants, **not** evidence of model accuracy, translation quality, free-form reference resolution, sector-specific protocol support, or arbitrary data-loss prevention. The fixture seeds connections and synthetic grants instead of exercising discovery over HTTP, OAuth sign-in, real credential issuance, or provider adapters. The disclosure check covers an existing local draft whose account was revoked, not all consent or disclosure paths.
