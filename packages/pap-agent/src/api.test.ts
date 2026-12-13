import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getConversation, sendMessage, startConversation } from "./api";
import {
  acquireRun,
  configureBackend,
  loadRun,
  memoryBackend,
  releaseRun,
} from "./runs";
import type { Caller } from "./web";

const visitor = "visitor";
const caller: Caller = {
  authentic: true,
  localDev: true,
  origin: "http://localhost:3000",
  ip: "127.0.0.1",
  user: () => visitor,
  signIns: { holds: () => false, bind: () => {}, release: () => {} },
};

beforeEach(() => {
  vi.stubEnv("NODE_ENV", "development");
  configureBackend(memoryBackend());
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  configureBackend(memoryBackend());
});

it("keeps the first conversation available for its first message after starting a second", async () => {
  const first = await startConversation(caller);
  const second = await startConversation(caller);
  if (!first.ok || !second.ok) throw new Error("Expected two starts");
  expect(second.value.id).not.toBe(first.value.id);
  const turn = await sendMessage(caller, first.value.id, { text: "Hi" });
  expect(turn).toMatchObject({
    ok: true,
    value: { conversation: first.value.id },
  });
  expect(await getConversation(caller, first.value.id)).toMatchObject({
    ok: true,
    value: { messages: expect.arrayContaining([{ from: "user", text: "Hi" }]) },
  });
});

it("reports a save conflict rather than returning an unsaved turn", async () => {
  const store = memoryBackend();
  configureBackend(store);
  const started = await startConversation(caller);
  if (!started.ok) throw new Error("Expected a start");
  const { id } = started.value;
  const put = store.put.bind(store);
  let replaced = false;
  store.put = async (bucket, key, value, expected, expires) => {
    if (
      !replaced &&
      key === `run:${id}` &&
      (value as { busy?: boolean }).busy === false
    ) {
      replaced = true;
      vi.useFakeTimers({ now: Date.now() + 121000 });
      const other = await acquireRun(visitor, id);
      if (!other || other === "busy") throw new Error("Expected a new lock");
      other.run.title = "Other request";
      expect(await releaseRun(visitor, other)).toBe(true);
    }
    return put(bucket, key, value, expected, expires);
  };
  const turn = await sendMessage(caller, id, { text: "Hello Iris" });
  expect(replaced).toBe(true);
  expect(turn).toMatchObject({
    ok: false,
    status: 409,
    code: "conversation_save_conflict",
  });
  expect(turn).not.toHaveProperty("value");
  expect(await getConversation(caller, id)).toMatchObject({
    ok: true,
    value: { messages: [] },
  });
  expect((await loadRun(visitor, id))?.run.title).toBe("Other request");
});
