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
