import { expect, it, vi } from "vitest";
import { ChannelSession } from "./lifecycle.ts";
import { PrivateInbox } from "./private-inbox.ts";
import {
  serviceInbox,
  type Attempt,
  type InboxService,
  type Reply,
  type ReplyJournal,
} from "./service-inbox.ts";

function journal(rows: Attempt[] = []): ReplyJournal {
  return {
    pending: (binding, generation) =>
      rows.filter((r) => r.binding === binding && r.generation === generation),
    reserve(r) {
      const existing = this.pending(r.binding, r.generation);
      if (
        existing.length >= 20 ||
        existing.some((e) => e.id === r.id && e.revision === r.revision)
      )
        return false;
      rows.push(r);
      return true;
    },
    removeExact(r) {
      const i = rows.findIndex((e) => JSON.stringify(e) === JSON.stringify(r));
      if (i >= 0) rows.splice(i, 1);
    },
  };
}

// Independent synthetic service. No await between live checks, decision and
// wakeup. The version is a write sequence, never a hash of visible text.
function fixture(binding = "notes") {
  const rows = ["first", "second"].map((id) => ({
    id,
    task: `task-${id}`,
    owner: "alice",
    revision: 1,
    expiresAt: Date.now() + 60_000,
    answer: null as string | null,
  }));
  const receipts = new Map<string, string>();
  const signals: string[] = [];
  const state = { enabled: true, loseAck: false, before: () => {} };
  const options = ["Keep here", "Archive"];
  const ids = ["keep", "archive"];
  function connect(user = "alice"): InboxService {
    const visible = () => rows.filter((r) => r.owner === user && state.enabled);
    return {
      binding,
      generation: user + "-1",
      current: () => state.enabled,
      async list(cursor) {
        const pending = visible().filter((r) => !r.answer);
        const page = cursor ? 1 : 0;
        return {
          snapshot: "snapshot",
          refs: pending
            .slice(page, page + 1)
            .map((r) => ({ id: r.id, revision: String(r.revision) })),
          ...(pending.length > page + 1 ? { next: "page2" } : {}),
        };
      },
      async read(ref) {
        const row = visible().find((r) => r.id === ref.id);
        if (!row) return;
        return {
          kind: "clarification",
          expiresAt: row.expiresAt,
          revision: String(row.revision),
          optionIds: ids,
          view: {
            questionId: row.id,
            conversationId: "thread",
            question: "Where?",
            createdAtIso: "2030-01-01T00:00:00Z",
            options,
            confirmation: false,
            status: row.answer ? "answered" : "pending",
            answer: row.answer,
            answeredAtIso: row.answer ? "2030-01-01T00:00:01Z" : null,
          },
        };
      },
      async commit(reply, signal) {
        state.before();
        signal.throwIfAborted();
        const row = visible().find((r) => r.id === reply.id);
        if (
          !row ||
          String(row.revision) !== reply.revision ||
          row.expiresAt <= Date.now()
        )
          return "stale";
        const key = JSON.stringify([user, reply.attempt]);
        const payload = JSON.stringify([
          reply.id,
          reply.revision,
          reply.option,
        ]);
        if (receipts.has(key))
          return receipts.get(key) === payload ? "accepted" : "stale";
        const answer = options[ids.indexOf(reply.option)];
        if (row.answer || !answer) return "stale";
        row.answer = answer;
        receipts.set(key, payload);
        signals.push(row.task);
        if (state.loseAck) throw Error("lost");
        return "accepted";
      },
    };
  }
  return { connect, rows, state, signals };
}
function client(host: InboxService, store = journal()) {
  const session = new ChannelSession();
  const source = serviceInbox(session.session, host, store);
  const inbox = new PrivateInbox(session.session);
  return {
    source,
    session,
    async pull() {
      return (await inbox.pull([source]))![0]!;
    },
  };
}

it("binds identical choices to the selected task, workspace and recipient", async () => {
  const a = fixture(),
    b = fixture("files");
  expect((await client(a.connect("bob")).pull()).items).toHaveLength(0);
  const session = new ChannelSession().session;
  const batches = await new PrivateInbox(session).pull(
    [a, b].map((f) => serviceInbox(session, f.connect(), journal())),
  );
  expect(await batches![1]!.items[1]!.choose(0)).toBe("accepted");
  expect(a.signals).toEqual([]);
  expect(b.signals).toEqual(["task-second"]);
});

