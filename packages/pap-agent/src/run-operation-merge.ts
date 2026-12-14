import { isDeepStrictEqual } from "node:util";
import { connectionAt, originOf } from "./connections";
import {
  accountWordsWithheld,
  operationAccounts,
  mergeRetiredActions,
  retiredAction,
} from "./operation-store";
import { bytesOf, RUN_LIMITS } from "./run-size";
import type { Connection, Operation, Run } from "./runtime";

type OperationMergePolicy = "all" | "uncertain-only";
type OperationMerge =
  { kind: "ready" | "unchanged"; run: Run } | { kind: "too_large" };

/** Merge only changes since the incoming request acquired its lock. */
export function planOperationMerge(
  target: Run,
  incoming: Run,
  baseline: Run,
): OperationMerge {
  // Even when ordinary proposals don't fit, preserve unknown approvals (§7).
  for (const policy of ["all", "uncertain-only"] as const) {
    const run = structuredClone(target);
    mergeOperations(run, incoming, baseline, policy);
    run.calls = Math.max(run.calls, incoming.calls);
    if (bytesOf(run) <= RUN_LIMITS.bytes)
      return isDeepStrictEqual(run, target)
        ? { kind: "unchanged", run: target }
        : { kind: "ready", run };
  }
  return { kind: "too_large" };
}

/** Token rotation alone does not change the account or its consent. */
function sameConsent(
  earlier: Connection | undefined,
  current: Connection | undefined,
) {
  return (
    !!earlier &&
    !!current &&
    earlier.companyAccount === current.companyAccount &&
    !!earlier.accountToken === !!current.accountToken &&
    (!!earlier.companyAccount ||
      earlier.accountToken === current.accountToken) &&
    !earlier.accountUnavailable &&
    !current.accountUnavailable &&
    earlier.consentVersion === current.consentVersion
  );
}

function mergeOperations(
  latest: Run,
  incoming: Run,
  baseline: Run,
  policy: OperationMergePolicy,
) {
  for (const theirs of latest.connections) {
    const origin = originOf(theirs);
    const mine = connectionAt(incoming, origin);
    if (!mine) continue;
    const base = connectionAt(baseline, origin);
    const retired = mine.retiredActions?.filter(
      (id) => !base?.retiredActions?.includes(id),
    );
    if (retired?.length)
      mergeRetiredActions(theirs, { retiredActions: retired });
    const removed: string[] = [];
    for (const [id, op] of Object.entries(theirs.operations ?? {})) {
      if (op.state !== "proposed" || !retiredAction(theirs, id)) continue;
      delete theirs.operations![id];
      removed.push(id);
    }
    for (const [id, op] of Object.entries(mine.operations ?? {})) {
      if (policy === "uncertain-only" && op.state !== "uncertain") continue;
      const listed = operationAccounts(mine, id);
      if (
        isDeepStrictEqual(op, base?.operations?.[id]) &&
        isDeepStrictEqual(listed, operationAccounts(base ?? {}, id))
      )
        continue;
      const other = theirs.operations?.[id];
      const consentChanged = !sameConsent(mine, theirs);
      const foreignConsentChanged = listed.some((account) => {
        if (account === origin) return false;
        const earlier = connectionAt(incoming, account);
        const current = connectionAt(latest, account);
        return (
          !earlier?.accountToken ||
          !earlier.companyAccount ||
          !sameConsent(earlier, current)
        );
      });
      // An ordinary proposal has not sent approval and must not cross an
      // account reset, even if the resetting copy never saw its ID to retire it.
      if (
        (progress(op) === 0 && (consentChanged || foreignConsentChanged)) ||
        (op.state === "proposed" && retiredAction(theirs, id))
      )
        continue;
      const take = !other || keepsMine(op, other);
      const winner = take ? op : other;
      // Preserve reconciliation, not permission to disclose old account words.
      const withheld =
        accountWordsWithheld(op) ||
        (other && accountWordsWithheld(other)) ||
        (take && (consentChanged || foreignConsentChanged));
      (theirs.operations ??= {})[id] = withheld
        ? { ...winner, accountWords: "withheld" }
        : winner;
      if (listed.length) {
        const accounts = (theirs.operationAccounts ??= {});
        accounts[id] = [
          ...new Set([...operationAccounts(theirs, id), ...listed]),
        ];
      }
    }
    for (const id of removed)
      if (!theirs.operations?.[id] && theirs.operationAccounts)
        delete theirs.operationAccounts[id];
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
