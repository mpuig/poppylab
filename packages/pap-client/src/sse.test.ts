/**
 * §8.6: the event-stream parser, and the conversation stream reader against
 * a server that writes the stream in awkward pieces.
 */
import { createServer, type Server, type ServerResponse } from "node:http";
import { once } from "node:events";
import { decodeJwt } from "jose";
import { afterEach, expect, it } from "vitest";
import {
  ProtocolError,
  createIdentity,
  sseParser,
  streamConversationEvents,
  type ConversationStreamItem,
} from "./index.ts";

const servers: Server[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
async function endpoint(
  handler: (headers: Record<string, unknown>, res: ServerResponse) => void,
) {
  const server = createServer((req, res) => handler(req.headers, res));
  servers.push(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw Error("address");
  return `http://127.0.0.1:${address.port}`;
}

it("parses events split anywhere, with CR, LF or CRLF line ends", () => {
  const text =
    ': hello\r\nid: evt_1\r\ndata: {"a":\r\ndata: 1}\r\n\r\nevent: working\rdata: {}\r\rdata\n\nid: x\0y\ndata: z\n\n';
  const whole = sseParser().push(text);
  const parser = sseParser();
  const pieces = [...text].flatMap((ch) => parser.push(ch));
  expect(pieces).toEqual(whole);
  expect(whole).toEqual([
    { event: "message", data: '{"a":\n1}', id: "evt_1", lastEventId: "evt_1" },
    { event: "working", data: "{}", id: undefined, lastEventId: "evt_1" },
    { event: "message", data: "", id: undefined, lastEventId: "evt_1" },
    // An ID with a NUL is ignored.
    { event: "message", data: "z", id: undefined, lastEventId: "evt_1" },
  ]);
  expect(() => sseParser(10).push(`data: ${"x".repeat(20)}`)).toThrow(
    "Stream event is too large",
  );
});

it("reads a conversation stream: events, working and pieces of text, skipping what it doesn't know", async () => {
  let asked: Record<string, unknown> = {};
  const url = await endpoint((headers, res) => {
    asked = headers;
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const frames = [
      'event: working\ndata: {"working":true}\n\n',
      'event: text-delta\ndata: {"message_id":"msg_1","text":"Hel"}\n\n',
      "event: future\ndata: {}\n\n",
      "id: evt_bad\ndata: not json\n\n",
      // The SSE ID must be the event's own.
      'id: evt_9\ndata: {"id":"evt_8","type":"message"}\n\n',
      'id: evt_2\ndata: {"id":"evt_2","type":"message","message":{"text":"Hello"}}\n\n',
      'event: working\ndata: {"working":false}\n\n',
    ].join("");
    // Written a few bytes at a time.
    let at = 0;
    const next = () => {
      if (at >= frames.length) return res.end();
      res.write(frames.slice(at, (at += 7)));
      setImmediate(next);
    };
    next();
  });
  const items: ConversationStreamItem[] = [];
  const result = await streamConversationEvents(
    `${url}/c/events?cursor=evt_0`,
    { headers: { "poppy-version": "1.0" } },
    (item) => {
      items.push(item);
    },
    { allowedPrivateOrigins: [url], lastEventId: "evt_1" },
  );
  expect(asked).toMatchObject({
    accept: "text/event-stream",
    "last-event-id": "evt_1",
    "poppy-version": "1.0",
  });
  expect(items).toEqual([
    { type: "working", working: true },
    { type: "text-delta", message_id: "msg_1", text: "Hel" },
    {
      type: "event",
      event: { id: "evt_2", type: "message", message: { text: "Hello" } },
    },
    { type: "working", working: false },
  ]);
  expect(result).toEqual({
    streamed: true,
    lastEventId: "evt_2",
    ended: "closed",
  });
});

it("stops when asked, times out, and returns JSON or the error of a Company that answers that way", async () => {
  const open = await endpoint((_headers, res) => {
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.write('id: evt_1\ndata: {"id":"evt_1","type":"state"}\n\n');
  });
  expect(
    await streamConversationEvents(`${open}/e`, {}, async () => false, {
      allowedPrivateOrigins: [open],
    }),
  ).toEqual({ streamed: true, lastEventId: "evt_1", ended: "stopped" });
  expect(
    await streamConversationEvents(`${open}/e`, {}, () => {}, {
      allowedPrivateOrigins: [open],
      timeoutMs: 300,
    }),
  ).toEqual({ streamed: true, lastEventId: "evt_1", ended: "timeout" });

  // A streamed:true body is JSON like any other.
  const json = await endpoint((_headers, res) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end('{"events":[],"streamed":true}');
  });
  expect(
    await streamConversationEvents(`${json}/e`, {}, () => {}, {
      allowedPrivateOrigins: [json],
    }),
  ).toEqual({ streamed: false, read: { events: [], streamed: true } });

  const refused = await endpoint((_headers, res) => {
    res.writeHead(410, { "Content-Type": "application/json" });
    res.end('{"error":"cursor_expired"}');
  });
  const error = await streamConversationEvents(`${refused}/e`, {}, () => {}, {
    allowedPrivateOrigins: [refused],
  }).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(ProtocolError);
  expect(error).toMatchObject({ status: 410, code: "cursor_expired" });
});

const eventFrame = (id: string) =>
  `id: ${id}\ndata: {"id":"${id}","type":"state"}\n\n`;

it.each(["hung", "late completion"])(
  "times out a %s onItem without acknowledging it or delivering the next event",
  async (mode) => {
    let disconnected!: () => void;
    const closed = new Promise<void>((resolve) => (disconnected = resolve));
    const origin = await endpoint((_headers, res) => {
      res.once("close", disconnected);
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write(
        eventFrame("evt_1") + eventFrame("evt_2") + eventFrame("evt_3"),
      );
    });
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => (finish = resolve));
    const delivered: string[] = [];
    let consumerSignal: AbortSignal | undefined;
    const result = await streamConversationEvents(
      `${origin}/events`,
      {},
      async (item, signal) => {
        if (item.type !== "event") return;
        delivered.push(item.event.id);
        if (item.event.id === "evt_2") {
          consumerSignal = signal;
          await pending;
        }
      },
      { allowedPrivateOrigins: [origin], lastEventId: "evt_0", timeoutMs: 500 },
    );
    expect(result).toEqual({
      streamed: true,
      lastEventId: "evt_1",
      ended: "timeout",
    });
    expect(consumerSignal?.aborted).toBe(true);
    await closed;
    if (mode === "late completion") {
      finish();
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    expect(delivered).toEqual(["evt_1", "evt_2"]);
  },
);

it("uses the supplied cursor when the first onItem is still pending at timeout", async () => {
  const origin = await endpoint((_headers, res) => {
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.end(eventFrame("evt_1"));
  });
  const seen: string[] = [];
  await expect(
    streamConversationEvents(
      `${origin}/events`,
      {},
      (item) => {
        if (item.type === "event") seen.push(item.event.id);
        return new Promise(() => {});
      },
      { allowedPrivateOrigins: [origin], lastEventId: "evt_0", timeoutMs: 500 },
    ),
  ).resolves.toEqual({
    streamed: true,
    lastEventId: "evt_0",
    ended: "timeout",
  });
  expect(seen).toEqual(["evt_1"]);
});

it("rejects caller abort, signals onItem, and observes a late callback rejection", async () => {
  let disconnected!: () => void;
  const closed = new Promise<void>((resolve) => (disconnected = resolve));
  const origin = await endpoint((_headers, res) => {
    res.once("close", disconnected);
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.write(eventFrame("evt_1") + eventFrame("evt_2"));
  });
  const controller = new AbortController();
  const reason = new Error("consumer canceled");
  let fail!: (error: Error) => void;
  const pending = new Promise<void>((_, reject) => (fail = reject));
  const delivered: ConversationStreamItem[] = [];
  let cooperativeReason: unknown;
  await expect(
    streamConversationEvents(
      `${origin}/events`,
      { signal: controller.signal },
      (item, signal) => {
        delivered.push(item);
        signal.addEventListener(
          "abort",
          () => (cooperativeReason = signal.reason),
          { once: true },
        );
        controller.abort(reason);
        return pending;
      },
      { allowedPrivateOrigins: [origin] },
    ),
  ).rejects.toBe(reason);
  expect(cooperativeReason).toBe(reason);
  await closed;
  fail(new Error("late failure"));
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(delivered).toEqual([
    { type: "event", event: { id: "evt_1", type: "state" } },
  ]);
});

it("retries a DPoP nonce challenge with a new proof, signed headers, and the same cursor", async () => {
  const requests: Record<string, unknown>[] = [];
  const origin = await endpoint((headers, res) => {
    requests.push(headers);
    if (requests.length === 1) {
      res.writeHead(401, {
        "WWW-Authenticate": 'DPoP error="use_dpop_nonce"',
        "DPoP-Nonce": "server-nonce",
      });
      res.end();
      return;
    }
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.end(eventFrame("evt_1"));
  });
  const { privateKey } = await createIdentity();
  await expect(
    streamConversationEvents(`${origin}/events`, {}, () => {}, {
      allowedPrivateOrigins: [origin],
      lastEventId: "evt_0",
      dpop: {
        key: privateKey,
        resign: async () => ({ "poppy-session": "fresh" }),
      },
    }),
  ).resolves.toEqual({ streamed: true, lastEventId: "evt_1", ended: "closed" });
  expect(requests).toHaveLength(2);
  expect(requests[0]).toMatchObject({ "last-event-id": "evt_0" });
  expect(requests[1]).toMatchObject({
    "last-event-id": "evt_0",
    "poppy-session": "fresh",
  });
  expect(decodeJwt(String(requests[1]?.dpop))).toMatchObject({
    nonce: "server-nonce",
  });
});

it("does not retry a DPoP nonce challenge after the stream deadline", async () => {
  let requests = 0;
  const origin = await endpoint((_headers, res) => {
    requests++;
    res.writeHead(401, {
      "WWW-Authenticate": 'DPoP error="use_dpop_nonce"',
      "DPoP-Nonce": "nonce",
    });
    res.end();
  });
  const { privateKey } = await createIdentity();
  let resigned = false;
  let finish!: (headers: Record<string, string>) => void;
  const pending = new Promise<Record<string, string>>(
    (resolve) => (finish = resolve),
  );
  await expect(
    streamConversationEvents(`${origin}/events`, {}, () => {}, {
      allowedPrivateOrigins: [origin],
      dpop: {
        key: privateKey,
        resign: () => {
          resigned = true;
          return pending;
        },
      },
      timeoutMs: 500,
    }),
  ).rejects.toMatchObject({ name: "TimeoutError" });
  expect(resigned).toBe(true);
  finish({});
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(requests).toBe(1);
});

it("counts empty data lines and unknown field names toward maxEvent", () => {
  const emptyData = sseParser(32);
  expect(() => emptyData.push("data:\n".repeat(10))).toThrow(/too large/);

  const unknownField = sseParser(32);
  expect(() =>
    unknownField.push(`${"x".repeat(20)}\n${"y".repeat(20)}\n`),
  ).toThrow(/too large/);
});

it("flushes a trailing CR-terminated event on end()", () => {
  const p = sseParser();
  expect(p.push("event: event\rdata: hi\r\r")).toEqual([]);
  expect(p.end()).toEqual([
    { event: "event", data: "hi", id: undefined, lastEventId: "" },
  ]);
});

it("accepts case-insensitive Content-Type and flushes a trailing CR at EOF", async () => {
  const origin = await endpoint((_req, res) => {
    res.writeHead(200, { "Content-Type": "Text/Event-Stream; charset=utf-8" });
    res.end('event: working\rdata: {"working":false}\r\r');
  });
  const items: ConversationStreamItem[] = [];
  const result = await streamConversationEvents(
    `${origin}/events`,
    {},
    (item) => {
      items.push(item);
    },
    { allowedPrivateOrigins: [origin] },
  );
  expect(result).toEqual({
    streamed: true,
    lastEventId: undefined,
    ended: "closed",
  });
  expect(items).toEqual([{ type: "working", working: false }]);
});
