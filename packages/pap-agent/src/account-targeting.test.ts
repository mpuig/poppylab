import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { accountAction, readAccount } from "./account";
import {
  decideProposal,
  getConversation,
  listPending,
  getStandingInstructions,
  putStandingInstruction,
  sendMessage,
  startSignIn,
} from "./api";
import { conversationEnded } from "./limits";
import {
  configureBackend,
  createRun,
  memoryBackend,
  listConversations,
  readConversation,
  releaseRun,
} from "./runs";
import { runWithAgentRuntime } from "./runtime-config";
import { createSignInLink } from "./sign-in-links";
import type { Caller } from "./web";

const visitor = "visitor";
const company = "https://bank.example";
const fallbackCompany = "http://juniper.localhost:4100";
const caller: Caller = {
  user: () => visitor,
  origin: "http://localhost:3000",
  authentic: true,
  localDev: true,
  ip: null,
  signIns: { bind() {}, holds: () => false, release() {} },
  account: { id: "account", session: "session", via: "bearer" },
};
let store: ReturnType<typeof memoryBackend>;
const fetchMock = vi.fn(() => {
  throw new Error("Unexpected network request");
});

beforeEach(() => {
  store = memoryBackend();
  configureBackend(store);
  vi.stubEnv("NODE_ENV", "development");
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  expect(fetchMock).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
  configureBackend(memoryBackend());
});

async function seed() {
  const held = await createRun(visitor, company);
  held.run.title = "Existing conversation";
  expect(await releaseRun(visitor, held)).toBe(true);
  return { id: held.id, key: `run:${held.id}` };
}

function contend(key: string, writes: number) {
  const get = store.get;
  store.get = async (user, name) => {
    const result = await get(user, name);
    if (user === visitor && name === "demo" && writes-- > 0) {
      const current = (await get(user, key))!;
      expect(await store.put(user, key, current.value, current.version)).toBe(
        true,
      );
    }
    return result;
  };
}

const conflict = { status: 409, code: "conversation_read_conflict" };
const missing = { status: 404, code: "conversation_not_found" };
const approval = {
  company,
  proposal: "order",
  decision: "approve",
  revision: "r1",
} as const;

it("does not turn an incomplete sweep into an empty inbox or conversation list", async () => {
  const { key } = await seed();
  contend(key, 8);
  await expect(listConversations(visitor)).rejects.toMatchObject({
    name: "ConversationReadConflict",
  });
  expect(await listPending(caller)).toMatchObject({ ok: false, ...conflict });
  expect(await listConversations(visitor)).toHaveLength(1);
});

it("re-reads the latest row after one lost version check", async () => {
  const { id, key } = await seed();
  contend(key, 1);
  expect(await getConversation(caller, id)).toMatchObject({ ok: true });
});

it("reports a read conflict, not absence, when the retry allowance is exhausted", async () => {
  const { id, key } = await seed();
  contend(key, 4);
  await expect(readConversation(visitor, id)).rejects.toMatchObject({
    name: "ConversationReadConflict",
  });
  expect(await readConversation(visitor, id)).toMatchObject({
    title: "Existing conversation",
  });
});

it.each([
  ["conversation state", (id: string) => getConversation(caller, id)],
  [
    "standing instructions",
    (id: string) => getStandingInstructions(caller, id),
  ],
  ["message", (id: string) => sendMessage(caller, id, { text: "Hello" })],
  ["proposal decision", (id: string) => decideProposal(caller, id, approval)],
  [
    "sign-in link",
    (id: string) => createSignInLink(caller, id, { company, access: "read" }),
  ],
] as const)(
  "reports contention to the %s API as a conflict",
  async (_name, call) => {
    const { id, key } = await seed();
    contend(key, 4);
    expect(await call(id)).toMatchObject({ ok: false, ...conflict });
    expect(await store.list(visitor, "run:")).toHaveLength(1);
  },
);

it("reports contention to the Playground reload and end check without reporting missing", async () => {
  const { id, key } = await seed();
  contend(key, 8);
  for (const reply of [
    await readAccount(id, caller),
    await conversationEnded(visitor, id),
  ]) {
    expect(reply).toMatchObject({
      status: conflict.status,
      body: { code: conflict.code },
    });
  }
});

it.each([
  ["proposal decision", (id: string) => decideProposal(caller, id, approval)],
  ["sign-in", (id: string) => startSignIn(caller, id, { company })],
  [
    "standing instruction",
    (id: string) =>
      putStandingInstruction(caller, id, { company, instruction: null }),
  ],
] as const)(
  "never falls back when a conversation vanishes after the %s preflight",
  async (_name, call) => {
    const get = store.get;
    for (const localOrigins of [[], [fallbackCompany]]) {
      const { id, key } = await seed();
      let reads = 0;
      store.get = async (user, name) => {
        const result = await get(user, name);
        if (name === key && ++reads === 2)
          expect(await store.remove(user, name, result!.version)).toBe(true);
        return result;
      };
      await runWithAgentRuntime(
        {
          storage: store,
          serving: true,
          accountOrigins: [company],
          localOrigins,
        },
        async () => {
          expect(await call(id)).toMatchObject({ ok: false, ...missing });
          expect(await store.list(visitor, "run:")).toEqual([]);
        },
      );
      store.get = get;
    }
  },
);

it("reports a conflict when account acquisition fails but the conversation still exists", async () => {
  const { id, key } = await seed();
  const get = store.get;
  let epochChecks = 0;
  store.get = async (user, name) => {
    const result = await get(user, name);
    if (name === "demo" && ++epochChecks === 2) {
      const current = (await get(user, key))!;
      expect(await store.put(user, key, current.value, current.version)).toBe(
        true,
      );
    }
    return result;
  };
  expect(await decideProposal(caller, id, approval)).toMatchObject({
    ok: false,
    ...conflict,
  });
  expect(await store.list(visitor, "run:")).toHaveLength(1);
});

it("keeps the ended response for targeted account APIs and the Playground's untargeted fallback", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const { id } = await seed();
  vi.advanceTimersByTime(30 * 60_000);
  expect(await startSignIn(caller, id, { company })).toMatchObject({
    ok: false,
    status: 410,
    code: "conversation_ended",
  });
  const result = await runWithAgentRuntime(
    { storage: store, serving: true, localOrigins: [fallbackCompany] },
    () =>
      accountAction(
        { shown: fallbackCompany, read: async () => ({ action: "unknown" }) },
        caller,
      ),
  );
  expect(result).toMatchObject({
    status: 400,
    body: { code: "account_request_failed" },
  });
  expect(result.conversation).toBeDefined();
  expect(result.conversation).not.toBe(id);
});
