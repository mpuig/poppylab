import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  acquireRun,
  configureBackend,
  createRun,
  listConversations,
  loadRun,
  memoryBackend,
  moveConversations,
  nodeBackend,
  pendingSignIns,
  readConversation,
  releaseRun,
  resetDemo,
  runForState,
  storedConversations,
  type Backend,
} from "./runs";
import { readRunTransfer } from "./run-transfer-record";

import { connected } from "./company-fixture";
import { rememberEvidence, retainedEvidence } from "./native-evidence";
import { selectionFingerprint } from "./native-workspace";
import { recordTurn } from "./transcript";

const from = "browser-visitor";
const to = "agent-account";
const url = "https://bank.example";
let b: Backend;

beforeEach(() => {
  vi.useFakeTimers();
  b = memoryBackend();
  configureBackend(b);
});

afterEach(() => {
  vi.useRealTimers();
  configureBackend(memoryBackend());
});

function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => (resolve = done));
  return { promise, resolve };
}

async function seed() {
  const held = await createRun(from, url);
  held.run.title = "History belonging to this conversation";
  const company = held.run.connections[0]!;
  company.accountToken = "stored refresh token";
  company.auth = {
    state: "next-sign-in",
    expires: Date.now() + 600_000,
    verifier: "verifier",
    issuer: url,
    scopes: "read",
  };
  expect(await releaseRun(from, held)).toBe(true);
  return held.id;
}

async function hidden(visitor: string, id: string) {
  expect(await acquireRun(visitor, id)).toBeUndefined();
  expect(await readConversation(visitor, id)).toBeUndefined();
  expect(await listConversations(visitor)).not.toContainEqual(
    expect.objectContaining({ id }),
  );
  expect(await runForState(visitor, "next-sign-in")).toBeUndefined();
  expect(await pendingSignIns(visitor)).toEqual([]);
}

it("retires the source before publishing the token and pending sign-in", async () => {
  const id = await seed();
  const key = `run:${id}`;
  let checked = false;
  let publishing = true;
  configureBackend({
    ...b,
    async put(user, k, value, ...options) {
      if (
        user === from &&
        k === key &&
        readRunTransfer(value)?.handoff === "retired"
      ) {
        checked = true;
        expect(readRunTransfer((await b.get(to, key))?.value)?.handoff).toBe(
          "incoming",
        );
        await hidden(from, id);
        await hidden(to, id);
      }
      if (publishing && user === to && k === key && !readRunTransfer(value)) {
        publishing = false;
        const source = readRunTransfer((await b.get(from, key))?.value);
        expect(source).toMatchObject({ handoff: "retired" });
        expect(source).not.toHaveProperty("run");
      }
      return b.put(user, k, value, ...options);
    },
  });
  expect(await moveConversations(from, to)).toEqual({ moved: 1, skipped: 0 });
  expect(checked).toBe(true);
  await hidden(from, id);
  expect(await runForState(to, "next-sign-in")).toMatchObject({ id });
  expect(await pendingSignIns(to)).toEqual(["next-sign-in"]);
  expect(await acquireRun(to, id)).toMatchObject({
    run: {
      connections: [{ visitor: from, accountToken: "stored refresh token" }],
    },
  });
});

it("invalidates the Native selection and read evidence without losing dialogue or Company identity", async () => {
  const held = await createRun(from, url);
  const { run, id } = held;
  const c = Object.assign(run.connections[0]!, {
    company: connected(url, "Bank").company,
    companyAccount: "company-account",
    consentVersion: 1,
    accountToken: "refresh-token",
    scopes: "balance profile",
  });
  run.selectionGeneration = "source-selection";
  const fingerprint = selectionFingerprint(held, url)!;
  expect(fingerprint).toBeTruthy();
  run.selectedService = { origin: url, fingerprint };
  recordTurn(run, c, "Show my balance", "The balance is 319.");
  rememberEvidence(run, c, [{ tool: "balance", output: { balance: 319 } }]);
  expect(retainedEvidence(run, run.history)).toHaveLength(1);
  const transcript = structuredClone(run.transcript);
  expect(await releaseRun(from, held)).toBe(true);

  expect(await moveConversations(from, to)).toEqual({ moved: 1, skipped: 0 });
  const dest = (await loadRun(to, id))!;
  expect(dest.run.selectedService).toBeUndefined();
  expect(dest.run.selectionGeneration).not.toBe("source-selection");
  expect(selectionFingerprint(dest, url)).not.toBe(fingerprint);
  expect(retainedEvidence(dest.run, dest.run.history)).toEqual([]);
  expect(dest.run.history.at(-1)).toMatchObject({
    content: "The balance is 319.",
  });
  expect(dest.run.history.at(-1)).not.toHaveProperty("nativeReadEvidence");
  expect(dest.run.transcript).toEqual(transcript);
  expect(dest.run.visitor).toBe(run.visitor);
  expect(dest.run.epoch).toBe(run.epoch);
  expect(dest.run.connections[0]).toMatchObject({
    visitor: from,
    companyAccount: "company-account",
  });
});

