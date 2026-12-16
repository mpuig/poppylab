import { expect, it, vi } from "vitest";
import { ChatCapacity } from "./chat-capacity";
import { PreparedTrace } from "./prepared-trace";
import { notSent } from "./extension-request";
import { logEntry } from "./protocol-log";
import { eventLine, traceText } from "./protocol-event";
import { chatTurn } from "./chat";

it("does not silently upgrade legacy restricted requests to ordinary chat", async () => {
  const read = vi.fn();
  const input = { read, nativeRead: true };
  const result = await chatTurn(input, {
    authentic: true,
    localDev: true,
    ip: "local",
    origin: "https://local.example",
    signIns: { bind: vi.fn(), holds: () => false, release: vi.fn() },
    user: () => "fixture",
  });
  expect(result.status).toBe(400);
  expect(read).not.toHaveBeenCalled();
});

it("keeps speculative traces isolated and forwards later corrections to the adopted log", () => {
  const trace = new PreparedTrace();
  const turn = ["routing"];
  trace.push(eventLine("A session", { kind: "session", signedIn: false }));
  expect(turn).toEqual(["routing"]);
  trace.attach(turn);
  notSent(trace, "permission", "GET", "/account");
  expect(turn.map(traceText)).toEqual([
    "routing",
    "A session",
    "Not sent · GET /account · permission not granted",
  ]);
  expect(logEntry(turn[1]!).event).toEqual({
    kind: "session",
    signedIn: false,
  });
  expect(logEntry(turn[2]!).event).toEqual({
    kind: "not-sent",
    reason: "permission",
    target: "/account",
  });
  expect(() => trace.attach([])).toThrow();
});

it.each([false, true])(
  "bounds concurrent turns and starts independently (public: %s)",
  (mode) => {
    const capacity = new ChatCapacity();
    const now = Date.now();
    const concurrent = mode ? 20 : 3,
      starts = mode ? 120 : 20;
    const holders = Array.from({ length: concurrent }, () =>
      capacity.acquire(mode, now)!,
    );
    expect(capacity.acquire(mode, now)).toBeUndefined();
    for (const release of holders) {
      release();
      release();
    }
    for (let i = concurrent; i < starts; i++) capacity.acquire(mode, now)!();
    expect(capacity.acquire(mode, now)).toBeUndefined();
    expect(capacity.acquire(mode, now + 60001)).toBeTypeOf("function");
  },
);
