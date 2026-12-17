import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { signedOutLocally } from "./account-sign-in";
import { decideProposal, getConversation } from "./api";
import { applyEvent, eventsBetween } from "./api-events";
import { addConnection } from "./connections";
import {
  MAX_OPERATIONS,
  ProposalsFull,
  recordOperation,
} from "./operation-store";
import { transitionOperation } from "./operation-transitions";
import { pendingFor } from "./pending-runs";
import {
  acquireRun,
  configureBackend,
  createRun,
  memoryBackend,
  readConversation,
  releaseRun,
  resetDemo,
  type Held,
} from "./runs";
import type { Connection, Operation } from "./run-types";
import { keepEarlierSignIn, removeConnection } from "./transcript";
import type { Caller } from "./web";

const visitor = "operation-policy";
const company = "https://food.papsandbox.com";
const foreign = "https://flowers.papsandbox.com";
const secret = "private account detail";
const caller: Caller = {
  authentic: true,
  localDev: true,
  origin: "http://localhost:3000",
  ip: "127.0.0.1",
  user: () => visitor,
  signIns: { holds: () => false, bind: () => {}, release: () => {} },
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("NODE_ENV", "development");
  configureBackend(memoryBackend());
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  configureBackend(memoryBackend());
});

function offer(c: Connection, id = "op") {
  return recordOperation(
    c,
    {
      operation_id: id,
      revision: "r1",
      terms: { recipient: secret },
      summary: secret,
      expires_at: new Date(Date.now() + 600_000).toISOString(),
    },
    { url: `${company}/service`, body: { note: secret } },
  );
}

function unknown(op: Operation) {
  op.approval = {
    approver: "user",
    reference: "private-reference",
    approved_at: 1,
  };
  transitionOperation(op, { kind: "unknown" });
}

async function acquire(id: string): Promise<Held> {
  const held = await acquireRun(visitor, id);
  if (!held || held === "busy") throw new Error("Expected lock");
  return held;
}

async function view(id: string) {
  const read = await getConversation(caller, id);
  if (!read.ok) throw new Error(read.error);
  return read.value;
}

async function race(count = 1, otherCompany = false, legacy = false) {
  const initial = await createRun(visitor, company);
  const { id, run } = initial;
  run.title = "Conversation";
  const c = run.connections[0]!;
  if (legacy) delete c.incarnation;
  Object.assign(c, {
    companyAccount: "alpha",
    accountToken: "private-token",
    consentVersion: 1,
  });
  for (let i = 0; i < count; i++) offer(c, i ? `op${i}` : "op");
  if (otherCompany) {
    const bank = addConnection(run, foreign);
    Object.assign(bank, {
      companyAccount: "bank",
      accountToken: "private-bank-token",
      consentVersion: 1,
    });
    c.operationAccounts = { op: [company, foreign] };
  }
  expect(await releaseRun(visitor, initial)).toBe(true);
  const old = await acquire(id);
  vi.advanceTimersByTime(121_000);
  const fresh = await acquire(id);
  return {
    id,
    old,
    fresh,
    stale: old.run.connections[0]!,
    current: fresh.run.connections[0]!,
  };
}

async function saveRace(old: Held, fresh: Held, staleFirst: boolean) {
  if (staleFirst) expect(await releaseRun(visitor, old)).toBe(false);
  expect(await releaseRun(visitor, fresh)).toBe(true);
  if (!staleFirst) expect(await releaseRun(visitor, old)).toBe(false);
}

it.each([false, true])(
  "keeps only informational former evidence after removal (stale first: %s)",
  async (staleFirst) => {
    const { id, old, fresh, stale, current } = await race();
    unknown(stale.operations!.op!);
    offer(stale, "not_sent");
    removeConnection(fresh.run, current);
    await saveRace(old, fresh, staleFirst);
    expect(await releaseRun(visitor, old)).toBe(false);
    const stored = (await readConversation(visitor, id))!;
    expect(stored.former).toHaveLength(1);
    expect(JSON.stringify(stored.former)).not.toMatch(
      /private account detail|private-token|request/,
    );
    expect(JSON.stringify(stored.former)).toContain("private-reference");
    const state = await view(id);
    expect(JSON.stringify(state)).not.toMatch(/private|request|reference/);
    expect(state.proposals).toEqual([
      expect.objectContaining({
        id: "op",
        state: "uncertain",
        informational: true,
      }),
    ]);
    expect(await pendingFor(visitor)).toEqual([]);
    await resetDemo(visitor);
    const archive = await view(id);
    expect(archive.active).toBe(false);
    expect(archive.proposals).toEqual(state.proposals);
    expect(await releaseRun(visitor, old)).toBe(false);
    expect(await view(id)).toEqual(archive);
  },
);

