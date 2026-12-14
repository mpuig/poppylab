import { afterEach, describe, expect, it, vi } from "vitest";
import type { ActionReceipt, ConversationState } from "../../shared/types.ts";
import {
  accountReceiptKey,
  AccountReceiptSession,
  loadAccountReceipts,
  recordAccountReceipts,
} from "./account-receipts.ts";
import { ChannelSession } from "@poppy-lab/pap-channel";

const completed: ConversationState = {
  id: "conversation",
  active: true,
  companies: [],
  removed: [],
  messages: [],
  proposals: [
    {
      id: "proposal",
      company: { origin: "https://company.example", name: "Company" },
      revision: "1",
      result: "Done, reference AC-123.",
      terms: { quantity: 1 },
      spoken: "One item",
      state: "succeeded",
      expiresAt: "2030-01-01",
    },
  ],
};

const key = accountReceiptKey("https://lab.example", "alice");

function succeeded(id: string): ConversationState {
  return { ...completed, proposals: [{ ...completed.proposals[0]!, id }] };
}

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    getItem: vi.fn((key: string) => values.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => void values.set(key, value)),
  };
}

function queuedLocks() {
  const owners = new Map<string, Promise<void>>();
  const held = new Set<string>();
  const request = vi.fn((name: string, operation: () => void) => {
    const result = (owners.get(name) ?? Promise.resolve()).then(() => {
      held.add(name);
      try {
        operation();
      } finally {
        held.delete(name);
      }
    });
    owners.set(name, result);
    return result;
  });
  vi.stubGlobal("navigator", { locks: { request } });
  return { request, held };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("account receipts", () => {
  it("does not adopt unowned legacy data and isolates accounts and origins", () => {
    const values = new Map([
      ["poppy_voice_receipts_v1", JSON.stringify([{ id: "unowned" }])],
    ]);
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => {
        values.set(key, value);
      },
    };
    const owner = accountReceiptKey("https://lab.example", "alice");
    expect(loadAccountReceipts(storage, owner)).toEqual([]);
    const recorded = recordAccountReceipts(storage, owner, [], completed);
    expect(recorded).toMatchObject([
      { conversationId: "conversation", reference: "AC-123" },
    ]);
    expect(recordAccountReceipts(storage, owner, recorded, completed)).toBe(
      recorded,
    );
    expect(
      loadAccountReceipts(
        storage,
        accountReceiptKey("https://lab.example/path", "alice"),
      ),
    ).toEqual(recorded);
    expect(
      loadAccountReceipts(
        storage,
        accountReceiptKey("https://lab.example", "bob"),
      ),
    ).toEqual([]);
    expect(
      loadAccountReceipts(
        storage,
        accountReceiptKey("https://other.example", "alice"),
      ),
    ).toEqual([]);
  });

  it("merges stale tab snapshots even without locks", () => {
    vi.spyOn(Date, "now").mockReturnValue(1);
    const storage = memoryStorage();
    const first = loadAccountReceipts(storage, key);
    const second = loadAccountReceipts(storage, key);
    recordAccountReceipts(storage, key, first, succeeded("first"));
    recordAccountReceipts(storage, key, second, succeeded("second"));
    expect(loadAccountReceipts(storage, key).map((r) => r.proposalId)).toEqual([
      "second",
      "first",
    ]);
  });

  it("takes the newest 40 from the union without retimestamping or rewriting duplicates", () => {
    const storage = memoryStorage();
    const now = vi.spyOn(Date, "now");
    let local: ActionReceipt[] = [];
    for (let i = 1; i <= 45; i++) {
      now.mockReturnValue(i);
      // A stale copy (newest entry 43) intersects disk but also has a receipt
      // that disk does not, as can happen after a failed write in this tab.
      if (i === 42 || i === 43) {
        local = recordAccountReceipts(
          memoryStorage(),
          key,
          local,
          succeeded(String(i)),
        );
      }
      if (i !== 42)
        recordAccountReceipts(storage, key, [], succeeded(String(i)));
    }
    now.mockReturnValue(50);
    const merged = recordAccountReceipts(storage, key, local, succeeded("43"));
    expect(merged.map((r) => r.recordedAt)).toEqual(
      Array.from({ length: 40 }, (_, i) => 45 - i),
    );
    expect(loadAccountReceipts(storage, key)).toEqual(merged);
    storage.setItem.mockClear();
    expect(recordAccountReceipts(storage, key, local, succeeded("43"))).toEqual(
      merged,
    );
    expect(storage.setItem).not.toHaveBeenCalled();
  });

  it("serializes same-account reads and writes and refreshes other tabs without writing", async () => {
    const { request, held } = queuedLocks();
    const storage = memoryStorage();
    const lockedStorage = {
      getItem: (name: string) => {
        expect(held.has(name)).toBe(true);
        return storage.getItem(name);
      },
      setItem: (name: string, value: string) => {
        expect(held.has(name)).toBe(true);
        storage.setItem(name, value);
      },
    };
    const publish = vi.fn();
    const first = new AccountReceiptSession(
      lockedStorage,
      key,
      () => true,
      vi.fn(),
    );
    const second = new AccountReceiptSession(
      lockedStorage,
      key,
      () => true,
      publish,
    );
    const observerPublish = vi.fn();
    const observer = new AccountReceiptSession(
      storage,
      key,
      () => true,
      observerPublish,
    );
    vi.spyOn(Date, "now").mockReturnValueOnce(1).mockReturnValueOnce(2);
    const writes = [
      first.record(succeeded("first")),
      second.record(succeeded("second")),
    ];
    expect(storage.getItem).not.toHaveBeenCalled();
    await Promise.all(writes);
    expect(request.mock.calls.map(([name]) => name)).toEqual([key, key]);
    expect(publish).toHaveBeenLastCalledWith([
      expect.objectContaining({ proposalId: "second" }),
      expect.objectContaining({ proposalId: "first" }),
    ]);
    observer.refresh(accountReceiptKey("https://lab.example", "bob"));
    expect(observerPublish).not.toHaveBeenCalled();
    observer.refresh(key);
    observer.refresh(key);
    expect(observerPublish).toHaveBeenCalledExactlyOnceWith(
      publish.mock.lastCall?.[0],
    );
    expect(storage.setItem).toHaveBeenCalledTimes(2);
  });

  it("drops queued writes and refreshes after a session changes, even with the same account key", async () => {
    queuedLocks();
    const storage = memoryStorage();
    const generation = new ChannelSession();
    const oldPublish = vi.fn();
    const oldSession = new AccountReceiptSession(
      storage,
      key,
      generation.session.isCurrent,
      oldPublish,
    );
    const pending = oldSession.record(succeeded("old"));
    generation.resetSession();
    const nextSession = new AccountReceiptSession(
      storage,
      key,
      generation.session.isCurrent,
      vi.fn(),
    );
    await nextSession.record(succeeded("new"));
    await pending;
    oldSession.refresh(key);
    expect(oldPublish).not.toHaveBeenCalled();
    expect(loadAccountReceipts(storage, key).map((r) => r.proposalId)).toEqual([
      "new",
    ]);
    expect(storage.setItem).toHaveBeenCalledTimes(1);
  });

  it("keeps session receipts when Web Locks and local storage deny access", async () => {
    const request = vi.fn().mockRejectedValue(new Error("locks denied"));
    vi.stubGlobal("navigator", { locks: { request } });
    const blocked = () => {
      throw new Error("storage denied");
    };
    const publish = vi.fn();
    const setItem = vi.fn(blocked);
    const session = new AccountReceiptSession(
      { getItem: blocked, setItem },
      key,
      () => true,
      publish,
    );
    await session.record(succeeded("local"));
    session.refresh(key);
    expect(setItem).not.toHaveBeenCalled();
    expect(publish).toHaveBeenCalledExactlyOnceWith([
      expect.objectContaining({ proposalId: "local" }),
    ]);
  });

  it("recovers session-only receipts after a failed write, even without Web Locks", async () => {
    vi.stubGlobal("navigator", {});
    vi.spyOn(Date, "now").mockReturnValueOnce(1).mockReturnValueOnce(2);
    const storage = memoryStorage();
    storage.setItem.mockImplementationOnce(() => {
      throw new Error("write denied");
    });
    const publish = vi.fn();
    const session = new AccountReceiptSession(
      storage,
      key,
      () => true,
      publish,
    );
    await session.record(succeeded("local"));
    expect(loadAccountReceipts(storage, key)).toEqual([]);
    recordAccountReceipts(storage, key, [], succeeded("remote"));
    session.refresh(key);
    expect(publish).toHaveBeenLastCalledWith([
      expect.objectContaining({ proposalId: "remote" }),
      expect.objectContaining({ proposalId: "local" }),
    ]);
    await session.record(succeeded("local"));
    expect(loadAccountReceipts(storage, key)).toEqual(
      publish.mock.lastCall?.[0],
    );
  });
});

