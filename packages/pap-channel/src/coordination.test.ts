import { afterEach, expect, it, vi } from "vitest";
import {
  ChannelSession,
  ConsentContinuation,
  consentProgress,
  PendingReader,
  readTerminalEvent,
} from "./index.ts";

const company = "https://one.example";

it("does not treat activity, an unchanged grant or an ended conversation as consent", () => {
  const wait = { origin: company, baseline: 4 };
  const view = {
    origin: company,
    signedIn: true,
    consentVersion: 4,
    pending: false,
  };
  expect(consentProgress(wait, view, true)).toBe("not_completed");
  expect(consentProgress(wait, { ...view, pending: true }, true)).toBe(
    "pending",
  );
  expect(consentProgress(wait, { ...view, consentVersion: 5 }, true)).toBe(
    "completed",
  );
  expect(consentProgress(wait, { ...view, consentVersion: 5 }, false)).toBe(
    "not_completed",
  );
  expect(
    consentProgress(
      wait,
      { ...view, origin: "another", consentVersion: 5 },
      true,
    ),
  ).toBe("not_completed");
  expect(
    consentProgress(
      wait,
      { ...view, signedIn: false, consentVersion: 5 },
      true,
    ),
  ).toBe("not_completed");
});

it("only claims a still-current explicit read continuation once", () => {
  const channel = new ChannelSession();
  const scope = channel.switchConversation("conv");
  const continuation = new ConsentContinuation(scope);
  const answer = { resume: company };
  const offer = { key: "message-1", answer };
  const ready = { signedIn: [company], pendingProposal: false };
  expect(continuation.claim(undefined, ready)).toBeUndefined();
  expect(
    continuation.claim(
      { ...offer, answer: { approve: "x", ...answer } },
      ready,
    ),
  ).toBeUndefined();
  expect(
    continuation.claim(offer, { ...ready, signedIn: ["another"] }),
  ).toBeUndefined();
  expect(
    continuation.claim(offer, { ...ready, pendingProposal: true }),
  ).toBeUndefined();
  const bound = {
    resume: company,
    resumeId: "62ed0184-b46c-4e12-9b22-bb6726472662",
  };
  for (const invalid of [
    { ...bound, approve: "x" },
    { ...bound, resumeId: "malformed" },
    { ...bound, resumeId: null },
  ]) {
    expect(
      continuation.claim({ ...offer, answer: invalid }, ready),
    ).toBeUndefined();
  }
  expect(continuation.claim({ ...offer, answer: bound }, ready)).toBe(bound);
  expect(
    continuation.claim({ key: "new-message", answer: bound }, ready),
  ).toBeUndefined();
  expect(continuation.claim(offer, ready)).toBe(answer);
  expect(continuation.claim(offer, ready)).toBeUndefined();
  channel.endConversation(scope);
  expect(
    continuation.claim({ ...offer, key: "message-2" }, ready),
  ).toBeUndefined();
});

it("returns the first terminal result without waiting for EOF or leaking trailing events", async () => {
  const controller = new AbortController();
  const seen = vi.fn();
  const result = await readTerminalEvent<number, number>(
    controller.signal,
    async (consume) => {
      if (consume(1) === false) return;
      expect(consume(2)).toBe(false);
      expect(consume(3)).toBe(false);
      await new Promise(() => {});
    },
    (value) => {
      seen(value);
      if (value >= 2) return { kind: "result", value };
    },
  );
  expect(result).toBe(2);
  expect(seen.mock.calls).toEqual([[1], [2]]);
});

it("distinguishes terminal error, EOF before final, and cancellation", async () => {
  const controller = new AbortController();
  const { signal } = controller;
  const error = new Error("terminal");
  await expect(
    readTerminalEvent(
      signal,
      async (consume) => {
        consume(0);
      },
      () => ({ kind: "error", error }),
    ),
  ).rejects.toBe(error);
  expect(
    await readTerminalEvent(
      signal,
      async () => {},
      () => undefined,
    ),
  ).toBeUndefined();
  const pending = readTerminalEvent(
    signal,
    () => new Promise(() => {}),
    () => undefined,
  );
  controller.abort();
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
});

afterEach(() => vi.useRealTimers());

it("coalesces pending reads and never publishes a superseded or reset response", async () => {
  vi.useFakeTimers();
  const reader = new PendingReader<string>(50);
  const loaders: { signal: AbortSignal; resolve: (value: string) => void }[] =
    [];
  const load = (signal: AbortSignal) =>
    new Promise<string>((resolve) => loaders.push({ signal, resolve }));
  const publish = vi.fn();
  const onError = vi.fn();
  const read = { load, publish, onError };
  const inFlight = reader.refresh(read);
  expect(reader.refresh(read)).toBe(inFlight);
  await vi.advanceTimersByTimeAsync(0);
  reader.invalidate(read);
  reader.invalidate(read);
  expect(loaders[0]!.signal.aborted).toBe(true);
  loaders[0]!.resolve("old");
  await vi.advanceTimersByTimeAsync(50);
  expect(loaders).toHaveLength(2);
  loaders[1]!.resolve("fresh");
  expect(await inFlight).toBe("fresh");
  expect(publish.mock.calls).toEqual([["fresh"]]);
  const oldSession = reader.refresh(read);
  await vi.advanceTimersByTimeAsync(0);
  reader.reset();
  loaders[2]!.resolve("private");
  expect(await oldSession).toBeUndefined();
  expect(publish.mock.calls).toEqual([["fresh"]]);
  expect(onError).not.toHaveBeenCalled();
});
