import type { AgentEvent, PendingItem } from "../../shared/types.ts";

export function affectsPendingInbox(event: AgentEvent): boolean {
  // Even a transcript edit can open, replace or consume a question. An
  // opening state also covers changes missed since the previous connection.
  // Session termination clears the inbox instead of asking for it again.
  return event.type !== "session.ended";
}

type PendingRead = {
  load: () => Promise<PendingItem[] | undefined>;
  publish: (items: PendingItem[] | undefined) => void;
  onError: (error: unknown) => void;
};

type PendingResult = PendingItem[] | undefined;

function pendingBatch(read: PendingRead) {
  let resolve!: (items: PendingResult) => void;
  const promise = new Promise<PendingResult>((done) => (resolve = done));
  return {
    ...read,
    promise,
    resolve,
    revision: 0,
    startedRevision: -1,
    timer: undefined as ReturnType<typeof setTimeout> | undefined,
  };
}

type PendingBatch = ReturnType<typeof pendingBatch>;
const COALESCE_MS = 50;

/** Manual, voice and SSE reads share the first result that is still current. */
export class PendingInbox {
  private batch: PendingBatch | undefined;

  refresh(read: PendingRead): Promise<PendingResult> {
    const batch = (this.batch ??= pendingBatch(read));
    if (batch.startedRevision !== batch.revision) void this.run(batch);
    return batch.promise;
  }

  invalidate(read: PendingRead): void {
    const batch = (this.batch ??= pendingBatch(read));
    batch.revision++;
    batch.timer ??= setTimeout(() => void this.run(batch), COALESCE_MS);
  }

  reset(): void {
    const batch = this.batch;
    this.batch = undefined;
    if (batch) {
      clearTimeout(batch.timer);
      batch.resolve(undefined);
    }
  }

  private async run(batch: PendingBatch): Promise<void> {
    clearTimeout(batch.timer);
    batch.timer = undefined;
    const revision = (batch.startedRevision = batch.revision);
    let items: PendingResult;
    let failure: { error: unknown } | undefined;
    try {
      items = await batch.load();
    } catch (error) {
      failure = { error };
    }
    // A newer read, another SSE change or a session reset supersedes this reply.
    if (this.batch !== batch || revision !== batch.revision) return;
    this.batch = undefined;
    batch.publish(items);
    batch.resolve(items);
    if (failure) batch.onError(failure.error);
  }
}
