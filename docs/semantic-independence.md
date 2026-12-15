# B0: semantic independence audit

**Decision:** do not promote the [System Zero](system-zero.md) grammar. Keep free-form interpretation in the semantic layer. Keep identity, state transitions, evidence, access and execution in the runtime. Resolve two concrete problems first: a sentence prefix can reopen a tool-enabled model step, and a lossy name key can route to the wrong Company. Neither requires a new language dictionary.

This is an audit of local `62016fda`, not a production incident report. No runtime change, migration, remote inference, real account, microphone, held-out script or Company service was used. The only non-test application source difference from CR14 in the scanned set is the A1 Spanish contraction change in `task-routing-context.ts`.

## Scope and reproducibility

From the repository root in a Git checkout with dependencies installed:

```sh
node scripts/semantic-independence.mjs > /tmp/b0-files.json
node scripts/semantic-independence.mjs --sites > /tmp/b0-sites.json
```

The TypeScript parser reads the working copies of tracked JS/TS sources. It does not import them. It excludes tests, test helpers, fixtures, declarations and separate demo Company applications. It includes the agent's own no-model examples and Lab content code to distinguish them from production interpretation. Source digest (sorted relative path, NUL, source, NUL): `b1b9a8e4d40f818cf51215805015b8c0c0d1bb9d4cbc376a33d541f402eac9af`.

393 files: pap-agent 165, pap-core 7, pap-client 19, pap-company 27, pap-channel 8, llm-adapters 4, Voice 45, Playground 118. 215 files matched at least one search dimension. The five dimensions overlap:

| AST search                                    | Sites | Files | Interpretation                                                                         |
| --------------------------------------------- | ----: | ----: | -------------------------------------------------------------------------------------- |
| Regex literal or direct `RegExp` construction |   659 |   144 | Includes schema, URL, ID, markup and amount validation. Not a count of language rules. |
| Selected string/collection methods            |   899 |   170 | Includes array membership; no type inference.                                          |
| Object literals with both `en` and `es` keys  |   421 |    14 | 353 are in `lines.ts` and Playground `page-lines.ts`. Most are output copy.            |
| Sample Company names or hosts in literal text |   101 |    19 | Includes examples, branding, configuration and one deliberately narrow Voice policy.   |
| Direct calls to selected decision helpers     |    47 |    18 | A manual review index, not a resolved call graph.                                      |

`--sites` gives one-based locations and the nearest named scope or variable. Review included following selected callers, schemas, prompts and state updates manually. The scan cannot prove absence of semantic coupling: aliases, generated prose, dynamic dispatch and unlisted idioms may not match. No score or release threshold is based on raw counts.

## Findings in priority order

### B0-01 · Recovery can turn a refusal into another invitation to use tools

`packages/llm-adapters/src/server.ts:582–607,818–838`. `promises` checks the start of the final sentence. With budget left, a nonempty last step with no call can trigger `GO_ON`: “Do it now with the tools”. Unlike `ANSWER_NOW`, this path does not set `toolChoice: "none"`. It classifies **assistant output**, not the user's permission.

An isolated copy of `recovery.test.ts` exercised the original whole-response loopback server and streamed Workers AI double. The user line was `Do not read my account.`. With a plain synthetic second answer, these were the observed model request counts **per backend**:

| First reply                                                                    |                 Requests |
| ------------------------------------------------------------------------------ | -----------------------: |
| `I will not access your account.`                                              |                        2 |
| `I'll wait for your confirmation.`                                             |                        2 |
| `Voy a esperar tu confirmación.`                                               |                        2 |
| `Esperaré tu confirmación.`                                                    |                        1 |
| `Je vais attendre votre confirmation.` / `Vaig a esperar la teva confirmació.` |                   2 each |
| `I'll check your balance.` / `I’ll check your balance.`                        | 2 / 1 (apostrophe alone) |
| `Let me know if you want me to check.`                                         |                        1 |

A second probe scripted a status tool call **only if the adapter requested another step**. Both backends invoked the synthetic tool after `I will not access your account.` and `Voy a esperar tu confirmación.`. Neither invoked it after `I won’t access your account.` or `Esperaré tu confirmación.`. That is four executions in eight paired runs. The tool was a local spy, not a PAP request. This demonstrates a reachable control-flow error, not that a provider spontaneously made such a choice or that an approval was bypassed.

