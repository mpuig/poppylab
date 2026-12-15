import { from } from "./connections";
import { needsReconciliation } from "./operation-policy";
import type { Connection, Run, Turn } from "./run-types";

// Old outcome text predates account-continuity checks. Remove it before any
// model use and on the next save, without changing the user's own transcript.
function migrateHistory(run: Run): Run {
  const safe = (turn: Turn) => !turn.outcome || turn.disclosureChecked === true;
  if (Array.isArray(run.history)) run.history = run.history.filter(safe);
  for (const connection of run.connections) {
    if (Array.isArray(connection.publicHistory))
      connection.publicHistory = connection.publicHistory.filter(safe);
  }
  return run;
}

/** The visitor's demo epoch (`resetDemo`). */
export const DEMO_KEY = "demo";

/**
 * The members a run kept for its one Company when a run was one object,
 * before a conversation held a connection for each Company.
 */
const ONE_COMPANY = [
  "url",
  "user",
  "sessionId",
  "sessionKey",
  "agentApprovals",
  "tasks",
  "reported",
  "services",
  "resourceTokens",
  "apiBase",
  "dpop",
  "token",
  "tokenType",
  "tokenExpires",
  "accountToken",
  "consentVersion",
  "accountUnavailable",
  "scopes",
  "fdx",
  "fdxConsent",
  "espi",
  "espiResourceUri",
  "espiAuthorizationUri",
  "company",
  "auth",
  "operations",
  "conversation",
  "publicHistory",
  "resume",
] as const satisfies ReadonlyArray<keyof Connection>;

/**
 * A stored conversation as this code works with it. One stored before a
 * conversation held connections is a single object with its one Company's
 * Session, sign-in and proposals among its own members: it is read as a
 * conversation with one connection, and saved that way the next time it
 * is written. An ended one is never written again, and is read like this
 * for as long as it is kept.
 */
export function readRun(stored: unknown): Run | undefined {
  if (!stored || typeof stored !== "object") return undefined;
  if (Array.isArray((stored as Run).connections))
    return migrateHistory(stored as Run);
  const flat = stored as Record<string, unknown>;
  if (typeof flat.url !== "string") return undefined;
  const conversation: Record<string, unknown> = {};
  const connection: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(flat))
    ((ONE_COMPANY as readonly string[]).includes(key)
      ? connection
      : conversation)[key] = value;
  // The User ID for the Company comes from these two (`userFor`).
  for (const key of ["visitor", "epoch"])
    if (flat[key] !== undefined) connection[key] = flat[key];
  // Everything it kept came from its one Company, and says so from now on.
  const tag = from({ url: flat.url });
  const tagged = (list: unknown) =>
    Array.isArray(list)
      ? list.map((entry: object) => ({ ...entry, ...tag }))
      : undefined;
  for (const [holder, key] of [
    [conversation, "history"],
    [conversation, "transcript"],
    [conversation, "log"],
    [connection, "publicHistory"],
  ] as const) {
    const list = tagged(holder[key]);
    if (list) holder[key] = list;
  }
  return migrateHistory({ ...conversation, connections: [connection] } as Run);
}

/** A conversation still worth keeping: running, or ended and readable. */
export const kept = (run: Run, now = Date.now()) =>
  run.archived ? (run.keepUntil ?? 0) > now : run.expires > now;

export const RUN_MS = 1_800_000;
/** An ended conversation stays readable this long, counted from its start. */
const KEEP_MS = 7 * 86_400_000;
export const startOf = (run: Run) => run.created ?? run.expires - RUN_MS;
/**
 * Nothing said or left to show, apart from ordinary proposals. A sign-in
 * or sign-out can take back the words without resolving an approval.
 */
export const wordless = (run: Run) =>
  !run.title &&
  !run.history.length &&
  !run.transcript?.length &&
  !run.displacedApprovals?.length &&
  ![...run.connections, ...(run.former ?? [])].some((company) =>
    Object.values(company.operations ?? {}).some(needsReconciliation),
  );
/** What stays of a conversation once it ends: its words, never its keys. */
export function ended(run: Run, now = Date.now()): Run {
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
