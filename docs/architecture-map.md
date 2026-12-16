# B1: where a conversation changes hands

**Baseline:** `244988a4`, after the [B0 fixes](semantic-independence.md), not the production release. This is a source and ownership map. For the product-level sequence, see [How Iris handles a request](architecture.md). Unless specified otherwise, filenames below are relative to `packages/pap-agent/src/`.

**Start with the pending question and the request it belongs to.** Ten modules write `Run.asking`. Five change what the current turn is answering. Even a task lookup can retire a sign-in wait. These are different views of one conversation, not independent caches. Replacing the language rules before specifying their transitions would make it hard to tell when an interpretation changed the wrong task.

There is also a small, separable cleanup: a single import back into the API connects ten Agent files in a cycle. A disposable experiment broke that cycle without changing the sign-in checks. It is not a reason to redesign sign-in or storage.

## Where the work happens

Arrows in this diagram show control or data flow, **not imports**. They represent possible paths, not a sequence every turn must execute.

```mermaid
flowchart TD
    UI[Playground text or choice] --> Cookie[Cookie chat route]
    RT[Voice Realtime] --> Gate[Live turn and tool gate]
    Gate -->|ask agent| HTTP[Agent v1 message or choice]
    Cookie --> Turn[chatTurn: acquire, bind, validate]
    HTTP --> Turn
    Turn -->|eligible typed input| Read[System Two: message reading]
    Turn --> Open[Resolve current question or control]
    Read --> Open
    Open -->|request remains| Route[Company and task routing]
    Route -->|optional| Fast[System One: Jev target]
    Fast -->|defer| Slow[System Two: routing question]
    Route -->|no Jev, choice needed| Slow
    Fast --> Select[Validate candidates and continuity]
    Slow --> Select
    Read --> Select
    Route -->|explicit or structural path| Select
    Select -->|ask or stop| Save[Record and save]
    Select -->|own, single or several| Answer[System Two: response and tool requests]
    Answer --> Tools[Runtime: scope, access and tool checks]
    Tools -->|read or request a proposal| Company[Company via PAP]
    Tools -->|needs access| Wait[Task and consent wait]
    Wait --> Save
    Company --> Save
    Answer --> Save
    Open -->|validated decision| Decide[Account decision handler]
    UI -->|card action| Decide
    Gate -->|eligible decision only| Decide
    Decide -->|approval or exact retry| Fence[Authority and durable checkpoint]
    Fence --> Dispatch[Approval transport and outcome resolution]
    Dispatch --> Save
    Decide -->|local outcome| Save
```

### 1. Channel admission is not business authorization

- Playground `app/api/chat/route.ts` enters `chat()` with cookies. Voice `realtime-voice.ts` checks turn liveness and, in experimental modes, completion. `voice-tools.ts` and `voice-company-tools.ts` can then send an agent message. Voice may also reply without calling the Agent. Its server and the v1 handler are separate from the Realtime model.
- `api-http.ts` and `api.ts:586–626` bind an external message to a conversation. Both clients converge at `chatTurn()`. They do **not** share browser cookies, a WebRTC state machine or identical response envelopes. `pap-channel` coordinates local generations, consent, proposal reconciliation and decision recovery. It is not a server-side authority.
- `chat.ts:294–522` validates admission, acquires or creates the run, checks structured choices and takes the previous question out of `run.asking`. `open` still matters after that deletion. A missing `run.asking` midway through this function does not prove that the user had no pending question.

### 2. One message can have several interpretations in flight