it.each(["signout", "consent", "foreign", "unchanged"] as const)(
  "keeps late results for reconciliation but only discloses in the same context: %s",
  async (change) => {
    const outcomes = [
      { kind: "performed", approver: "user", summary: secret },
      { kind: "company_refused", summary: secret },
      { kind: "settled", outcome: "not_done", summary: secret },
    ] as const;
    for (const [index, event] of outcomes.entries()) {
      for (const staleFirst of [false, true]) {
        const { id, old, fresh, stale, current } = await race(
          1,
          change === "foreign",
        );
        const op = stale.operations!.op!;
        unknown(op);
        transitionOperation(op, event);
        if (change === "signout") signedOutLocally(fresh.run, current);
        if (change === "consent") current.consentVersion = 2;
        if (change === "foreign")
          signedOutLocally(fresh.run, fresh.run.connections[1]!);
        await saveRace(old, fresh, staleFirst);
        const stored = (await readConversation(visitor, id))!;
        expect(stored.connections[0]!.operations!.op!.state).toBe(
          ["succeeded", "refused", "expired"][index],
        );
        const state = await view(id);
        if (change === "unchanged" && event.kind !== "settled") {
          expect(state.proposals[0]?.result).toBe(secret);
        } else if (change === "unchanged") {
          expect(state.proposals[0]?.userSaid).toEqual({
            outcome: "not_done",
            at: op.changed,
          });
        } else {
          expect(state.proposals).toEqual([]);
          expect(JSON.stringify(state)).not.toContain(secret);
          expect(
            await decideProposal(caller, id, {
              company,
              proposal: "op",
              revision: "r1",
              decision: "retry",
            }),
          ).toMatchObject({ ok: false, code: "proposal_not_found" });
        }
      }
    }
  },
);

it("bounds raced offers, retaining uncertain evidence and pruning its neighbors' metadata", async () => {
  const { id, old, fresh, stale, current } = await race(MAX_OPERATIONS - 1);
  unknown(current.operations!.op!);
  current.operationAccounts = { op: [company], op1: [company] };
  offer(current, "newer");
  offer(stale, "older");
  await saveRace(old, fresh, false);
  const saved = (await readConversation(visitor, id))!.connections[0]!;
  expect(Object.keys(saved.operations!)).toHaveLength(MAX_OPERATIONS);
  expect(saved.operations!.op!.state).toBe("uncertain");
  expect(saved.operations!.op1).toBeUndefined();
  expect(saved.operationAccounts).toEqual({ op: [company] });
});

it("keeps former proposals informational after reconnecting to the same origin", async () => {
  const { id, fresh, current } = await race();
  unknown(current.operations!.op!);
  removeConnection(fresh.run, current);
  const connected = addConnection(fresh.run, company);
  // A stored collision must not become a decision on the new connection.
  connected.operations = { op: { ...current.operations!.op! } };
  await releaseRun(visitor, fresh);
  expect((await view(id)).proposals).toEqual([
    expect.objectContaining({ id: "op", informational: true }),
  ]);
  for (const decision of ["approve", "decline", "retry", "settle"] as const) {
    const result = await decideProposal(caller, id, {
      company,
      proposal: "op",
      revision: "r1",
      decision,
      ...(decision === "settle" ? { outcome: "done" as const } : {}),
    });
    expect(result).toMatchObject({ ok: false, code: "proposal_not_found" });
  }
  expect(await pendingFor(visitor)).toEqual([]);
  const next = await acquire(id);
  const differentCompany = addConnection(next.run, foreign);
  offer(differentCompany);
  await releaseRun(visitor, next);
  expect(
    await decideProposal(caller, id, {
      company: foreign,
      proposal: "op",
      revision: "r1",
      decision: "decline",
    }),
  ).toMatchObject({ ok: true, value: { proposal: { state: "declined" } } });
});

it("retains late evidence in former even after an intervening reconnect", async () => {
  const { id, old, fresh, stale, current } = await race();
  unknown(stale.operations!.op!);
  removeConnection(fresh.run, current);
  await releaseRun(visitor, fresh);
  const reconnect = await acquire(id);
  const next = addConnection(reconnect.run, company);
  offer(next, "legitimate");
  const before = await view(id);
  await releaseRun(visitor, reconnect);
  expect(await releaseRun(visitor, old)).toBe(false);
  const after = await view(id);
  expect(after.proposals).toMatchObject([
    { id: "legitimate", state: "proposed" },
    { id: "op", state: "uncertain", informational: true },
  ]);
  expect(eventsBetween(before, after).reduce(applyEvent, before)).toEqual(
    after,
  );
});

