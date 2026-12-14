import { describe, expect, it, vi } from "vitest";
import { parseSseStream, type SseFrame } from "./sse.ts";

function streamFromChunks(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
}

describe("parseSseStream", () => {
  it("parses chunked SSE events and ignores heartbeat comments", async () => {
    const frames: SseFrame[] = [];
    const stream = streamFromChunks([
      ": keep-alive\n\n",
      'event: message.delta\ndata: {"type":"message.delta",',
      '"spoken":"Hola mundo."}\n\n',
      'event: turn\ndata: {"type":"turn","result":{"conversation":"c1"}}\r\n\r\n',
    ]);

    await parseSseStream(stream, (frame) => {
      frames.push(frame);
    });

    expect(frames).toEqual([
      {
        event: "message.delta",
        data: '{"type":"message.delta","spoken":"Hola mundo."}',
      },
      {
        event: "turn",
        data: '{"type":"turn","result":{"conversation":"c1"}}',
      },
    ]);
  });

  it("distinguishes explicit event names and does not dispatch an unterminated event at EOF", async () => {
    const onFrame = vi.fn();
    const onComment = vi.fn();
    await parseSseStream(
      streamFromChunks([
        ": keep-",
        "alive\r\n\r\ndata: first\n\nevent: message\ndata: second\n\ndata: incomplete\n",
      ]),
      onFrame,
      undefined,
      onComment,
    );
    expect(onComment).toHaveBeenCalledOnce();
    expect(onFrame.mock.calls).toEqual([
      [{ data: "first" }],
      [{ event: "message", data: "second" }],
    ]);
  });

  it("cancels a pending read on abort without dispatching an incomplete frame", async () => {
    const cancel = vi.fn();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("data: partial\n"));
      },
      cancel,
    });
    const controller = new AbortController();
    const onFrame = vi.fn();
    const reading = parseSseStream(stream, onFrame, controller.signal);
    await Promise.resolve();
    controller.abort();
    await reading;
    expect(cancel).toHaveBeenCalledOnce();
    expect(onFrame).not.toHaveBeenCalled();
    expect(stream.locked).toBe(false);
  });
});
