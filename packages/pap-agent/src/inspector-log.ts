import { agentName } from "./agent";
import {
  cameFrom,
  forPage,
  from,
  holdsAccount,
  signedOutAt,
} from "./connections";
import {
  logEntries,
  loggedEvent,
  type ProtocolEntry,
  type ProtocolEvent,
} from "./protocol-log";
import type { Connection, Run } from "./runtime";

/**
 * One line of the Inspector's "Session & API calls", kept with the
 * conversation so a reload or the History view lists it again. Only what
 * the Inspector showed is kept: the line's words, as `logEntry` cuts them
 * for the screen, their optional typed facts, a time, and which Company
 * the line was written for. A
 * line names a method, a path, a status and an error code at most: no
 * token, header, body, one-time code or query string.
 */
export type KeptLine = {
  /** When the server kept it: the end of the request that wrote it. */
  at: number;
  text: string;
  event?: ProtocolEvent;
  /**
   * Names nothing an account holds: written by a request made while no
   * account could be in it, or the line that says a sign-in completed. Only
   * these stay when a sign-in resets the conversation.
   */
  signedOut?: true;
  /** The origin of the Company the request was for (`connections.ts`). */
  company?: string;
  /**
   * The origins of the Companies whose accounts could be in the line,
   * listed only when one is another Company's: a model can put what it
   * read with one Company's account into the path of a request to another.
   */
  accounts?: string[];
};

/**
 * Bounds of the kept lines. A turn writes about five to ten, a request of
 * the account row one or two, and a run has twenty turns at most, so a
 * whole walk-through fits in the count. The lines are sealed into the same
 * stored value as the transcript (`transcript.ts`), and stay under a third
 * of its size whatever a path or an error code holds. Each line names its
 * Company, about fifty bytes, and the bound has room for that: the count,
 * not the bytes, is what limits an ordinary conversation.
 */
export const LOG_LIMITS = {
  lines: 400,
  /** Characters of one line; the lab's own lines are shorter. */
  text: 300,
  /** UTF-8 bytes of all the lines as JSON. */
  bytes: 80 * 1024,
} as const;

const encoder = new TextEncoder();
const size = (line: KeptLine) =>
  encoder.encode(JSON.stringify(line)).length + 1;

/** The lines within their bounds: over them, the oldest go first. */
function bounded(lines: KeptLine[]): KeptLine[] {
  const kept = lines.slice(-LOG_LIMITS.lines);
  let total = kept.reduce((sum, line) => sum + size(line), 0);
  while (kept.length && total > LOG_LIMITS.bytes) total -= size(kept.shift()!);
  return kept;
}

/**
 * Keeps the lines a request wrote for the Inspector, in the words the page
 * shows them in. `connection` is the Company the request was for, and
 * `withAccount` says its account was signed in when the request began: a
 * request that signs it out still wrote its lines with it.
 * The sign-in callback passes false for its one line, which names no
 * account data. `others` are the Companies whose accounts could be in
 * the turns a model was sent with the request (`accountsIn`).
 */
export function keepLines(
  run: Run,
  connection: Connection,
  lines: readonly string[],
  at = Date.now(),
  withAccount = !!connection.accountToken,
  others: readonly string[] = [],
) {
  if (!lines.length) return;
  const own = from(connection);
  const foreign = others.filter((origin) => origin !== own.company);
  const signedOut =
    withAccount || foreign.length ? {} : { signedOut: true as const };
  const accounts = foreign.length
    ? { accounts: [...(withAccount ? [own.company] : []), ...foreign] }
    : {};
  run.log = bounded([
    ...(run.log ?? []),
    ...logEntries(lines, undefined, at).map(({ text, event }) => {
      return {
        at,
        text: text.slice(0, LOG_LIMITS.text),
        ...(event && text.length <= LOG_LIMITS.text ? { event } : {}),
        ...signedOut,
        ...own,
        ...accounts,
      };
    }),
  ]);
}

/**
 * A sign-in may be for another account, and a path can name what an account
 * holds (an order, a consent). So this Company's lines go back to those
 * written before any access to its account, as the transcript does
 * (`keepSignedOutTranscript`), and those that say a sign-in completed.
 * Another Company's lines stay as they are, unless this Company's account
 * could be in them.
 */
export function keepSignedOutLines(run: Run, connection: Connection) {
  keepLinesWhere(
    run,
    (line) =>
      !holdsAccount(line, connection) &&
      (!cameFrom(line, connection) || signedOutAt(line, connection)),
  );
}

/**
 * Sign-out at a Company: none of its lines stay, signed out or not, nor
 * another Company's that its account could be in.
 */
export function dropLines(run: Run, connection: Connection) {
  keepLinesWhere(
    run,
    (line) => !cameFrom(line, connection) && !holdsAccount(line, connection),
  );
}

function keepLinesWhere(run: Run, keep: (line: KeptLine) => boolean) {
  const kept = (run.log ?? []).filter(keep);
  if (kept.length) run.log = kept;
  else delete run.log;
}

/**
 * Two lines the page writes itself, because no answer can carry them: one
 * before it asks, one when a file arrives. The server keeps the same words.
 */
export const applyingLine = (covered: string) =>
  `Applying your standing instruction · ${covered}`;
export const statementLine = (statementId: string, bytes: number) =>
  `Statement ${statementId} · PDF downloaded · ${bytes} bytes · not shown to ${agentName()}`;

/**
 * The line for a change the User's standing instruction leaves to them.
 * The page decides it, since the instruction lives in the browser; the
 * account route makes the check again, writes the line and keeps it once.
 */
export const notAppliedLine = (reason: string) =>
  `Standing instruction not applied · ${reason}; waiting for you`;

/** The kept lines as the page gets them, redacting older stored text too. */
export const shownLog = (run: Pick<Run, "log" | "connections" | "former">) =>
  forPage<KeptLine>(run, run.log ?? []).map(
    ({ event: storedEvent, ...line }) => {
      const { text, event } = loggedEvent(line.text, storedEvent, line.at);
      return { ...line, text, ...(event ? { event } : {}) };
    },
  );

/** The kept lines as the Inspector lists them. */
export const shownLines = (kept: KeptLine[] | undefined): ProtocolEntry[] =>
  (kept ?? []).map((line) => loggedEvent(line.text, line.event, line.at));