it("persists a distinct incarnation on the initial connection of each run", async () => {
  const first = await createRun(visitor, company);
  const second = await createRun(visitor, company);
  const incarnation = first.run.connections[0]!.incarnation;
  const other = second.run.connections[0]!.incarnation;
  expect(incarnation).toEqual(expect.any(String));
  expect(other).toEqual(expect.any(String));
  expect(other).not.toBe(incarnation);
  expect(await releaseRun(visitor, first)).toBe(true);
  expect((await acquire(first.id)).run.connections[0]!.incarnation).toBe(
    incarnation,
  );
});

it.each([false, true])(
  "keeps a stale approval informational after removal, note eviction and reconnect (legacy: %s)",
  async (legacy) => {
    const { id, old, fresh, stale, current } = await race(1, false, legacy);
    unknown(stale.operations!.op!);
    removeConnection(fresh.run, current);
    for (let i = 0; i < 8; i++) {
      const other = addConnection(fresh.run, `https://eviction-${i}.example`);
      removeConnection(fresh.run, other);
    }
    expect(fresh.run.former).toHaveLength(8);
    expect(fresh.run.former?.some((c) => c.url === company)).toBe(false);
    expect(await releaseRun(visitor, fresh)).toBe(true);
    const reconnect = await acquire(id);
    const connected = addConnection(reconnect.run, company);
    offer(connected, "legitimate");
    await saveRace(old, reconnect, false);
    expect((await view(id)).proposals).toMatchObject([
      { id: "legitimate", state: "proposed" },
      { id: "op", state: "uncertain", informational: true },
    ]);
    expect(
      (await readConversation(visitor, id))!.connections[0]!.operations,
    ).not.toHaveProperty("op");
    expect(
      await decideProposal(caller, id, {
        company,
        proposal: "op",
        revision: "r1",
        decision: "settle",
        outcome: "done",
      }),
    ).toMatchObject({ ok: false, code: "proposal_not_found" });
  },
);

it("reconciles an approval on the same legacy connection without retiring it", async () => {
  const { id, old, fresh, stale } = await race(1, false, true);
  unknown(stale.operations!.op!);
  await saveRace(old, fresh, false);
  const stored = (await readConversation(visitor, id))!;
  expect(stored.former).toBeUndefined();
  expect(stored.connections[0]!.operations!.op).toMatchObject({
    state: "uncertain",
    request: stale.operations!.op!.request,
  });
});

it("prunes only name notes when late approvals saturate former across many origins", async () => {
  const initial = await createRun(visitor);
  expect(await releaseRun(visitor, initial)).toBe(true);
  const { id } = initial;
  const origins = [
    company,
    ...Array.from({ length: 9 }, (_, i) => `https://late-${i}.example`),
  ];
  for (const [index, origin] of origins.entries()) {
    const connect = await acquire(id);
    const c = addConnection(connect.run, origin);
    offer(c);
    expect(await releaseRun(visitor, connect)).toBe(true);
    const old = await acquire(id);
    unknown(old.run.connections[0]!.operations!.op!);
    vi.advanceTimersByTime(121_000);
    const fresh = await acquire(id);
    removeConnection(fresh.run, fresh.run.connections[0]!);
    // Cover both save orders, including replays of the stale result.
    await saveRace(old, fresh, index % 2 === 0);
    expect(await releaseRun(visitor, old)).toBe(false);
  }
  const reconnect = await acquire(id);
  const spare = addConnection(reconnect.run, foreign);
  removeConnection(reconnect.run, spare);
  const first = addConnection(reconnect.run, company);
  offer(first, "legitimate");
  expect(await releaseRun(visitor, reconnect)).toBe(true);
  const stored = (await readConversation(visitor, id))!;
  expect(stored.former?.map((c) => c.url)).toEqual(origins);
  for (const former of stored.former!) {
    expect(former.operations).toEqual({
      op: {
        operation_id: "op",
        revision: "r1",
        state: "uncertain",
        expires_at: expect.any(String),
        changed: expect.any(Number),
        approval: { reference: "private-reference", approved_at: 1 },
      },
    });
  }
  const state = await view(id);
  const informational = state.proposals.filter((p) => p.informational);
  expect(informational).toHaveLength(10);
  expect(JSON.stringify(informational)).not.toMatch(
    /private|request|reference/,
  );
  expect(
    await decideProposal(caller, id, {
      company,
      proposal: "op",
      revision: "r1",
      decision: "settle",
      outcome: "done",
    }),
  ).toMatchObject({ ok: false, code: "proposal_not_found" });
});