it.each([
  ["outgoing", "before"],
  ["outgoing", "after"],
  ["incoming", "before"],
  ["incoming", "after"],
  ["retired", "before"],
  ["retired", "after"],
  ["publication", "before"],
  ["publication", "after"],
] as const)("recovers after an exception %s/%s commit", async (step, when) => {
  const id = await seed();
  const key = `run:${id}`;
  let interrupted = false;
  configureBackend({
    ...b,
    async put(user, k, value, ...options) {
      if (
        !interrupted &&
        k === key &&
        (readRunTransfer(value)?.handoff ?? "publication") === step
      ) {
        interrupted = true;
        if (when === "after")
          expect(await b.put(user, k, value, ...options)).toBe(true);
        throw new Error("lost storage response");
      }
      return b.put(user, k, value, ...options);
    },
  });
  await expect(moveConversations(from, to)).rejects.toThrow(
    "lost storage response",
  );
  if (step === "incoming" || (step === "retired" && when === "before")) {
    await hidden(from, id);
    await hidden(to, id);
    expect(await moveConversations(from, "other-account")).toEqual({
      moved: 0,
      skipped: 1,
    });
    await hidden("other-account", id);
  }
  expect(await moveConversations(from, to)).toEqual({ moved: 1, skipped: 0 });
  await hidden(from, id);
  expect(await loadRun(to, id)).toMatchObject({
    run: { connections: [{ accountToken: "stored refresh token" }] },
  });
});

it("keeps a staged copy hidden if the retirement CAS loses and recovers after lease expiry", async () => {
  const id = await seed();
  const key = `run:${id}`;
  let rejectRetirement = true;
  configureBackend({
    ...b,
    async put(user, k, value, ...options) {
      if (
        rejectRetirement &&
        k === key &&
        readRunTransfer(value)?.handoff === "retired"
      ) {
        const current = (await b.get(user, key))!;
        expect(await b.put(user, key, current.value, current.version)).toBe(
          true,
        );
      }
      return b.put(user, k, value, ...options);
    },
  });
  expect(await moveConversations(from, to)).toEqual({ moved: 0, skipped: 1 });
  await hidden(from, id);
  await hidden(to, id);
  vi.advanceTimersByTime(121_000);
  rejectRetirement = false;
  expect(await loadRun(to, id)).toMatchObject({
    run: { connections: [{ accountToken: "stored refresh token" }] },
  });
  await hidden(from, id);
});

it("keeps exactly one usable copy if removing the retirement proof fails ambiguously", async () => {
  const id = await seed();
  let interrupted = false;
  configureBackend({
    ...b,
    async remove(user, key, expected) {
      if (!interrupted && user === from && key === `run:${id}`) {
        interrupted = true;
        expect(await b.remove(user, key, expected)).toBe(true);
        throw new Error("lost removal response");
      }
      return b.remove(user, key, expected);
    },
  });
  await expect(moveConversations(from, to)).rejects.toThrow(
    "lost removal response",
  );
  await hidden(from, id);
  expect(await loadRun(to, id)).toMatchObject({
    run: { connections: [{ accountToken: "stored refresh token" }] },
  });
});

