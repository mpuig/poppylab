import { appendTrace } from "./protocol-event";
import { waitingRequest } from "./task-memory";
/**
 * Sign-in and account words: a sign-in or a sign-out the User asked for,
 * by a button, a yes or the agent's own commands ("sign out of
 * Harborline", "request change permission", as the reading of their
 * message finds them, or as the model asks with `ask_account`), started
 * through the account route's own handler (`actOn`). A command only ever
 * asks: the User's answer to the question, or its button, does it.
 */
import { companyProfile } from "@poppy-lab/pap-core";
import { actOn } from "./account";
import { createSignInLink } from "./sign-in-links";
import { consentFor, signsIn, type Need } from "./account-needs";
import { canChange, canRequestChanges } from "./account-permissions";
import { ownAnswer, replaceRequest, type HeldTurn } from "./chat-turn";
import { choice, type Choice } from "./company-commands";
import {
  companyName,
  companyRef,
  connectionAt,
  nameFor,
  originOf,
} from "./connections";
import { companiesView } from "./conversation-view";
import { languageOf } from "./language";
import { say } from "./lines";
import type { Connection } from "./runtime";
import { recordAsked } from "./transcript";
import type { Caller, Reply } from "./web";
import {
  needQuestion,
  quoted,
  says,
  signInAnswer,
  signInQuestion,
  type Answered,
} from "./chat-questions";

/**
 * "Yes" to a sign-in, typed or with its button: the sign-in starts here,
 * through the account route's own handler, as the button's does. The
 * answer carries the Company's page (`signIn`) for the User's browser or
 * app to open at once: only it can, and the agent never sees a password.
 * The question stays open, with its button, should the page not open.
 */
export async function openSignIn(
  turn: HeldTurn,
  caller: Caller,
  asked: { company: string; access: "read" | "write" },
  said: string,
): Promise<Answered> {
  const run = turn.conversation;
  const connection = connectionAt(run, asked.company);
  const language = languageOf(run);
  if (!connection)
    return says(
      turn,
      undefined,
      say(language, "notConnectedAnyMore", {
        name: nameFor(run, originOf({ url: asked.company })),
      }),
      said,
    );
  const name = companyName(connection);
  if (!signsIn(connection))
    return says(
      turn,
      connection,
      say(language, "noSignInOffered", { names: [name] }),
      said,
    );
  const origin = originOf(connection);
  const started = await startedSignIn(turn, caller, origin, asked.access);
  if ("failed" in started)
    return says(
      turn,
      connection,
      started.failed || say(language, "signInFailed", { name }),
      said,
    );
  const text = say(language, "signInOpening", {
    name,
    write: asked.access === "write",
  });
  const choices = [
    choice(run, signInAnswer(connection, asked.access, run), turn.catalog),
  ];
  run.asking = { signin: { company: origin, access: asked.access } };
  recordAsked(run, connection, [], { said, text, choices });
  return {
    reply: ownAnswer(turn, text, choices, {
      signIn: { company: origin, access: asked.access, ...started.link },
      ...(started.consentVersion !== undefined
        ? { consentVersion: started.consentVersion }
        : {}),
    }),
  };
}

/**
 * The sign-in, started as the caller's own way starts it. A browser
 * starts it here, bound to itself by its cookie, and gets the Company's
 * page. An app's API session has no cookie, so it gets the one-time link
 * `startSignIn` gives it (`createSignInLink`), which starts the sign-in in
 * the browser the app opens it in.
 */
async function startedSignIn(
  turn: HeldTurn,
  caller: Caller,
  company: string,
  access: "read" | "write",
): Promise<
  | {
      link: { url: string; expiresAt?: number; endUrl?: string };
      consentVersion?: number;
    }
  | { failed: string }
