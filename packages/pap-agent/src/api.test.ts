import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  answerChoice,
  getConversation,
  sendMessage,
  startConversation,
} from "./api";
import { askToResume, keepRequest } from "./chat-questions";
import { connected } from "./company-fixture";
import {
  acquireRun,
  configureBackend,
  createRun,
  loadRun,
  memoryBackend,
  releaseRun,
} from "./runs";
import { backToPublic, keepPublicHistory, recordTurn } from "./transcript";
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

it.each(["open", "cleared", "unrelated"] as const)(
  "cancels auto-resume during sign-in with a %s question, without cancelling sign-in",
  async (question) => {
    const bank = "https://bank.example";
    const shop = "https://shop.example";
    const initial = await createRun(visitor, bank);
    const { run, id } = initial;
    const bankConnection = run.connections[0]!;
    const shopConnection = connected(shop, "Corner Shop");
    run.connections.push(shopConnection);
    const pending = {
      operation_id: "pending",
      revision: "r1",
      state: "proposed" as const,
      summary: "Change a delivery",
      terms: {},
      expires_at: new Date(Date.now() + 60_000).toISOString(),
    };
    shopConnection.operations = { pending };
    const auth = {
      state: "sign-in-state",
      verifier: "verifier",
      expires: Date.now() + 300_000,
      issuer: bank,
      scopes: "read",
    };
    const request = "Show my balance";
    // Even matching words don't identify the active request at another Company.
    recordTurn(run, shopConnection, request, "Sign in at the shop first");
    keepRequest(run, shopConnection, request, { access: "read" }, true);
    const otherResume = shopConnection.resume;
    recordTurn(run, bankConnection, request, "Sign in at the bank first");
    keepRequest(run, bankConnection, request, { access: "read" }, true);
    bankConnection.auth = auth;
    if (question === "open")
      run.asking = { signin: { company: bank, access: "read" } };
    if (question === "unrelated") run.asking = { resume: shop };
    expect(await releaseRun(visitor, initial)).toBe(true);

    const cancelled = await sendMessage(caller, id, {
      text: "Cancel this task",
    });
    expect(cancelled).toMatchObject({
      ok: true,
      value: {
        messages: expect.arrayContaining([
          expect.objectContaining({
            text: expect.stringContaining("dropped the current topic"),
          }),
        ]),
      },
    });
    const held = await acquireRun(visitor, id);
    if (!held || held === "busy")
      throw new Error("Expected the conversation lock");
    const [bankAfter, shopAfter] = held.run.connections;
    expect(bankAfter!.resume).toBeUndefined();
    expect(bankAfter!.auth).toEqual(auth);
    expect(shopAfter).toMatchObject({
      resume: otherResume,
      operations: { pending },
    });

    // Complete the account transition just as the sign-in callback does.
    delete bankAfter!.auth;
    keepPublicHistory(held.run, bankAfter!);
    bankAfter!.accountToken = "refresh-token";
    bankAfter!.scopes = "read";
    backToPublic(held.run, bankAfter!);
    expect(askToResume(held.run, bankAfter!)).toBeUndefined();
    expect(await releaseRun(visitor, held)).toBe(true);
    const conversation = await getConversation(caller, id);
    if (!conversation.ok) throw new Error("Expected the conversation");
    expect(conversation.value.messages.every((message) => !message.goOn)).toBe(
      true,
    );

    const stale = await answerChoice(caller, id, { answer: { resume: bank } });
    expect(stale).toMatchObject({ ok: true });
    expect((await loadRun(visitor, id))?.run.calls).toBe(0);
  },
);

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
