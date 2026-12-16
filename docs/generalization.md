# Offline Generalization Benchmark

Run `pnpm -s bench:generalization` with the workspace dependencies already installed. It takes no arguments and has no live mode. Standard output is one JSON document. On a failed assertion, subprocess failure, or missing/invalid report, the command exits nonzero with `passed: false`. For assertion details, run the replay directly:

```sh
export OPENAI_API_KEY='' TYPESAFE_API_KEY='' NEXT_TELEMETRY_DISABLED=1
pnpm --filter @poppy-lab/pap-agent exec vitest run src/generalization.test.ts --maxWorkers=1
```

## What this measures

Four persisted conversations use invented `.invalid` participants outside the deployment catalog. Their protected OpenAPI reads cover insurance, healthcare, logistics, retail, banking, utilities, education, government, hospitality, airlines, and telecom. Inputs span English, Spanish, Chinese, Japanese, Arabic, Hindi, Portuguese, Russian, German, French, and Korean. This is coverage across the suite, not a language-by-sector grid. Languages outside the runtime's built-in reply locales are passed through as user text; the script uses the model contract's `other` reading for those languages.

The benchmark runs the real chat routing, task memory, multi-Company tool dispatch, native admission, and account sign-out code with in-memory storage. It substitutes the model adapter and the Company discovery/request boundaries. Model choices are scripted per turn, not inferred from keywords, sector labels, or language labels. The replay checks the real tool invocations and Company requests rather than crediting a scripted choice as a successful read. It verifies:

- A switch in task focus matches the Company actually read, and reads use that Company's credential. A retail refund and a bank deposit can be checked together, without contacting the third connected service.
- An ambiguous resume does not pick one of two suspended tasks. An explicit previous-task resume is local, and the next routing request sees the restored context. An unresolved non-Latin reference opens a Company-choice question without Company contact.
- A local draft invokes only the scripted draft tool and sends nothing. Real sign-out sends exactly the fixture refresh-token revocation; afterward, the stale disclosure ticket and read selection fail before model use or Company contact. The blocked reply does not contain the draft's synthetic payload canary.

The report lists observed model stages, offered and invoked tools, Company contacts (including discovery and metadata), and persisted focus and question state per turn. Contact arrays are sorted for stable output and retain duplicates; they are not timelines. Read order is checked before sorting. Credentials, prompts, payloads, generated IDs, and timings are not emitted. Unexpected model requests, transport paths, raw fetches, or approval dispatches fail the replay, even if the runtime catches their errors.

## Limits

This is a regression benchmark for runtime invariants, **not** evidence of model accuracy, translation quality, free-form reference resolution, sector-specific protocol support, or arbitrary data-loss prevention. The fixture seeds connections and synthetic grants instead of exercising discovery over HTTP, OAuth sign-in, real credential issuance, or provider adapters. The disclosure check covers an existing local draft whose account was revoked, not all consent or disclosure paths.
