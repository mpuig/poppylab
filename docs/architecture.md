# How Iris handles a request

Iris is the Personal Agent. A **channel** is the app through which a person talks to Iris. A **Company** is a service Iris contacts on that person's behalf. A channel talks to the agent, not to the Company's account API.

Follow one request: **“Show me my latest electricity bill.”** The person might type it in Playground or say it in Voice. They might then sign in, switch topics, or cancel. Which request can still run depends on the agent's stored conversation, not on the last words the model remembers.

## Components

```mermaid
flowchart TB
    Person[User] --> Playground[Playground: text and buttons]
    Person --> Voice[Voice: speech, text and cards]
    Voice <--> Realtime[OpenAI Realtime over WebRTC]
    Playground -. uses .-> SDK[pap-channel: local coordination]
    Voice -. uses .-> SDK
    Playground -->|Cookie routes| Host[Playground server]
    Voice -->|Voice proxy and /api/v1| Host
    Native[External client, e.g. iOS] -->|Bearer token and /api/v1| Host
    Host --> Agent[pap-agent: Iris runtime]
    Agent <--> Store[Conversation store]
    Agent -. optional routing .-> Jev[Jev]
    Voice -. optional checks via Voice server .-> Jev
    Agent <--> Models[Model adapters]
    Agent --> Client[pap-client: protocol transport]
    Client <--> Company[Company gateway and services]
```

The dashed edges mark local library use or optional checks. `pap-channel` is not a network hop. The Playground server hosts the agent for both clients. The separate Voice server proxies agent requests and handles Voice-specific services. A native app can use the HTTP contract directly.

| Question                             | Source of truth                                                                                                 |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------- |
| Can this callback update the screen? | The channel's current session, conversation generation and, in Voice, tool turn.                                |
| What did the person mean?            | The current question, the person's words or structured answer, and optional model interpretations.              |
| Which request is waiting?            | The stored task and continuation, including the exact sign-in wait.                                             |
| May Iris send this request?          | The agent runtime checks identity, access, scopes and operation policy. The Company enforces its own rules too. |
| Did the change happen?               | The Company's response or a separately attributed user report. Losing a response is not evidence of failure.    |

## From speech or text to a reply

```mermaid
sequenceDiagram
    actor User
    participant App as Channel
    participant Agent as Iris runtime
    participant Model as Model and tools
    participant Company
    alt Voice tool request
        User->>App: Speak the request
        App->>App: Check the live Realtime turn and tool arguments
    else Playground
        User->>App: Type a message or choose an answer
    end
    App->>Agent: Send a message or the original structured answer
    Agent->>Agent: Check conversation, question and task context
    opt Model-assisted turn
        Agent->>Model: Supply permitted context and available tools
        Model-->>Agent: Request a tool call
    end
    alt Read access is sufficient
        Agent->>Company: Read through the protocol client
        Company-->>Agent: Return the bill data
        Agent-->>App: Return the answer and updated state
    else Sign-in is required
        Agent->>Agent: Remember the request and required access
        Agent-->>App: Ask for sign-in
    end
    App-->>User: Display or speak the reply if still current
```

This diagram follows a Company read. Realtime can also answer without calling Iris. Scripted demo turns and many button actions need no model. A model-assisted turn can make several calls. Clients should treat streamed text as provisional until the terminal result arrives.

### System One and System Two

These names describe jobs, not two mandatory calls on every turn.

- **System One** supplies quick semantic signals. [Shared definitions](../packages/pap-agent/src/system-one.ts) describe completion, confirmation, correction, a topic change, continuation and interruption. [Routing](../packages/pap-agent/src/routing.ts) can use Jev with limited task hints, then fall back to ordinary routing. It does not send internal task IDs as instructions to Jev.
- **System Two** is the model-assisted work of interpreting a request, selecting tools and composing an answer. The [turn handler](../packages/pap-agent/src/chat.ts) can also answer directly from a structured choice or the record. A model asking to use a tool does not give it permission to do so.
- **The runtime** validates choices, gates tool execution and records outcomes. Company access, approval of exact terms and confirmation of execution are three different facts. Neither a semantic score nor fluent speech substitutes for any of them.

