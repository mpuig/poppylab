/**
 * The split store, as a restarted Durable Object would load it: visitor
 * tenants (one that went idle and started again is still stored, whichever
 * request's save ends last, and an evicted one is deleted), and the
 * protocol state, whose rows each fit one value with every cap full.
 */
import { afterEach, expect, it, vi } from "vitest";
import { ReplayCache } from "@poppy-lab/pap-client/core";
import { MAX_CLIENT_ID } from "./gateway/context.ts";
import { setup } from "./gateway/test-company.ts";
import {
  emptyState,
  SHARED_TENANT,
  type CompanyDefinition,
  type Deployment,
  type GatewayState,
} from "./gateway/types.ts";
import {
  MAX_VALUE_BYTES,
  splitStore,
  valueBytes,
  type KeyValue,
} from "./split-store.ts";

type Held = { wait?: () => Promise<void> };
/** Holds the next caller of `target.wait`: `reached` once it waits, until `release`. */
function hold(target: Held) {
  let arrived!: () => void, release!: () => void;
  const reached = new Promise<void>((done) => (arrived = done));
  const held = new Promise<void>((done) => (release = done));
  target.wait = () => {
    delete target.wait;
    arrived();
    return held;
  };
  return { reached, release };
}

/** Stages operations until the transaction commits; fail after the selected phase. */
function storage() {
  const data = new Map<string, unknown>();
  const batches: { puts: string[]; deletes: string[] }[] = [];
  const kv: KeyValue & Held & { failAt?: "put" | "delete" | "commit" } = {
    async get<T>(k: string) {
      return structuredClone(data.get(k)) as T | undefined;
    },
    async list<T>({ prefix }: { prefix: string }) {
      return new Map(
        [...data]
          .filter(([k]) => k.startsWith(prefix))
          .map(([k, v]) => [k, structuredClone(v) as T]),
      );
    },
    async transaction(write) {
      const staged = new Map(data);
      const batch = { puts: [] as string[], deletes: [] as string[] };
      const check = (phase: typeof kv.failAt) => {
        if (kv.failAt === phase) {
          delete kv.failAt;
          throw new Error(`storage failed at ${phase}`);
        }
      };
      const result = await write({
        async put(entries) {
          for (const [key, value] of Object.entries(entries)) {
            staged.set(key, structuredClone(value));
            batch.puts.push(key);
          }
          check("put");
        },
        async delete(keys) {
          const count = keys.filter((key) => staged.delete(key)).length;
          batch.deletes.push(...keys);
          check("delete");
          return count;
        },
      });
      await kv.wait?.();
      check("commit");
      data.clear();
      for (const [key, value] of staged) data.set(key, value);
      batches.push(batch);
      return result;
    },
  };
  return Object.assign(kv, { data, batches });
}

/**
 * A Company whose visitors each count their own POSTs, on the split store.
 * A test holds a POST in its route, after its tenant was entered.
 */
async function counting(deploy: Partial<Deployment>, kv = storage()) {
  const route: Held = {};
  const company: Partial<CompanyDefinition<{ count?: number }>> = {
    mount: (app, ctx) => {
      app.post("/api/count", async (c) => {
        await route.wait?.();
        const count = (ctx.state.count ?? 0) + 1;
        ctx.state.count = count;
        return c.json({ count });
      });
    },
  };
  const store = await splitStore(kv);
  const x = await setup({ isolation: "visitor", store, ...deploy }, company);
  const post = (user: string) => x.call("/api/count", { method: "POST", user });
  /** One more POST of this visitor: its count so far. */
  const count = async (user: string) => {
    const r = await post(user);
    expect(r.status).toBe(200);
    return ((await r.json()) as { count: number }).count;
  };
  /** The count of each tenant a restart would load. */
  const stored = async () =>
    Object.values((await splitStore(kv)).value.tenants)
      .map((tenant) => tenant.business.count)
      .sort();
  return { kv, route, post, count, stored, store };
}

afterEach(() => vi.useRealTimers());