| Question                                    | Producer today                                                                                                                                         | Runtime responsibility                                                                                                                                                                                                                      |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Has the speaker finished?                   | Native VAD by default; optional Jev checks through Voice                                                                                               | Bind the verdict to the live transcript and turn. In parallel mode speech may start before tool release. This verdict is not an approval.                                                                                                   |
| What is the message doing?                  | `chat.ts:523–600,1039–1077` starts `readTyped()`; `message-reading.ts` constructs a bounded question and parses the reply                              | Keep the original words, open question, options and proposal references aligned. A late language result is not a second decision. No reading for a button, Direct Conversation, example or demo model.                                      |
| Does it answer a question or change a task? | `chat-answers.ts:243–373`, `chat-companies.ts:69–139` combine choices, readings and local task heuristics                                              | Check freshness, distinguish an answer from a correction, and retain or invalidate exactly the right wait. `chooseCompany()` passes `taskControls: false` into routing; multiple references to the helper do not imply multiple executions. |
| Which Company or ordered group?             | `routing.ts:607` handles explicit hints, names, optional `jevRouteCompany()`, model choice and fallback; `jev.ts:191–343` can choose a target or defer | Accept only known candidates. Preserve participant order and distinguish selection from fallback. A confident target does not establish read intent.                                                                                        |
| Which task survives?                        | `chat-turn.ts:332`, `transcript.ts`, `task-memory.ts:257–301` combine reading evidence with group, topic, correction and implicit-follow-up rules      | Validate identity and revision, track provenance, invalidate obsolete continuations and bound retention. The model should not create durable IDs.                                                                                           |

`turn.read()` memoizes an already started reading. Routing can overlap it. Jev can avoid a routing call while leaving that reading intact. Some open questions must wait for the reading before routing. `turn.prepare` may overlap discovery and session setup with the decision; preparing a connection is not sending the user's business query. `chat.ts:958–1028` also waits for outstanding work during cleanup. **Do not sum the stage timings or count a skipped route as a skipped turn.** See [A2](semantic-evaluation.md) and [A3](system-one-fusion.md) for simulated call accounting.

### 3. The response stage is three related paths

| Path                                                 | Shared work                                                   | Deliberate difference                                                                                             |
| ---------------------------------------------------- | ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `chat-own.ts:44–114`                                 | `amountCheck`, `runModel`, restricted recheck, recording      | The agent's own tools and history, not a Company session.                                                         |
| `chat-company-model.ts:72–241` and `chat.ts:728–907` | Amount evidence, streamed answer, recheck, post-turn question | One addressed Company, possible Company management and offers; a direct reply or demo can bypass this model path. |
| `chat-several.ts:62–311`                             | Amount evidence, streamed answer, recheck, post-turn question | Ordered participants, separate tools and sources, a distinct step budget, and the Company at which the task ends. |

The common candidate is the **answer check and streaming lifecycle**, not the tool set. `observed-model.ts` already wraps logical calls. `llm-adapters/src/server.ts` controls model steps, answer-only recovery and the caller's explicit recheck. Do not add another retry loop or infer missing work from prose.

`chat-turn.ts:378–424` exposes two important boundaries. First, `turnAddressed()` uses getters: a tool prepared earlier must see the final request and fallback status when `runtime.ts:239–241` applies `notAddressed()`. Second, `companyTools()` deliberately retains read-only tools for a note or conversation question. This permits verification; it does not establish that a particular read was requested. [A5](read-intent.md) showed what a scripted eager responder can do. A future read-intent experiment must distinguish **offered, requested, invoked, sent**, and unwanted sign-in prompts. Blocking all read-only tools is not an equivalent refactor.

### 4. There is a second entry point for decisions

A card need not create a chat turn. `api.ts:740–859` uses `accountAction()` and reads back current state before disclosing a proposal. Playground account actions and conversational decisions (`chat-decisions.ts:424`) also reach the account handlers. `account.ts` dispatches approval, decline, retry and settlement to `account-approvals.ts`. Voice adds **restrictions**, not permissions, before a decision request. Neither routing nor an answer generator can replace this path.

`decideOn()` spans 751 lines, but much of its ordering is essential: validate the exact decision and authority, reserve or fence as needed, checkpoint before transport, check the deadline, then classify the result. `runs.ts:516–778` handles guarded release, reconciliation and checkpointing. `operation-transitions.ts` owns the direct `Operation.state` writes found by the scanner. Replacement, merge, handoff and persisted evidence still matter. See [operation policy](operation-policy.md) and [recovery](operation-recovery.md). No attempt to simplify this path should merge `not_dispatched`, uncertain execution, local settlement and confirmed Company success.