**Recommendation:** never infer permission for more tool work from assistant prose. Compare stopping versus requesting a tool-disabled final answer when there is no validated outstanding step. Preserve tool-result grounding, the remaining step budget, cancellation, recheck and exactly-once streamed output. Test legitimate unfinished work as well as explicit refusals. Do not just expand `PROMISE`.

**B0.1 follow-up.** The adapter now stops on nonempty text. Calling a tool in the normal model loop still works, but writing “I'll check” without a call does not start one. This trades possible unfinished promises for avoiding a second invitation to act on a refusal. With no text, an executed tool and budget remaining, one answer-only request can use the results. The caller's explicit, tool-restricted recheck stays separate. Both scripted backends in `recovery.test.ts` return the terminal lines above in one request without invoking the queued tool. No provider quality or frequency is inferred.

### B0-02 · A full-name match can discard the distinguishing characters

`packages/pap-agent/src/company-names.ts:20–110`, `company-catalog.ts:165–176`, `routing.ts:628–666,780–797`. `plain` folds to ASCII tokens. This is also used by `spaced`, `namedFully` and catalog duplicate detection. `Aster 東京`, `Aster 大阪` and `Aster` all reduce to `aster`. With synthetic connections `Aster 東京` and `Cedar`, `turnConnection` routed `Aster 大阪` to the Tokyo fixture without asking the model in **both** connection orders. A Tokyo-only name in Japanese (`東京銀行`) produced no match for itself. `checkedCatalog` rejected both the mixed-script pair and the all-Japanese pair (`東京銀行`, `大阪銀行`) as duplicates, but accepted `Tokyo`, `Osaka`.

**Recommendation:** preserve Unicode letters, marks and digits; distinguish lossless identity from search aliases. A collision, an empty key or unmatched significant tokens must not produce a confident exact match. Keep origin IDs authoritative and aliases scoped to known candidates. Audit `pointsAt` and fallback as well as the early return. Do not replace a lossy match with an unconstrained model-generated URL. Voice `voice-company-tools.ts:47–78` separately uses URL, name and substring matches for a model-supplied hint. It is not the same contract as a user naming a Company.

**B0.2 follow-up.** Catalog validation and name matching now use the same Unicode search key, preserving non-Latin letters, marks and numbers while keeping Latin accent folding. A key needs a letter or number. These are lookup keys, not account identities. The connection tool matches its entire bounded input instead of truncating it at 80 code units. Voice compares display names in NFC and still deduplicates by origin.

A complete mention takes precedence over a shared prefix at that position. An ambiguous bare name prompts a choice. A leading fragment with unmatched words, or an ambiguous mention, cannot by itself select the only connection or resume the previous task after abstention. In the diagnostic below both Japanese pairs load and neither connection order selects Tokyo for `Aster 大阪`. An explicit connected origin still wins. This does not detect arbitrary unknown organizations in prose: a unique catalog nickname inside a sentence remains a routing hint, and a model can still misinterpret it. No transliteration, confusable detection or language-specific word segmentation is implied.

### B0-03 · Language changes task identity when the semantic reading is inconclusive

`packages/pap-agent/src/task-routing-context.ts:8–192`, `task-memory.ts:257–301,366–385`, `chat-turn.ts:343`, `chat-answers.ts:315–322`, `routing.ts:547–570,665–668`. Seven task helpers have 20 direct call sites across six files. They include local syntax for controls, corrections, bare references, time fragments and topic assignment. `localTaskRoute` can preempt interpretation of a pending question. Correction detection also participates in invalidating a login continuation. These are not merely shortcuts for rendering text.

The following probes kept the same one-Company group. `recordTaskTurn` received the balance request, then the temporal fragment. A minimal request reading with no mentions supplied either `follows_on: false` or `true` through `readContinuingTopic`.

