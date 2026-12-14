/**
 * Per-visitor state. Every browser gets an unguessable visitor cookie; the
 * server keys all its runs (tokens, keys, conversation) by the cookie's
 * SHA-256, so one visitor can never name another visitor's run.
 *
 * Backends (`Backend`): in Node, an in-process map snapshotted to the
 * encrypted vault (local development or a single VPS process); elsewhere
 * the `storage` backend a channel supplies via `configureAgentRuntime`, such as the
 * playground's Durable Object per visitor on Workers. Run locking is a
 * compare-and-set on a version, so it holds across Worker isolates.
 */
import { createHash, randomBytes } from "node:crypto";
import { randomId } from "@poppy-lab/pap-client";
import {
  approvalCheckpointConnection,
  keepApprovalEvidence,
} from "./approval-checkpoint";
import {
  companyName,
  connectionAt,
  connectionForState,
  newConnection,
  originOf,
} from "./connections";
import { needsReconciliation } from "./operation-policy";
import {
  normalizeOperations,
  operationAccounts,
  storedOperation,
} from "./operation-store";
import {
  memoryBackend,
  storage as backend,
  type Backend,
  type Versioned,
} from "./run-backend";
import { planOperationMerge } from "./run-operation-merge";
import { DEMO_KEY, kept, readRun } from "./run-record";
import { bytesOf, RUN_LIMITS, RunNotSaved } from "./run-size";
import { activeAgentRuntime } from "./runtime-snapshot";
import type { Connection, Operation, Run } from "./runtime";

export {
  configureBackend,
  memoryBackend,
  nodeBackend,
  restoredRows,
  snapshotRows,
  storage,
  type Backend,
  type Versioned,
} from "./run-backend";
export { readRun } from "./run-record";

// ---- Visitor cookie --------------------------------------------------------
export const secureCookies = () => {
  const snapshot = activeAgentRuntime();
  if (snapshot) return snapshot.secureCookies;
  return (
    (process.env.AGENT_PUBLIC_ORIGIN ?? "").startsWith("https://") &&
    process.env.NODE_ENV === "production"
  );
};
export const visitorCookie = () =>
  secureCookies() ? "__Host-poppy_visitor" : "poppy_visitor";
type CookieStore = {
  get(name: string): { value: string } | undefined;
  set(
    name: string,
    value: string,
    options: Record<string, string | number | boolean>,
  ): unknown;
};
/**
 * The visitor's storage key. The raw cookie never leaves the browser and
 * this process; storage only sees its hash. SameSite=Lax so the Company's
 * redirect back to the OAuth callback still identifies the visitor.
 */
export function visitorOf(store: CookieStore, create: true): string;
export function visitorOf(
  store: CookieStore,
  create?: boolean,
): string | undefined;
export function visitorOf(store: CookieStore, create = false) {
  let raw = store.get(visitorCookie())?.value;
  if (!raw || !/^[A-Za-z0-9_-]{43}$/.test(raw)) {
    if (!create) return undefined;
    raw = randomBytes(32).toString("base64url");
    store.set(visitorCookie(), raw, {
      httpOnly: true,
      secure: secureCookies(),
      sameSite: "lax",
      path: "/",
      maxAge: 7 * 86400,
    });
  }
  return createHash("sha256").update(raw).digest("base64url");
}

// ---- Runs ------------------------------------------------------------------
// A run is one conversation, with a connection for each Company it works
// with. Its ID is in the page's URL (`/playground/<id>`); only the visitor
// who started it can name it.
/** How many conversations a user has running at most. */
export const MAX_RUNS = 5;
const RUN_MS = 1800000,
  BUSY_MS = 120000,
  /** An ended conversation stays readable this long, counted from its start. */
  KEEP_MS = 7 * 86400000,
  MAX_CONVERSATIONS = 20;
type StoredRun = { id: string; run: Run; version: number };
export type Held = StoredRun & { lockId: string; baseline: Run };
export const isConversationId = (id: unknown): id is string =>
  typeof id === "string" && /^[A-Za-z0-9_-]{16,64}$/.test(id);
const locked = (run: Run, now = Date.now()) =>
  run.busy && (run.busyUntil ?? 0) > now;