it("keeps a visitor's tenant that went idle and started again", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const x = await counting({ tenantIdleMs: 1000 });
  await x.count("usr_a");
  expect(await x.count("usr_a")).toBe(2);
  expect(await x.stored()).toEqual([2]);
  vi.setSystemTime(Date.now() + 2000);
  // Idle too long, so it starts again: a restart knows the new tenant.
  expect(await x.count("usr_a")).toBe(1);
  expect(await x.stored()).toEqual([1]);
});

it("keeps the replacement tenant when another save is already in flight", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const x = await counting({ tenantIdleMs: 1000 });
  await x.count("usr_a");
  vi.setSystemTime(Date.now() + 2000);
  await x.count("usr_b");
  // usr_a starts again and waits in its route: the old tenant is dropped
  // and the new one is in memory only.
  const entered = hold(x.route);
  const again = x.count("usr_a");
  await entered.reached;
  // usr_b's request ends meanwhile, then its transaction waits to commit.
  const save = vi.spyOn(x.store, "save");
  const writing = hold(x.kv);
  const other = x.count("usr_b");
  await writing.reached;
  // usr_a finishes its route, but cannot enter the store ahead of usr_b.
  entered.release();
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(save).toHaveBeenCalledTimes(1);
  writing.release();
  expect(await other).toBe(2);
  expect(await again).toBe(1);
  expect(await x.stored()).toEqual([1, 2]);
});

it("deletes the tenant of a visitor evicted for a newer one", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const x = await counting({ maxTenants: 2 });
  await x.count("usr_a");
  await x.count("usr_a");
  await x.count("usr_a");
  expect(await x.stored()).toEqual([3]);
  for (const user of ["usr_b", "usr_b", "usr_c"]) {
    vi.setSystemTime(Date.now() + 1000);
    await x.count(user);
  }
  // usr_a, the least recently used, is gone from storage as from memory.
  expect(await x.stored()).toEqual([1, 2]);
  // It starts again in place of usr_b, and both changes are stored.
  vi.setSystemTime(Date.now() + 1000);
  expect(await x.count("usr_a")).toBe(1);
  expect(await x.stored()).toEqual([1, 1]);
});

it("does not commit an eviction with an unrelated save while its replacement is pending", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const x = await counting({ maxTenants: 2 });
  await x.count("usr_a");
  await x.count("usr_a");
  await x.count("usr_a");
  vi.setSystemTime(Date.now() + 1000);
  await x.count("usr_b");
  vi.setSystemTime(Date.now() + 1000);
  const entered = hold(x.route);
  const eviction = x.post("usr_c");
  await entered.reached;
  // In memory usr_c already evicted usr_a, but usr_b must not commit that
  // deletion on its own. A restart during the pause should still load usr_a.
  expect(await x.count("usr_b")).toBe(2);
  expect(await x.stored()).toEqual([2, 3]);
  x.kv.failAt = "commit";
  entered.release();
  expect((await eviction).status).toBe(503);
  expect(await x.stored()).toEqual([2, 3]);
});

it("after a failed save, answers 503 and has the host start again from storage", async () => {
  const discard = vi.fn();
  const x = await counting({ discard });
  await x.count("usr_a");
  await x.count("usr_a");
  x.kv.failAt = "put";
  const failing = x.post("usr_a");
  expect((await failing).status).toBe(503);
  expect(discard).toHaveBeenCalledOnce();
  // This gateway holds a count storage never got, so it answers no more,
  // even with storage working again.
  expect((await x.post("usr_a")).status).toBe(503);
  expect(discard).toHaveBeenCalledOnce();
  // The one the host creates next loads what was stored, and goes on.
  const next = await counting({}, x.kv);
  expect(await next.count("usr_a")).toBe(3);
});

