import { expect, it, vi } from "vitest";
import { ChatCapacity } from "./chat-capacity";
import { PreparedTrace } from "./prepared-trace";
import { notSent } from "./extension-request";
import { pushTraceEvent, traceEventAt } from "./protocol-event";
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
  pushTraceEvent(trace, "A session", { kind: "session", signedIn: false });
  expect(turn).toEqual(["routing"]);
  trace.attach(turn);
  notSent(trace, "permission", "GET", "/account");
  expect(turn).toEqual([
    "routing",
    "A session",
    "Not sent · GET /account · permission not granted",
  ]);
  expect(traceEventAt(turn, 1)).toEqual({
    kind: "session",
    signedIn: false,
  });
  expect(traceEventAt(turn, 2)).toEqual({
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