Voice defaults to native voice activity detection (VAD). In the experimental parallel mode, speech can start before Jev returns, but tool dispatch waits for a valid completion verdict. The optional spoken-approval check can veto an otherwise eligible action. See [Voice modes and limits](../apps/voice-demo/README.md#voice-approval-and-experimental-turn-end).

## When the bill requires sign-in

```mermaid
sequenceDiagram
    actor User
    participant App as Channel
    participant Agent as Iris runtime
    participant Company
    User->>App: Choose Sign in
    App->>Agent: Start consent for this Company
    Agent-->>App: Return the sign-in link
    App->>Company: Open the consent flow in a browser
    Company-->>Agent: Redirect through the callback
    Agent->>Agent: Validate grant, account continuity and waiting task
    App->>Agent: Observe events or read the conversation
    alt Current read with an explicit automatic continuation
        Agent-->>App: Offer the exact answer with resumeId
        App->>Agent: Send that answer once if still eligible
        Agent->>Agent: Recheck the wait under the conversation lock
        Agent->>Company: Read the requested bill if still allowed
        Company-->>Agent: Bill data
        Agent-->>App: Answer the original request
    else No eligible automatic continuation
        Agent-->>App: Current state, possibly a question for the user
        App-->>User: Show the current state without replaying the request
    end
```

A request that involves several Companies keeps their order in the pending request. A new request for the focused group invalidates earlier waits across its participants. Each new wait records its task's request revision, even if consent interrupts the turn before an answer enters history. On return, Iris checks that revision, the participants and the grant before resuming. If the person corrects the request while waiting, the old wording and Continue button can no longer trigger a read. The sign-in itself can still finish.

A sign-in can succeed after the person cancels the bill request. It grants access but does not revive the task. A later request at the same Company gets a different `resumeId`. Pressing the old button cannot consume the new wait.

Three kinds of memory have different lifetimes:

1. **Transcript:** what the person can review. Account changes can redact entries or disable earlier choices.
2. **Model context:** recent turns and a bounded summary. It can lose detail as the conversation grows. Account provenance controls what can be reused.
3. **[Task memory](../packages/pap-agent/src/task-memory.ts):** up to three tasks with stable internal identity, topic, ordered Companies, account provenance and activity. The request text lives in the waiting record. A task can be active, suspended or waiting for login. Completion and cancellation leave a terminal marker. The 24-hour idle cutoff and 30-minute continuation window do not extend the conversation's own lifetime.

See [continuity](chat-continuity.md#task-identity-and-channel-lifetime) and [consent checks](permission-consent.md#resuming-a-request-after-sign-in).

## When the person asks to pay instead

Reading a bill grants no authority to pay it. The Company can propose a change. Iris records the revision and shows its terms. A decision must name that exact Company, operation and revision. A new revision requires a new decision. The [operation policy](operation-policy.md) binds revisions to terms even after card eviction, checks standing authority at the durable checkpoint and distinguishes that checkpoint from a Company receipt. Neither Jev nor the language model decides whether execution is confirmed.

Suppose a person approves a payment and the connection drops. The client must not create a second payment. Refresh the conversation. If the outcome is `uncertain`, the person can check with the Company. When permitted, retry sends the **same approval**. Settlement records what the person found without sending a payment. A disconnected Company's evidence can be visible but not actionable.

The runtime makes separate decisions about **retention**, **disclosure** and **execution**. A late writer can contribute evidence without restoring a signed-out account's terms or overwriting the current conversation. See [operation policy](operation-policy.md) and [storage limits](portable-runtime.md#conversation-storage-and-conflicts).

## Where to make a change

| Change                                        | Start here                                                                                                                                    |
| --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Add a browser or native channel               | [Channel guide](channel-sdk.md), [TypeScript example](../packages/pap-channel/README.md), [HTTP contract](../packages/pap-agent/openapi.json) |
| Change how Playground restores a conversation | [Workspace lifecycle](chat-workspace.md#opening-and-restoring-a-conversation)                                                                 |
| Change WebRTC, interruption or live proposals | [Voice client map](../apps/voice-demo/README.md#client-lifecycle)                                                                             |
| Change which task a follow-up belongs to      | [Task routing context](../packages/pap-agent/src/task-routing-context.ts), [task memory](../packages/pap-agent/src/task-memory.ts)            |
| Change what a Company receives                | [Agent core](pap-agent.md), [Company conversation protocol](conversations.md)                                                                 |

Run `pnpm test` for the workspace suites and `pnpm e2e` for Playground browser scenarios. Voice has a [separate browser harness](../apps/voice-demo/README.md#client-lifecycle). Local simulations exercise ordering and cancellation, not live audio quality or provider latency.
