import { createHash } from "node:crypto";
import { emptyState, SHARED_TENANT } from "./gateway/types.ts";
import type {
  Changes,
  CompanyState,
  GatewayState,
  InitializableState,
  Store,
  Tenant,
} from "./gateway/types.ts";

type WriteTransaction = {
  put(entries: Record<string, unknown>): Promise<void>;
  delete(keys: string[]): Promise<number>;
};

/** Durable Object storage, including its native all-or-nothing write transaction. */
export type KeyValue = {
  get<T>(key: string): Promise<T | undefined>;
  list<T>(options: { prefix: string }): Promise<Map<string, T>>;
  /** Rejecting the callback or failing to commit must leave both puts and deletes unapplied. */
  transaction<T>(write: (txn: WriteTransaction) => Promise<T>): Promise<T>;
};
const PREFIX = "tenant:";
const ACTIVITY = "activity:";
/**
 * The protocol state's collections, each kept in a row of its own
 * (`state:sessions` and so on): together, filled to every cap, they come to
 * several times what one value may hold.
 */
const ROWS = [
  "sessions",
  "tokens",
  "grants",
  "replays",
  "consents",
  "codes",
  "pushed",
  "devices",
  "links",
  "joins",
  "browsers",
] as const;
const ROW = "state:";
/**
 * The most one value may hold: Cloudflare stores at most 2 MB in one. It is
 * measured as UTF-8 JSON, which is at least what Cloudflare stores for the
 * same value.
 */
export const MAX_VALUE_BYTES = 2_000_000;
export const valueBytes = (value: unknown) =>
  Buffer.byteLength(JSON.stringify(value) ?? "");

/** Keep one digest per committed protocol row, not a second copy of every
 * token and session. Frame keys and values in order (including undefined,
 * sparse arrays and UTF-16 code units); never cache unsupported values. */
function rowDigest(row: unknown): string | undefined {
  const hash = createHash("sha256");
  let buffer = "";
  function append(text: string) {
    buffer += text;
    if (buffer.length >= 8192) {
      hash.update(buffer, "utf16le");
      buffer = "";
    }
  }
  function visit(value: unknown): boolean {
    if (value === null) append("null;");
    else if (typeof value === "string") append(`s${value.length}:${value}`);
    else if (typeof value === "object") {
      if (Array.isArray(value)) append(`a${value.length}{`);
      else if (Object.getPrototypeOf(value) === Object.prototype) append("o{");
      else return false;
      for (const key of Object.keys(value)) {
        if (!visit(key) || !visit((value as Record<string, unknown>)[key]))
          return false;
      }
      append("}");
    } else if (["number", "boolean", "undefined"].includes(typeof value)) {
      append(`${Object.is(value, -0) ? "-0" : String(value)};`);
    } else return false;
    return true;
  }
  return visit(row) ? hash.update(buffer, "utf16le").digest("hex") : undefined;
}

/**
 * A single live writer for an object's storage. Saves take their snapshot at
 * the head of the queue and commit it atomically, including tenant deletions.
 * After a failure the in-memory state may contain uncommitted changes: neither
 * queued nor new saves may use it. To retry, reload and reapply the change.
 */
export async function splitStore<
  State extends InitializableState<State> = CompanyState,
>(kv: KeyValue): Promise<Store<State>> {
  const core = await kv.get<GatewayState<State>>("state");
  const value: GatewayState<State> = {
    ...(core ?? emptyState<State>()),
    tenants: {},
  };
  let legacyShared =
    core?.business !== undefined || core?.operations !== undefined;
  const committed: Record<string, string | undefined> = {};
  if (core) committed.state = rowDigest(core);
  // A state saved before the collections had rows of their own has them in
  // `state`; a row, once written, is newer.
  const rows = await kv.list<unknown>({ prefix: ROW });
  for (const name of ROWS) {
    const key = ROW + name;
    if (!rows.has(key)) continue;
    const row = rows.get(key);
    (value as Record<string, unknown>)[name] = row;
    committed[key] = rowDigest(row);
  }
  for (const [key, tenant] of await kv.list<Tenant<State>>({ prefix: PREFIX }))
    value.tenants[key.slice(PREFIX.length)] = tenant;

  const clocks = new Set<string>();
  for (const [key, used] of await kv.list<number>({ prefix: ACTIVITY })) {
    const id = key.slice(ACTIVITY.length);
    const tenant = value.tenants[id];
    if (tenant && Number.isFinite(used))
      tenant.used = Math.max(tenant.used, used);
    clocks.add(id);
  }

  let pending = Promise.resolve();
  async function save(changes: Changes) {
    const { tenants, ...rest } = value;
    const state: Record<string, unknown> = rest;
    const entries: Record<string, unknown> = {};
    const gone = new Set<string>();
    const next = { ...committed };
    const compare = (key: string, row: unknown) => {
      const digest = rowDigest(row);
      if (digest === undefined || digest !== committed[key]) entries[key] = row;
      next[key] = digest;
    };
    for (const name of ROWS) {
      const key = ROW + name;
      const row = state[name];
      delete state[name];
      if (row === undefined) {
        if (Object.hasOwn(committed, key)) gone.add(key);
      } else compare(key, row);
    }
    compare("state", state);
    const touched = new Set(changes.tenants);
    // The gateway moves pre-tenancy business data out of `state` on load.
    // Persist the migrated tenant even if this request didn't touch it.
    const migrated =
      legacyShared &&
      state.business === undefined &&
      state.operations === undefined;
    if (migrated) touched.add(SHARED_TENANT);
    for (const key of touched)
      if (Object.hasOwn(tenants, key)) entries[PREFIX + key] = tenants[key];
    // The same key might already hold a new tenant by this save's turn.
    for (const key of changes.removed)
      if (!Object.hasOwn(tenants, key)) gone.add(PREFIX + key);
    // A replacement must never inherit an earlier tenant's activity.
    for (const key of [...touched, ...changes.removed])
      if (clocks.has(key) && (touched.has(key) || gone.has(PREFIX + key)))
        gone.add(ACTIVITY + key);
    for (const [key, entry] of Object.entries(entries)) {
      const bytes = valueBytes(entry);
      if (bytes > MAX_VALUE_BYTES) {
        console.error("state_value_too_large", key, bytes);
        throw new Error(`${key} is ${bytes} bytes, over ${MAX_VALUE_BYTES}`);
      }
    }
    if (!Object.keys(entries).length && !gone.size) return;
    // Transactions can yield or rerun their callback. The batch and the next
    // comparison baseline must not reference the gateway's mutable state.
    const snapshot = structuredClone(entries);
    const puts = Object.entries(snapshot);
    const deletes = [...gone];
    await kv.transaction(async (txn) => {
      // Durable Object bulk operations allow up to 128 keys per call.
      for (let i = 0; i < puts.length; i += 128)
        await txn.put(Object.fromEntries(puts.slice(i, i + 128)));
      for (let i = 0; i < deletes.length; i += 128)
        await txn.delete(deletes.slice(i, i + 128));
    });
    Object.assign(committed, next);
    for (const key of deletes) {
      if (key.startsWith(ACTIVITY)) clocks.delete(key.slice(ACTIVITY.length));
      else delete committed[key];
    }
    if (migrated) legacyShared = false;
  }

  return {
    value,
    touch(key, used) {
      return (pending = pending.then(async () => {
        await kv.transaction((txn) => txn.put({ [ACTIVITY + key]: used }));
        clocks.add(key);
      }));
    },
    save({ tenants, removed }) {
      const changes = { tenants: [...tenants], removed: [...removed] };
      return (pending = pending.then(() => save(changes)));
    },
  };
}
