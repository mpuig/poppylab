import { onWorkers, vault } from "@poppy-lab/pap-client";
import { DEMO_KEY, ended, kept, readRun, wordless } from "./run-record";
import { readRunTransfer } from "./run-transfer-record";
import { activeAgentRuntime } from "./runtime-snapshot";
import { legacyRestrictions, joinRestrictions } from "./authority-handoff";
import {
  OPERATION_AUTHORITY_PREFIX,
  type Row as AuthorityRow,
} from "./operation-authority-row";

const INSTRUCTION = "instruction:";
const AGENT_APPROVALS = "agent-approvals:";
export { OPERATION_AUTHORITY_PREFIX };

export type Versioned<T = unknown> = { value: T; version: number };
/** An additional same-bucket CAS condition, checked at the write, not at the caller. */
export type PutGuard = {
  key: string;
  version: number | null;
  before?: number;
  authority?: { key: string; version: number; replace?: unknown };
};
/**
 * Where the conversations and everything beside them are kept, in buckets
 * (a visitor, an account) of keyed values. Every store keeps the same
 * contract, which `backend-contract.ts` checks against each of them:
 *
 * - A value is kept as it was when it was written, and each read or
 *   listing hands out a copy of its own: what a request changes in what it
 *   holds is never stored until it is written, however the store keeps it.
 * - A value's version counts its writes, from 1. A write names the version
 *   it replaces (null: none), and writes nothing when that isn't the one
 *   stored; a value removed and written again starts over at 1.
 * - A write or a removal that fails throws, and changes nothing: the value
 *   and its version stay as they were, so a request told it wasn't saved
 *   finds the conversation as it was last stored.
 *
 * Counters (`count`) are kept apart from the values, and aren't versioned.
 */
export interface Backend {
  /** Opt in only if put commits authority.replace together with the run, or neither. */
  readonly atomicAuthority?: true;
  get(visitor: string, key: string): Promise<Versioned | undefined>;
  /**
   * Writes only if the stored version is `expected` (null: absent).
   * `expires` says the value is worth nothing after then (a ceremony's
   * challenge, a link code), so a store may drop it from that time
   * instead of keeping it as long as its bucket. When `guard` is provided,
   * its key's version and deadline must also match at the same atomic write.
   */
  put(
    visitor: string,
    key: string,
    value: unknown,
    expected: number | null,
    expires?: number,
    guard?: PutGuard,
  ): Promise<boolean>;
  /** Removes only the named version when `expected` is given. */
  remove(visitor: string, key: string, expected?: number): Promise<boolean>;
  list(visitor: string, prefix: string): Promise<Array<[string, Versioned]>>;
  /** Fixed-window counter: returns the count including this hit. */
  count(visitor: string, key: string, windowMs: number): Promise<number>;
}

type Entry = {
  value: unknown;
  version: number;
  expires?: number;
  /** TEST ONLY: the value is a test's own object (`seed`). */
  seeded?: true;
};
const MEMORY_SWEEP_MS = 60_000;
type Tree = Record<string, unknown>;
const isTree = (x: unknown): x is Tree =>
  !!x &&
  typeof x === "object" &&
  (Array.isArray(x) || Object.getPrototypeOf(x) === Object.prototype);
/**
 * TEST ONLY: makes `target` hold what `source` holds, keeping each object
 * and list in it that is still there, so what a test holds of a seeded
 * value (a connection, its proposals) reads as stored.
 */
function copyInto(target: unknown, source: unknown) {
  if (!isTree(target) || !isTree(source)) return;
  for (const key of Object.keys(target))
    if (!Object.hasOwn(source, key)) delete target[key];
  for (const [key, value] of Object.entries(source)) {
    const had = target[key];
    if (
      isTree(had) &&
      isTree(value) &&
      Array.isArray(had) === Array.isArray(value)
    )
      copyInto(had, value);
    else target[key] = value;
  }
  if (Array.isArray(target) && Array.isArray(source))
    target.length = source.length;
}
/**
 * In-process backend. It keeps a copy of each value written and hands out
 * copies, as a store outside the process does (`Backend`). `persist` is
 * called after each change, with the bucket and key changed; when it
 * throws, the change is undone and the write throws with it. `seeds` is
 * for tests only: it adds `seed` (`seedRun`).
 */