it.each(["aba", "expire", "revoke", "cancel"])(
  "rechecks %s after the final read",
  async (kind) => {
    const f = fixture(),
      c = client(f.connect());
    const item = (await c.pull()).items[0]!;
    f.state.before = () => {
      const row = f.rows[0]!;
      if (kind === "aba") {
        row.task = "other";
        row.revision++;
        row.task = "task-first";
        row.revision++;
      }
      if (kind === "expire") row.expiresAt = 0;
      if (kind === "revoke") f.state.enabled = false;
      if (kind === "cancel") c.session.resetSession();
    };
    expect(await item.choose(0)).toBe(
      ["aba", "expire"].includes(kind) ? "stale" : "unknown",
    );
    expect(f.signals).toEqual([]);
  },
);

it("allows one winner across independent channels and only identical attempt replays", async () => {
  const f = fixture(),
    host = f.connect();
  const commit = vi.spyOn(host, "commit");
  const [a, b] = await Promise.all([
    client(host).pull(),
    client(f.connect()).pull(),
  ]);
  const results = await Promise.all([
    a.items[0]!.choose(0),
    b.items[0]!.choose(1),
  ]);
  expect(results.sort()).toEqual(["accepted", "stale"]);
  const [reply, signal] = commit.mock.calls[0]!;
  expect(await host.commit(reply, signal)).toBe("accepted");
  expect(await host.commit({ ...reply, option: "archive" }, signal)).toBe(
    "stale",
  );
  expect(await host.commit({ ...reply, id: "second" }, signal)).toBe("stale");
  expect(f.signals).toEqual(["task-first"]);
});

it.each(["matching", "different", "unresolved"])(
  "recovers %s after client reconstruction without replay",
  async (evidence) => {
    const f = fixture(),
      store: Attempt[] = [];
    f.state.loseAck = true;
    const host = f.connect(),
      commit = vi.spyOn(host, "commit");
    if (evidence === "different")
      commit.mockImplementationOnce(async (r: Reply, s) =>
        f.connect().commit({ ...r, attempt: "other", option: "archive" }, s),
      );
    if (evidence === "unresolved")
      commit.mockRejectedValueOnce(Error("offline"));
    const item = (await client(host, journal(store)).pull()).items[0]!;
    expect(await item.choose(0)).toBe("unknown");
    expect(JSON.stringify(store)).not.toMatch(/Keep here|Where\?|Archive/);
    const saved = structuredClone(store);
    expect(
      await client(f.connect("bob"), journal(saved)).source.recover(),
    ).toEqual([]);
    const next = client(host, journal(saved));
    expect((await next.pull()).items.map((i) => i.card.questionId)).toEqual([
      "second",
    ]);
    expect(await next.source.recover()).toEqual([
      { id: "first", revision: "1", evidence },
    ]);
    expect(saved).toHaveLength(evidence === "unresolved" ? 1 : 0);
    expect(commit).toHaveBeenCalledTimes(1);
  },
);

it("keeps the whole recovery batch when the account changes during a sibling read", async () => {
  const f = fixture(),
    store: Attempt[] = [];
  f.state.loseAck = true;
  const c = client(f.connect(), journal(store));
  const batch = await c.pull();
  await Promise.all(batch.items.map((item) => item.choose(0)));
  expect(store).toHaveLength(2);
  const host = f.connect(),
    read = host.read;
  const next = client(host, journal(store));
  host.read = async (ref, signal) => {
    if (ref.id === "second") {
      await new Promise((resolve) => setTimeout(resolve, 0));
      next.session.resetSession();
    }
    return read(ref, signal);
  };
  expect(await next.source.recover()).toEqual([]);
  expect(store).toHaveLength(2);
  expect(
    (await client(f.connect(), journal(store)).source.recover()).map(
      (r) => r.evidence,
    ),
  ).toEqual(["matching", "matching"]);
  expect(store).toHaveLength(0);
});

it.each(["cursor", "snapshot", "duplicate", "oversized"])(
  "rejects a partial index on %s",
  async (kind) => {
    const host = fixture().connect();
    const list = host.list;
    host.list = async (cursor, s) => {
      const p = await list(cursor, s);
      if (cursor) {
        if (kind === "cursor") p.next = cursor;
        if (kind === "snapshot") p.snapshot = "changed";
        if (kind === "duplicate") p.refs = [{ id: "first", revision: "2" }];
        if (kind === "oversized") p.refs = Array(21).fill(p.refs[0]);
      }
      return p;
    };
    const read = vi.spyOn(host, "read");
    expect(await client(host).pull()).toMatchObject({
      available: false,
      items: [],
    });
    expect(read).not.toHaveBeenCalled();
  },
);