const startOf = (run: Run) => run.created ?? run.expires - RUN_MS;
/**
 * Nothing said or left to show, apart from ordinary proposals. A sign-in
 * or sign-out can take back the words without resolving an approval.
 */
const wordless = (run: Run) =>
  !run.title &&
  !run.history.length &&
  !run.transcript?.length &&
  !run.displacedApprovals?.length &&
  ![...run.connections, ...(run.former ?? [])].some((company) =>
    Object.values(company.operations ?? {}).some(needsReconciliation),
  );
/** Nothing said or unresolved, no account or sign-in under way at any Company. */
const untouched = (run: Run) =>
  wordless(run) && !run.connections.some((c) => c.accountToken || c.auth);

async function demoEpoch(b: Backend, visitor: string) {
  return (
    (await b.get(visitor, DEMO_KEY))?.value as { epoch?: string } | undefined
  )?.epoch;
}

function runEpoch(visitor: string, run: Run) {
  if (run.storageEpoch !== undefined) return run.storageEpoch ?? undefined;
  // Older moved conversations still carry their original Company identity.
  return !run.visitor || run.visitor === visitor ? run.epoch : undefined;
}

export async function loadRun(visitor: string, id: string | undefined) {
  if (!isConversationId(id)) return undefined;
  const b = backend();
  const entry = await b.get(visitor, `run:${id}`);
  const run = readRun(entry?.value);
  if (
    entry &&
    run &&
    !run.archived &&
    run.protocol === "1.0" &&
    run.expires > Date.now() &&
    runEpoch(visitor, run) === (await demoEpoch(b, visitor))
  )
    return { id, run, version: entry.version };
}

/** What stays of a conversation once it ends: its words, never its keys. */
function ended(run: Run, now = Date.now()): Run {
  return {
    protocol: "1.0",
    ...(run.visitor ? { visitor: run.visitor } : {}),
    expires: Math.min(run.expires, now),
    calls: run.calls,
    busy: false,
    // Each Company and how its proposals ended; no Session, key or token.
    connections: run.connections.map((connection) => ({
      url: connection.url,
      user: "",
      ...(connection.company ? { company: connection.company } : {}),
      operations: Object.fromEntries(
        Object.entries(connection.operations ?? {}).map(([id, op]) => {
          // The stored request could be sent again; an ended one never is.
          const rest = { ...op };
          delete rest.request;
          return [id, rest];
        }),
      ),
    })),
    // The Companies that had left it, and what they left unanswered.
    ...(run.former ? { former: run.former } : {}),
    ...(run.displacedApprovals?.length
      ? { displacedApprovals: run.displacedApprovals }
      : {}),
    history: [],
    transcript: run.transcript ?? run.history,
    ...(run.log ? { log: run.log } : {}),
    ...(run.title ? { title: run.title } : {}),
    created: startOf(run),
    archived: true,
    keepUntil: startOf(run) + KEEP_MS,
  };
}

/** Re-read a lost CAS before reporting state; never expose a stale active row. */
async function inspectRun(
  b: Backend,
  visitor: string,
  key: string,
  entry: Versioned | undefined,
  mode: "read" | "sweep" | "reset",
): Promise<StoredRun | "conflict" | undefined> {
  for (let attempt = 0; entry; attempt++) {
    const run = readRun(entry.value);
    const now = Date.now();
    const id = key.slice(4);
    const version = entry.version;
    const invalid = !run || run.protocol !== "1.0";
    const stale =
      !invalid &&
      !run.archived &&
      runEpoch(visitor, run) !== (await demoEpoch(b, visitor));
    const expired =
      !invalid && !run.archived && run.expires <= now && !locked(run, now);
    const drop =
      (stale && untouched(run)) ||
      (mode === "sweep" &&
        (invalid ||
          (run.archived &&
            !locked(run, now) &&
            (!kept(run, now) || untouched(run))) ||
          (expired && wordless(run))));
    const archive = stale || (mode !== "reset" && expired);
    if (!drop && !archive) {
      if (!invalid && (!run.archived || kept(run, now)))
        return { id, run, version };
      return undefined;
    }
    if (attempt === MERGE_ATTEMPTS) return "conflict";
    if (drop) {
      if (await b.remove(visitor, key, version)) return undefined;
    } else if (run) {
      const next = ended(run, now);
      if (await b.put(visitor, key, next, version))
        return kept(next, now)
          ? { id, run: next, version: version + 1 }
          : undefined;
    }
    entry = await b.get(visitor, key);
  }
}