export function memoryBackend(
  options: {
    persist?: (bucket: string, key: string) => void;
    seeds?: boolean;
  } = {},
) {
  const { persist } = options;
  const data = new Map<string, Map<string, Entry>>();
  const counters = new Map<string, { n: number; until: number }>();
  const expiringBuckets = new Set<string>();
  let nextExpiry = Infinity,
    lastEntrySweep = -Infinity,
    nextCounterExpiry = Infinity,
    lastCounterSweep = -Infinity;
  const bucket = (visitor: string) => {
    let b = data.get(visitor);
    if (!b) data.set(visitor, (b = new Map()));
    return b;
  };
  const drop = (visitor: string, b: Map<string, Entry>, key: string) => {
    b.delete(key);
    if (!b.size) {
      data.delete(visitor);
      expiringBuckets.delete(visitor);
    }
  };
  const live = (visitor: string, key: string, now: number) => {
    const b = data.get(visitor);
    const entry = b?.get(key);
    if (!entry) return undefined;
    if (entry.expires !== undefined && entry.expires <= now) {
      drop(visitor, b!, key);
      return undefined;
    }
    return entry;
  };
  const sweepEntries = (now: number) => {
    if (now < nextExpiry) return;
    if (now >= lastEntrySweep && now - lastEntrySweep < MEMORY_SWEEP_MS) return;
    let earliest = Infinity;
    for (const visitor of expiringBuckets) {
      const b = data.get(visitor);
      if (!b) {
        expiringBuckets.delete(visitor);
        continue;
      }
      let hasExpiring = false;
      for (const [k, entry] of b) {
        if (entry.expires === undefined) continue;
        if (entry.expires <= now) b.delete(k);
        else {
          hasExpiring = true;
          if (entry.expires < earliest) earliest = entry.expires;
        }
      }
      if (!b.size) data.delete(visitor);
      if (!b.size || !hasExpiring) expiringBuckets.delete(visitor);
    }
    nextExpiry = earliest;
    lastEntrySweep = now;
  };
  const sweepCounters = (now: number) => {
    if (now < nextCounterExpiry) return;
    if (now >= lastCounterSweep && now - lastCounterSweep < MEMORY_SWEEP_MS)
      return;
    let earliest = Infinity;
    for (const [k, v] of counters) {
      if (v.until <= now) counters.delete(k);
      else if (v.until < earliest) earliest = v.until;
    }
    nextCounterExpiry = earliest;
    lastCounterSweep = now;
  };
  const sweepAll = (now: number) => {
    sweepEntries(now);
    sweepCounters(now);
  };
  /**
   * Makes a change, then keeps it: when `persist` fails, the entry is put
   * back as it was, and the failure goes to the writer.
   */
  const commit = (visitor: string, key: string, change: () => void) => {
    const before = data.get(visitor)?.get(key);
    change();
    try {
      persist?.(visitor, key);
    } catch (error) {
      if (before) {
        bucket(visitor).set(key, before);
        if (before.expires !== undefined) expiringBuckets.add(visitor);
      } else {
        const b = data.get(visitor);
        if (b) drop(visitor, b, key);
      }
      throw error;
    }
  };
  const copy = (entry: Entry): Versioned => ({
    value: structuredClone(entry.value),
    version: entry.version,
  });
  /**
   * TEST ONLY (`seeds`): keeps a test's own object as the value, at
   * version 1. The test's changes to it are stored as it makes them, and
   * each write is copied into it, so the test reads what was stored. Reads
   * still hand out copies (`seedRun`).
   */
  const seed = (visitor: string, key: string, value: object) => {
    bucket(visitor).set(key, { value, version: 1, seeded: true });
  };
  const backend: Backend & {
    data: typeof data;
    seed?: typeof seed;
  } = {
    data,
    atomicAuthority: true,
    ...(options.seeds ? { seed } : {}),
    async get(visitor, key) {
      const now = Date.now();
      sweepAll(now);
      const entry = live(visitor, key, now);
      return entry ? copy(entry) : undefined;
    },
    async put(visitor, key, value, expected, expires, guard) {
      const now = Date.now();
      sweepAll(now);
      const current = live(visitor, key, now);
      if ((current?.version ?? null) !== expected) return false;
      if (
        guard &&
        ((guard.before !== undefined && now >= guard.before) ||
          (live(visitor, guard.key, now)?.version ?? null) !== guard.version ||
          (guard.authority &&
            live(visitor, guard.authority.key, now)?.version !==
              guard.authority.version))
      )
        return false;
      const paired = guard?.authority;
      if (
        paired?.replace !== undefined &&
        (paired.key === key || expires !== undefined)
      )
        throw Error("Invalid paired checkpoint");
      if (expires !== undefined && expires <= now) {
        commit(visitor, key, () => {
          const b = data.get(visitor);
          if (b) drop(visitor, b, key);
        });
        return true;
      }
      // Copied before anything changes: a value that can't be copied
      // isn't stored at all.
      const kept = structuredClone(value);
      // No await between the checks, both changes and the single snapshot.
      const previous = paired && live(visitor, paired.key, now);
      if (paired?.replace !== undefined)
        bucket(visitor).set(paired.key, {
          value: structuredClone(paired.replace),
          version: paired.version + 1,
        });
      try {
        if (current?.seeded && expires === undefined) {
          // A test's own object (`seed`): it takes what is written, in
          // place, so the test reads what was stored.
          const was = structuredClone(current.value);
          copyInto(current.value, kept);
          current.version++;
          try {
            persist?.(visitor, key);
          } catch (error) {
            copyInto(current.value, was);
            current.version--;
            throw error;
          }
          return true;
        }
        commit(visitor, key, () =>
          bucket(visitor).set(key, {
            value: kept,
            version: (current?.version ?? 0) + 1,
            ...(expires !== undefined ? { expires } : {}),
          }),
        );
      } catch (error) {
        if (paired?.replace !== undefined && previous)
          bucket(visitor).set(paired.key, previous);
        throw error;
      }
      if (expires !== undefined) {
        expiringBuckets.add(visitor);
        if (expires < nextExpiry) nextExpiry = expires;
      }
      return true;
    },
    async remove(visitor, key, expected) {
      const now = Date.now();
      sweepAll(now);
      if (
        expected !== undefined &&
        live(visitor, key, now)?.version !== expected
      )
        return false;
      commit(visitor, key, () => {
        const b = data.get(visitor);
        if (b) drop(visitor, b, key);
      });
      return true;
    },
    async list(visitor, prefix) {
      const now = Date.now();
      sweepAll(now);
      const b = data.get(visitor);
      if (!b) return [];
      const out: Array<[string, Versioned]> = [];
      for (const [k, entry] of b) {
        if (entry.expires !== undefined && entry.expires <= now) {
          b.delete(k);
          continue;
        }
        if (k.startsWith(prefix)) out.push([k, copy(entry)]);
      }
      if (!b.size) {
        data.delete(visitor);
        expiringBuckets.delete(visitor);
      }
      return out;
    },
    async count(visitor, key, windowMs) {
      const id = `${visitor}\n${key}`,
        now = Date.now();
      sweepAll(now);
      let c = counters.get(id);
      if (!c || c.until <= now) {
        const until = now + windowMs;
        counters.set(id, (c = { n: 0, until }));
        if (until < nextCounterExpiry) nextCounterExpiry = until;
      }
      return ++c.n;
    },
  };
  return backend;
}