| Language | Balance / bill topic | Local pause / resume balance | Temporal / correction detected | Same task ID without / with follow-on signal |
| -------- | -------------------- | ---------------------------- | ------------------------------ | -------------------------------------------- |
| English  | balance / bill       | yes / yes                    | yes / yes                      | yes / yes                                    |
| Spanish  | balance / bill       | yes / yes                    | yes / yes                      | yes / yes                                    |
| Catalan  | balance / bill       | no / no                      | no / no                        | no / yes                                     |
| French   | other / other        | no / no                      | no / no                        | no / yes                                     |

Catalan shares the spellings `saldo` and `factura`; this is not evidence of general Catalan understanding. `language.ts` supports four local languages, but `task-control-reply.ts` selects Spanish or English only. These are component probes, not claims about end-to-end model quality. `Actually, my insurance claim` after `My bank balance` also retained the bank task ID and topic in the same-Company probe without a positive continuation signal. A correction prefix can be too strong as well as too weak.

**Recommendation:** obtain a single typed proposal for new task, continuation, correction, conversation control or uncertainty, with a turn-local candidate reference. The runtime must verify membership, revision, account, ordered participants and freshness. Preserve explicit UI controls and the dropped-task barrier. Missing or conflicting evidence should ask for clarification, never implicitly resume a protected request. Keep legacy decoding separate from decisions on new text.

### B0-04 · Two general tasks can project to identical model hints

`task-routing-context.ts:8–32,196–211,342–423`, `task-memory.ts:70–80,241–300`, `jev-routing-context.ts:16–25`, `routing.ts:330–368`. The vocabulary is `bill | balance | other`. `Resume my invoice` matched; `Resume my appointment`, `Resume my order`, `Resume my flight` and `Resume my insurance claim` did not. `A bill of materials` and `My work-life balance` receive the two special topics even outside finance. These are routing labels, not proof of financial intent.

For `My appointment` then `My insurance claim` at the same synthetic Company, current memory created two distinct IDs. Jev's active and recent hints nevertheless had the same `{company, topic: "other"}`. Position distinguishes recency but not the subject. The ordinary routing prompt retains ordered groups, not a richer topic vocabulary. Reconstructing those two entries with the legacy `scanTasks` path retained no suspended alternative. **Do not conflate the lossy projection with loss of the live IDs.**

**Recommendation:** compare bounded, turn-local references plus safe capability identifiers from the actual service, not a growing list of topics. Keep raw history, account facts and durable IDs out of hints. A reference alone will not distinguish two tasks with indistinguishable evidence: ask which task. Keep old `TASK_CANCELLED` / `TASK_RESUMED` lines and metadata readable for old histories.

## Remaining dependency inventory

Paths without a package prefix are under `packages/pap-agent/src`. A rule's owner follows the consequence of the decision, not whether the implementation uses a regex.