/** The visitor's conversations, after ending or dropping expired ones. */
async function sweep(visitor: string) {
  const b = backend();
  const all: StoredRun[] = [];
  let conflicts = 0;
  for (const [key, entry] of await b.list(visitor, "run:")) {
    const found = await inspectRun(b, visitor, key, entry, "sweep");
    if (found === "conflict") conflicts++;
    else if (found) all.push(found);
  }
  await trimArchived(visitor, all, conflicts);
  return { all, conflicts };
}

/** Drop the oldest idle archives first, leaving `room` for reserved starts. */
async function trimArchived(visitor: string, all: StoredRun[], room = 0) {
  const b = backend(),
    now = Date.now();
  const oldest = all
    .filter(({ run }) => run.archived && !locked(run, now))
    .sort((a, c) => startOf(a.run) - startOf(c.run));
  for (const held of oldest) {
    if (all.length + room <= MAX_CONVERSATIONS) break;
    if (await b.remove(visitor, `run:${held.id}`, held.version))
      all.splice(all.indexOf(held), 1);
  }
}

export type ConversationSummary = {
  id: string;
  /**
   * Its Companies' names in one line, and the address of the first. A
   * conversation with no Company says so in `company` ("No company yet",
   * or "No company" once it has ended), and its `url` is "".
   */
  company: string;
  url: string;
  /**
   * Each of its Companies, in the order they were connected, then those
   * removed from it and not connected again (`removed`), in the order
   * they left.
   */
  companies: Array<{
    origin: string;
    name: string;
    url: string;
    removed?: true;
  }>;
  title?: string;
  created: number;
  /** Still running; otherwise read-only. */
  active: boolean;
  /** When a running one ends, or when an ended one is deleted. */
  until: number;
};
/** The visitor's conversations, newest first. Names and times only. */
export async function listConversations(
  visitor: string,
): Promise<ConversationSummary[]> {
  const { all } = await sweep(visitor);
  return all
    .map(({ id, run }) => ({
      id,
      // For a list that shows one name and one address: with several
      // Companies it names each and links to the first. With none, as
      // before any is connected or after the last one left, the list
      // says so where the name would be, and there is no address.
      company:
        run.connections.map(companyName).join(", ") ||
        (run.archived ? "No company" : "No company yet"),
      url: run.connections[0]?.url ?? "",
      companies: [
        ...run.connections.map((connection) => ({
          origin: originOf(connection),
          name: companyName(connection),
          url: connection.url,
        })),
        ...(run.former ?? [])
          .filter((f) => !connectionAt(run, f.url))
          .map((f) => ({
            origin: originOf(f),
            name: f.name,
            url: f.url,
            removed: true as const,
          })),
      ],
      ...(run.title ? { title: run.title } : {}),
      created: startOf(run),
      active: !run.archived,
      until: run.archived ? (run.keepUntil ?? 0) : run.expires,
    }))
    .sort((a, c) => c.created - a.created);
}

/**
 * The visitor's conversations as stored, running and ended, for what waits
 * in them (`pending-runs.ts`). Read as the list reads them.
 */
export async function storedConversations(visitor: string) {
  const { all } = await sweep(visitor);
  return all.map(({ id, run }) => ({ id, run }));
}

/** A conversation to show: running, or ended and read-only. */
export async function readConversation(visitor: string, id: unknown) {
  if (!isConversationId(id)) return undefined;
  const b = backend();
  const key = `run:${id}`;
  const found = await inspectRun(
    b,
    visitor,
    key,
    await b.get(visitor, key),
    "read",
  );
  return found === "conflict" ? undefined : found?.run;
}

/**
 * Whether a request names a conversation of this visitor that has ended
 * and is still kept, with the day it goes. A tab left open past the end
 * still shows it, so such a request is refused and the page told, where
 * one that names a conversation unknown here goes on in a new one.
 */