type Row = [bucket: string, key: string, value: unknown];
/**
 * What of an account's bucket outlives a Node process: the account with
 * its passkeys, and the sessions that haven't ended. A ceremony or a link
 * code under way doesn't, nor does a count of open streams.
 */
function lastingOfAccount(key: string, value: unknown, now: number) {
  if (key === "account") return value;
  if (!key.startsWith("session:")) return undefined;
  const session = value as { expires: number; until: number };
  return session.expires > now && session.until > now ? value : undefined;
}
/**
 * The rows a Node process keeps in its encrypted snapshot: the agent
 * accounts and their devices' sessions, the channels' users and links,
 * each visitor's demo epoch, standing instructions and approval evidence,
 * and the conversations still kept, without a sign-in under way.
 */
export function snapshotRows(
  data: Map<string, Map<string, Entry>>,
  now = Date.now(),
) {
  const rows: Row[] = [];
  const retiring: Row[] = [];
  for (const [bucket, entries] of data)
    for (const [key, entry] of entries) {
      if (entry.expires !== undefined && entry.expires <= now) continue;
      if (bucket.startsWith("account:")) {
        const value = lastingOfAccount(key, entry.value, now);
        if (value !== undefined) rows.push([bucket, key, value]);
        continue;
      }
      if (bucket.startsWith("channel:")) {
        if (key.startsWith("user:")) rows.push([bucket, key, entry.value]);
        continue;
      }
      if (
        key === DEMO_KEY ||
        key.startsWith(INSTRUCTION) ||
        key.startsWith(AGENT_APPROVALS) ||
        key.startsWith(OPERATION_AUTHORITY_PREFIX)
      )
        rows.push([bucket, key, entry.value]);
      if (!key.startsWith("run:")) continue;
      const run = lastingRow(entry.value, now);
      if (run) rows.push([bucket, key, run]);
      else retiring.push([bucket, key, entry.value]);
    }
  return preserveRetiring(rows, retiring);
}
function withoutTransientState(run: NonNullable<ReturnType<typeof readRun>>) {
  const next = { ...run, busy: false };
  delete next.lockId;
  delete next.busyUntil;
  return {
    ...next,
    connections: run.connections.map((c) => ({ ...c, auth: undefined })),
  };
}

