import { from } from "./connections";
import type { Connection, Run } from "./runtime";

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
  if (Array.isArray((stored as Run).connections)) return stored as Run;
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
  return { ...conversation, connections: [connection] } as Run;
}

/** A conversation still worth keeping: running, or ended and readable. */
export const kept = (run: Run, now = Date.now()) =>
  run.archived ? (run.keepUntil ?? 0) > now : run.expires > now;
