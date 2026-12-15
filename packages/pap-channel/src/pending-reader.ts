import { abortable } from "./cancellation.ts";

export type PendingRead<T> = {
  load(signal: AbortSignal): Promise<T | undefined>;
  publish(result: T | undefined): void;
  onError(error: unknown): void;
};

function batchFor<T>(read: PendingRead<T>) {
  let finish!: (value: T | undefined) => void;
  const result = new Promise<T | undefined>((resolve) => {
    finish = resolve;
  });
  return {
    read,
    result,
    finish,
    timer: undefined as ReturnType<typeof setTimeout> | undefined,
    running: undefined as AbortController | undefined,
  };
}

type Batch<T> = ReturnType<typeof batchFor<T>>;

/** Share a pending-inbox refresh across views until the latest request settles. */
export class PendingReader<T> {
  private batch: Batch<T> | undefined;

  constructor(private readonly coalesceMs: number) {}

  refresh(read: PendingRead<T>): Promise<T | undefined> {
    const batch = (this.batch ??= batchFor(read));
    if (!batch.running) void this.run(batch);
    return batch.result;
  }

  invalidate(read: PendingRead<T>): void {
    const batch = (this.batch ??= batchFor(read));
    this.stopRead(batch);
    batch.timer ??= setTimeout(() => void this.run(batch), this.coalesceMs);
  }

  reset(): void {
    const batch = this.batch;
    this.batch = undefined;
    if (!batch) return;
    clearTimeout(batch.timer);
    batch.finish(undefined);
    this.stopRead(batch);
  }

  private stopRead(batch: Batch<T>): void {
    const running = batch.running;
    batch.running = undefined;
    running?.abort();
  }

  private async run(batch: Batch<T>): Promise<void> {
    clearTimeout(batch.timer);
    batch.timer = undefined;
    const running = (batch.running = new AbortController());
    let value: T | undefined;
    let failure: { error: unknown } | undefined;
    try {
      value = await abortable(running.signal, () =>
        batch.read.load(running.signal),
      );
    } catch (error) {
      failure = { error };
    }
    if (this.batch !== batch || batch.running !== running) return;
    this.batch = undefined;
    batch.finish(value);
    batch.read.publish(value);
    if (failure) batch.read.onError(failure.error);
  }
}