// Transfer proofs must survive a restart, but hidden payloads have exactly
// the same privacy deadlines as the visible run on either side of a move.
function lastingRow(value: unknown, now: number) {
  const transfer = readRunTransfer(value);
  if (!transfer) return lastingRun(value, now);
  if (transfer.handoff === "retired") return transfer;
  const run = lastingRun(transfer.run, now);
  return run && { ...transfer, run };
}

function lastingRun(value: unknown, now: number) {
  const run = readRun(value);
  // Runs from 0.2 used Session Tokens: never restore them.
  if (run?.protocol !== "1.0") return undefined;
  if (kept(run, now)) return withoutTransientState(run);
  if (run.archived || wordless(run)) return undefined;
  // Leases and sign-ins do not survive a restart. Keep only the same
  // read-only record that the live expiry sweep would keep.
  const archived = ended(run, now);
  return kept(archived, now) ? archived : undefined;
}

/** A restart can be the first sweep after an upgrade. Promote surviving
 * restrictions before discarding expired CR12 history, not afterwards. */
function preserveRetiring(rows: Row[], retiring: Row[]) {
  for (const [bucket, , value] of retiring) {
    const transfer = readRunTransfer(value);
    const run = transfer
      ? transfer.handoff !== "retired"
        ? transfer.run
        : undefined
      : readRun(value);
    if (run?.protocol !== "1.0") continue;
    for (const [key, facts] of legacyRestrictions(run, true)) {
      const existing = rows.find(([b, k]) => b === bucket && k === key);
      if (existing)
        existing[2] = joinRestrictions(existing[2] as AuthorityRow, facts);
      else rows.push([bucket, key, facts]);
    }
  }
  return rows;
}

