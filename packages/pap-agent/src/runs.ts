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
import { mergedAuthority } from "./merged-authority";
import { randomId } from "@poppy-lab/pap-client";
import { preserveAuthority, handoffAuthority } from "./authority-handoff";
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
import { observe } from "./observe";
import {
  resolveClaim,
  confirmActions,
  type Resolution,
  type Row,
} from "./operation-authority-row";
import {
  normalizeOperations,
  operationAccounts,
  storedOperation,
} from "./operation-store";
import {
  memoryBackend,
  storage as backend,
  type Backend,
  type PutGuard,
  type Versioned,
} from "./run-backend";
import { planOperationMerge } from "./run-operation-merge";
import {
  DEMO_KEY,
  ended,
  kept,
  readRun,
  RUN_MS,
  startOf,
  wordless,
} from "./run-record";
import { bytesOf, RUN_LIMITS, RunNotSaved } from "./run-size";
import {
  readRunTransfer,
  type RunPlace,
  type RunTransfer,
} from "./run-transfer-record";
import { bindScopeLoss } from "./scope-loss";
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
  type PutGuard,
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
const BUSY_MS = 120000,
  MAX_CONVERSATIONS = 20;
type StoredRun = { id: string; run: Run; version: number };
export type Held = StoredRun & {
  lockId: string;
  baseline: Run;
  /** Status answers and confirmed memory resets must not merge over newer state. */
  statusSnapshot?: { version: number; before: number };
  approvalRefunds?: Array<{
    checkpointVersion: number;
    origin: string;
    operationId: string;
    resolution?: Resolution;
    /** Local report: callback only reconciles ownership, never quota. */
    settlement?: true;
    release: (paired: boolean) => Promise<void>;
  }>;
};
export const isConversationId = (id: unknown): id is string =>
  typeof id === "string" && /^[A-Za-z0-9_-]{16,64}$/.test(id);
const locked = (run: Run, now = Date.now()) =>
  run.busy && (run.busyUntil ?? 0) > now;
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
  const key = `run:${id}`;
  const entry = await recoverOnAccess(
    b,
    visitor,
    key,
    await b.get(visitor, key),
  );
  const run = readRun(entry?.value);
  if (
    entry &&
    run &&
    !run.archived &&
    run.protocol === "1.0" &&
    runEpoch(visitor, run) === (await demoEpoch(b, visitor)) &&
    (await b.get(visitor, key))?.version === entry.version &&
    run.expires > Date.now()
  )
    return { id, run, version: entry.version };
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
    if (readRunTransfer(entry.value)) {
      // Hidden transfer rows aren't conversations. A transfer that races
      // a visible read, however, prevents that read from finishing.
      return mode === "reset" || (mode === "read" && attempt === 0)
        ? undefined
        : "conflict";
    }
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
      if (invalid || (run.archived && !kept(run, now))) return undefined;
      if (mode === "reset") return { id, run, version };
      // A listing or read may have raced a freeze during the epoch lookup.
      const current = await b.get(visitor, key);
      if (!current) return undefined;
      if (current.version === version) return { id, run, version };
      if (attempt === MERGE_ATTEMPTS) return "conflict";
      entry = current;
      continue;
    }
    if (attempt === MERGE_ATTEMPTS) return "conflict";
    if (run && !invalid) await preserveAuthority(b, visitor, run);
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
async function sweep(visitor: string, recover = true) {
  const b = backend();
  const all: StoredRun[] = [];
  const hidden: Array<{ id: string; active: boolean }> = [];
  let conflicts = 0;
  for (const [key, listed] of await b.list(visitor, "run:")) {
    const entry = recover
      ? await recoverOnAccess(b, visitor, key, listed)
      : listed;
    const transfer = readRunTransfer(entry?.value);
    if (transfer) {
      if (transfer.handoff !== "retired")
        hidden.push({ id: key.slice(4), active: !transfer.run.archived });
      continue;
    }
    const found = await inspectRun(b, visitor, key, entry, "sweep");
    if (found === "conflict") conflicts++;
    else if (found) all.push(found);
  }
  await trimArchived(visitor, all, conflicts + hidden.length);
  return { all, hidden, conflicts };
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
    await preserveAuthority(b, visitor, held.run);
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
  const { all, conflicts } = await sweep(visitor);
  if (conflicts) throw new ConversationReadConflict();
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
  const { all, conflicts } = await sweep(visitor);
  if (conflicts) throw new ConversationReadConflict();
  return all.map(({ id, run }) => ({ id, run }));
}