it("rejects a save queued behind a failed eviction and restarts from the last commit", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const x = await counting({ maxTenants: 2 });
  await x.count("usr_a");
  await x.count("usr_a");
  vi.setSystemTime(Date.now() + 1000);
  await x.count("usr_b");
  vi.setSystemTime(Date.now() + 1000);
  const save = vi.spyOn(x.store, "save");
  const holdCommit = hold(x.kv);
  x.kv.failAt = "commit";
  const failing = x.post("usr_c");
  await holdCommit.reached;
  const before = [...x.kv.data];
  const entered = hold(x.route);
  const queued = x.post("usr_b");
  await entered.reached;
  entered.release();
  // Let the second handler finish while the first transaction is held.
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(save).toHaveBeenCalledTimes(1);
  holdCommit.release();
  expect((await failing).status).toBe(503);
  expect((await queued).status).toBe(503);
  expect(save).toHaveBeenCalledTimes(1);
  expect([...x.kv.data]).toEqual(before);
  expect(await x.stored()).toEqual([1, 2]);
  const restarted = await counting({ maxTenants: 2 }, x.kv);
  await restarted.count("usr_c");
  expect(await restarted.stored()).toEqual([1, 1]);
});

/**
 * The protocol state with every cap full, each record as large as a client
 * can make it: the longest client_id, User ID, Agent ID, `state` and
 * client name, and a replay cache filled by many clients.
 */
function worstCase(): GatewayState {
  const now = Date.now();
  const key = (i: number) => String(i).padStart(43, "k");
  const client = (i: number) =>
    `https://${"c".repeat(MAX_CLIENT_ID - 24)}/${String(i).padStart(10, "0")}.json`;
  const long = (n: number, i: number) => `${i}`.padEnd(n, "u");
  const name = "é".repeat(80);
  const scopes = "things:read things:write poppy:browser-sign-in";
  const resources = ["acct-checking-0001", "acct-savings-0002"];
  const many = <T>(n: number, record: (i: number) => T) =>
    Object.fromEntries(
      Array.from({ length: n }, (_, i) => [key(i), record(i)]),
    );
  const replay = new ReplayCache();
  for (let i = 0; i < 10000; i++)
    replay.accept(
      `session:${client(i % 5)}:${key(i)}`,
      now / 1000 + 60,
      client(i % 5),
    );
  return {
    ...emptyState(),
    sessions: many(2000, (i) => ({
      client: client(i),
      user: long(256, i),
      agent: long(256, i),
      expires: now,
      account: "elena",
    })),
    tokens: many(2000, (i) => ({
      client: client(i),
      binding: key(i),
      expires: now,
      accountId: "elena",
      scopes,
      grant: key(i),
      resource: "https://company.test/mcp",
    })),
    grants: many(1000, (i) => ({
      account: "elena",
      holder: key(i),
      browser: key(i),
      id: key(i).slice(0, 32),
      client: client(i),
      name,
      scopes,
      expires: now,
      dpop: key(i),
      resources,
    })),
    replays: replay.snapshot(),
    consents: many(500, (i) => ({
      client: client(i),
      redirect: client(i),
      state: long(100, i),
      scopes,
      challenge: key(i),
      expires: now,
      dpop: key(i),
    })),
    codes: many(500, (i) => ({
      client: client(i),
      redirect: client(i),
      challenge: key(i),
      scopes,
      account: "elena",
      expires: now,
      browser: key(i),
      dpop: key(i),
      resources,
    })),
    pushed: many(500, (i) => ({
      client: client(i),
      params: {
        response_type: "code",
        client_id: client(i),
        redirect_uri: client(i),
        scope: scopes,
        state: long(100, i),
        code_challenge: key(i),
        code_challenge_method: "S256",
        resource: "https://company.test/mcp",
      },
      expires: now,
      dpop: key(i),
      consent: key(i),
    })),
    devices: many(500, (i) => ({
      client: client(i),
      name,
      scopes,
      userCode: "BCDFGHJK",
      expires: now,
      interval: 5,
      polled: now,
      dpop: key(i),
      consent: key(i),
      approved: { account: "elena", scopes, browser: key(i), resources },
    })),
    links: many(2000, (i) => ({ tenant: key(i), used: now })),
    joins: many(1000, (i) => ({
      expires: now,
      client: client(i),
      holder: key(i),
      session: key(i),
      account: "elena",
      scopes,
      grant: key(i),
    })),
    browsers: many(1000, (i) => ({
      client: client(i),
      holder: key(i),
      session: key(i),
      expires: now,
      account: "elena",
      scopes,
      grant: key(i),
    })),
    joinKey: key(0),
  };
}