/** The rows of a snapshot still worth restoring, as they are restored. */
export function restoredRows(rows: Row[], now = Date.now()) {
  const restored: Row[] = [];
  const retiring: Row[] = [];
  for (const [bucket, key, value] of rows) {
    if (bucket.startsWith("account:")) {
      const kept = lastingOfAccount(key, value, now);
      if (kept !== undefined) restored.push([bucket, key, kept]);
      continue;
    }
    if (bucket.startsWith("channel:")) {
      if (key.startsWith("user:")) restored.push([bucket, key, value]);
      continue;
    }
    if (
      key.startsWith(INSTRUCTION) ||
      key.startsWith(OPERATION_AUTHORITY_PREFIX)
    ) {
      restored.push([bucket, key, value]);
      continue;
    }
    // The hour's agent approvals, while any of them still counts.
    if (key.startsWith(AGENT_APPROVALS)) {
      if (
        Array.isArray(value) &&
        value.some(
          (a: { at?: unknown }) =>
            typeof a?.at === "number" && a.at > now - 3_600_000,
        )
      )
        restored.push([bucket, key, value]);
      continue;
    }
    const restore =
      key === DEMO_KEY
        ? value
        : key.startsWith("run:")
          ? lastingRow(value, now)
          : undefined;
    if (restore) restored.push([bucket, key, restore]);
    else if (key.startsWith("run:")) retiring.push([bucket, key, value]);
  }
  return preserveRetiring(restored, retiring);
}
/** Whether a bucket's key is one `snapshotRows` can keep at all. */
const snapshotted = (bucket: string, key: string) =>
  bucket.startsWith("account:")
    ? key === "account" || key.startsWith("session:")
    : bucket.startsWith("channel:")
      ? key.startsWith("user:")
      : key === DEMO_KEY ||
        key.startsWith("run:") ||
        key.startsWith(INSTRUCTION) ||
        key.startsWith(AGENT_APPROVALS) ||
        key.startsWith(OPERATION_AUTHORITY_PREFIX);
/**
 * Node: memory plus an encrypted snapshot (`snapshotRows`), so the
 * accounts, the channels' links and the conversations still kept outlive
 * a restart. A change the snapshot couldn't be saved with is undone.
 */
export function nodeBackend(
  storage: { value: Row[]; save(): void } = vault<Row[]>(
    "visitor-runs",
    () => [],
  ),
) {
  const persist = (bucket: string, key: string) => {
    // A change to what the snapshot never holds leaves it as it is.
    if (!snapshotted(bucket, key)) return;
    storage.value.splice(
      0,
      storage.value.length,
      ...snapshotRows(backend.data),
    );
    storage.save();
  };
  const backend = memoryBackend({ persist });
  for (const [bucket, key, value] of restoredRows(storage.value)) {
    if (!backend.data.has(bucket)) backend.data.set(bucket, new Map());
    backend.data.get(bucket)!.set(key, { value, version: 1 });
  }
  return backend;
}

const global = globalThis as typeof globalThis & {
  poppyBackend?: Backend;
};
/** Replace the backend (tests, a channel with a store of its own). */
export function configureBackend(backend: Backend) {
  global.poppyBackend = backend;
}
export function storage(): Backend {
  const snapshot = activeAgentRuntime();
  if (snapshot) {
    if (snapshot.storage) return snapshot.storage;
    if (onWorkers()) unconfigured();
  }
  return (global.poppyBackend ??=
    // Tests never touch the developer's vault, whatever NODE_ENV they stub.
    process.env.NODE_ENV === "test" || process.env.VITEST
      ? memoryBackend({ seeds: true })
      : onWorkers()
        ? unconfigured()
        : nodeBackend());
}
/** A Worker has no file system for the vault: its store has to be named. */
function unconfigured(): never {
  throw new Error(
    "No storage for conversations: call configureAgentRuntime before handling requests.",
  );
}