export async function endedConversation(
  visitor: string,
  id: string | undefined,
) {
  const run = await readConversation(visitor, id);
  return run?.archived ? { keptUntil: run.keepUntil } : undefined;
}

/**
 * Starts the demo over: every Company meets this visitor as a new person
 * (a new User ID, so a fresh copy of its test customers), and the running
 * conversations end, since their Sessions belong to the person before.
 * The Companies' old copies lapse on their own idle clocks.
 */
export async function resetDemo(visitor: string): Promise<boolean> {
  const b = backend();
  const epoch = randomId();
  let complete = false;
  for (let attempt = 0; attempt < MERGE_ATTEMPTS; attempt++) {
    const current = await b.get(visitor, DEMO_KEY);
    if (await b.put(visitor, DEMO_KEY, { epoch }, current?.version ?? null)) {
      complete = true;
      break;
    }
  }
  if (!complete) return false;
  // Publishing the epoch fences the old runs even if cleanup loses a CAS.
  for (const [key, entry] of await b.list(visitor, "run:")) {
    // Re-read the epoch rather than ending a run created after a later reset.
    if ((await inspectRun(b, visitor, key, entry, "reset")) === "conflict")
      complete = false;
  }
  return complete;
}

/** Locks a run for one request; `busy` when another request holds it. */
export async function acquireRun(
  visitor: string,
  id: string | undefined,
): Promise<Held | "busy" | undefined> {
  const held = await loadRun(visitor, id);
  if (!held) return undefined;
  if (held.run.busy && (held.run.busyUntil ?? 0) > Date.now()) return "busy";
  const acquired = await lockRun(visitor, held);
  if (acquired) return acquired;
  return (await loadRun(visitor, id)) ? "busy" : undefined;
}

async function lockRun(
  visitor: string,
  held: StoredRun,
): Promise<Held | undefined> {
  const lockId = randomId();
  const run = Object.assign(structuredClone(held.run), {
    busy: true,
    busyUntil: Date.now() + BUSY_MS,
    lockId,
  });
  const b = backend();
  if (await b.put(visitor, `run:${held.id}`, run, held.version)) {
    if (
      !run.archived &&
      runEpoch(visitor, run) !== (await demoEpoch(b, visitor))
    )
      return undefined;
    return {
      id: held.id,
      run,
      version: held.version + 1,
      lockId,
      baseline: held.run,
    };
  }
}

function unlockRun(run: Run): Run {
  run.busy = false;
  delete run.busyUntil;
  delete run.lockId;
  return run;
}

/** Unlock only this holder's record, keeping any merged operations. */
async function unlockStored(visitor: string, held: Held) {
  try {
    const b = backend();
    const key = `run:${held.id}`;
    for (let attempt = 0; attempt < MERGE_ATTEMPTS; attempt++) {
      const current = await b.get(visitor, key);
      const stored = readRun(current?.value);
      if (!current || !stored?.busy || stored.lockId !== held.lockId) return;
      if (await b.put(visitor, key, unlockRun(stored), current.version)) return;
    }
  } catch {
    // The lock then lapses by itself (`BUSY_MS`).
  }
}

/**
 * Saves and unlocks if this request still holds the lock. Operation merges
 * bump the record's CAS version, but do not take the lock; fold their delta
 * into the holder's save. A stale request can only reconcile operations and
 * returns false, regardless of whether there was anything to reconcile.
 */