## Static evidence

The [scanner](../scripts/architecture-map.mjs) examined **393 files**, **1,364** distinct directed value-level file pairs and **378** additional type-only pairs. The value graph has 170 cross-package/app pairs. Its aggregate package directions are acyclic. The diagram below counts direct **source dependencies**, not conversations, protocol calls or bundle contents.

```mermaid
flowchart LR
    PG[Playground] -->|58| A[pap-agent]
    PG -->|5| S[pap-channel]
    PG -->|3| C[pap-client]
    PG -->|14| P[pap-core]
    V[Voice] -->|11| S
    V -->|4| A
    A -->|31| C
    A -->|25| P
    A -->|3| M[llm-adapters]
    K[pap-company] -->|14| C
    C -->|2| P
```

- Voice's four pairs are for operation presentation, conversation events and shared System One definitions. They are not imports of `chat.ts`. The network call to the Agent is invisible in this graph.
- The three Agent pairs to `llm-adapters/server` are from `observed-model.ts`, `chat-failure.ts` and `session-memory.ts`. Jev's own transport is in `jev.ts`. Counting adapter imports alone misses it.
- `chat.ts` references 49 value dependencies, `chat-several.ts` 30, `account-approvals.ts` 28 and `chat-companies.ts` 27. Conversely, 55 files import `connections.ts`. High fan-in of a small identity helper is a reason to preserve its contract, not evidence that it should be split.
- `reply()` spans 738 lines. Voice `createApp()` spans 927, including route registrations. `buildSchemas()` spans 813. These spans include nested code and comments; they do not rank complexity. A file like `realtime-voice.ts` has only one internal value dependency but controls multiple asynchronous lifetimes.

### Two cyclic groups, not one monolith

A group is a strongly connected component: each file reaches every other by following directed dependencies. Several different loops can exist inside it.

| Value-level group | Internal pairs | What closes the loop                                                                                                                                                                           | Smallest useful change                                                                                                                                                                 |
| ----------------- | -------------: | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Agent, 10 files   |             18 | `api → chat → chat-answers → chat-sign-in → sign-in-links → api` is one path. Others include `chat-companies`, `chat-company-model`, `chat-model-policy`, `chat-several` and `companies-tool`. | `api-http.ts` already imports `startSignIn`. Supply it to the ticket opener rather than importing the whole API back into the link module.                                             |
| Client, 3 files   |              4 | `index.ts` re-exports `device-sign-in.ts` and `ucp.ts`. They import `protocolRequest` and `isLocalHost`/`publicFetch` respectively from that same entry point.                                 | No single pair breaks both loops. If touched, move shared transport primitives behind internal imports, preserving public exports and transport checks. Defer until separately tested. |

**Consolidation update.** The table above is the historical baseline. The Agent now injects the sign-in starter. Client device sign-in and UCP now depend on `transport.ts`, not the public entry point. Re-running `node scripts/architecture-map.mjs` after the B2–B4 and private-inbox work reports **405 files** (Agent 172, Playground 118, Voice 45, Company 27, Client 20, Channel 12, Core 7, adapters 4), **1,424** value pairs, **400** type-only pairs, **zero value cycles**, 5 type-inclusive cyclic groups, and **327** write sites across the six tracked types. All 107 public Client export names matched the pre-extraction TypeScript surface. This checks names, not behavioral equivalence; transport and consumer tests remain necessary.

Including types in the original scan yields six groups of sizes 87, 12, 7, 3, 3 and 2. The 87-file group is not evidence that 87 modules have a runtime initialization cycle. Do not rewrite the type hierarchy just to lower that number.

#### Disposable Agent experiment

In an archive of `244988a4`, `sign-in-links.ts` imported `startSignIn` and `Result` as types only. `openSignInLink()` took a required fourth parameter `start: typeof startSignIn` and called it at the same point after ticket and session checks. Its sole caller, `api-http.ts`, supplied its existing `startSignIn` function. No request field can supply that function. The trial changed two files (+4/−3) outside the B1 baseline. **B1.1** subsequently adopted the same dependency change: the HTTP handler supplies the function, while ticket validation, redemption, session checks and callback binding remain in the opener. The scanner and the same 211 focused checks reproduced the trial result on the implementation.

