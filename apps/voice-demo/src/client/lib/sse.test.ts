import { describe, expect, it } from "vitest";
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

    await parseSseStream(stream, (frame) => frames.push(frame));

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
});