export class ConversationReadConflict extends Error {
  constructor() {
    super(conversationReadConflict.error);
    this.name = "ConversationReadConflict";
    observe("storage.read_conflict");
  }
}

export const conversationReadConflict = {
  status: 409,
  code: "conversation_read_conflict",
  error:
    "This conversation changed while it was being read. Try again in a moment.",
} as const;

/** A conversation to show, or `ConversationReadConflict` if it changed repeatedly. */
export async function readConversation(visitor: string, id: unknown) {
  if (!isConversationId(id)) return undefined;
  const b = backend();
  const key = `run:${id}`;
  const found = await inspectRun(
    b,
    visitor,
    key,
    await recoverOnAccess(b, visitor, key, await b.get(visitor, key)),
    "read",
  );
  if (found === "conflict") throw new ConversationReadConflict();
  return found?.run;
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

// The final synchronous send hook cannot await storage. Also invalidate
// in-flight rehearsals when this process publishes a new demo epoch. This
// is not a cross-process fence; the storage checkpoint remains mandatory.
const pendingReads = new Map<string, Set<AbortController>>();
export function watchNativeReadReset(
  visitor: string,
  controller: AbortController,
) {
  const pending = pendingReads.get(visitor) ?? new Set<AbortController>();
  pendingReads.set(visitor, pending);
  pending.add(controller);
  return () => {
    pending.delete(controller);
    if (!pending.size && pendingReads.get(visitor) === pending)
      pendingReads.delete(visitor);
  };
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
  if (!complete) {
    observe("storage.reset_conflict");
    return false;
  }
  const pending = pendingReads.get(visitor);
  pendingReads.delete(visitor);
  if (pending) for (const controller of pending) controller.abort();
  // Publishing the epoch fences the old runs even if cleanup loses a CAS.
  for (const [key, entry] of await b.list(visitor, "run:")) {
    // Re-read the epoch rather than ending a run created after a later reset.
    if (
      !readRunTransfer(entry.value) &&
      (await inspectRun(b, visitor, key, entry, "reset")) === "conflict"
    )
      complete = false;
  }
  if (!complete) observe("storage.reset_conflict");
  return complete;
}

/** Locks a run for one request; `busy` when another request holds it. */
export async function acquireRun(
  visitor: string,
  id: string | undefined,
  expectedVersion?: number,
): Promise<Held | "busy" | undefined> {
  const held = await loadRun(visitor, id);
  if (
    !held ||
    (expectedVersion !== undefined && expectedVersion !== held.version)
  )
    return undefined;
  if (!(held.run.busy && (held.run.busyUntil ?? 0) > Date.now())) {
    const acquired = await lockRun(visitor, held);
    if (acquired) return acquired;
    if (!(await loadRun(visitor, id))) return undefined;
  }
  observe("storage.busy");
  return "busy";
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
    bindScopeLoss(run);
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
      const demo =
        stored.busy && stored.lockId === held.lockId
          ? await b.get(visitor, DEMO_KEY)
          : undefined;
      const owns =
        !!stored.busy &&
        stored.lockId === held.lockId &&
        epoch === (demo?.value as { epoch?: string } | undefined)?.epoch;
      if (ownsLock && !owns)
        console.error("run_lock_lost", held.id.slice(0, 6));
      ownsLock = owns;
      let statusGuard: PutGuard | undefined;
      if (held.statusSnapshot) {
        const { version, before } = held.statusSnapshot;
        if (
          !owns ||
          version !== current.version ||
          version !== held.version ||
          held.approvalRefunds?.length ||
          !locked(stored) ||
          !Number.isFinite(before) ||
          Date.now() >= before
        )
          break;
        statusGuard = {
          key: DEMO_KEY,
          version: demo?.version ?? null,
          before: Math.min(before, stored.busyUntil!, stored.expires),
        };
      }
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
      // Only an unmerged save replacing this exact checkpoint may retire it.
      const refunds = (held.approvalRefunds ?? []).filter((refund) => {
        if (merge || current.version !== refund.checkpointVersion) return false;
        const connection = connectionAt(run, refund.origin);
        return !needsReconciliation(
          connection && storedOperation(connection, refund.operationId),
        );
      });
      // An unrelated delta need not strand a known outcome. Only reconcile
      // the exact winning card against its checkpoint, never refund on merge.
      // A late Company receipt can strengthen (not release) a settled fence.
      const outcomes = merge
        ? mergedAuthority(held, stored, merge.run, owns)
        : refunds;
      const guard =
        b.atomicAuthority && outcomes.length
          ? await resolutionGuard(b, visitor, outcomes)
          : undefined;
      if (
        await b.put(
          visitor,
          key,
          merge?.run ?? run,
          current.version,
          undefined,
          statusGuard ?? guard,
        )
      ) {
        if (merge) observe("storage.merge");
        if (!owns || epoch !== (await demoEpoch(b, visitor))) return false;
        if (merge && !b.atomicAuthority) {
          for (const outcome of outcomes)
            if (outcome.settlement) await outcome.release(false);
        }
        for (const refund of refunds)
          await refund.release(!!guard).catch(() => undefined);
        return true;
      }
      if (attempt + 1 < MERGE_ATTEMPTS) observe("storage.cas_retry");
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

/** Publish final state and matching claim changes in the same bucket CAS.
 * An older, unowned attempt must never be used to release an existing claim. */
async function resolutionGuard(
  b: Backend,
  visitor: string,
  refunds: NonNullable<Held["approvalRefunds"]>,
): Promise<PutGuard | undefined> {
  const resolutions = refunds.flatMap((r) =>
    r.resolution ? [r.resolution] : [],
  );
  const key = resolutions[0]?.key;
  if (!key || resolutions.some((r) => r.key !== key)) return;
  const current = await b.get(visitor, key);
  let row = current?.value as Row | undefined;
  if (!current || !row || row === "saturated") return;
  for (const resolution of resolutions) {
    const next = resolveClaim(row, resolution);
    if (next) row = next;
    else if (resolution.outcome === "performed")
      row = confirmActions(row, resolution);
    else return;
  }
  const version = current.version;
  return { key, version, authority: { key, version, replace: row } };
}

/** Checkpoint an approval before dispatch, without releasing the run's lease. */
export async function checkpointApproval(
  visitor: string,
  held: Held,
  connection: Connection,
  evidence: Operation<"uncertain">,
  beforeWrite: () => boolean,
  onPossibleWrite: (possible: boolean) => void,
  guard?: PutGuard,
  refreshManual?: () => Promise<PutGuard["authority"]>,
): Promise<number | "guard_changed" | undefined> {
  const b = backend();
  if (guard?.authority?.replace !== undefined && !b.atomicAuthority)
    throw new RunNotSaved("conflict");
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
      if (!beforeWrite()) return;
      // A thrown write can have committed. Only a negative CAS result
      // proves that this attempt did not persist any retry evidence.
      onPossibleWrite(true);
      // The guarded CAS is the authorization point. A change before it
      // prevents the checkpoint; one after it cannot revoke this send.
      if (
        !(await b.put(visitor, key, stored, current.version, undefined, guard))
      ) {
        onPossibleWrite(false);
        if (
          guard &&
          ((await b.get(visitor, guard.key))?.version !== guard.version ||
            (guard.authority &&
              guard.authority.key !== guard.key &&
              (await b.get(visitor, guard.authority.key))?.version !==
                guard.authority.version))
        ) {
          // A different action may have advanced this shared row. Only a
          // negative CAS permits rebuilding the same manual reservation.
          const fresh =
            refreshManual && attempt + 1 < MERGE_ATTEMPTS
              ? await refreshManual()
              : undefined;
          if (
            !fresh ||
            !guard.authority ||
            fresh.key !== guard.authority.key ||
            guard.key !== fresh.key
          ) {
            observe("storage.guard_changed");
            return "guard_changed";
          }
          guard = { ...guard, version: fresh.version, authority: fresh };
        }
        if (attempt + 1 < MERGE_ATTEMPTS) observe("storage.cas_retry");
        continue;
      }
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
      return current.version + 1;
    }
    throw new RunNotSaved("conflict");
  } catch (error) {
    throw error instanceof RunNotSaved ? error : new RunNotSaved("failed");
  }
}

