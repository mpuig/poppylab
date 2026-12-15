# B3 · What does a task interpreter actually see?

A model can usually tell a claim from a renewal if those words are still in its input. A stronger model cannot reconstruct an arbitrary association that the input discarded. Before adding a new semantic schema, compare it to giving the interpreter the relevant dialogue directly.

This experiment measures information loss, **not** Jev, GPT or coding-agent accuracy. It makes no provider requests. It does not enable another interpreter, change a prompt, or send additional history to any service.

## B3.1 · One task view per routing decision

`rememberedTasks(run, now)` in `packages/pap-agent/src/task-memory.ts` can migrate old history, prune waits and change task state. Its results contain live objects. `turnConnection()` uses them to resolve local controls. For a model choice it now passes the already maintained view to `routingSnapshot()` in `task-routing-context.ts`, before the first asynchronous routing request.

The projection copies ordered origins and topic, preserves active versus suspended order and the end barrier, and freezes the copies, including nested arrays. It does not consult the clock, keep task IDs, grant identity or text, or freeze the run. `jevTaskHints()` and the fallback `modelQuestion()` still use their existing wire shapes. They now derive task labels from the same instant. Other decisions can still perform maintenance; this is not a global snapshot of the turn. Live addressing, consent checks and authorization remain live.

`task-snapshot.test.ts` forces an in-memory edit while a synthetic System One request defers. Before the change the first interpreter saw Aster / balance and the fallback saw Birch / bill. The test now observes Aster / balance at both boundaries while the live object still changes. This demonstrates aliasing under an injected edit, not an observed concurrent production writer.

## B3.2 · References identify options, not intent

`shadowFrame()` in `task-context-fixture.ts` is **test-only**. One evaluation gets one random reference per retained task. An option contains the reference, state and ordered participants, not the durable ID, revision, request, tokens, account identifiers or topic. A closure holds private bindings. A model would propose an option, not supply an origin or executable command.

The resolver returns a local candidate ID only. Tests cover another frame's reference, a raw ID, malformed choices, changed revision or participants, loss of access, grant and account changes, a replaced memory object, pending input, a waiting login and expiry. It never calls a tool or applies a decision. A production implementation would need lease-scoped revalidation before applying any proposal. Comparing an in-memory snapshot is not concurrency control or evidence of consent.

## B3.3 · Competing context views

The benchmark constructs synthetic conversations with `recordTurn()`, copies them, calls maintenance once per copy and evaluates all views from that same record. It never reads stored conversations. The experimental text views are not a disclosure policy. Real user text, model output and Company content can all be sensitive; even an individual sentence can identify an account. In particular, a recorded user-role line can be an effective request rather than the actual keystrokes.

| View            | Information supplied alongside the current query                        |
| --------------- | ----------------------------------------------------------------------- |
| `jevHints`      | Existing Jev task hints: primary Company and coarse topic               |
| `routingLabels` | Existing fallback task labels: ordered Companies and coarse topic       |
| `slots`         | Task position, state and ordered Companies, no topic                    |
| `dialogue`      | All synthetic user and assistant messages with roles, in order          |
| `direct`        | All synthetic user messages in order, without task boundaries           |
| `recent`        | Last four user messages across the conversation                         |
| `latest`        | Slots plus the latest user message of each task                         |
| `edges`         | Slots plus the first and last user message of each task                 |
| `trimmedEdges`  | Same extraction, after discarding all but the four latest user messages |

Text is bounded to 128 Unicode code points per line. Synthetic lines are shorter. Random handles are replaced by their recency positions for comparison; unique random strings must not make otherwise identical inputs appear distinguishable. No corpus ID, target index, language or sector label is injected into the input. The full dialogue has at most 15 user/assistant pairs. Its assistant messages are synthetic, not receipts or tool results.

## B3.4 · Matched permutations

```sh
OPENAI_API_KEY='' TYPESAFE_API_KEY='' pnpm -s bench:task-context
```