it("does not evict a recent legacy receipt when opening old dated history", () => {
  const storage = memoryStorage();
  const recent = recordAccountReceipts(storage, key, [], succeeded("recent"));
  const proposals = Array.from({ length: 40 }, (_, i) => ({
    ...succeeded(`old-${i}`).proposals[0]!,
    changedAt: 100 + i,
  }));
  const merged = recordAccountReceipts(storage, key, recent, {
    ...completed,
    proposals,
  });
  expect(merged).toHaveLength(40);
  expect(merged[0]?.proposalId).toBe("recent");
  expect(loadAccountReceipts(storage, key)).toEqual(merged);
});

it("uses server change time to order receipts, not when old history was opened", () => {
  const storage = memoryStorage();
  const earlier = { ...succeeded("earlier").proposals[0]!, changedAt: 100 };
  const later = { ...succeeded("later").proposals[0]!, changedAt: 200 };
  const first = recordAccountReceipts(storage, key, [], {
    ...completed,
    proposals: [later],
  });
  const updated = recordAccountReceipts(storage, key, first, {
    ...completed,
    proposals: [earlier],
  });
  expect(updated.map(({ proposalId }) => proposalId)).toEqual([
    "later",
    "earlier",
  ]);
  expect(updated[0]).toMatchObject({
    changedAt: 200,
    recordedAt: expect.any(Number),
  });
  expect(updated[0]?.recordedAt).not.toBe(200);
});