| Boundary and evidence                                                                                                                                 | Classification                           | Disposition                                                                                                                                                                                                                                                      |
| ----------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `message-reading.ts:538–562`, `system-one.ts`, `jev.ts:224–240,291–339`, `routing.ts:330–368`                                                         | Semantic                                 | Reading, Jev and fallback routing overlap on continuity, mention, correction and multi-Company interpretation. Compare one typed proposal with fallback. Jev remains optional; its deferral signals are not approval.                                            |
| `message-reading.ts:163,634–706`, `chat-answers.ts:644,856`, `chat-outcomes.ts`, `chat-turn.ts:typedBy`                                               | Authority / evidence                     | Question punctuation is a **veto**, not proof that an unpunctuated statement is consent. Preserve exact supporting spans, proposal/revision and typed vs spoken provenance. Never promote model confidence to consent.                                           |
| `chat-turn.ts:378–419`, `addressed.ts`, `companies-tool.ts`, `account-permissions.ts`, `openapi-runtime.ts`                                           | Semantic intent + structural access      | Mention, destination, affirmative read intent and permission differ. Preserve addressing, scopes and account binding; test an ask-first branch separately. See [A5](read-intent.md).                                                                             |
| `apps/voice-demo/src/server/app.ts:447–483,512–526`, `packages/llm-adapters/src/prompt.ts:72–73`, `companies-tool.ts:304`                             | Semantic prompt/configuration            | Voice embeds five companies, categories and examples. Supply deployment catalog and capabilities as bounded data, not generated instructions. Distinguish examples from actual authority.                                                                        |
| `apps/voice-demo/src/client/lib/voice-approval.ts:159–260`, `src/shared/types.ts:21` in Voice                                                         | Authority + channel contract             | Two languages, explicit phrases, one pinned free delivery change with exact terms. Preserve the narrow exception and manual fallback. Do not replace this check with Jev or generalize it to a whole sector.                                                     |
| `company-topics.ts:20–169`, `company-catalog.ts`, `packages/pap-core/src/{lab,local}.ts`, Playground `app/playground/companies.ts`                    | Output / deployment                      | English stemming and 14 topic labels describe published capabilities for display, not user intent. Prefer localized capability metadata with safe generic fallback. Catalog words are model hints. Preserve deployment origin checks.                            |
| `protocol-log.ts:84–100`, `agent-steps.ts:22–125`, Playground `lib/page-lines.ts:1721–1772`, `app/playground/companies.ts:166–210`                    | Structural data encoded as English prose | The agent derives step presentation from English log phrases and the UI parses English again. Move to typed event/reason codes with a read-only legacy decoder. Do not use UI text as receipts.                                                                  |
| `approval-question.ts:138–171,247–315,496–622,833–868`, `operation-presentation.ts`, `term-labels.ts`, `card-words.ts`                                | Output + safeguards                      | Sector-specific item, price and change descriptions; filtering model text near terms is protective. Prefer typed terms and bounded labels; preserve canonical summaries, redaction and amount checks.                                                            |
| `standing-instructions.ts:22–135`, `amounts.ts`, `amount-check.ts`, `operation-validation.ts`, `conversations.ts:1023–1125,1227–1251`                 | Authority / protocol                     | Field conventions and receipt shapes for support, card, plan and refund operations are domain coupling, not natural-language recognition. Unknown evidence must remain unconfirmed or manual. Prefer explicit versioned receipt contracts, not semantic guesses. |
| `words.ts`, `spoken.ts`, `sentences.ts`, `lines.ts`, `language.ts`, `quotes.ts`, `scope-names.ts`, Playground `lib/page-lines.ts`, Voice `i18n.ts`    | Localization + disclosure                | Date, currency, sentence boundaries and local copy need locale work. Isolate these from task interpretation. Preserve quote grounding, withheld terms and scope/secret filtering.                                                                                |
| `chat-demo.ts`, `demo-*.ts`, Lab examples and Voice `InboxReceiptsCard.tsx`                                                                           | Explicit product examples                | Curated no-model commands, fixture tool plans and brand colors do not justify live parser branches. Keep isolated. No standalone demo product was reviewed.                                                                                                      |
| `packages/pap-channel/src/{consent,proposals,decision-recovery}.ts`, Playground `typed.ts`, `use-account-actions.ts`, PAP client/core/company schemas | Structure / authority                    | IDs, choices, expiry, receipts, protocol errors, URL syntax and account grants are deterministic contracts. Keep them, even if they use string comparisons.                                                                                                      |

## Replaying the component observations

The census above only reports syntax. This separate, in-memory diagnostic calls the real helpers, with no actual Company or provider. It reports observations rather than asserting that the current failures should be preserved. Run from the repository root:

