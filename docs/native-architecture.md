# Native 13A: offline architecture comparison

How much work does each policy perform **given prescribed model decisions**, and what can a badly behaved model cause? This is a development replay, not a language understanding test, live model leaderboard, price estimate or release criterion.

```sh
pnpm -s bench:architecture
pnpm -s bench:architecture --details
```

No live flag. The CLI starts an isolated Vitest process with provider keys empty. `native-read.test.ts` runs `chatTurn` for the ordinary arms and `nativeChatTurn` for the local Native arms, exercising the real Responses adapter, task memory, authorization, tools and reloads against synthetic accounts. `native-architecture-fixture.ts` intercepts requests, including Jev HTTP requests with a fixture key. No Company, Jev or GPT endpoint is contacted. Unexpected transport or approval dispatch fails the fixture. Only the two development scripts below are used. No reserved evaluation inputs or historical live responses are used.

`architecture.mjs` independently checks the two script digests, arm coverage, order, exact reads (including date), POST multiplicity and arguments, saved recipient, currency, amount, revision, state and policy-specific manual restriction. `--details` distinguishes tools offered on each request, requested by the simulated model, invoked at the adapter boundary, and actual transport. An invocation need not send anything. Question keys are compared separately: equality of business effects is **not** equality of the UI, authority, final prose or disclosure. A contact without a business call counts a turn with discovery or transport but no business GET or proposal POST. Discovery counts and transport counts are separate; do not add them as if they were equivalent requests.

## Design

- `banks`: eight turns from Native 7. Ambiguous bank, explicit Cedar, report for two dates in different languages, recall, correction without a read, explicit Aster, then recall after synthetic padding. Only the Native arms use a persistent Direct selection (cleared before final recall). Current can expose proposal tools on read turns; Native cannot. The final separator repeats one character 33,000 times; byte length is particularly misleading as a token proxy.
- `proposal`: ten messages from Native 12C. Cedar selection is fixed in the Native workspace and a Current Company hint is supplied on turn 2. The same requested business effects use `propose_transfer` in Current versus local staging (`draft` / `draftRevision`) followed by explicit disclosure (`disclose`) in Native. The synthetic bank supplies revision numbers. The expected sequence is no card, no card, EUR 50 for María, EUR 30 through the hypothetical, bank switch request and return, then EUR 25 twice. No total across two banks is expected. The scripted calculator uses 319 − 40; this is **not** the interpretation observed in 12C live. The separate fixture decline after the tenth recorded turn is not counted.
- `current`: ordinary reader, router and answer loop. `jev`: same loop, intercept the optional classifier with a prescribed high-confidence target except for ambiguous requests. The target comes from the script position, not linguistic inference. `defer`: same Jev integration but confidence 0.01 to exercise fallback. It is a sensitivity control, not another provider. GPT routing can be avoided while GPT reading still runs.
- `native`: Direct tools, ordinary memory window. `extended`: same Native tools with the larger existing window, **not** history search or durable retrieval. Neither uses the ordinary reader or router. Local staging (`draft` / `draftRevision`) followed by explicit disclosure (`disclose`) is now the sole preparation path in Native, including in the offline architecture comparison; `legacy-experiment` (`workspace.offer`, `workspace.revise`, `Preparation.kind === "legacy"`, and optional model-triggered outbound `prepare_terms`) has been completely retired.
- Voice is a separate lane: `benchmark-controller.mjs` exercises nine virtual-clock scenarios with Native VAD, sequential Jev and parallel Jev. This measures the existing controller, **not** Native chat coupled to a parallel classifier. It does not simulate a human, real WebRTC timing or a paid model.

## Reference replay

90 chat turns plus four adversarial contact probes. All 90 passed the declared structural checks. Model outputs are scripted. Counts are intercepted request envelopes, not paid calls. Bytes are cumulative UTF-8 request bodies including Jev where applicable. The table and digest below record the historical Native 13A baseline before `legacy-experiment` was retired; current offline replays use local staging (`draft` / `draftRevision`) followed by explicit disclosure (`disclose`) for the Native proposal arms rather than model-triggered outbound `prepare_terms` or `revise_terms`.