it("keeps legacy recording time when server metadata becomes available, and ignores informational acknowledgments", () => {
  const storage = memoryStorage();
  const legacy = recordAccountReceipts(storage, key, [], completed);
  const proposal = completed.proposals[0]!;
  const updated = recordAccountReceipts(storage, key, legacy, {
    ...completed,
    proposals: [
      { ...proposal, changedAt: 123 },
      { ...proposal, id: "former", informational: true, changedAt: 456 },
    ],
  });
  expect(updated).toMatchObject([
    {
      proposalId: proposal.id,
      changedAt: 123,
      recordedAt: legacy[0]?.recordedAt,
    },
  ]);
  expect(loadAccountReceipts(storage, key)).toEqual(updated);
});

it("keeps user-reported success provenance and lets newer company data replace it", () => {
  const storage = memoryStorage();
  const p = completed.proposals[0]!;
  const manual = {
    ...completed,
    proposals: [
      { ...p, userSaid: { outcome: "done", at: 3 }, changedAt: 3 } as const,
    ],
  };
  const reported = recordAccountReceipts(storage, key, [], manual);
  expect(loadAccountReceipts(storage, key)[0]?.userSaid).toEqual({
    outcome: "done",
    at: 3,
  });
  expect(reported[0]?.reference).toBeUndefined();
  const confirmed = { ...completed, proposals: [{ ...p, changedAt: 5 }] };
  const newer = recordAccountReceipts(storage, key, reported, confirmed);
  expect(newer[0]?.userSaid).toBeUndefined();
  expect(newer[0]?.reference).toBe("AC-123");
  expect(newer[0]?.recordedAt).toBe(reported[0]?.recordedAt);
  expect(recordAccountReceipts(storage, key, reported, manual)).toEqual(newer);
});

it("hides corrections and prevents both stale-tab writes and replay from restoring success", async () => {
  queuedLocks();
  const storage = memoryStorage();
  const p = completed.proposals[0]!;
  const manual = {
    ...completed,
    proposals: [
      {
        ...p,
        state: "succeeded",
        changedAt: 3,
        userSaid: { outcome: "done", at: 3 },
      } as const,
    ],
  };
  const fresh = vi.fn();
  const stale = vi.fn();
  const writer = new AccountReceiptSession(storage, key, () => true, fresh);
  const reader = new AccountReceiptSession(storage, key, () => true, stale);
  await writer.record(manual);
  reader.refresh(key);
  await writer.record({
    ...completed,
    proposals: [{ ...p, state: "refused", changedAt: 4 }],
  });
  expect(fresh).toHaveBeenLastCalledWith([]);
  await reader.record(manual);
  expect(stale).toHaveBeenLastCalledWith([]);
  expect(loadAccountReceipts(storage, key)).toEqual([]);
  expect(JSON.parse(storage.getItem(key)!)).toEqual([
    {
      id: `${p.company.origin}::${p.id}::${p.revision}`,
      changedAt: 4,
      withdrawn: true,
    },
  ]);
  await writer.record({ ...completed, proposals: [{ ...p, changedAt: 5 }] });
  await reader.record({
    ...completed,
    proposals: [
      {
        ...p,
        state: "expired",
        changedAt: 6,
        userSaid: { outcome: "not_done", at: 6 },
      },
    ],
  });
  writer.refresh(key);
  expect(fresh).toHaveBeenLastCalledWith([]);
});

it("bounds correction markers independently of visible receipts", () => {
  const storage = memoryStorage();
  const p = completed.proposals[0]!;
  const visible = recordAccountReceipts(storage, key, [], completed);
  const proposals = Array.from({ length: 45 }, (_, i) => ({
    ...p,
    id: `refused-${i}`,
    state: "refused" as const,
    changedAt: i,
  }));
  expect(
    recordAccountReceipts(storage, key, visible, { ...completed, proposals }),
  ).toBe(visible);
  const entries = JSON.parse(storage.getItem(key)!);
  expect(entries).toHaveLength(41);
  expect(
    entries.slice(1).map((entry: { changedAt: number }) => entry.changedAt),
  ).toEqual(Array.from({ length: 40 }, (_, i) => 44 - i));
});

it("lets success advance an earlier unknown outcome with the same server send time", () => {
  const storage = memoryStorage();
  const p = { ...completed.proposals[0]!, changedAt: 10 };
  const unknown = {
    ...completed,
    proposals: [{ ...p, state: "uncertain" as const }],
  };
  expect(recordAccountReceipts(storage, key, [], unknown)).toEqual([]);
  const receipts = recordAccountReceipts(storage, key, [], {
    ...completed,
    proposals: [p],
  });
  expect(receipts).toHaveLength(1);
  expect(recordAccountReceipts(storage, key, receipts, unknown)).toBe(receipts);
});