> {
  if (caller.account?.via === "bearer") {
    if (!turn.id) return { failed: "" };
    const link = await createSignInLink(caller, turn.id, { company, access });
    return link.ok ? { link: link.value } : { failed: link.error };
  }
  const started = await actOn(
    turn.conversation,
    connectionAt(turn.conversation, company)!,
    { action: "signin", company, access },
    caller,
  );
  const result = (started.body ?? {}) as {
    url?: unknown;
    consentVersion?: unknown;
    error?: unknown;
  };
  if (started.status !== 200 || typeof result.url !== "string")
    return {
      failed: typeof result.error === "string" ? result.error : "",
    };
  return {
    link: { url: result.url },
    ...(typeof result.consentVersion === "number"
      ? { consentVersion: result.consentVersion }
      : {}),
  };
}

/**
 * Signs out at one Company, through the account route's own handler.
 * `then`: a message of the User's that waited for this answer, which the
 * turn goes on with once they are signed out.
 */
export async function signOut(
  turn: HeldTurn,
  caller: Caller,
  company: string,
  said: string,
  then?: string,
): Promise<Answered> {
  const run = turn.conversation;
  const connection = connectionAt(run, company);
  const name = connection
    ? companyName(connection)
    : nameFor(run, originOf({ url: company }));
  const language = languageOf(run);
  // The message that waited, when it can't go on now: said, never
  // dropped without a word.
  const notAsked = then
    ? ` ${say(language, turn.freeRefused ? "notAskedFree" : "restNotAsked", { request: quoted(then) })}`
    : "";
  if (!connection?.accountToken)
    return says(
      turn,
      undefined,
      say(language, "notSignedIn", { names: [name] }) + notAsked,
      said,
    );
  const answer = await actOn(
    run,
    connection,
    { action: "signout", company: originOf(connection) },
    caller,
  );
  const result = (answer.body ?? {}) as {
    error?: unknown;
    trace?: string[];
    history?: unknown;
    log?: unknown;
  };
  const from = companyRef(run, originOf(connection));
  const trace = result.trace ?? [];
  const text =
    answer.status === 200
      ? say(language, "signedOut", { name })
      : typeof result.error === "string" && result.error
        ? result.error
        : say(language, "signOutFailed", { name });
  // A message that waited for the answer goes on, after this line, with
  // what the conversation shows after the sign-out.
  if (then && answer.status === 200 && turn.provider !== "demo") {
    const { scope } = turn;
    recordAsked(run, undefined, [], { said, text });
    appendTrace(scope.trace, trace);
    Object.assign(scope.did, {
      changed: true,
      kept: scope.trace.length,
      ...(result.history !== undefined || result.log !== undefined
        ? {
            left: {
              ...(result.history !== undefined
                ? { history: result.history }
                : {}),
              ...(result.log !== undefined ? { log: result.log } : {}),
            } as HeldTurn["scope"]["did"]["left"],
          }
        : {}),
    });
    scope.did.before = scope.did.before ? `${scope.did.before} ${text}` : text;
    replaceRequest(turn, then, "already-shown");
    return undefined;
  }
  // What the conversation shows after the sign-out comes first, then
  // this, and the message that waited, unasked, said so.
  return says(turn, undefined, text + notAsked, said, {
    trace,
    traces: [{ from, trace }],
    ...companiesView(run),
    ...(result.history !== undefined ? { history: result.history } : {}),
    ...(result.log !== undefined ? { log: result.log } : {}),
  });
}

/**
 * What the User asks of their sign-ins: `signin`, `signout`; `write`,
 * change permission; `access`, the access a request needs (a sign-in, or
 * more of it).
 */
export type AccountVerb = "signin" | "signout" | "write" | "access";

/**
 * The agent's words to one of those: a question with its buttons, which
 * only the User's answer carries out, or a line that says why there is
 * nothing to ask. `about` is the Company the words are about, and
 * `accounts` the accounts they are kept with.
 */
export type AccountAsk = {
  text: string;
  spoken?: string;
  choices: Choice[];
  about?: Connection;
  accounts: string[];
};

