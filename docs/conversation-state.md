# B2.1–B2.2: question and task transitions

A pending question is not the active task. If the user asks for a balance, then asks something that might involve two other Companies, a Company choice can be pending while the balance task is still active. A pause must not answer the Company question. A later click must not replay the discarded request.

This document covers those two machines and their boundary with sign-in. It does not change the wire format, storage format, model permissions, consent rules or operation policy. Paths below are relative to `packages/pap-agent/src/`.

## B2.1 · Which input can consume a question?

`Run.asking` stores a tagged question. `Run.removing` separately holds a removal or replacement. `Run.waiting` is retained input, not an indication that a Company should receive it. `waitingTyped` records whether that input can be shown as user words to a later reading. A login continuation is a separate `Connection.resume`.

| Stored question                                                      | Meaning of an answer                                        | Can a structured `company` or `together` answer release `waiting`?       |
| -------------------------------------------------------------------- | ----------------------------------------------------------- | ------------------------------------------------------------------------ |
| `which_company`                                                      | Select one of the offered origins                           | Only `company` in the offered list                                       |
| `together` (legacy)                                                  | Select the primary alone or work with the entire group      | `company` equal to `at`, or `together` exactly `[...also, at]`, in order |
| `approve`, `correction`                                              | Decide on specific proposals or clarify a possible decline  | No. Other text may be held for after the decision.                       |
| `signin`, `signout`                                                  | Discuss or change account access                            | No. A message held behind a sign-out is not a Company selection.         |
| `resume`                                                             | Continue the exact request that waited for login            | No. Use the existing continuation checks.                                |
| `invitation`                                                         | Respond to a Direct Conversation invitation                 | No                                                                       |
| `retry`                                                              | Revisit a failed conversational request, not a new approval | No                                                                       |
| `connect`                                                            | Consider a specific Company offer                           | No. The offer owns its own `asked` value.                                |
| Removal, missing question with leftover input, or inconsistent state | No unambiguous routing question                             | No                                                                       |

The last column applies only to structured Company buttons. It is **not** a universal authorization check for other commands. A new message with a `company` hint is different from `{answer:{company}}` with no message. Typed answers use bounded reading options; an arbitrary model-supplied URL is not an option.

```mermaid
stateDiagram-v2
    [*] --> Ready
    Ready --> Pending: ask and retain context
    Pending --> Pending: reject mismatched Company choice before consumption
    Pending --> Resolving: admit next input and capture open question
    Resolving --> Pending: unclear reply, defer, replace or ask again
    Resolving --> Ready: consume or drop question
    Ready --> Ready: old choice with nothing waiting, no request replay
```

`Resolving` is a phase of a held turn, not a new storage field. `chat.ts` acquires the run, validates connected origins and checks `companyChoiceState()` **before** starting the turn and clearing `run.asking`. A mismatch returns `400 invalid_answer`; a disconnected target still returns the earlier connection error. No pending state at all keeps the existing no-request reply. For an admitted input, `answerQuestion()` handles the old question, and `chooseCompany()` can consume the retained request. A task control can supersede that question. Other outcomes can ask again or defer it. Inspect the saved state, not an intermediate deletion or a streamed sentence.

### What the negative test found

With Aster, Birch and Cedar connected, “Compare Aster and Birch” produced two options. On the B1.1 baseline, `{answer:{company:cedar}}` caused a scripted response model to call Cedar's synthetic read tool. Submitting a group instead of one offered Company could also release the request. Membership in the conversation had been checked, but membership in the question had not. This was reproduced in memory, not seen in production. There was no real account or network request.

The corrected path rejects both mismatches and preserves the current question, waiting text, history, transcript and task memory. A correct choice can still consume the original request. A record with just `waiting` but no question is deliberately insufficient. The Playground test for hiding the forget tool on a button now seeds the `which_company` question it describes; orphaned text is independently tested as a refusal.

**Remaining limitation:** the current Company choice carries origins, not a question generation. Two consecutive questions offering the same button yield indistinguishable answers. This check cannot prove which screen a click came from. A stronger guarantee would require a question-bound token with issuance, expiry, API and channel compatibility rules. Do not use message text, an access grant or a task ID as a substitute. The existing `resumeId` contract is unchanged.

### Effective request and visible input

`HeldTurn.asked` is the effective business request. `HeldTurn.typed` determines how the turn is shown. Both are read-only to ordinary callers. The eleven substitutions across answers, Company selection, decisions, sign-in and login continuation now use `replaceRequest()` in `chat-turn.ts`.

