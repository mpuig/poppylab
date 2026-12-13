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

/** Compare plain protocol data without serializing it. Preserve key order, which can
 * break ties during eviction, and conservatively rewrite non-plain values. */
function sameRow(current: unknown, saved: unknown): boolean {
  if (Object.is(current, saved)) return true;
  if (
    !current ||
    !saved ||
    typeof current !== "object" ||
    typeof saved !== "object"
  )
    return false;
  const proto: unknown = Object.getPrototypeOf(current);
  if (proto !== Object.getPrototypeOf(saved)) return false;
  if (Array.isArray(current) && Array.isArray(saved)) {
    if (current.length !== saved.length) return false;
  } else if (proto !== Object.prototype && proto !== null) return false;
  const keys = Object.keys(current);
  const previous = Object.keys(saved);
  if (keys.length !== previous.length) return false;
  const a = current as Record<string, unknown>;
  const b = saved as Record<string, unknown>;
  return keys.every((key, i) => key === previous[i] && sameRow(a[key], b[key]));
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
  const committed: Record<string, unknown> = {};
  if (core) committed.state = structuredClone(core);
  // A state saved before the collections had rows of their own has them in
  // `state`; a row, once written, is newer.
  const rows = await kv.list<unknown>({ prefix: ROW });
  for (const name of ROWS) {
    const key = ROW + name;
    if (!rows.has(key)) continue;
    const row = rows.get(key);
    (value as Record<string, unknown>)[name] = row;
    committed[key] = structuredClone(row);
  }
  for (const [key, tenant] of await kv.list<Tenant<State>>({ prefix: PREFIX }))
    value.tenants[key.slice(PREFIX.length)] = tenant;

  let pending = Promise.resolve();
  async function save(changes: Changes) {
    const { tenants, ...rest } = value;
    const state: Record<string, unknown> = rest;
    const entries: Record<string, unknown> = {};
    const gone = new Set<string>();
    for (const name of ROWS) {
      const key = ROW + name;
      const row = state[name];
      delete state[name];
      if (row === undefined) {
        if (Object.hasOwn(committed, key)) gone.add(key);
      } else if (!sameRow(row, committed[key])) entries[key] = row;
    }
    if (!sameRow(state, committed.state)) entries.state = state;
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
    for (const [key, row] of puts)
      if (!key.startsWith(PREFIX)) committed[key] = row;
    for (const key of deletes) delete committed[key];
    if (migrated) legacyShared = false;
  }

  return {
    value,
    save({ tenants, removed }) {
      const changes = { tenants: [...tenants], removed: [...removed] };
      return (pending = pending.then(() => save(changes)));
    },
  };
}