/**
 * "sign out of Harborline", "sign in to Lantern", "request change
 * permission", whether typed, as the reading found it, or asked by the
 * model (`ask_account`): the agent asks first, and never acts on the
 * words. A sign-out is asked about, with a button for each Company signed
 * in; a sign-in, change permission or access opens the same question a
 * tool's need would (`askNeed`). `named` are the connected Companies the
 * words are about; none for the one there is. The open question is kept
 * (`Run.asking`); the words are not recorded here.
 */
export function accountAsk(
  turn: HeldTurn,
  verb: AccountVerb,
  named: readonly Connection[],
): AccountAsk {
  const run = turn.conversation;
  const catalog = turn.catalog;
  const language = languageOf(run);
  const line = (text: string, about?: Connection): AccountAsk => ({
    text,
    choices: [],
    ...(about ? { about } : {}),
    accounts: about?.accountToken ? [originOf(about)] : [],
  });
  if (verb === "write" || verb === "access")
    return accessAsk(turn, verb, named);
  if (verb === "signout") {
    const signedIn = (named.length ? named : run.connections).filter(
      (c) => c.accountToken,
    );
    if (!signedIn.length)
      return line(
        named.length
          ? say(language, "notSignedIn", { names: named.map(companyName) })
          : say(language, "notSignedInAnywhere"),
      );
    if (signedIn.length > 1) {
      const text = say(language, "whichSignOut", {
        names: signedIn.map(companyName),
      });
      run.asking = { signout: signedIn.map(originOf) };
      return {
        text,
        spoken: text,
        choices: signedIn.map((c) =>
          choice(run, { signout: originOf(c) }, catalog),
        ),
        accounts: [],
      };
    }
    const connection = signedIn[0]!;
    const name = companyName(connection);
    run.asking = { signout: [originOf(connection)] };
    return {
      text: say(language, "signOutAsk", { name }),
      spoken: say(language, "signOutAskSpoken", { name }),
      choices: [choice(run, { signout: originOf(connection) }, catalog)],
      accounts: [],
    };
  }
  // A sign-in: at the Company named, or the one there is to sign in to.
  const offered = (named.length ? named : run.connections).filter(signsIn);
  const targets = named.length
    ? offered
    : offered.length > 1
      ? offered.filter((c) => !c.accountToken)
      : offered;
  if (!targets.length)
    return line(
      named.length
        ? say(language, "noSignInOffered", { names: named.map(companyName) })
        : run.connections.length
          ? say(language, "nothingToSignIn")
          : say(language, "noCompanyYet"),
    );
  if (targets.length > 1)
    return {
      text: say(language, "whichSignIn", { names: targets.map(companyName) }),
      choices: targets.map((c) =>
        choice(
          run,
          { signin: { company: originOf(c), access: "read" } },
          catalog,
        ),
      ),
      accounts: [],
    };
  const connection = targets[0]!;
  const signedIn = !!connection.accountToken && !connection.accountUnavailable;
  const more =
    signedIn &&
    canRequestChanges(
      companyProfile(connection.company!),
      connection.scopes ?? "",
    );
  if (signedIn && !more)
    return line(
      say(language, "alreadySignedIn", { name: companyName(connection) }),
      connection,
    );
  const access = more ? "write" : "read";
  const question = signInQuestion(run, connection, access, catalog);
  run.asking = { signin: { company: originOf(connection), access } };
  return {
    ...question,
    about: connection,
    accounts: signedIn ? [originOf(connection)] : [],
  };
}

/**
 * The User's own words for one of the agent's account commands, as the
 * reading found them: Iris's answer to them (`accountAsk`), kept with the
 * words, as the reply to the turn.
 */
export function accountWords(
  turn: HeldTurn,
  verb: AccountVerb,
  named: readonly Connection[],
  said: string,
): { reply: Reply } {
  const asked = accountAsk(turn, verb, named);
  recordAsked(turn.conversation, asked.about, asked.accounts, {
    said,
    text: asked.text,
    ...(asked.spoken ? { spoken: asked.spoken } : {}),
    ...(asked.choices.length ? { choices: asked.choices } : {}),
  });
  return {
    reply: ownAnswer(
      turn,
      asked.text,
      asked.choices,
      asked.spoken ? { spoken: asked.spoken } : {},
    ),
  };
}