export async function releaseRun(visitor: string, held: Held) {
  const run = unlockRun(held.run);
  const b = backend();
  const key = `run:${held.id}`;
  let ownsLock = true;
  let reason: "conflict" | "too_large" | "failed" = "conflict";
  for (let attempt = 0; attempt < MERGE_ATTEMPTS; attempt++) {
    try {
      const current = await b.get(visitor, key);
      const stored = readRun(current?.value);
      if (!current || !stored || stored.archived) return false;
      const epoch = runEpoch(visitor, stored);
      const owns =
        !!stored.busy &&
        stored.lockId === held.lockId &&
        epoch === (await demoEpoch(b, visitor));
      if (ownsLock && !owns)
        console.error("run_lock_lost", held.id.slice(0, 6));
      ownsLock = owns;
      const merge =
        owns && current.version === held.version
          ? undefined
          : owns
            ? planOperationMerge(run, stored, held.baseline)
            : planOperationMerge(stored, run, held.baseline);
      if (!merge)
        for (const connection of run.connections)
          normalizeOperations(connection);
      if (
        merge?.kind === "too_large" ||
        (!merge && bytesOf(run) > RUN_LIMITS.bytes)
      ) {
        if (owns) throw new RunNotSaved("too_large");
        reason = "too_large";
        break;
      }
      if (!owns && merge?.kind === "unchanged") return false;
      if (await b.put(visitor, key, merge?.run ?? run, current.version))
        return owns && epoch === (await demoEpoch(b, visitor));
    } catch (error) {
      if (ownsLock) {
        const failure =
          error instanceof RunNotSaved ? error : new RunNotSaved("failed");
        console.error("run_not_saved", held.id.slice(0, 6), failure.reason);
        await unlockStored(visitor, held);
        throw failure;
      }
      reason = "failed";
      break;
    }
  }
  if (ownsLock) await unlockStored(visitor, held);
  console.error("run_lock_not_merged", held.id.slice(0, 6), reason);
  return false;
}

/** Checkpoint an approval before dispatch, without releasing the run's lease. */
export async function checkpointApproval(
  visitor: string,
  held: Held,
  connection: Connection,
  evidence: Operation<"uncertain">,
  onStored: () => void,
) {
  const b = backend();
  const key = `run:${held.id}`;
  try {
    for (let attempt = 0; attempt < MERGE_ATTEMPTS; attempt++) {
      const current = await b.get(visitor, key);
      const stored = readRun(current?.value);
      if (!current || !stored || stored.lockId !== held.lockId)
        throw new RunNotSaved("conflict");
      const epoch = runEpoch(visitor, stored);
      const target = approvalCheckpointConnection(
        stored,
        held.run,
        held.baseline,
        connection,
        evidence,
      );
      if (!target || epoch !== (await demoEpoch(b, visitor)) || !locked(stored))
        throw new RunNotSaved("conflict");
      const accounts = operationAccounts(connection, evidence.operation_id);
      keepApprovalEvidence(target, evidence, accounts);
      if (bytesOf(stored) > RUN_LIMITS.bytes)
        throw new RunNotSaved("too_large");
      if (!locked(stored)) throw new RunNotSaved("conflict");
      if (!(await b.put(visitor, key, stored, current.version))) continue;
      onStored();
      const savedEntry = await b.get(visitor, key);
      const saved = readRun(savedEntry?.value);
      const origin = originOf(connection);
      const savedAt = saved && connectionAt(saved, origin);
      const persisted =
        savedAt && storedOperation(savedAt, evidence.operation_id);
      if (
        !savedEntry ||
        !saved ||
        !savedAt ||
        !needsReconciliation(persisted) ||
        saved.lockId !== held.lockId ||
        epoch !== (await demoEpoch(b, visitor)) ||
        !locked(saved) ||
        (savedEntry.version !== current.version + 1 &&
          !approvalCheckpointConnection(
            saved,
            held.run,
            stored,
            connection,
            evidence,
          ))
      )
        throw new RunNotSaved("conflict");
      // Advance past our own CAS only: a concurrent operation merge still
      // has to be folded into the final save, not overwritten by it.
      if (current.version === held.version) held.version = current.version + 1;
      const base = connectionAt(held.baseline, origin)!;
      keepApprovalEvidence(
        base,
        persisted,
        operationAccounts(savedAt, evidence.operation_id),
      );
      return;
    }
    throw new RunNotSaved("conflict");
  } catch (error) {
    throw error instanceof RunNotSaved ? error : new RunNotSaved("failed");
  }
}

/** Saves a run before reporting success; operation reconciliation alone isn't a save. */
export async function saveRun(visitor: string, held: Held) {
  if (!(await releaseRun(visitor, held))) throw new RunNotSaved("conflict");
}

/** Bound retries when another writer repeatedly wins the version check. */
const MERGE_ATTEMPTS = 3;

