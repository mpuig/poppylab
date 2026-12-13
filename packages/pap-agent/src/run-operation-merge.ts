import { connectionAt, originOf } from "./connections";
import {
  accountWordsWithheld,
  operationAccounts,
  mergeRetiredActions,
  retiredAction,
} from "./operation-store";
import { readRun } from "./run-record";
import { bytesOf, RUN_LIMITS } from "./run-size";
import type { Operation, Run } from "./runtime";

type OperationMergePolicy = "all" | "uncertain-only";
type LostLockMerge =
  { kind: "ready"; run: Run } | { kind: "unreadable" } | { kind: "too_large" };

/** Start each attempt from the newer record; never carry over the stale lock. */
export function planLostLockMerge(stored: unknown, stale: Run): LostLockMerge {
  // Even when ordinary proposals don't fit, preserve unknown approvals (§7).
  for (const policy of ["all", "uncertain-only"] as const) {
    const run = readRun(structuredClone(stored));
    if (!run) return { kind: "unreadable" };
    mergeOperations(run, stale, policy);
    run.calls = Math.max(run.calls, stale.calls);
    if (bytesOf(run) <= RUN_LIMITS.bytes) return { kind: "ready", run };
  }
  return { kind: "too_large" };
}

/**
 * Merges this request's operations into the newer copy of its run, each
 * into its own Company's connection, one operation ID at a time, keeping
 * the copy `keepsMine` says. `uncertain-only` merges only this request's
 * approvals whose outcome isn't known, for a run too large with the rest.
 * The Companies whose accounts could be in an operation are those either
 * copy lists: a proposal keeps what it was first asked for under its ID
 * (`operation-store.ts`).
 */
function mergeOperations(latest: Run, run: Run, policy: OperationMergePolicy) {
  for (const theirs of latest.connections) {
    const mine = run.connections.find((c) => originOf(c) === originOf(theirs));
    if (!mine) continue;
    mergeRetiredActions(theirs, mine);
    if (!mine.operations) continue;
    const operations = { ...theirs.operations };
    for (const [id, op] of Object.entries(operations)) {
      if (op.state === "proposed" && retiredAction(theirs, id))
        delete operations[id];
    }
    const taken: string[] = [];
    for (const [id, op] of Object.entries(mine.operations)) {
      if (policy === "uncertain-only" && op.state !== "uncertain") continue;
      if (op.state === "proposed" && retiredAction(theirs, id)) continue;
      const other = operations[id];
      const take = !other || keepsMine(op, other);
      const winner = take ? op : other;
      // A newer reset can have seen an uncertain copy (or no operation at
      // all). Taking a stale result must not restore its disclosure rights.
      const withheld =
        accountWordsWithheld(op) ||
        (other && accountWordsWithheld(other)) ||
        (take &&
          operationAccounts(mine, id).some((origin) => {
            if (origin === originOf(mine)) return false;
            const earlier = connectionAt(run, origin);
            const current = connectionAt(latest, origin);
            return (
              !earlier?.companyAccount ||
              !earlier.accountToken ||
              earlier.accountUnavailable ||
              !current?.accountToken ||
              current.accountUnavailable ||
              earlier.companyAccount !== current.companyAccount ||
              (!other && earlier.consentVersion !== current.consentVersion)
            );
          }));
      operations[id] = withheld
        ? { ...winner, accountWords: "withheld" }
        : winner;
      if (take) taken.push(id);
    }
    theirs.operations = operations;
    const accounts = { ...theirs.operationAccounts };
    for (const [id, listed] of Object.entries(mine.operationAccounts ?? {}))
      if (policy === "all" || taken.includes(id))
        accounts[id] = [...new Set([...(accounts[id] ?? []), ...listed])];
    if (Object.keys(accounts).length) theirs.operationAccounts = accounts;
  }
}

/**
 * Of this request's copy of an operation and the newer run's, whether
 * this request's is kept (Operations v3 §7).
 *
 * The same revision: the one further along (`progress`), else the one
 * changed last, else the newer run's.
 *
 * Two revisions (a Company offers new terms under the same ID once the
 * earlier ones are proposed, declined or refused): an approval out with
 * an unknown outcome is never the one dropped. Otherwise the later
 * revision, the one the Company offered last (`offered`, when it came
 * here: not `changed`, which a late change to the earlier one moves, nor
 * `expires_at`, since a Company may hold later terms for less time). For
 * one stored before revisions were timed, the one that expires last. On
 * a tie, the one changed last. Both out with an unknown outcome: the later
 * revision, since the Company holds those terms now and answers a retry
 * of their approval, where a retry of the earlier one's is answered with
 * new terms and stays unknown. The User, checking with the Company before
 * it is settled, finds a change the earlier one made there too.
 */
function keepsMine(mine: Operation, theirs: Operation) {
  const changed = (mine.changed ?? 0) > (theirs.changed ?? 0);
  if (mine.revision === theirs.revision)
    return progress(mine) === progress(theirs)
      ? changed
      : progress(mine) > progress(theirs);
  const unknown = (op: Operation) => op.state === "uncertain";
  if (unknown(mine) !== unknown(theirs)) return unknown(mine);
  // When each revision came; for one stored before revisions were timed,
  // when it expires, the next best sign of which came last.
  const timed = mine.offered !== undefined && theirs.offered !== undefined;
  const came = (op: Operation) =>
    (timed ? op.offered : Date.parse(op.expires_at)) || 0;
  return came(mine) === came(theirs) ? changed : came(mine) > came(theirs);
}

/**
 * How far along one revision of an operation is, for a merge: the
 * Company's own outcome of its approval; then the User's word on one
 * whose outcome was unknown, which the Company's outcome overrides; then
 * an approval out with an unknown outcome, which must be found out about
 * (§7); then the rest (proposed, declined here, expired here), the
 * User's to decide on, with no approval out.
 */
const progress = (op: Operation) =>
  op.userSaid
    ? 2
    : op.state === "succeeded" ||
        op.state === "refused" ||
        op.state === "superseded"
      ? 3
      : op.state === "uncertain"
        ? 1
        : 0;