it("exceeds the operation limit only to preserve raced uncertain approvals and normalizes after settlement", async () => {
  const { id, old, fresh, stale, current } = await race(MAX_OPERATIONS);
  unknown(stale.operations!.op!);
  // A different holder made room by evicting op before finding out its approval was sent.
  offer(current, "different");
  expect(current.operations!.op).toBeUndefined();
  for (const op of Object.values(current.operations!)) unknown(op);
  await saveRace(old, fresh, false);
  const held = await acquire(id);
  const c = held.run.connections[0]!;
  expect(Object.keys(c.operations!)).toHaveLength(MAX_OPERATIONS + 1);
  expect(
    Object.values(c.operations!).every((op) => op.state === "uncertain"),
  ).toBe(true);
  expect(() => offer(c, "no-room")).toThrow(ProposalsFull);
  await releaseRun(visitor, held);
  const decision = await decideProposal(caller, id, {
    company,
    proposal: "op",
    revision: "r1",
    decision: "settle",
    outcome: "done",
  });
  expect(decision).toMatchObject({
    ok: true,
    value: {
      proposal: {
        id: "op",
        state: "succeeded",
        informational: true,
        terms: {},
      },
    },
  });
  if (!decision.ok) throw new Error(decision.error);
  expect(decision.value.proposal).not.toHaveProperty("approvedBy");
  expect(decision.value.proposal).not.toHaveProperty("result");
  expect(
    decision.value.state.proposals.some((p) => p.state === "succeeded"),
  ).toBe(false);
  const after = (await readConversation(visitor, id))!.connections[0]!;
  expect(Object.values(after.operations!)).toHaveLength(MAX_OPERATIONS);
  expect(after.operations!.op).toBeUndefined();
  expect(after.retiredActions).toHaveLength(1);
});

it("keeps settlement but blocks retry when a different source account was revoked", async () => {
  const { id, fresh, current } = await race(1, true);
  unknown(current.operations!.op!);
  signedOutLocally(fresh.run, fresh.run.connections[1]!);
  expect(current.companyAccount).toBe("alpha");
  expect(current.operations!.op!.accountContextLost).toBe(true);
  await releaseRun(visitor, fresh);
  const ref = { company, proposal: "op", revision: "r1" };
  const retry = await decideProposal(caller, id, { ...ref, decision: "retry" });
  expect(retry).toMatchObject({ ok: false, code: "approval_account_changed" });
  expect(JSON.stringify(retry)).not.toContain(secret);
  const settled = await decideProposal(caller, id, {
    ...ref,
    decision: "settle",
    outcome: "done",
  });
  expect(settled).toMatchObject({
    ok: true,
    value: { proposal: { state: "succeeded", informational: true, terms: {} } },
  });
  expect(JSON.stringify(settled)).not.toContain(secret);
});

it("does not resend a former account's request as a new account, but permits local settlement", async () => {
  const { id, fresh, current } = await race();
  unknown(current.operations!.op!);
  keepEarlierSignIn(fresh.run, current);
  current.companyAccount = "beta";
  current.accountToken = "beta-token";
  current.consentVersion = 2;
  await releaseRun(visitor, fresh);
  const ref = { company, proposal: "op", revision: "r1" };
  expect((await view(id)).proposals).toMatchObject([
    { state: "uncertain", terms: {} },
  ]);
  expect(
    await decideProposal(caller, id, { ...ref, decision: "retry" }),
  ).toMatchObject({ ok: false, code: "approval_account_changed" });
  const result = await decideProposal(caller, id, {
    ...ref,
    decision: "settle",
    outcome: "done",
  });
  expect(result).toMatchObject({
    ok: true,
    value: {
      proposal: { state: "succeeded", informational: true, terms: {} },
      state: { proposals: [] },
    },
  });
  expect(JSON.stringify(result)).not.toContain(secret);
});

it("uses stored milliseconds for proposal snapshots and updates, with no invented legacy value", async () => {
  const { id, fresh, current } = await race(2);
  delete current.operations!.op1!.changed;
  await releaseRun(visitor, fresh);
  const before = await view(id);
  expect(before.proposals[0]!.changedAt).toBe(current.operations!.op!.changed);
  expect(before.proposals[1]).not.toHaveProperty("changedAt");
  vi.advanceTimersByTime(1000);
  const next = await acquire(id);
  transitionOperation(next.run.connections[0]!.operations!.op!, {
    kind: "declined",
  });
  await releaseRun(visitor, next);
  const after = await view(id);
  const events = eventsBetween(before, after);
  expect(events).toContainEqual(
    expect.objectContaining({
      type: "proposal.updated",
      proposal: expect.objectContaining({ changedAt: Date.now() }),
    }),
  );
  expect(events.reduce(applyEvent, before)).toEqual(after);
  expect(await view(id)).toEqual(after);
});