/**
 * Change permission, or the access a request needs: the same ask as a
 * tool's need would give (`needQuestion`), for the Company the words name
 * or the one there is. A request that waits at a Company for something
 * only the User can do is asked about again, with what it waited for.
 */
function accessAsk(
  turn: HeldTurn,
  verb: "write" | "access",
  named: readonly Connection[],
): AccountAsk {
  const run = turn.conversation;
  const { catalog } = turn;
  const language = languageOf(run);
  const asked = (
    made: ReturnType<typeof needQuestion>,
    c: Connection,
  ): AccountAsk | undefined =>
    made && { ...made.question, about: c, accounts: made.accounts };
  const line = (text: string, about?: Connection): AccountAsk => ({
    text,
    choices: [],
    ...(about ? { about } : {}),
    accounts: about?.accountToken ? [originOf(about)] : [],
  });
  const pool = (named.length ? named : run.connections).filter(signsIn);
  if (!pool.length)
    return line(
      named.length
        ? say(language, "noSignInOffered", { names: named.map(companyName) })
        : run.connections.length
          ? say(language, "nothingToSignIn")
          : say(language, "noCompanyYet"),
    );
  const waiting = pool.flatMap((c) => {
    const waited = waitingRequest(run, c);
    return waited && (verb === "access" || waited.access === "write")
      ? [{ c, waited }]
      : [];
  });
  if (waiting.length === 1) {
    const { c, waited } = waiting[0]!;
    const need: Need = !c.accountToken
      ? { kind: "signin" }
      : c.accountUnavailable
        ? { kind: "again" }
        : { kind: "scopes", scopes: waited.scopes ?? [] };
    if (waited.read) need.read = true;
    const question = asked(
      needQuestion(run, c, need, catalog, waited.asked, {
        access: waited.access,
        ...(waited.scopes ? { scopes: waited.scopes } : {}),
      }),
      c,
    );
    if (question) return question;
  }
  const profileOf = (c: Connection) => companyProfile(c.company!);
  const lost = (c: Connection) => !!c.accountToken && !!c.accountUnavailable;
  // What each could be asked for: change permission, or the access there.
  const asks = pool.flatMap((c) => {
    if (lost(c)) return [{ c, consent: consentFor(c, { kind: "again" })! }];
    if (verb === "access")
      return c.accountToken
        ? []
        : [{ c, consent: { access: "read" as const } }];
    if (!c.accountToken) return [{ c, consent: { access: "write" as const } }];
    return canRequestChanges(profileOf(c), c.scopes ?? "")
      ? [{ c, consent: { access: "write" as const } }]
      : [];
  });
  // The ones signed in, read only, before any that isn't.
  const signedIn = asks.filter(({ c }) => !!c.accountToken);
  const targets = named.length || signedIn.length === 0 ? asks : signedIn;
  if (!targets.length) {
    const c = pool[0]!;
    const name = companyName(c);
    return line(
      verb === "access"
        ? say(language, "alreadySignedIn", { name })
        : canChange(profileOf(c), c.scopes ?? "")
          ? say(language, "canChangeAlready", { name })
          : say(language, "noChangePermission", { name }),
      c,
    );
  }
  if (targets.length > 1)
    return {
      text: say(
        language,
        verb === "write" ? "whichChangePermission" : "whichSignIn",
        { names: targets.map(({ c }) => companyName(c)) },
      ),
      choices: targets.map(({ c, consent }) =>
        choice(
          run,
          { signin: { company: originOf(c), access: consent.access } },
          catalog,
        ),
      ),
      accounts: [],
    };
  const { c, consent } = targets[0]!;
  return asked(
    needQuestion(
      run,
      c,
      lost(c) ? { kind: "again" } : { kind: "scopes", scopes: [] },
      catalog,
      undefined,
      consent,
    ),
    c,
  )!;
}