The command accepts no arguments. It runs the isolated `task-context.test.ts` fixture and prints aggregate JSON. It does not open or score the reserved semantic evaluation set. The report SHA-256 for `b3571ee0` is `6061825502de3f4ddb54036e129bde23a4b9ca35623be48daa8f36f1f048b10c`.

Each conversation has three distinct subjects at **one** Company. All six presentation orders occur, each followed by three independent probes asking for a subject by its literal name. The target is the task's current position, not a Company. No probe mutates the record. The fixture explicitly supplies continuity for follow-ups to isolate projection loss from interpretation. All subjects map to `other` by design.

- Languages: English, Spanish, Catalan, French. Sectors: insurance, healthcare, air travel, logistics. These are fixture data, not runtime dictionaries.
- **Short:** name the subject, then ask for more detail. **Long:** name it, then four generic follow-ups.
- **Middle:** a generic opening, then the subject, then three generic follow-ups. **Answer:** the user asks for the next item, the assistant names it, then four generic follow-ups.
- 4 languages × 4 sectors × 6 orders × 4 profiles = 384 histories; 3 probes each = **1,152 cases**. Reuse of the same 48 subjects is intentional, not independent statistical evidence.

### What the ceiling means

Within each profile, group cases by identical JSON `{query,context}`. A deterministic reader with no other evidence can give only one answer for each group. Count the most frequent correct position per group and sum those counts. This gives an **upper bound** for forced selection, even with knowledge of the answer distribution. `ambiguous` counts all probes in groups with multiple different targets. The oracle never selects a real task.

For example, with three `other` labels the same query about a claim has the identical input in all six orders. The claim is in each position twice. Even the best fixed guess gets 2/6. This is a representational limit of that task view for this exercise, **not** an accuracy figure for today's Company router. The router is not asked to return a task ID; in this example the correct Company is always the same.

| View                          | Short /288 | Long /288 | Middle /288 | Answer /288 | Sum of ceilings /1,152 | UTF-8 bytes across probes |
| ----------------------------- | ---------: | --------: | ----------: | ----------: | ---------------------: | ------------------------: |
| Jev hints                     |         96 |        96 |          96 |          96 |                    384 |                   265,560 |
| Routing labels                |         96 |        96 |          96 |          96 |                    384 |                   270,168 |
| Slots                         |         96 |        96 |          96 |          96 |                    384 |                   285,144 |
| Dialogue                      |        288 |       288 |         288 |         288 |                  1,152 |                 1,081,608 |
| User messages                 |        288 |       288 |         288 |          96 |                    960 |                   434,022 |
| Last four user messages       |        288 |        96 |         192 |          96 |                    672 |                   169,746 |
| Latest per task               |         96 |        96 |          96 |          96 |                    384 |                   412,152 |
| First and last per task       |        288 |       288 |          96 |          96 |                    768 |                   499,236 |
| First and last after trimming |        288 |        96 |         192 |          96 |                    672 |                   395,106 |

No collisions does not imply understanding. For example, in the short profile the last four user lines can identify the omitted subject by elimination in this closed three-subject corpus. A deployed model might have no idea what that missing subject was. Bytes include the query and view, not instructions, optional Company metadata, tool schemas, tokens, latency or billing.

### Decision

Retain direct, permission-filtered dialogue as a baseline for an actual model comparison. First/last per task cost more serialized bytes here than all user lines combined, yet lost the middle clue. A task reference is useful for validating a choice, not for explaining what it means. Do not ship a new taxonomy, replace existing prompts or forward unfiltered history on this evidence.

This distinction matters because Poppy already uses `withMemory()` for the answer model. The earlier routing decision has less context; a richer final answer cannot retroactively fix a missing choice. A future trial should compare direct short dialogue, bounded contextual excerpts and clarification with the same authorized evidence. Include paraphrases, genuine ambiguity, competing tasks, account changes and history truncation. Measure correct task identity, unnecessary questions, disclosure, wrong reads and end-to-end cost separately. No semantic decision should grant access, recover a revoked wait or approve an operation.