it("saves the protocol state with every cap full, each row well within one value", async () => {
  const kv = storage();
  const store = await splitStore(kv);
  Object.assign(store.value, worstCase());
  // Several times what one value holds, all together.
  expect(valueBytes(store.value)).toBeGreaterThan(3 * MAX_VALUE_BYTES);
  await store.save({ tenants: [], removed: [] });
  for (const [key, value] of kv.data)
    expect(valueBytes(value), key).toBeLessThan(0.9 * MAX_VALUE_BYTES);
  const restarted = await splitStore(kv);
  expect(restarted.value).toEqual({ ...store.value, tenants: {} });
});

it("only sizes and writes changed rows against a full persisted protocol state", async () => {
  const kv = storage();
  const seed = await splitStore(kv);
  Object.assign(seed.value, worstCase());
  await seed.save({ tenants: [], removed: [] });
  const baselineBytes = [...kv.data.values()].reduce<number>(
    (sum, row) => sum + valueBytes(row),
    0,
  );
  expect(baselineBytes).toBeGreaterThan(6_000_000);
  const store = await splitStore(kv);
  // The gateway supplies a fresh replay snapshot even when its contents match.
  store.value.replays = structuredClone(store.value.replays);
  store.value.tenants.visitor = {
    business: { count: 1 },
    operations: {},
    used: 1,
  };
  const stringify = vi.spyOn(JSON, "stringify");
  try {
    await store.save({ tenants: ["visitor"], removed: [] });
    expect(stringify.mock.calls.map(([value]) => value)).toEqual([
      store.value.tenants.visitor,
    ]);
    expect(kv.batches.at(-1)).toEqual({
      puts: ["tenant:visitor"],
      deletes: [],
    });
    expect(valueBytes(kv.data.get("tenant:visitor"))).toBeLessThan(100);
    stringify.mockClear();
    await store.save({ tenants: [], removed: [] });
    expect(stringify).not.toHaveBeenCalled();
    expect(kv.batches).toHaveLength(2);
  } finally {
    stringify.mockRestore();
  }

  // Nested edits and key order must both affect the digest.
  const key = Object.keys(store.value.grants)[0]!;
  store.value.grants[key]!.resources![0] = "new-resource";
  await store.save({ tenants: [], removed: [] });
  expect(kv.batches.at(-1)).toEqual({ puts: ["state:grants"], deletes: [] });
  expect((await splitStore(kv)).value.grants[key]!.resources![0]).toBe(
    "new-resource",
  );

  const [removed, ...survivors] = Object.entries(store.value.sessions);
  store.value.sessions = Object.fromEntries([...survivors, removed!]);
  delete store.value.codes;
  await store.save({ tenants: [], removed: [] });
  expect(kv.batches.at(-1)).toEqual({
    puts: ["state:sessions"],
    deletes: ["state:codes"],
  });
  const restarted = await splitStore(kv);
  expect(restarted.value.codes).toBeUndefined();
  expect(Object.keys(restarted.value.sessions).at(-1)).toBe(removed![0]);
});

it("persists only the clock for a read and removes it on eviction", async () => {
  const kv = storage();
  const store = await splitStore(kv);
  store.value.tenants.a = { business: { count: 1 }, operations: {}, used: 1 };
  await store.save({ tenants: ["a"], removed: [] });
  await store.touch!("a", 42);
  expect(kv.batches.at(-1)).toEqual({ puts: ["activity:a"], deletes: [] });
  const restarted = await splitStore(kv);
  expect(restarted.value.tenants.a?.used).toBe(42);
  delete restarted.value.tenants.a;
  await restarted.save({ tenants: [], removed: ["a"] });
  expect(kv.data.has("activity:a")).toBe(false);
  expect((await splitStore(kv)).value.tenants.a).toBeUndefined();
});

it("isolates the in-flight snapshot and commits overlapping changes in queue order", async () => {
  const kv = storage();
  const store = await splitStore(kv);
  const session = { client: "c", user: "u", expires: 1 };
  store.value.sessions.s1 = session;
  const first = hold(kv);
  const a = store.save({ tenants: [], removed: [] });
  await first.reached;
  session.expires = 2;
  const b = store.save({ tenants: [], removed: [] });
  first.release();
  await a;
  await b;
  expect(kv.batches.map(({ puts }) => puts)).toEqual([
    [
      "state:sessions",
      "state:tokens",
      "state:grants",
      "state:replays",
      "state",
    ],
    ["state:sessions"],
  ]);
  expect((await splitStore(kv)).value.sessions.s1!.expires).toBe(2);
});

