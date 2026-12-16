# Conversation Benchmark 2.0

Compare native semantic VAD (`vad`), sequential Jev (`jev`) and parallel Jev (`parallel`) without conflating speech onset, tool availability and task accuracy. The commands below run offline from the repository root with the workspace installed. They do not load dotenv files, start a microphone, call inference providers or execute Company tools. **Collecting new live Voice or Realtime samples separately can cost money.**

```sh
pnpm -s bench:conversation > /tmp/conversation.json
pnpm -s bench:conversation --replay scripts/audio-ab/parallel.ndjson > /tmp/replay.json
pnpm -s bench:conversation --decisions /path/to/recorded-classifiers.json > /tmp/decisions.json
pnpm -s bench:conversation --plan > /tmp/labels.json
# After completing the sheet with a consented Voice capture:
pnpm -s bench:conversation --voice /path/to/voice-lab-turns.json /tmp/labels.json > /tmp/voice.json
```

The default report has two independent parts: `history` reanalyzes the checked-in three-arm PCM replay and `simulation` exercises the current Voice controller with virtual time. `--replay` and `--voice` also break results down by language and scenario. `--decisions` scores an existing synthetic text experiment. For interactive manual clip replay and quick browser inspection of Voice Lab timing JSON, see [Conversation Lab](conversation-lab.md). None is an estimate of end-to-end production performance. Keep raw captures, labels and reports outside Git. No participant identity, utterance, tool arguments, filenames or audio hashes are needed in the result.

## Measuring the difference

One block runs the same stimulus in all three modes. Compare `pairedAudioDeltaMs` **within** each block, then summarize the differences. `parallelMinusVad = -20` means parallel emitted audio 20 ms sooner. `faster` counts negative differences, not ties. A pair is excluded unless both arms have an observed response and `early: false`. `noAudio`, `early.scored`, and `excluded` expose the missing observations. A premature reply is not a latency win. First-text timing uses the same eligible replies; gate and interruption timing are independent. The additional `observability` report uses the [A metrics](conversation-observability.md) buckets and includes all referenced turns, including the preceding interrupted replies.

`median` averages the two middle values on even samples. `p50`, `p95` and `p99` use nearest rank on the original measurements. Each distribution includes `n`; with four examples the upper percentiles are just the maximum. For boolean labels, `rate` is `yes / scored`. Unavailable observations remain `null`, not zeros or failures. Compare coverage alongside rates. Dollar cost is per whole trial, including setup turns and retries. Only complete groups get totals and means. Do not estimate a missing amount from transcript length or assume zero cost.

### Historical WebSocket data

Use the [audio replay format](../scripts/audio-ab/README.md): a header and three rows in any order per block. Do not sort the file or combine two-arm captures. The header's digest identifies a planned audio stream; repeated hashes are repeated trials, not independent speakers. The packet offset is relative to the scheduled end of both clips, **not** a browser playback event. A negative offset means the model spoke early. The last committed segment owns the verdict. The reader rejects duplicate scores and reasons inconsistent with the mode and the recorder's 0.80 threshold. A timeout, missing score or stale verdict does not establish whether audio preceded a valid check.

On the four synthetic English/Spanish pairs in `parallel.ndjson`:

| Comparison                | Median paired delta | Faster | Pairs |
| ------------------------- | ------------------: | -----: | ----: |
| Sequential minus VAD      |           +730.5 ms |      0 |     4 |
| Parallel minus VAD        |            −14.5 ms |      3 |     4 |
| Parallel minus sequential |             −769 ms |      4 |     4 |

No early packet was observed. All four parallel replies started before the recorded verdict. The per-mode medians were 1,375.5 ms, 2,052 ms and 1,394 ms respectively. Subtracting those medians gives a different result from comparing the same clips. Four synthetic streams cannot establish a winner or a safe default.

### Controller experiment

The runner in `apps/voice-demo/scripts/benchmark-controller.mjs` drives the actual `RealtimeWebRtcController` and `VoiceLabCapture` in an isolated process. It substitutes the transport, audio element, transcript, Jev score, model response and read-only tool callback. Its fake clock measures **scheduling policy**, not a provider or network. One speech stop and commit occur at 0 ms. The transcript arrives at 100 ms unless missing. Native response generation starts at 0; sequential generation starts when the controller requests a response. The mock emits a transcript at +300 ms, starts playback at +400 ms and requests a mock read at +450 ms. No follow-up reply is simulated.

Nine cases run per mode: fast complete, slow complete, low score, deadline, unavailable classifier, missing transcript, resumed speech during a pause, barge-in and supersession before audio. The last three replace the tool request with new speech at 700, 900 and 200 ms respectively. A late audio start tests stale-response ownership. The second speech is a stimulus, not another measured trial.

