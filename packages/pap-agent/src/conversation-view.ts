/**
 * A conversation and its Companies as the page is told of them: what
 * `GET /api/account` answers for a reload, and what an answer carries when
 * it changed which Companies the conversation works with. No token, key,
 * Session header or request body is in any of it: an operation is told
 * by the fields its card reads (`shownOperation`).
 */
import { accountUnavailableNotice } from "./account-recovery";
import { companyRef, originOf, type CompanyRef } from "./connections";
import { directState } from "./direct-state";
import { languageOf } from "./language";
import { shownLog } from "./inspector-log";
import { summaryView } from "./session-memory";
import { espiAuthorizationTarget, type Connection, type Run } from "./runtime";
import { accountConfiguration } from "./session";
import { companyProfile } from "@poppy-lab/pap-core";
import {
  shownFormerOperations,
  shownOperations,
  type ShownOperation,
} from "./shown-operation";
import { shownSkills, shownTasks } from "./shown-tasks";
import { forgetLostAccount, shownTranscript } from "./transcript";

// Use the same configuration check as the browser sign-in action. This is
// only a view of stored discovery; the action still checks fresh discovery.
export function signInHint(
  run: Run | undefined,
  connection: Connection | undefined,
): { signInEligible?: boolean } {
  if (!connection?.company || !run?.connections.includes(connection)) return {};
  if (run.archived || !(run.expires > Date.now()))
    return { signInEligible: false };
  try {
    accountConfiguration(connection);
    return {
      signInEligible: companyProfile(connection.company).signIn.direct === true,
    };
  } catch {
    return { signInEligible: false };
  }
}

/**
 * What the page shows of one Company. With no connection these are the
 * values of a conversation that has none, as the page has always got them.
 */
export function connectionState(
  run: Run | undefined,
  connection: Connection | undefined,
) {
  const now = Date.now();
  const live = !!run && !run.archived && run.expires > now;
  const signInExpiresAt = connection?.auth?.expires;
  return {
    ...signInHint(run, connection),
    // A reload can track this consent without seeing credentials or opening a tab.
    ...(live && signInExpiresAt !== undefined && signInExpiresAt > now
      ? { signInExpiresAt }
      : {}),
    company: connection?.company,
    // §9.1: the tasks its current Session read, for "Tasks not offered".
    excludedTasks: connection ? shownTasks(connection) : [],
    // §9.4: the skills it read, for "Skills published".
    skills: connection ? shownSkills(connection) : [],
    url: connection?.url,
    scopes: connection?.scopes,
    // Use FDX (poppylab.dev/fdx v1), a setting of this connection.
    fdx: !!connection?.fdx,
    // The FDX consent of this sign-in, for the page to show and revoke
    // with Use FDX on.
    fdxConsent:
      connection?.accountToken && !connection.accountUnavailable
        ? connection.fdxConsent
        : undefined,
    // Use ESPI (poppylab.dev/espi v1), the same setting at a utility, and
    // the id of this sign-in's authorization, to show and revoke with it.
    espi: !!connection?.espi,
    espiAuthorization: connection
      ? espiAuthorizationTarget(connection)?.id
      : undefined,
    consentVersion: connection?.consentVersion ?? 0,
    recovery: connection?.accountUnavailable
      ? accountUnavailableNotice
      : undefined,
    signedIn:
      !!run &&
      !!connection?.accountToken &&
      !connection.accountUnavailable &&
      run.expires > now,
    authPending: !!connection?.auth || !!run?.busy,
    // §8.10: a reload must not send the User's words for the Company to
    // Iris. Under its own name: `conversation` is the conversation's ID.
    directConversation: connection ? directState(connection) : undefined,
    // An ended conversation shows how its proposals ended.
    operations:
      run && connection && (run.archived || run.expires > now)
        ? shownOperations(connection, run)
        : [],
  };
}

/** One of the conversation's Companies: which it is, and its state. */
export type ConnectionView = CompanyRef & ReturnType<typeof connectionState>;
export const connectionView = (
  run: Run,
  connection: Connection,
): ConnectionView => ({
  ...companyRef(run, originOf(connection)),
  ...connectionState(run, connection),
});

/**
 * A Company that was removed from the conversation: its name, for what the
 * page still shows from it, and an approval it was left with an unknown
 * outcome, which can't be retried from here.
 */
export type FormerView = CompanyRef & {
  url: string;
  operations: ShownOperation[];
};

/**
 * The conversation's Companies: the connected ones in the order they were
 * connected, each with its state, and the ones that were removed.
 */
export function companiesView(run: Run): {
  connections: ConnectionView[];
  former: FormerView[];
} {
  return {
    connections: run.connections.map((c) => connectionView(run, c)),
    former: (run.former ?? []).map((left) => ({
      origin: originOf(left),
      name: left.name,
      url: left.url,
      operations: shownFormerOperations(left.operations),
    })),
  };
}

/**
 * What the conversation shows, each entry and line with the Company it
 * came from: the transcript, and the Inspector's "Session & API calls".
 */
export const wordsView = (run: Run) => {
  const summary = summaryView(run);
  return {
    history: shownTranscript(run),
    log: shownLog(run),
    // The language the conversation goes on in, for the page's own lines.
    language: languageOf(run),
    // What the model remembers of the earlier part, for the Inspector:
    // none when there is no summary it can be sent.
    ...(summary ? { summary } : {}),
  };
};

/**
 * What an answer carries besides its own when a reset of one Company's
 * account took back proposals at other Companies (`withdrew`): every
 * Company as it is now, so the page drops those cards. Iris's line about
 * it is in `history`. Nothing otherwise, and never in a conversation with
 * one Company.
 */
export const afterReset = (run: Run, withdrew: boolean) =>
  withdrew ? companiesView(run) : {};

/**
 * `forgetLostAccount` as an answer carries it: what the page shows now
 * and that Company's proposals, and every Company as it is now when
 * proposals at others went too.
 */
export function lostAccess(
  run: Run,
  connection: Connection,
  knewBefore: boolean,
) {
  const lost = forgetLostAccount(run, connection, knewBefore);
  if (!lost) return undefined;
  const { withdrew, ...shown } = lost;
  return { ...shown, ...afterReset(run, withdrew) };
}