/** Internal storage fence only; it cannot order a network send against revocation. */
export async function checkpointNativeRead(
  visitor: string,
  held: Held,
): Promise<boolean> {
  try {
    const b = backend();
    const { id, version, lockId, run } = held;
    const key = `run:${id}`;
    const current = await b.get(visitor, key);
    if (
      !current ||
      current.version !== version ||
      readRunTransfer(current.value)
    )
      return false;
    // Don't call readRun: its migrations would change the checkpoint payload.
    const stored = current.value as Run | undefined;
    if (
      !stored ||
      !Array.isArray(stored.connections) ||
      stored.protocol !== "1.0" ||
      stored.archived ||
      stored.busy !== true ||
      !visitor ||
      !lockId ||
      stored.lockId !== lockId ||
      stored.visitor !== visitor ||
      stored.storageEpoch !== undefined
    )
      return false;
    const demo = await b.get(visitor, DEMO_KEY);
    const epoch = (demo?.value as { epoch?: string } | undefined)?.epoch;
    const leaseUntil = stored.busyUntil;
    if (
      leaseUntil === undefined ||
      !Number.isFinite(leaseUntil) ||
      !Number.isFinite(stored.expires) ||
      !Number.isFinite(run.expires)
    )
      return false;
    const before = Math.min(leaseUntil, stored.expires, run.expires);
    if (
      (demo && (typeof epoch !== "string" || !epoch)) ||
      stored.epoch !== epoch ||
      run.epoch !== epoch ||
      run.visitor !== visitor ||
      run.storageEpoch !== undefined ||
      run.archived ||
      run.busy !== true ||
      run.lockId !== lockId ||
      run.busyUntil !== leaseUntil ||
      Date.now() >= before ||
      held.version !== version ||
      held.id !== id ||
      held.lockId !== lockId ||
      held.run !== run
    )
      return false;
    // Versions can repeat after remove/recreate. This relies on the shipped
    // one-way transfers (a run never returns to its source key) and reset
    // replacing, not deleting, the demo row. Moved rows aren't eligible.
    if (
      !(await b.put(visitor, key, stored, version, undefined, {
        key: DEMO_KEY,
        version: demo?.version ?? null,
        before,
      }))
    )
      return false;
    held.version = version + 1;
    return true;
  } catch {
    return false;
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
  const place = await holdPlace(visitor, id, { active: true, start: true });
  if (!place) throw new ConversationLimit();
  try {
    return await storeNewRun(visitor, place, url);
  } finally {
    await freePlace(backend(), visitor, place);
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
  place: RunPlace,
  url: string | undefined,
): Promise<Held> {
  const b = backend();
  const { id } = place;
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
  if (!(await putInPlace(b, visitor, place, run)))
    throw new RunNotSaved("conflict");
  const key = `run:${id}`;
  const entry = await b.get(visitor, key);
  // Reset's scan may have passed before the first CAS made this row visible.
  if (epoch !== (await demoEpoch(b, visitor))) {
    await inspectRun(b, visitor, key, entry, "reset");
    throw new RunNotSaved("conflict");
  }
  const stored = readRun(entry?.value);
  if (!entry || stored?.lockId !== lockId || !locked(stored))
    throw new RunNotSaved("conflict");
  bindScopeLoss(stored);
  return {
    id,
    run: stored,
    version: entry.version,
    lockId,
    baseline: structuredClone(stored),
  };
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
type Starting = RunPlace[];

/** Reserve both limits in one CAS. An incoming conversation never evicts one. */
async function holdPlace(
  visitor: string,
  id: string,
  { active, start }: { active: boolean; start?: boolean },
): Promise<RunPlace | undefined> {
  const b = backend();
  const ticket = randomId();
  for (let attempt = 0; attempt < MAX_RUNS + 5; attempt++) {
    // Sample time before listing: a place that was already expired cannot
    // be used by a write the list missed. A still-valid place is counted
    // even if it expires during this scan.
    const now = Date.now();
    const record = await b.get(visitor, STARTING);
    const { all, hidden, conflicts } = await sweep(visitor, false);
    const known = new Set([...all, ...hidden].map((row) => row.id));
    const starting = ((record?.value as Starting | undefined) ?? []).filter(
      (place) => place.until > now && !known.has(place.id),
    );
    if (known.has(id) || starting.some((place) => place.id === id)) return;
    const running = all.filter(({ run }) => !run.archived);
    const activeCount =
      running.length +
      hidden.filter((row) => row.active).length +
      starting.filter((place) => place.active !== false).length +
      conflicts;
    if (active && activeCount >= MAX_RUNS) {
      if (!start || activeCount > MAX_RUNS) return;
      const idle = running
        .filter((h) => !locked(h.run))
        .sort(
          (a, c) =>
            Number(untouched(c.run)) - Number(untouched(a.run)) ||
            a.run.expires - c.run.expires,
        )[0];
      if (!idle) return;
      const key = `run:${idle.id}`;
      if (untouched(idle.run)) {
        if (!(await b.remove(visitor, key, idle.version))) continue;
        all.splice(all.indexOf(idle), 1);
      } else {
        const archived = ended(idle.run);
        if (!(await b.put(visitor, key, archived, idle.version))) continue;
        idle.run = archived;
        idle.version++;
      }
    }
    const reserved = hidden.length + conflicts + starting.length + 1;
    if (start) await trimArchived(visitor, all, reserved);
    if (all.length + reserved > MAX_CONVERSATIONS) return;
    const place = { id, ticket, active, until: Date.now() + STARTING_MS };
    if (
      await b.put(
        visitor,
        STARTING,
        [...starting, place],
        record?.version ?? null,
      )
    )
      return place;
  }
}

async function putInPlace(
  b: Backend,
  visitor: string,
  place: RunPlace,
  value: unknown,
) {
  for (let attempt = 0; attempt < MAX_RUNS + 5; attempt++) {
    const record = await b.get(visitor, STARTING);
    if (
      !record ||
      Date.now() >= place.until ||
      !(record.value as Starting).some((p) => p.ticket === place.ticket)
    )
      return false;
    if (
      await b.put(visitor, `run:${place.id}`, value, null, undefined, {
        key: STARTING,
        version: record.version,
        before: place.until,
      })
    )
      return true;
    if (await b.get(visitor, `run:${place.id}`)) return false;
  }
  return false;
}

/** Cancel only this generation, not a later reservation for the same ID. */
async function cancelPlace(b: Backend, visitor: string, place: RunPlace) {
  for (let attempt = 0; attempt < MAX_RUNS + 5; attempt++) {
    const record = await b.get(visitor, STARTING);
    if (!record) return true;
    const places = record.value as Starting;
    const left = places.filter((p) => p.ticket !== place.ticket);
    if (
      left.length === places.length ||
      (await b.put(visitor, STARTING, left, record.version))
    )
      return true;
  }
  return false;
}

async function freePlace(b: Backend, visitor: string, place: RunPlace) {
  try {
    await cancelPlace(b, visitor, place);
  } catch {
    // The reservation then lapses by itself.
  }
}

/**
 * The visitor's run in which a sign-in waits for this OAuth state
 * (callback). `connectionForState` says at which of its Companies.
 */
export async function runForState(visitor: string, state: string) {
  const b = backend();
  for (const [key, entry] of await b.list(visitor, "run:")) {
    const visible = await recoverOnAccess(b, visitor, key, entry);
    const run = readRun(visible?.value);
    const auth = run && connectionForState(run, state)?.auth;
    if (
      visible &&
      run &&
      !run.archived &&
      auth &&
      runEpoch(visitor, run) === (await demoEpoch(b, visitor)) &&
      (await b.get(visitor, key))?.version === visible.version &&
      auth.expires > Date.now() &&
      run.expires > Date.now()
    )
      return { id: key.slice(4), run, version: visible.version };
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
  for (const [key, entry] of await b.list(visitor, "run:")) {
    const visible = await recoverOnAccess(b, visitor, key, entry);
    const run = readRun(visible?.value);
    if (
      !visible ||
      !run ||
      run.archived ||
      runEpoch(visitor, run) !== (await demoEpoch(b, visitor)) ||
      (await b.get(visitor, key))?.version !== visible.version
    )
      continue;
    for (const connection of run.connections)
      if (connection.auth && connection.auth.expires > Date.now())
        states.push(connection.auth.state);
  }
  return states;
}

// ---- Moving conversations --------------------------------------------------
/** Moves conversations to the account without ever lending the copy a live owner. */
export async function moveConversations(from: string, to: string) {
  if (from === to) return { moved: 0, skipped: 0 };
  const b = backend();
  let moved = 0,
    skipped = 0;
  const candidates = await b.list(from, "run:");
  // A busy legacy sibling may be skipped. Import its restrictions before
  // publishing any other conversation for that Company account.
  for (const [, listed] of candidates) {
    const transfer = readRunTransfer(listed.value);
    const run = transfer
      ? transfer.handoff === "outgoing"
        ? transfer.run
        : undefined
      : readRun(listed.value);
    if (run?.protocol === "1.0") await preserveAuthority(b, from, run);
  }
  for (const [key, listed] of candidates) {
    let entry: Versioned | undefined = listed;
    const transfer = readRunTransfer(entry.value);
    if (transfer) {
      if (transfer.handoff === "incoming" || transfer.peer !== to) {
        skipped++;
        continue;
      }
      const outcome = await resumeTransfer(b, from, key, transfer);
      if (outcome === "moved") {
        moved++;
        continue;
      }
      if (outcome === "pending") {
        skipped++;
        continue;
      }
      entry = await b.get(from, key);
    }
    const found = await inspectRun(b, from, key, entry, "sweep");
    if (found === "conflict") {
      skipped++;
      continue;
    }
    if (!found) continue;
    if (locked(found.run)) {
      skipped++;
      continue;
    }
    const place = await holdPlace(to, found.id, {
      active: !found.run.archived,
    });
    if (!place) {
      skipped++;
      continue;
    }
    try {
      const frozen = await acquireStored(b, from, to, key, place);
      if (frozen && (await resumeTransfer(b, from, key, frozen)) === "moved")
        moved++;
      else skipped++;
    } finally {
      await freePlace(b, to, place);
    }
  }
  return { moved, skipped };
}

type Outgoing = Extract<RunTransfer, { handoff: "outgoing" }>;
type Retirement = Extract<RunTransfer, { handoff: "retired" }>;

/** Freezes the source itself, by CAS. This is not a lock that can lapse. */
async function acquireStored(
  b: Backend,
  from: string,
  to: string,
  key: string,
  place: RunPlace,
): Promise<Outgoing | undefined> {
  const targetEpoch = (await demoEpoch(b, to)) ?? null;
  const entry = await b.get(from, key);
  const run = readRun(entry?.value);
  if (
    !entry ||
    !run ||
    run.protocol !== "1.0" ||
    locked(run) ||
    (!run.archived && !place.active)
  )
    return;
  const epoch = await b.get(from, DEMO_KEY);
  if (
    !run.archived &&
    (run.expires <= Date.now() ||
      runEpoch(from, run) !==
        (epoch?.value as { epoch?: string } | undefined)?.epoch)
  )
    return;
  const frozen: Outgoing = {
    handoff: "outgoing",
    peer: to,
    place,
    run: unlockRun(run),
    targetEpoch,
  };
  if (
    await b.put(from, key, frozen, entry.version, undefined, {
      key: DEMO_KEY,
      version: epoch?.version ?? null,
      before: place.until,
    })
  )
    return frozen;
}

/**
 * A frozen source cannot be leased again. Only a matching hidden copy
 * allows retirement; only the durable retirement proof allows publication.
 * To roll back, first fence all delayed destination writes, then re-read it.
 */
async function resumeTransfer(
  b: Backend,
  from: string,
  key: string,
  transfer: Outgoing | Retirement,
) {
  const to = transfer.peer;
  const { place } = transfer;
  for (let attempt = 0; attempt < MERGE_ATTEMPTS + 2; attempt++) {
    const source = await b.get(from, key);
    const row = readRunTransfer(source?.value);
    if (!source || !row || row.place.ticket !== place.ticket) {
      const destination = await b.get(to, key);
      return !source && readRun(destination?.value) ? "moved" : "stayed";
    }
    if (row.handoff === "incoming") return "stayed";
    if (row.handoff === "retired") {
      if ((await publishTransfer(b, from, key, source, row)) === "moved")
        return "moved";
      continue;
    }

    let copy = readRunTransfer((await b.get(to, key))?.value);
    if (!copy && Date.now() < place.until) {
      const run = { ...row.run };
      if (!run.archived) run.storageEpoch = row.targetEpoch;
      await putInPlace(b, to, place, {
        handoff: "incoming",
        peer: from,
        place,
        run,
      } satisfies RunTransfer);
      copy = readRunTransfer((await b.get(to, key))?.value);
    }
    if (copy?.handoff !== "incoming" || copy.place.ticket !== place.ticket) {
      if (!(await cancelPlace(b, to, place))) continue;
      const afterCancel = readRunTransfer((await b.get(to, key))?.value);
      if (
        afterCancel?.handoff === "incoming" &&
        afterCancel.place.ticket === place.ticket
      )
        continue;
      if (await b.put(from, key, row.run, source.version)) return "stayed";
      continue;
    }

    const epoch = await b.get(from, DEMO_KEY);
    const archive =
      !row.run.archived &&
      runEpoch(from, row.run) !==
        (epoch?.value as { epoch?: string } | undefined)?.epoch;
    const retired: Retirement = {
      handoff: "retired",
      peer: to,
      place,
      archive,
    };
    await b.put(from, key, retired, source.version, undefined, {
      key: DEMO_KEY,
      version: epoch?.version ?? null,
    });
  }
  return "pending";
}

async function publishTransfer(
  b: Backend,
  from: string,
  key: string,
  source: Versioned,
  retired: Retirement,
) {
  const to = retired.peer;
  const destination = await b.get(to, key);
  const copy = readRunTransfer(destination?.value);
  if (
    copy?.handoff === "incoming" &&
    copy.place.ticket === retired.place.ticket
  ) {
    // The source is retired and the destination is still hidden. Publish
    // the account fences before making any transferred proposal actionable.
    if (!(await handoffAuthority(b, from, to, copy.run, locked)))
      return "pending";
    const now = Date.now();
    const archive =
      !copy.run.archived &&
      (retired.archive ||
        copy.run.expires <= now ||
        runEpoch(to, copy.run) !== (await demoEpoch(b, to)));
    // Storage ownership changed, not Company identity. Local Native
    // capabilities must not cross that boundary, even on transfer recovery.
    const run = structuredClone(copy.run);
    run.selectionGeneration = randomId();
    delete run.selectedService;
    for (const turn of run.history) delete turn.nativeReadEvidence;
    for (const connection of run.connections)
      for (const turn of connection.publicHistory ?? [])
        delete turn.nativeReadEvidence;
    if (
      !(await b.put(
        to,
        key,
        archive ? ended(run, now) : run,
        destination!.version,
      ))
    )
      return "pending";
  }
  // If the hidden row is gone, a previous publication already won.
  await b.remove(from, key, source.version);
  return "moved";
}

/** Access can finish a decided transfer or recover one abandoned past its lease. */
async function recoverOnAccess(
  b: Backend,
  visitor: string,
  key: string,
  entry: Versioned | undefined,
) {
  const row = readRunTransfer(entry?.value);
  if (!entry || !row) return entry;
  if (row.handoff === "incoming") {
    const source = await b.get(row.peer, key);
    const retired = readRunTransfer(source?.value);
    if (
      source &&
      retired?.handoff === "retired" &&
      retired.place.ticket === row.place.ticket
    ) {
      await publishTransfer(b, row.peer, key, source, retired);
    } else if (
      retired?.handoff === "outgoing" &&
      retired.place.ticket === row.place.ticket &&
      Date.now() >= row.place.until
    ) {
      await resumeTransfer(b, row.peer, key, retired);
    } else return entry;
  } else if (row.handoff === "retired" || Date.now() >= row.place.until) {
    await resumeTransfer(b, visitor, key, row);
  } else return entry;
  return b.get(visitor, key);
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