| Observation             |    Baseline |       Trial |
| ----------------------- | ----------: | ----------: |
| Value / type-only pairs | 1,364 / 378 | 1,363 / 379 |
| Cyclic value groups     |    10 and 3 |      3 only |
| Agent checks            |   82 passed |   82 passed |
| Playground checks       |  129 passed |  129 passed |

Only `sign-in-links → api` changed category. The type-inclusive groups did not change. Agent TypeScript passed on the trial. Both comparison runs used `vitest run --maxWorkers=2` with Agent `account-targeting`, `agent-account-http`, `api`, `exports` and Playground `lib/app-sign-in`, `app/api/v1/route`, `app/api/chat/continuity`. An earlier baseline run with default worker count timed out waiting for all aborted streams to finish in `agent-account-http.test.ts`; it passed on the unchanged baseline with two workers. This is not evidence of a concurrency fix. The experiment demonstrates a removable dependency, not a performance gain or release qualification.

## The state boundary to specify next

Direct writes to six declared types: **329 sites, 102 properties, 41 files**. Counts by owner: `Run` 93, `Connection` 93, `Operation` 49, `HeldTurn` 48, `TurnScope` 38, `TaskMemory` 8. These are source locations, not runtime frequencies.

| Property                      | Sites / files | Why it matters                                                                                                                                                  |
| ----------------------------- | ------------: | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Run.asking`                  |       27 / 10 | 21 assignments and 6 deletions. The old question can be consumed, re-asked, deferred, replaced or cleared for privacy. `Run.removing` is separate (10 / 5).     |
| `HeldTurn.asked` and `.typed` |   11 / 5 each | All 11 assignment pairs are adjacent. The request being answered and the words just typed can differ. `undefined`, `null` and a string have different meanings. |
| `Connection.resume`           |        10 / 3 | Task memory, account sign-in and forgetting can all change whether a waiting request exists. A callback is not authority to replay it.                          |
| `Operation.state`             |         3 / 1 | Already concentrated in transitions. Do not infer exclusive ownership of every outcome: e.g. `Operation.approval` has 7 / 3 and whole records can be replaced.  |

`Run.asking` writers: `chat.ts`, `chat-answers.ts`, `chat-companies.ts`, `chat-decisions.ts`, `chat-sign-in.ts` (four each), `account-sign-in.ts`, `chat-questions.ts` (two each), `companies-tool.ts`, `session-memory.ts` and `transcript.ts` (one each). Moving all ten writers behind a setter would hide this distribution without defining a transition.

Consider “show my bill” followed by a Company choice. The selected origin changes; the effective request may still be “show my bill”. Replacing `asked` with the choice label loses the task. Treating the old bill request as newly typed can attach the wrong reading to it. `recordCompanyTurn()` explicitly requires `written === asked` and `typed === undefined` before deriving continuing-topic evidence. Preserve that distinction in one typed request transition before changing task semantics.

### A lookup is not always a pure read

`rememberedTasks()` calls `memoryOf()`, which migrates and prunes in place. A second experimental interpreter must not call this on the live run at a different time. Capture a bounded projection once, after maintenance, and give both interpreters the same revision and time. In contrast, `turnAddressed()` must remain live until use. A blanket rule to snapshot everything would be wrong.

Run the following offline from the repository root. It demonstrates migration, expiry, live addressing and tool exposure. It does not invoke a tool or test real consent.

```sh
cd packages/pap-agent
OPENAI_API_KEY='' TYPESAFE_API_KEY='' ../../node_modules/.bin/tsx - <<'JS'
import assert from 'node:assert/strict';
import { connected } from './src/company-fixture.ts';
import { rememberedTasks, RESUME_MS } from './src/task-memory.ts';
import { turnAddressed, companyTools } from './src/chat-turn.ts';
import { notAddressed } from './src/addressed.ts';
globalThis.fetch=()=>{throw Error('Offline only')};
const a=connected('https://a.example','Aster'), b=connected('https://b.example','Birch');
const at=1000;
a.resume={asked:'Status?',access:'read',at};
const run={connections:[a],history:[]};
assert.equal(rememberedTasks(run,at).active.state,'waiting-login');
assert.equal(a.resume.taskId,run.taskMemory.tasks[0].id);
assert.equal(rememberedTasks(run,at+RESUME_MS).active.state,'active');
assert.equal(a.resume,undefined);
run.connections.push(b);
const turn={scope:{},conversation:run,catalog:[],asked:'Aster'};
const addressed=turnAddressed(turn,[a]);
assert.equal(notAddressed(a,addressed),undefined);
turn.asked='Birch'; turn.scope.fallback=true;
assert.ok(notAddressed(a,addressed));
const tools={lookup:{readOnly:true},propose:{readOnly:false}};
assert.deepEqual(Object.keys(companyTools({reading:{kind:'note'}},tools)),['lookup']);
console.log('OK');
JS
```

## Proposed order and proof obligations

1. **B1.1, completed:** the Agent value group disappeared without adding a new one (and the Client value cycles were subsequently removed behind `transport.ts`). Keep API shapes, browser binding, single-use redemption, expiry and budgets unchanged.
2. **B2, completed:** see [question and task transitions](conversation-state.md) (B2.1–B2.2) and [consent and operation transitions](consent-and-operation-state.md) (B2.3–B2.4) for the executable transition matrices covering `Asking`, `replaceRequest()`, task memory, sign-in continuation bindings, local operation transitions and durable decision outcomes.
3. **B3, completed:** see [task context](task-context.md) for the immutable routing snapshot (`routingSnapshot()`), bounded turn-local references and matched permutation ceiling study.
4. **B4, completed:** see [Native conversation](native-conversation.md) and [Native architecture comparison](native-architecture.md) for the shared response loop (`model-conversation.ts`), local Native workspace/review/prepare/revise experiments and paired comparisons.
5. **B5, remaining (events):** replace prose-derived internal signals with typed events and retain legacy readers. Neither translated text nor a channel hint constitutes a receipt.

## Reproduce the map

```sh
node scripts/architecture-map.mjs
node scripts/architecture-map.mjs --details > /tmp/poppy-map.json
node --test scripts/architecture-map.test.mjs
node scripts/semantic-independence.mjs
```

B0 and B1 share the tracked-source inventory. At baseline `sourceSha256` is `1d292460eac3ac88ee715bef39d5a0f679028ee6addd856b3a8a6e4001b3f3cf`. The digest covers relative paths and working-tree source text, not manifests or the scanner. Use the same Git revision, package export maps and locked TypeScript version for comparison. An archive alone has no Git index.

- Scope: Agent 165, Playground 118, Voice 45, Company 27, Client 19, Channel 8, Core 7 and adapters 4. Excludes tests, fixtures, declarations, standalone demos and generated output. No scanned application code is executed by the inventory.
- `details.edges` records individual imports, re-exports, literal dynamic imports and import types. Pairs count each source/target once; value wins over type. Only explicit type syntax is classified as type-only. Resolution covers relative sources, Playground `@/` and current workspace exports. CSS, JSON, the generated OpenNext entry, platform and third-party modules are outside the graph. This is not emitted JavaScript, a call graph, bundle reachability or an analysis of CommonJS, callbacks and RPC.
- `valueCycles` and `cyclesIncludingTypes` list cyclic components. `singlePairCuts[i]` lists each directed pair whose removal makes **all** of `valueCycles[i]` acyclic. It does not say whether removing a dependency is correct. `longestDeclarations` counts named functions and methods, excluding arrow functions.
- `details.writes` includes direct dot-property assignment, deletion and increment/decrement when TypeScript resolves the property to one selected owner. The checker uses the inventoried sources and TS standard library, not a full application build. Unresolved types, indexed writes, nested updates, array mutations, object construction, merges and writes through opaque helpers are not exhaustively captured. Use the file and line to inspect each site, not the count as a refactoring target.
