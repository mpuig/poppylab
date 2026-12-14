# Conversation observability

The agent can report counts and latency distributions without logging what anyone said. Collection is **off by default**. There is no public metrics endpoint, browser upload, background job or new storage table. Metrics are diagnostic only. They cannot authorize an action, prove delivery, or replace an operation receipt.

## Collect and inspect

For Playground on Node, set `POPPY_CONVERSATION_METRICS=true` on the server process. On Cloudflare set the same Worker variable on Lab, not a `NEXT_PUBLIC_` variable. Omit it or set it to `false` to stop new collection. This does not remove existing host logs. Apply access controls and short retention to the log destination: infrastructure can associate a sample with a request even though the sample contains no identifiers.

The host emits one JSON line per observation, for example:

```json
{ "schema": "poppy.conversation.v1", "metric": "system_one.defer", "ms": 175 }
```

From the repository root, try a local browser scenario with the scripted model and no Jev key:

```sh
POPPY_CONVERSATION_METRICS=true pnpm --dir apps/playground e2e scenario.e2e
pnpm -s metrics:conversation < apps/playground/test-results/servers/playground.log
```

For other runs, pass newline-delimited JSON messages to `pnpm -s metrics:conversation`. Extract the message field first if the log service adds an envelope. Do not share raw server logs. The offline reader ignores unrelated lines and unknown labels. It outputs `metrics` and `rates` and does not retain the input. No events means an empty metrics object, not evidence that everything worked.

Other hosts can provide `observe(sample)` in `configureAgentRuntime`. `ConversationObservation` and the allowed names and buckets are exported by `@poppy-lab/pap-agent/conversation-metrics`. The sink is selected per request. Keep it cheap: synchronous work delays the caller. The agent catches exporter errors and never waits for promises, retries exports or queues work. A host that needs guaranteed delivery must provide it separately. Never enrich these samples with prompts, company names, user or session IDs, model output, tool names, arguments, errors or receipts.

## Reading the report

Counts are occurrences, not unique users or sessions. Timed series include `timed` and nearest-rank `p50Ms`, `p95Ms` and `p99Ms`. These are upper edges of fixed buckets; `120000` includes all larger values. Compare the same deployment, channel and workload over similar windows. Do not add nested timings or subtract their percentiles. The server uses its local monotonic clock; Workers clocks may not advance during CPU-only work.

| Series                             | Boundary                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `system_one.*`                     | One attempted semantic route. `company` and `none` are decisions. `defer` is an unusable or inconclusive answer, `unavailable` a missing response or error, and `timeout` the local deadline. `routingFallback` is the last three divided by all attempts. Skipped or disabled checks contribute nothing.                                                                                                                                                                                             |
| `system_two.*`                     | One logical answer, short question or memory summary call, including tools, retries and recovery. A thrown error has its own `_error` series. A fallback sentence can still be a returned answer.                                                                                                                                                                                                                                                                                                     |
| `tool.*`, `recovery.*`             | Tool execution and serialization, not business success. Count attempts to continue a stalled answer, answer from existing evidence, recheck or switch from streaming to a whole answer. `empty` counts recoveries without new text; `tool_timeout` is a provider timeout after a tool step.                                                                                                                                                                                                           |
| `turn.*`                           | `chatTurn` through save, classified by status (success, 4xx refusal or 5xx/exception). Does not include HTTP setup or direct account endpoints.                                                                                                                                                                                                                                                                                                                                                       |
| `first_text.*`, `stream.cancelled` | First non-empty message delta enqueued by the SSE producer, or first text available as a whole chat answer. Includes leading agent lines. Not client rendering time. Reader cancellation is separate from model cancellation.                                                                                                                                                                                                                                                                         |
| `storage.*`                        | Busy acquisitions, rejected authorization guards, read/save/reset conflicts, checkpoint or save CAS retries, successful merge writes, size failures and failed saves. These are not all backend reads and writes.                                                                                                                                                                                                                                                                                     |
| `operation.*`                      | A verified `checkpoint` precedes transport and does not count as an uncertain result. `blocked` indicates an authority fence. `uncertain` is an unresolved first attempt; `retry` counts a retry entering dispatch and `retry_*` its observed result. `settled_done` and `settled_not_done` are user reports, not Company confirmation. `outcome_unsaved` flags a save error with a succeeded or uncertain outcome. These are observations before or during persistence, not a durable backlog gauge. |

## Voice

Enable **Measure turns locally** in Voice, run the desired modes, then **Download JSON** before disabling measurement. The existing [Voice capture](../apps/voice-demo/README.md) keeps at most 500 turns in memory, with no text or audio. Read the compact v1 download directly:

```sh
pnpm -s metrics:conversation < voice-lab-turns.json
```

`voice.vad`, `voice.jev` and `voice.parallel` are separate series. `first_audio` measures speech stop to a matching output buffer start, not sound at the ear. `first_text` uses the first matching assistant transcript delta or completed transcript. Missing events are not zero latency. Compare counts with `turn`. A spoken interruption or Stop during playback belongs to the interrupted turn. `cancelled` requires a matching Realtime cancellation acknowledgement; it is not inferred from local muting. Counts are per affected turn, including tool continuations.

`system_one` times the completed turn-end check only. `gate` also includes transcript wait and any remaining hold. A `hold` is a valid low score, not an unavailable classifier. `jevGateUnavailable` and `parallelGateUnavailable` count `unavailable`, `timeout` and `no_transcript` over those plus `complete` and `hold`. Superseded checks without a verdict are `cancelled` under `verdict` and excluded. A serial gate can release on the deadline; parallel speech can start before classification and `tools_blocked` records refusal at the tool boundary. No approval phrases or scores are exported. Older v1 files lack the optional fields. A rate is `null` when the denominator is zero.