| Transition                      | `asked`                                        | `typed`                                                     |
| ------------------------------- | ---------------------------------------------- | ----------------------------------------------------------- |
| Initial input                   | Original message or reconstructed button label | `undefined`                                                 |
| Answer unlocks another request  | Retained, corrected or combined request        | `{show: ...}` supplies the words or label shown instead     |
| Same user line already recorded | Remaining request                              | `"already-shown"` sets `null`, suppressing a duplicate line |

A replacement cannot restore `undefined`. `recordCompanyTurn()` can use the original reading as continuity evidence only when `written === asked` and `typed === undefined`. This also matters if the two texts happen to be identical. The transition updates the existing object so `turnAddressed()` still observes the final target and request. The [B1 map](architecture-map.md) now finds one assignment per field instead of eleven per field; the 27 direct writes to `Run.asking` have **not** been centralized.

## B2.2 · Which task remains in focus?

`task-memory.ts` owns the current record. A task has a stable ID, ordered participants, account provenance, an optional revision on old records, last activity and a transition reason. `active`, `waiting-login` and `suspended` are stored states. `new`, `continuation`, `correction` and `resume` describe how it became current. A closed task is removed; `ended` is a temporary barrier, not another live task.

```mermaid
stateDiagram-v2
    [*] --> Active: new request
    Active --> Active: continuation or same-task correction
    Active --> Waiting: request needs login
    Waiting --> Active: wait expires or is superseded
    Active --> Suspended: pause or another focus
    Waiting --> Suspended: pause or another focus
    Suspended --> Active: resume without a live wait
    Suspended --> Waiting: resume with a matching live wait
    Active --> Ended: cancel or complete
    Waiting --> Ended: cancel or complete
    Ended --> Active: fresh request, fresh ID
```

- **Focus and revision:** at most one non-suspended task, at most three retained. A routed continuation must preserve the ordered group. A fresh input advances the revision; recording the same turn's wait and answer does not advance it twice. Resuming focus does not run the original request.
- **Wait:** `pausedWait` in the test means a suspended task plus a retained wait. It is not a fourth persisted state. `isCurrentWaitingRequest()` must reject it until focus returns. Being current still does not establish consent. `canResume`, `currentResume` and `matchesResumeAnswer` are separate guards.
- **Expiry and privacy:** a wait expires at `at + RESUME_MS` (30 minutes). Idle task pruning occurs **after** `touched + TASK_IDLE_MS` (24 hours). Losing a participant or account provenance can retire a task. Forgetting is not a user cancellation. Maintenance can change the record even during a lookup.
- **End:** cancellation and completion both block unanchored short follow-ups. The marker is cleared on activation or pruned after expiry. Ending conversational focus is not cancelling a Company order or an outstanding operation.

## Reproduce offline

```sh
cd packages/pap-agent
OPENAI_API_KEY='' TYPESAFE_API_KEY='' node_modules/.bin/vitest run --maxWorkers=2 \
  src/conversation-state.test.ts src/task-state.test.ts \
  src/chat-answers.test.ts src/task-memory.test.ts src/task-routing-context.test.ts
```

- `conversation-state.test.ts` uses real `chatTurn()`, run acquisition, in-memory storage and reload. It scripts the model and replaces the connection with a synthetic read tool; fetch and approval dispatch fail the test. The matrix contains 12 starting records (three routing shapes, eight other question kinds and one orphan) × 15 distinct ordered selections of one to three origins × two connection orders = **360 cases**. Twelve are valid and 348 must refuse without tool or model work. Several seeded records are deliberately inconsistent controls, not estimates of real usage. Additional traces cover a removal, a prompt without retained input, and a question created by an actual turn followed by a stale, valid and repeated answer.
- Two nine-turn traces combine correction, clarification, pause, obsolete button, local resume, cancellation, a short fragment and a fresh task, reversing connection order. They check effective request, visible history, revision and read effects at the relevant boundaries.
- `task-state.test.ts` encodes a separate, bounded oracle for **one** task. It checks 29 declared edges across seven projected states and all 903 nonempty paths up to length five from empty. The test copies the record before each edge, removing same-turn `WeakMap` associations. It exercises the real task helpers; copying is not a storage or concurrency test. Multi-task ordering, legacy migration and login continuity have separate suites.

These checks test state and side effects under controlled interpretations. They do not measure Jev or GPT quality, authorize automatic sign-in continuation, or change any production setting.