/**
 * A new, locked run, connected to one Company, or to none yet when no
 * address is given. At the five-run limit, idle untouched runs go first;
 * other idle runs end in age order and stay readable. When the five are
 * answering requests or being started, none is ended under them and no
 * conversation starts: this throws `ConversationLimit`.
 */
export async function createRun(visitor: string, url?: string): Promise<Held> {
  const id = randomId();
  const { held } = await holdPlaces(visitor, [id], { start: true });
  if (!held.length) throw new ConversationLimit();
  try {
    return await storeNewRun(visitor, id, url);
  } finally {
    await freePlaces(visitor, held);
  }
}

/**
 * Takes back a conversation `createRun` just started, whose first Company
 * couldn't be connected: nothing of it is left, in the list or among the
 * user's running conversations (its place was given back once it was
 * stored). Only while this request still holds it as it was stored; one
 * another request has changed since is left as it is.
 */
export async function discardRun(visitor: string, held: Held) {
  if (!(await backend().remove(visitor, `run:${held.id}`, held.version)))
    await unlockStored(visitor, held);
}

/** A new conversation's run, stored locked under `id`. */
async function storeNewRun(
  visitor: string,
  id: string,
  url: string | undefined,
): Promise<Held> {
  const b = backend();
  const epoch = await demoEpoch(b, visitor);
  const lockId = randomId();
  const run: Run = {
    lockId,
    protocol: "1.0",
    expires: Date.now() + RUN_MS,
    calls: 0,
    busy: true,
    busyUntil: Date.now() + BUSY_MS,
    connections:
      url === undefined
        ? []
        : [newConnection({ visitor, ...(epoch ? { epoch } : {}) }, url)],
    history: [],
    visitor,
    created: Date.now(),
    ...(epoch ? { epoch } : {}),
  };
  if (!(await b.put(visitor, `run:${id}`, run, null)))
    throw new RunNotSaved("conflict");
  // Reset's scan may have passed before the first CAS made this row visible.
  if (epoch !== (await demoEpoch(b, visitor))) {
    const key = `run:${id}`;
    await inspectRun(b, visitor, key, await b.get(visitor, key), "reset");
    throw new RunNotSaved("conflict");
  }
  return { id, run, version: 1, lockId, baseline: structuredClone(run) };
}

/**
 * No place for another running conversation: the user's five are each
 * answering a request or being started, and none is ended under it.
 * Nothing was started (`conversationLimit` says so to the request).
 */
export class ConversationLimit extends Error {
  readonly code = "too_many_conversations";
  constructor() {
    super(`${MAX_RUNS} conversations are busy running or being started`);
    this.name = "ConversationLimit";
  }
}
/** What a request that would start a conversation is told without a place. */
export const conversationLimit = {
  status: 409,
  code: "too_many_conversations",
  error: `You have ${MAX_RUNS} conversations running or being started, and none of them can end yet, so a new one wasn't started. Try again in a moment.`,
} as const;

/**
 * The places held for running conversations that are being started or
 * moved in, before they are stored: one record per user, so that two
 * starting at once count each other.
 */
const STARTING = "starting";
/** A place held for a conversation that never got stored lapses then. */
const STARTING_MS = 60_000;
type Starting = Array<{ id: string; until: number }>;

/**
 * Holds places among the user's `MAX_RUNS` for the running conversations
 * `ids`, about to be stored there, in order, as many as are free: `held`
 * says which. The running conversations are counted, and so are the
 * places held for others not stored yet. Those places are one record,
 * changed with a compare-and-set, so two conversations started at once
 * can't both take the last place (as `holdStream` holds a stream's).
 *
 * For a new conversation (`start`) that needs room, an untouched idle
 * conversation goes first, then the oldest idle ones end and stay readable; one
 * another request holds is never ended under it, and none is ended when
 * the start couldn't take a place anyway. Moved-in conversations end
 * none. `stored` is how many conversations the user has, running and
 * ended, for the total limit. `freePlaces` gives the places back.
 */