```sh
cd packages/pap-agent
OPENAI_API_KEY='' TYPESAFE_API_KEY='' ../../node_modules/.bin/tsx - <<'JS'
import { connected } from './src/company-fixture.ts';
import { checkedCatalog } from './src/company-catalog.ts';
import { turnConnection } from './src/routing.ts';
import { taskControlOf, implicitFollowUp, topicOf, isTaskCorrection, readContinuingTopic, scanTasks } from './src/task-routing-context.ts';
import { recordTaskTurn, rememberedTasks } from './src/task-memory.ts';
import { jevTaskHints } from './src/jev-routing-context.ts';
globalThis.fetch = () => { throw Error('Offline only'); };
const url = 'https://tokyo.example';
const state = () => ({connections:[connected(url,'Aster 東京')],history:[]});
for(const names of [['Aster 東京','Aster 大阪'],['東京銀行','大阪銀行'],['Tokyo','Osaka']]) {
  try { console.log(checkedCatalog(names.map((name,i)=>({name,url:`https://agency${i}.com`})),false).length); }
  catch(e) { console.log(e.message); }
}
for(const reverse of [false,true]) {
  const run = state();
  run.connections.push(connected('https://other.example','Cedar'));
  if(reverse) run.connections.reverse();
  let asks=0;
  const result=await turnConnection(run,'Aster 大阪',undefined,{ask:async()=>{asks++;return 'unsure'}});
  console.log(result.connection?.url,asks);
}
function same(first,next,follows_on) {
  const run=state();
  const a=recordTaskTurn(run,[url],[],first);
  const hint=readContinuingTopic(rememberedTasks(run).active,[url],next,{kind:'request',mentions:[],follows_on});
  const b=recordTaskTurn(run,[url],[],next,hint);
  if (!a || !b) throw Error('Missing task');
  return a===b;
}
for(const [balance,bill,pause,resume,follow,correct] of [
  ['My balance','My bill','Pause this task','Back to the balance','And yesterday?','Actually, Tuesday'],
  ['Mi saldo','Mi factura','Pausa esta tarea','Volvamos al saldo','¿Y ayer?','Mejor, el martes'],
  ['El meu saldo','La meva factura','Posa aquesta tasca en pausa','Tornem al saldo','I ahir?','Millor, dimarts'],
  ['Mon solde','Ma facture','Mets cette tâche en pause','Revenons au solde','Et hier ?','En fait, mardi'],
]) console.log(balance,topicOf(balance),topicOf(bill),taskControlOf(pause),taskControlOf(resume),implicitFollowUp(follow),isTaskCorrection(correct),same(balance,follow,false),same(balance,follow,true));
const run=state();
const history=['My appointment','My insurance claim'].map(content=>({role:'user',company:url,content}));
for(const {content} of history) recordTaskTurn(run,[url],[],content);
console.log(run.taskMemory.tasks.length,jevTaskHints(rememberedTasks(run)),scanTasks(history,new Set([url])).context.suspended.length);
JS
```

For B0-01, in a disposable checkout insert this diagnostic inside the per-backend `describe` of `packages/llm-adapters/src/recovery.test.ts`, after the local `run` helper. Run only that file with its loopback and binding mocks, not live providers. The first variant checks the extra prompt without asking for a tool. The second checks reachability using a spy. This is the historical probe. On the corrected adapter, run `recovery.test.ts` directly; the terminal-prose cases now assert one request and zero tool executions.

```ts
it.each([
  "I will not access your account.",
  "I won’t access your account.",
  "Voy a esperar tu confirmación.",
  "Esperaré tu confirmación.",
])("B0 tool reachability: %s", async (text) => {
  const status = tool({ status: "synthetic" });
  script = [{ text }, { call: "read_status" }, { text: "Synthetic answer." }];
  await run([{ role: "user", content: "Do not read my account." }], {
    read_status: status,
  });
  console.log(
    backend.name,
    requests.length,
    requests.length > 1 && sent(1).includes("Do it now with the tools"),
    status.execute.mock.calls.length,
  );
});
```

For prompt-only rows, replace the last two scripted outputs with a single `{ text: "Synthetic follow-up." }` and use the first-reply table above.

## Exit criteria for architecture work

1. Prove that a refusal, waiting statement or terminal response cannot reopen tool-enabled work by wording alone. Preserve recovery for demonstrably unfinished work and the `ANSWER_NOW` no-tool path.
2. Require distinct Unicode names and known origins to survive catalog loading, Agent and Voice lookup, fallback and ambiguity handling. Include collisions in both orders, with and without a classifier.
3. Shadow-test task proposals across languages and unfamiliar sectors before retiring any lexical path. Compare changed task IDs, stale resumes, lost legitimate reads, unsolicited reads, extra prompts and model calls. Retain compatibility for stored histories. No automatic login continuation, approval or additional grant on uncertain interpretation.
4. Keep [A1](conversation-intelligence.md)–[A5](read-intent.md) as frozen comparisons. A new language may require translations and channel support; a new capability may require an explicit PAP contract. Neither should require more user-phrase rules in the core. Real provider and reserved-corpus evaluation require separate approval.