it("does not publish a delayed move over a replacement reservation", async () => {
  const id = await seed();
  for (let i = 0; i < 4; i++) await createRun(to);
  const ready = gate();
  const resume = gate();
  configureBackend({
    ...b,
    async put(user, key, value, ...options) {
      if (
        user === to &&
        key === `run:${id}` &&
        readRunTransfer(value)?.handoff === "incoming"
      ) {
        ready.resolve();
        await resume.promise;
      }
      return b.put(user, key, value, ...options);
    },
  });
  const moving = moveConversations(from, to);
  await ready.promise;
  vi.advanceTimersByTime(61_000);
  await createRun(to);
  resume.resolve();
  expect(await moving).toEqual({ moved: 0, skipped: 1 });
  await hidden(to, id);
  expect(
    (await listConversations(to)).filter((item) => item.active),
  ).toHaveLength(5);
  expect(await loadRun(from, id)).toMatchObject({
    run: { connections: [{ accountToken: "stored refresh token" }] },
  });
});

it.each([from, to])(
  "does not reactivate credentials across a reset of %s",
  async (reset) => {
    const id = await seed();
    let raced = false;
    configureBackend({
      ...b,
      async put(user, key, value, ...options) {
        if (
          !raced &&
          key === `run:${id}` &&
          readRunTransfer(value)?.handoff === "retired"
        ) {
          raced = true;
          expect(await resetDemo(reset)).toBe(true);
        }
        return b.put(user, key, value, ...options);
      },
    });
    expect(await moveConversations(from, to)).toEqual({ moved: 1, skipped: 0 });
    expect(raced).toBe(true);
    expect(await loadRun(to, id)).toBeUndefined();
    expect(await readConversation(to, id)).toMatchObject({
      archived: true,
      title: "History belonging to this conversation",
    });
    expect(
      (await readConversation(to, id))?.connections[0]?.accountToken,
    ).toBeUndefined();
    expect(await pendingSignIns(to)).toEqual([]);
    await hidden(from, id);
  },
);

it.each(["outgoing", "incoming", "retired"] as const)(
  "recovers durable %s state after a Node restart",
  async (step) => {
    const vault = { value: [] as [string, string, unknown][], save() {} };
    b = nodeBackend(vault);
    configureBackend(b);
    const id = await seed();
    configureBackend({
      ...b,
      async put(user, key, value, ...options) {
        const saved = await b.put(user, key, value, ...options);
        if (
          saved &&
          key === `run:${id}` &&
          readRunTransfer(value)?.handoff === step
        )
          throw new Error("process stops");
        return saved;
      },
    });
    await expect(moveConversations(from, to)).rejects.toThrow("process stops");
    configureBackend(nodeBackend(vault));
    expect(await moveConversations(from, to)).toEqual({ moved: 1, skipped: 0 });
    await hidden(from, id);
    expect(await pendingSignIns(to)).toEqual([]);
    expect(await loadRun(to, id)).toMatchObject({
      run: { connections: [{ accountToken: "stored refresh token" }] },
    });
  },
);

it("does not return stored source tokens from a list that raced the freeze", async () => {
  const id = await seed();
  const waiting = gate();
  const resume = gate();
  let pause = true;
  configureBackend({
    ...b,
    async get(user, key) {
      const entry = await b.get(user, key);
      if (pause && user === from && key === "demo") {
        pause = false;
        waiting.resolve();
        await resume.promise;
      }
      return entry;
    },
  });
  const listing = storedConversations(from);
  await waiting.promise;
  expect(await moveConversations(from, to)).toEqual({ moved: 1, skipped: 0 });
  resume.resolve();
  expect(await listing).toEqual([]);
  expect(await loadRun(to, id)).toMatchObject({ id });
});

it("does not let the old holder save over a move after its lease lapsed", async () => {
  const id = await seed();
  const held = await acquireRun(from, id);
  if (!held || held === "busy") throw new Error("expected to hold the source");
  vi.advanceTimersByTime(121_000);
  expect(await moveConversations(from, to)).toEqual({ moved: 1, skipped: 0 });
  held.run.connections[0]!.accountToken = "uncommitted replacement token";
  expect(await releaseRun(from, held)).toBe(false);
  await hidden(from, id);
  expect(await loadRun(to, id)).toMatchObject({
    run: { connections: [{ accountToken: "stored refresh token" }] },
  });
});
