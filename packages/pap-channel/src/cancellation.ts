/** Forward the first abort; dispose after successful work to release source listeners. */
export function composeAbortSignals(signals: readonly AbortSignal[]) {
  const controller = new AbortController();
  const listeners = new Map<AbortSignal, () => void>();
  const dispose = () => {
    for (const [signal, abort] of listeners)
      signal.removeEventListener("abort", abort);
    listeners.clear();
  };
  for (const signal of new Set(signals)) {
    const abort = () => {
      dispose();
      controller.abort(signal.reason);
    };
    if (signal.aborted) {
      abort();
      break;
    }
    listeners.set(signal, abort);
    signal.addEventListener("abort", abort, { once: true });
  }
  return { signal: controller.signal, dispose };
}

/** Reject promptly on abort even if the adapter cannot cancel its in-flight I/O. */
export async function abortable<T>(
  signal: AbortSignal,
  task: () => T | Promise<T>,
): Promise<T> {
  signal.throwIfAborted();
  let abort!: () => void;
  const canceled = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
  });
  try {
    const work = Promise.resolve().then(() => {
      signal.throwIfAborted();
      return task();
    });
    return await Promise.race([work, canceled]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}