async function holdPlaces(
  visitor: string,
  ids: readonly string[],
  options: { start?: boolean } = {},
): Promise<{ held: string[]; stored: number }> {
  const b = backend();
  let stored = 0;
  for (let attempt = 0; attempt < MAX_RUNS + 5; attempt++) {
    // The record first: a conversation stored after this read had its
    // place in the record before it, so it is counted either way.
    const record = await b.get(visitor, STARTING);
    const { all, conflicts } = await sweep(visitor);
    stored = all.length + conflicts;
    const now = Date.now();
    const known = new Set(all.map((held) => held.id));
    const running = all.filter((held) => !held.run.archived);
    const starting = ((record?.value as Starting | undefined) ?? []).filter(
      (place) =>
        place.until > now && !ids.includes(place.id) && !known.has(place.id),
    );
    const free = MAX_RUNS - running.length - starting.length - conflicts;
    const held = ids.slice(0, Math.max(0, free));
    if (options.start && !held.length) {
      // Room by ending idle ones, when there are enough of them. If a
      // candidate changes, count again and choose using the new snapshot.
      const idle = running
        .filter((h) => !locked(h.run, now))
        .sort(
          (a, c) =>
            Number(untouched(c.run)) - Number(untouched(a.run)) ||
            a.run.expires - c.run.expires,
        );
      const over = ids.length - free;
      if (over > idle.length) return { held: [], stored };
      let evicted = 0;
      for (const h of idle.slice(0, over)) {
        const key = `run:${h.id}`;
        if (untouched(h.run)) {
          if (!(await b.remove(visitor, key, h.version))) break;
          all.splice(all.indexOf(h), 1);
        } else {
          const archived = ended(h.run, now);
          if (!(await b.put(visitor, key, archived, h.version))) break;
          h.run = archived;
          h.version++;
        }
        evicted++;
      }
      if (evicted < over) continue;
      held.push(...ids);
    }
    if (!held.length) return { held, stored };
    if (options.start) {
      await trimArchived(
        visitor,
        all,
        conflicts + starting.length + held.length,
      );
      stored = all.length + conflicts;
      if (stored + starting.length + held.length > MAX_CONVERSATIONS) continue;
    }
    if (
      await b.put(
        visitor,
        STARTING,
        [...starting, ...held.map((id) => ({ id, until: now + STARTING_MS }))],
        record?.version ?? null,
      )
    )
      return { held, stored };
  }
  return { held: [], stored };
}
/** Gives back the places `holdPlaces` held, once their conversations are stored. */
async function freePlaces(visitor: string, ids: readonly string[]) {
  if (!ids.length) return;
  const b = backend();
  try {
    for (let attempt = 0; attempt < MAX_RUNS + 5; attempt++) {
      const record = await b.get(visitor, STARTING);
      const now = Date.now();
      const places = (record?.value as Starting | undefined) ?? [];
      const left = places.filter((p) => !ids.includes(p.id) && p.until > now);
      if (!record || left.length === places.length) return;
      if (await b.put(visitor, STARTING, left, record.version)) return;
    }
  } catch {
    // The places then lapse by themselves (`STARTING_MS`).
  }
}

/**
 * The visitor's run in which a sign-in waits for this OAuth state
 * (callback). `connectionForState` says at which of its Companies.
 */
export async function runForState(visitor: string, state: string) {
  const b = backend();
  for (const [key, entry] of await b.list(visitor, "run:")) {
    const run = readRun(entry.value);
    const auth = run && connectionForState(run, state)?.auth;
    if (
      run &&
      !run.archived &&
      auth &&
      auth.expires > Date.now() &&
      run.expires > Date.now() &&
      runEpoch(visitor, run) === (await demoEpoch(b, visitor))
    )
      return { id: key.slice(4), run, version: entry.version };
  }
  return undefined;
}

/**
 * The OAuth states of the sign-ins the visitor has under way, in any of
 * their conversations: each has a cookie of its own (`sign-in-cookie.ts`).
 */
export async function pendingSignIns(visitor: string) {
  const states: string[] = [];
  const b = backend();
  for (const [, entry] of await b.list(visitor, "run:")) {
    const run = readRun(entry.value);
    if (
      !run ||
      run.archived ||
      runEpoch(visitor, run) !== (await demoEpoch(b, visitor))
    )
      continue;
    for (const connection of run.connections)
      if (connection.auth && connection.auth.expires > Date.now())
        states.push(connection.auth.state);
  }
  return states;
}