it.each(["put", "delete", "commit"] as const)(
  "rolls back global and tenant puts and eviction when %s fails",
  async (phase) => {
    const kv = storage();
    const store = await splitStore(kv);
    store.value.tenants.old = { business: {}, operations: {}, used: 1 };
    await store.save({ tenants: ["old"], removed: [] });
    const before = [...kv.data];
    delete store.value.tenants.old;
    store.value.tenants.new = { business: {}, operations: {}, used: 2 };
    store.value.joinKey = "uncommitted";
    store.value.replays.push(["uncommitted", 1]);
    kv.failAt = phase;
    await expect(
      store.save({ tenants: ["new"], removed: ["old"] }),
    ).rejects.toThrow(`storage failed at ${phase}`);
    await expect(store.save({ tenants: [], removed: [] })).rejects.toThrow(
      `storage failed at ${phase}`,
    );
    expect([...kv.data]).toEqual(before);
    const restarted = await splitStore(kv);
    expect(restarted.value.joinKey).toBeUndefined();
    expect(restarted.value.replays).toEqual([]);
    expect(Object.keys(restarted.value.tenants)).toEqual(["old"]);
  },
);

it("writes nothing when one value would be too large, and fails the save", async () => {
  const kv = storage();
  const store = await splitStore(kv);
  store.value.sessions.s1 = { client: "c", user: "u", expires: 1 };
  await store.save({ tenants: [], removed: [] });
  store.value.sessions.s2 = { client: "c", user: "u", expires: 2 };
  // A Company's own field in `state`, past what a value holds.
  (store.value as Record<string, unknown>).notes = "n".repeat(MAX_VALUE_BYTES);
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  await expect(store.save({ tenants: [], removed: [] })).rejects.toThrow(
    "state is",
  );
  expect(error).toHaveBeenCalledWith(
    "state_value_too_large",
    "state",
    expect.any(Number),
  );
  error.mockRestore();
  expect(Object.keys((await splitStore(kv)).value.sessions)).toEqual(["s1"]);
});

it("reads a state saved in one row, and moves its collections to their own", async () => {
  const kv = storage();
  const old = {
    ...emptyState(),
    sessions: { s1: { client: "c", user: "u", expires: 1 } },
    replays: [["session:c:1", 1]],
    joinKey: "k",
  };
  const newer = { s2: { client: "c", user: "u", expires: 2 } };
  kv.data.set("state", old);
  kv.data.set("state:sessions", newer);
  const store = await splitStore(kv);
  expect(store.value.sessions).toEqual(newer);
  expect(store.value.joinKey).toBe("k");
  kv.failAt = "commit";
  await expect(store.save({ tenants: [], removed: [] })).rejects.toThrow(
    "commit",
  );
  expect(kv.data.get("state")).toEqual(old);
  expect(kv.data.has("state:replays")).toBe(false);
  const restarted = await splitStore(kv);
  await restarted.save({ tenants: [], removed: [] });
  expect(kv.data.get("state")).not.toHaveProperty("sessions");
  expect(kv.data.get("state:sessions")).toEqual(newer);
  expect(kv.data.get("state:replays")).toEqual(old.replays);
  expect((await splitStore(kv)).value.sessions).toEqual(newer);
});

it("persists migrated shared business data on a visitor-only save", async () => {
  const kv = storage();
  kv.data.set("state", {
    ...emptyState(),
    business: { count: 42 },
    operations: {},
  });
  const x = await counting({}, kv);
  await x.count("usr_a");
  expect(kv.data.get("state")).not.toHaveProperty("business");
  expect(kv.data.get("state")).not.toHaveProperty("operations");
  expect((await splitStore(kv)).value.tenants[SHARED_TENANT]?.business).toEqual(
    { count: 42 },
  );
});
