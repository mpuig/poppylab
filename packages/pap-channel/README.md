# @poppy-lab/pap-channel

Coordinate a TypeScript client of Iris across navigation, reloads and concurrent requests. Voice and Playground use the same package with different transports. It has no runtime dependencies and does not require React, WebRTC or a server runtime.

Use this package to decide **whether work still belongs on screen**. Use [the agent API](../../docs/pap-agent.md#over-http-apiv1) to authenticate, read state and request changes. `pap-client` is a different library: the agent uses it to talk to Companies.

## Use it in the workspace

From the repository root, replace `my-app` with the client workspace name:

```sh
pnpm --filter my-app add '@poppy-lab/pap-channel@workspace:*'
```

This is a private workspace package. Its entry point exports TypeScript source. Use a TypeScript-aware bundler. For a native client, implement the [same lifecycle rules](../../docs/channel-sdk.md#building-an-external-client) against HTTP instead.

## Restore a conversation without losing a draft

Keep one `ChannelSession` for the mounted client. The adapter below supplies authentication, response validation and rendering. Its `load` must reject incomplete snapshots, including a missing transcript or Company list. An empty list is valid.

```ts
import { ChannelSession } from "@poppy-lab/pap-channel";

type Snapshot = { id: string; active: boolean };
type Adapter<T extends Snapshot> = {
  load(id: string, signal: AbortSignal): Promise<T>;
  render(state: T): void;
  showRetry(error: unknown): void;
};

const channel = new ChannelSession();

export async function open<T extends Snapshot>(id: string, app: Adapter<T>) {
  const scope = channel.switchConversation(id, "opening");
  const read = scope.beginRestore();
  if (!read) return;

  let state: T;
  try {
    state = await app.load(id, read.signal);
    if (state.id !== id) throw new Error("Unexpected conversation");
  } catch (error) {
    if (read.finish(false)) app.showRetry(error);
    return;
  }
  if (!read.finish(true)) return; // Another read, switch or logout won.
  if (!state.active) channel.endConversation(scope);
  app.render(state);
}
```

Keep the draft outside the snapshot. Disable sends until `channel.conversation.phase === "open"`. Retry a failed opening by calling `open` again. For an in-place refresh, call `beginRestore()` on the current scope instead of switching generations. On logout call `channel.resetSession()` and clear private UI and credentials.

## What to use next

| Need                                             | Export                                                          | Adapter responsibility                                                                                                    |
| ------------------------------------------------ | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Serialize sends                                  | `channel.conversation.enqueue`                                  | Check the latest state at dispatch. Publish changes that block the next send before returning.                            |
| Keep the old screen until a replacement succeeds | `channel.beginReplacement`                                      | Validate the response, then commit or cancel the attempt.                                                                 |
| Merge a decision response with ordered events    | `ProposalReconciler`                                            | Keep raw events separate from the display list. Check the exact revision again before acting.                             |
| Resume a read once                               | `consentProgress`, `ConsentContinuation`                        | Verify the actual grant and current automatic offer. Forward its complete answer.                                         |
| Refresh a shared inbox                           | `PendingReader`                                                 | Reset on identity changes. Treat results as display data.                                                                 |
| Finish a streamed turn                           | `readTerminalEvent`                                             | Parse the wire format and cancel the reader after the terminal frame.                                                     |
| Validate ordered answer deltas                   | `isAnswerDelta`, `deltaSequence`                                | Validate each finite-turn delta (`index` from 0, consistent `own`) before publishing progress. Progress is not a receipt. |
| Classify failed or refused decisions             | `decisionRecovery`, `decisionRecoveryState`, `retryNeedsReview` | Reload state before reopening manual review after a save failure or `409 approval_not_accepted`.                          |
| Hold unconfirmed decision evidence and cooldowns | `DecisionHold`, `activeCooldown`, `holdEvidence`                | Scope holds to the session and exact revision; weaker late errors never erase success evidence or shorten a hold.         |
| Combine cancellation sources                     | `composeAbortSignals`, `abortable`                              | Dispose listeners and stop underlying I/O where possible.                                                                 |

An aborted request may already have reached the server. Reload state rather than replaying a mutation. See the [full coordination guide](../../docs/channel-sdk.md) and [public exports](src/index.ts).

## Verify locally

```sh
pnpm --filter @poppy-lab/pap-channel typecheck
pnpm --filter @poppy-lab/pap-channel test
```