// ---- Moving conversations --------------------------------------------------
/**
 * Moves one agent user's conversations to another: a visitor's into the
 * account they signed in to, when they ask for it. Each keeps its ID, its
 * words and its Companies, with the User ID each Company knows; one that
 * another request holds right now, or that would put the destination over
 * its active or total conversation limits, stays where it is and is
 * counted.
 */
export async function moveConversations(from: string, to: string) {
  const b = backend();
  const { all: mine, conflicts } = await sweep(from);
  // The running ones take places among the destination's, held as a new
  // conversation's is, so one started there meanwhile counts them; none
  // of the destination's own is ended for them.
  const { held: places, stored } = await holdPlaces(
    to,
    mine.filter(({ run }) => !run.archived && !locked(run)).map(({ id }) => id),
  );
  let total = stored;
  let moved = 0,
    skipped = conflicts;
  try {
    for (const { id } of mine) {
      const held = await acquireStored(from, id);
      if (!held) {
        skipped++;
        continue;
      }
      if (
        total >= MAX_CONVERSATIONS ||
        (!held.run.archived && !places.includes(id))
      ) {
        await unlockStored(from, held);
        skipped++;
        continue;
      }
      const run = unlockRun(held.run);
      if (!run.archived) run.storageEpoch = (await demoEpoch(b, to)) ?? null;
      if (await b.put(to, `run:${id}`, run, null)) {
        if (await b.remove(from, `run:${id}`, held.version)) {
          moved++;
          total++;
          if (!run.archived && runEpoch(to, run) !== (await demoEpoch(b, to))) {
            const key = `run:${id}`;
            await inspectRun(b, to, key, await b.get(to, key), "reset");
          }
        } else {
          // The source lock lapsed during the copy. Take back only the
          // destination as we wrote it, not one it has started using.
          if (!(await b.remove(to, `run:${id}`, 1))) total++;
          await unlockStored(from, held);
          skipped++;
        }
      } else {
        await unlockStored(from, held);
        skipped++;
      }
    }
  } finally {
    await freePlaces(to, places);
  }
  return { moved, skipped };
}
/** A conversation locked for the move, running or ended. */
async function acquireStored(visitor: string, id: string) {
  const b = backend();
  const entry = await b.get(visitor, `run:${id}`);
  const run = readRun(entry?.value);
  if (
    !entry ||
    !run ||
    locked(run) ||
    (!run.archived && runEpoch(visitor, run) !== (await demoEpoch(b, visitor)))
  )
    return undefined;
  return lockRun(visitor, { id, run, version: entry.version });
}

// ---- Rate limits -----------------------------------------------------------
export type Limit = { name: string; limit: number; windowMs: number };
/** True when within every limit (per visitor, and the global budget). */
export async function allow(
  visitor: string,
  limits: { visitor: Limit[]; global?: Limit[] },
) {
  for (const l of limits.visitor)
    if ((await backend().count(visitor, l.name, l.windowMs)) > l.limit)
      return false;
  for (const l of limits.global ?? [])
    if ((await backend().count("global", l.name, l.windowMs)) > l.limit)
      return false;
  return true;
}

/**
 * TEST ONLY: put a run for a raw visitor cookie value, as it is given. One
 * in the shape stored before connections has no list of them.
 */
export async function seedRun(rawCookie: string, id: string, run: Run) {
  const visitor = createHash("sha256").update(rawCookie).digest("base64url");
  run.visitor = visitor;
  const connections: Connection[] | undefined = run.connections;
  for (const connection of connections ?? []) connection.visitor = visitor;
  const store: Backend & Pick<ReturnType<typeof memoryBackend>, "seed"> =
    backend();
  // In a memory store made with `seeds` (the tests' own), the test's
  // object is what is stored, and what the routes write is copied into
  // it: the test reads the conversation as stored. The routes still work
  // on copies of their own.
  if (store.seed) store.seed(visitor, `run:${id}`, run);
  else await store.put(visitor, `run:${id}`, run, null);
  return visitor;
}
