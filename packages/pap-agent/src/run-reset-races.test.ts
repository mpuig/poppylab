import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { v1 } from "./api-http";
import { chat } from "./chat";
import {
  acquireRun,
  configureBackend,
  createRun,
  listConversations,
  loadRun,
  memoryBackend,
  moveConversations,
  readConversation,
  releaseRun,
  resetDemo,
  storedConversations,
  visitorOf,
} from "./runs";
import type { CookieStore } from "./web";

const cookies: CookieStore = {
  get: (name) =>
    name === "poppy_visitor" ? { value: "x".repeat(43) } : undefined,
  set: () => {},
};
const visitor = visitorOf(cookies)!;
let b: ReturnType<typeof memoryBackend>;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("NODE_ENV", "development");
  b = memoryBackend();
  configureBackend(b);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  configureBackend(memoryBackend());
});

it("archives displaced approval evidence even without a remaining card or transcript", async () => {
  const first = await createRun(visitor);
  const evidence = [
    {
      origin: "https://bank.example",
      operation_id: "transfer",
      revision: "r1",
      reference: "apr_uncertain",
    },
  ];
  first.run.displacedApprovals = evidence;
  expect(await releaseRun(visitor, first)).toBe(true);
  expect(await resetDemo(visitor)).toBe(true);
  expect(await storedConversations(visitor)).toMatchObject([
    { id: first.id, run: { archived: true, displacedApprovals: evidence } },
  ]);
});

it("rejects a first run CAS that crosses a successful reset's scan", async () => {
  expect(await resetDemo(visitor)).toBe(true);
  const before = await b.get(visitor, "demo");
  let missed: string | undefined;
  configureBackend({
    ...b,
    async put(user, key, run, expected, ...options) {
      if (!missed && key.startsWith("run:") && expected === null) {
        missed = key;
        expect(await resetDemo(user)).toBe(true);
      }
      return b.put(user, key, run, expected, ...options);
    },
  });
  const company = "https://company.example";
  await expect(createRun(visitor, company)).rejects.toMatchObject({
    reason: "conflict",
  });
  expect(missed).toBeDefined();
  expect(await b.get(visitor, missed!)).toBeUndefined();
  const next = await createRun(visitor, company);
  expect(next.run.epoch).not.toBe((before!.value as { epoch: string }).epoch);
  expect(next.run.connections[0]!.epoch).toBe(next.run.epoch);
});

it("does not return an acquired old identity when reset wins during the lock CAS", async () => {
  const first = await createRun(visitor);
  first.run.title = "Kept evidence";
  expect(await releaseRun(visitor, first)).toBe(true);
  const key = `run:${first.id}`;
  let raced = false;
  configureBackend({
    ...b,
    async put(user, name, value, expected, ...options) {
      const saved = await b.put(user, name, value, expected, ...options);
      if (!raced && saved && name === key) {
        raced = true;
        expect(await resetDemo(user)).toBe(true);
      }
      return saved;
    },
  });
  expect(await acquireRun(visitor, first.id)).toBeUndefined();
  expect(raced).toBe(true);
  expect(await readConversation(visitor, first.id)).toMatchObject({
    archived: true,
    title: "Kept evidence",
  });
});

it("does not let an older reset archive a conversation in a newer epoch", async () => {
  let newer: string | undefined;
  let raced = false;
  configureBackend({
    ...b,
    async put(user, name, value, expected, ...options) {
      const saved = await b.put(user, name, value, expected, ...options);
      if (!raced && saved && name === "demo") {
        raced = true;
        expect(await resetDemo(user)).toBe(true);
        const held = await createRun(user);
        expect(await releaseRun(user, held)).toBe(true);
        newer = held.id;
      }
      return saved;
    },
  });
  expect(await resetDemo(visitor)).toBe(true);
  expect((await loadRun(visitor, newer))?.id).toBe(newer);
  expect(await listConversations(visitor)).toMatchObject([
    { id: newer, active: true },
  ]);
});