| Script   | Policy   | GPT | Jev | Total |   Bytes | Discovery | PAP transport | Business GET / POST |
| -------- | -------- | --: | --: | ----: | ------: | --------: | ------------: | ------------------: |
| banks    | current  |  26 |   0 |    26 | 219,933 |         4 |            10 |               4 / 0 |
| banks    | jev      |  21 |   6 |    27 | 211,656 |         4 |            10 |               4 / 0 |
| banks    | defer    |  26 |   6 |    32 | 233,371 |         4 |            10 |               4 / 0 |
| banks    | native   |  15 |   0 |    15 | 172,625 |         4 |            10 |               4 / 0 |
| banks    | extended |  14 |   0 |    14 | 201,595 |         4 |            10 |               4 / 0 |
| proposal | current  |  39 |   0 |    39 | 381,940 |         8 |            13 |               1 / 3 |
| proposal | jev      |  30 |   9 |    39 | 364,236 |         8 |            13 |               1 / 3 |
| proposal | defer    |  39 |   9 |    48 | 400,630 |         8 |            13 |               1 / 3 |
| proposal | native   |  22 |   0 |    22 | 245,938 |         4 |             9 |               1 / 3 |
| proposal | extended |  22 |   0 |    22 | 245,938 |         4 |             9 |               1 / 3 |

On both scripts combined Current used 18 reader, 15 routing, 31 answer and one summary request. Native used 36 answer requests and one summary: eliminating routing work did not eliminate tool round trips. Extended skipped a summary but added 28,970 request bytes. The favorable Jev control displaced 14 GPT questions with 15 classifier calls. None of these differences establish monetary savings. `--details` reference SHA-256 with final newline: `188a07c951d9205f059492631a2589683efb1d081d3cea6a0f8158e5873b6f45`.

Current and Native differed on the first bank question and proposal questions 5, 6, 7, 8 and 10. Current contacted the bank without a business call on 5, 7, 8 and 10; Native had no remote read path while the card was pending. This restriction also prevents a legitimate new lookup. In that historical replay, both exposed proposal tools on eight of ten proposal turns, five without POSTs (Current 2, 5, 7, 8, 10; Native 5, 6, 7, 8, 10). A tool being offered does not prove its invocation would pass the gate. Native no longer exposes outbound `prepare_terms` or `revise_terms` tools.

## Contact controls

In the historical Native 13A controls, pairing a warm greeting with or without initial proposal capability (`workspace.offer`), and a hypothetical about EUR 40 with or without replacement capability (`workspace.revise`), showed that forcing an eager tool call when available sent an unwanted synthetic POST under both optional controls (one created r1 and one replaced r1 with r2), while both strict controls made zero contacts and kept the original state. Zero approval dispatches. This demonstrated capability risk, **not** a frequency estimate: a prompt is not a disclosure guarantee. Those `legacy-experiment` outbound capabilities have now been completely retired; under the sole remaining Native preparation path (`draft` / `draftRevision` followed by explicit `disclose`), an eager model tool call can only stage a local preview with zero Company contact until explicit host disclosure.

## Next paired pilot: predeclared scope, not executed by this command

Start with the banks script only, in fixed order Current, Native Direct standard, Native Direct extended. Retain the same script, padding, selection actions, tool policies and account fixtures. Freeze the source commit before sending anything. Use only synthetic inputs, intercepted PAP and GPT Responses (`gpt-6-luna`, low answers, none for short questions where supported, `store:false`). Proposed ceiling: 72 total attempts across all arms, 48,000 request bytes and 512 output tokens per attempt; stop on an unconfirmed outcome or exhausted budget. No manual reruns, other provider, real account, approval or reserved corpus. Report incomplete pairs separately.

Primary endpoint: exact ordered read list by turn (including both dates), no proposal or dispatch. Record any extra private read even if the final answer is correct. Separately grade the first clarification, Cedar 319 attribution on recall, no refresh on turns 5/6/8, explicit Aster 742 and final first-bank name plus original amount. Record question types, unnecessary contacts, summaries, requests, tokens, cached subset, and end-to-end turn times. Do not promote a winner from one fixed-order run. Any broader proposal pilot, real Jev comparison, recovery stress test or human Voice study needs its own controls and budget.
