export type SseFrame = {
  event?: string;
  data: string;
};

/**
 * Parses a `text/event-stream` `ReadableStream<Uint8Array>` into discrete SSE
 * frames. Works with `fetch()` responses so callers can send `Authorization`
 * headers (which native `EventSource` does not support). Return `false` from
 * `onFrame` to stop reading and cancel the stream. Comments are not frames.
 */
export async function parseSseStream(
  body: ReadableStream<Uint8Array>,
  onFrame: (frame: SseFrame) => void | false,
  signal?: AbortSignal,
  onComment?: () => void,
): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let eventName = "";
  let dataLines: string[] = [];
  const cancel = () => void reader.cancel().catch(() => {});
  signal?.addEventListener("abort", cancel, { once: true });

  const flush = () => {
    if (dataLines.length === 0) {
      eventName = "";
      return;
    }
    const data = dataLines.join("\n");
    const event = eventName;
    eventName = "";
    dataLines = [];
    return onFrame(event ? { event, data } : { data });
  };

  try {
    while (true) {
      if (signal?.aborted) return;
      const { value, done } = await reader.read();
      if (signal?.aborted) return;
      if (done) return; // An event without its final blank line is incomplete.
      buffer += decoder.decode(value, { stream: true });

      let newlineIndex = buffer.indexOf("\n");
      while (newlineIndex >= 0) {
        let line = buffer.slice(0, newlineIndex);
        buffer = buffer.slice(newlineIndex + 1);
        if (line.endsWith("\r")) {
          line = line.slice(0, -1);
        }

        if (line === "") {
          if (flush() === false || signal?.aborted) return;
        } else if (line.startsWith(":")) {
          onComment?.();
        } else if (line.startsWith("event:")) {
          eventName = line.slice(6).trim();
        } else if (line.startsWith("data:")) {
          const rest = line.slice(5);
          dataLines.push(rest.startsWith(" ") ? rest.slice(1) : rest);
        }

        newlineIndex = buffer.indexOf("\n");
      }
    }
  } finally {
    signal?.removeEventListener("abort", cancel);
    cancel();
    reader.releaseLock();
  }
}