it("fences moved conversations with the destination's epoch without changing Company identity", async () => {
  expect(await resetDemo(visitor)).toBe(true);
  const first = await createRun(visitor, "https://company.example");
  first.run.title = "Moved conversation";
  expect(await releaseRun(visitor, first)).toBe(true);
  const account = "account-user";
  expect(await resetDemo(account)).toBe(true);
  expect(await moveConversations(visitor, account)).toEqual({
    moved: 1,
    skipped: 0,
  });
  expect((await loadRun(account, first.id))?.run.connections[0]).toMatchObject({
    visitor,
    epoch: first.run.epoch,
  });
  expect(await resetDemo(account)).toBe(true);
  expect(await acquireRun(account, first.id)).toBeUndefined();
  expect(await readConversation(account, first.id)).toMatchObject({
    archived: true,
    title: first.run.title,
  });
});

const post = (
  path: string,
  body: object,
  headers: Record<string, string> = {},
) =>
  new Request(`http://localhost:3000${path}`, {
    method: "POST",
    headers: {
      Origin: "http://localhost:3000",
      "Content-Type": "application/json",
      ...headers,
    },
    body: JSON.stringify(body),
  });

it.each([
  ["messages", { text: "Hello" }, undefined, 404, "conversation_not_found"],
  [
    "answers",
    { answer: { remove: ["https://company.example"] } },
    undefined,
    404,
    "conversation_not_found",
  ],
  ["messages", { text: "Hello" }, "Kept history", 410, "conversation_ended"],
] as const)(
  "refuses v1 %s when reset ends the run immediately after preflight (%s, title: %s)",
  async (path, body, title, status, code) => {
    const first = await createRun(visitor);
    if (title) first.run.title = title;
    expect(await releaseRun(visitor, first)).toBe(true);
    let raced = false;
    configureBackend({
      ...b,
      async get(user, key) {
        const snapshot = await b.get(user, key);
        if (!raced && key === "demo") {
          raced = true;
          expect(await resetDemo(user)).toBe(true);
        }
        return snapshot;
      },
    });
    const response = await v1(
      post(`/api/v1/conversations/${first.id}/${path}`, body),
      cookies,
    );
    expect(raced).toBe(true);
    expect(response.status).toBe(status);
    expect(await response.json()).toMatchObject({ code });
    const rows = await storedConversations(visitor);
    if (title)
      expect(rows).toMatchObject([
        { id: first.id, run: { title, archived: true } },
      ]);
    else expect(rows).toEqual([]);
  },
);

it("lets a Playground message with an unknown conversation continue in a new one", async () => {
  const unknown = "unknown_conversation";
  const response = await chat(
    post(
      "/api/chat",
      { provider: "demo", message: "Hello", companies: true },
      { "X-Poppy-Conversation": unknown },
    ),
    cookies,
  );
  expect(response.status).toBe(200);
  const id = response.headers.get("X-Poppy-Conversation");
  expect(id).toBeTruthy();
  expect(id).not.toBe(unknown);
  expect(await storedConversations(visitor)).toMatchObject([{ id }]);
});

it("returns the archive when a sweep wins the expired conversation's archive CAS", async () => {
  const first = await createRun(visitor);
  first.run.title = "A readable conversation";
  expect(await releaseRun(visitor, first)).toBe(true);
  vi.setSystemTime(first.run.expires + 1);
  let raced = false;
  configureBackend({
    ...b,
    async put(user, key, run, expected, ...options) {
      if (!raced && key === `run:${first.id}`) {
        raced = true;
        expect(await storedConversations(user)).toMatchObject([
          { id: first.id, run: { archived: true } },
        ]);
      }
      return b.put(user, key, run, expected, ...options);
    },
  });
  expect(await readConversation(visitor, first.id)).toMatchObject({
    archived: true,
    title: first.run.title,
  });
  expect(raced).toBe(true);
});