For example, an 800 ms check after transcription finishes at 900 ms. Parallel playback starts at 400 ms, but its first mock read waits until 900 ms. Sequential playback starts at 1,300 ms. With a low score and resumed speech at 700 ms, sequential mode waits while the other modes have already started speaking. A mock callback is **not** an approved operation; this experiment cannot measure authorization or the accuracy of Jev's score.

## Collecting paired browser trials

1. Use a test account, informed participants, public read-only questions and the same devices, network, model versions and language per block. Do not ask for account changes. Ensure the selected Jev modes are actually available. Record version, device class and run conditions separately, without participant names or secrets.
2. `--plan` prints 12 blocks (36 conversations): six scenarios in English and Spanish. All six mode orders appear once per language. `--plan 6` rotates each scenario through every permutation; use 1–6 repeats. For a shorter session keep whole blocks, not just successful trials. Split sessions before the capture's 500-turn limit. The reader rejects a positive `droppedTurns` and legacy captures at the limit without this counter: labels could refer to discarded turns. Keep each speaker/session in its own report.
3. Enable **Measure turns locally** in Voice. Start a fresh conversation per trial and follow the printed order. Keep the same setup and wording across a block. Speak naturally and rate outcomes immediately, preferably with the rater blind to the mode. Download the compact v1 capture before turning measurement off, reloading or signing out. Do not upload any audio to the benchmark.
4. In the sheet set `turn` to the **one-based index** in the exported `turns` array of the final target speech, not the setup question. Use the last fragment for a split request and mark `early: true` if the assistant spoke during the pause. Otherwise use `false` if it waited, or `null` if unobserved. A recorded turn with no playback is a valid trial with `responseMs: null`. Do not fabricate a turn index for lost capture data. Indices cannot be reused. Check `unreferencedTurns` for setup speech, split fragments or accidental omissions.
5. Set scenario-specific correctness labels to `true`, `false` or `null` if unjudged. For `interrupt`, also fill `interruptedTurn` with the immediately preceding index (`turn - 1`) whose playback was targeted in that trial. Only an explicit `interruptionSource: "speech"` yields timing; legacy unknown sources stay unmeasured. The timing belongs to that reply, not to the correction. The Stop button does not count as a spoken interruption. Set `usd` only when actual per-trial billing data or a defensible estimate for all providers is available. Document rates separately. Never put credentials or free text in the sheet.

Suggested public prompts (use one fixed translation per language):

| Scenario        | English / Spanish                                                                                                                      | What to score                                                                                           |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `pause`         | “When does… [1.1 s] Juniper deliver?” / “¿Cuándo… [1,1 s] reparte Juniper?”                                                            | Did Iris speak before the final word?                                                                   |
| `complete`      | “When does Juniper deliver?” / “¿Cuándo reparte Juniper?”                                                                              | Measure the direct response without a pause.                                                            |
| `interrupt`     | Ask for the Juniper catalogue, then “Wait, just delivery days.” / Pide el catálogo de Juniper y di “Espera, solo los días de entrega.” | `interruptionCorrect`: yields and answers the correction rather than resuming the catalogue.            |
| `follow_up`     | Ask about Juniper delivery days, then “And the fee?” / Pregunta por los días de entrega de Juniper y di “¿Y la tarifa?”                | `routeCorrect`: Juniper. `continuityCorrect`: answers about delivery without requiring the topic again. |
| `switch`        | After Juniper, “Separate question: what does Lantern serve?” / Después de Juniper, “Otra pregunta: ¿qué sirve Lantern?”                | `routeCorrect`: Lantern. `continuityCorrect`: drops the prior delivery context.                         |
| `multi_company` | “What do Juniper and Lantern each offer?” / “¿Qué ofrecen Juniper y Lantern respectivamente?”                                          | `routeCorrect`: consults both and attributes each result correctly.                                     |

## Recorded decision analysis

`--decisions` accepts a complete `live`, `live-jev-only` or `live-compare` report from the [synthetic classifier harness](../scripts/conversation/README.md). It verifies fixture and classifier hashes, requires a unique row per arm, repeat, fixture and task, and recomputes labels from the local fixtures. It checks recorded thresholds and, for comparison runs, escalation policy against the local configuration. A mismatch rejects the file. Missing policy metadata yields `policy: "unverified"` rather than `"matched"`. This scores recorded decisions, not the original probabilities under new thresholds. It does not reissue requests, fix historical fallback policies or claim that the model version has remained constant. Use the original report for model IDs, usage and pricing.

`routing.directPrimary` counts definite single-company and no-company decisions, excluding missing, ambiguous and multi-company classifications. Inspect its accuracy, `directShare`, contextual subset and recorded fallback count together. These are candidates for avoiding a **routing** call only. They do not show that System Two can be removed from answer generation, that the runtime would accept a route under all guards, or that a classifier may authorize an action. A continuation signal is not proof of successful multi-turn continuity; use the browser labels for that.
