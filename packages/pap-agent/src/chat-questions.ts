/**
 * The agent's questions: the one that waits for the User's answer
 * (`Asking`) and the shape of each (`Question`), what the agent asks about
 * a Company before a consent and after one, and the answers that go on
 * with the request that waited there or with a Company's invitation.
 */
import { companyProfile } from "@poppy-lab/pap-core";
import { accountCommand } from "./account-command";
import { connectCommand } from "./connect-command";
import { boundedScopes, consentFor, type Need } from "./account-needs";
import { canChange } from "./account-permissions";
import type { ProposalRef } from "./approval-question";
import type { ChatRequest } from "./chat-body";
import { ownAnswer, type HeldTurn } from "./chat-turn";
import type { Nameable } from "./company-names";
import { choice, type Choice } from "./company-commands";
import { companyName, connectionAt, nameFor, originOf } from "./connections";
import type { DirectAction } from "./conversations";
import { demoExamplesFor } from "./demo-examples";
import { directState } from "./direct-state";
import { nameable } from "./company-catalog";
import { languageOf } from "./language";
import { say } from "./lines";
import { consentKind } from "./pending";
import { spokenText } from "./spoken";
import type { Connection, Run } from "./runtime";
import { recordAsked, replaceGoOn } from "./transcript";
import {
  acknowledgement,
  readApproval,
  SAYS_CONNECT,
  SAYS_YES,
  tryAgain,
  yesOrNo,
} from "./typed-answers";
import type { Reply } from "./web";

/**
 * The question that waits for the User's answer. Only the next message
 * answers it; the chat drops it as that message comes in.
 *
 * - `approve`: the proposals it named, each at its revision; `which` when
 *   it asked which of them.
 * - `signin`: open the Company's sign-in, or ask it for change permission.
 * - `signout`: sign out at one of these Companies.
 * - `resume`: go on with the request that waited for the sign-in there.
 * - `invitation`: the Company's invitation to a Direct Conversation.
 * - `retry`: the message that failed, to ask again.
 * - `together`: whether to look at `also` too, as well as `at`, which the
 *   model chose; the request waits in `Run.waiting`.
 * - `connect`: connect this Company, one of the catalog's that the request
 *   looked like it was for or whose name was typed with a typo, and go on
 *   with the request that waited (`asked`, "" for none). Asked once; any
 *   other message drops it.
 * - `correction`: whether to decline this proposal, which the User's
 *   words may no longer want: they ran a no into a request (`rest`), or
 *   the model would have declined it with no new terms in its place
 *   (none). A yes declines it, and goes on with `rest`; a no keeps it.
 */
export type Asking =
  | { approve: ProposalRef[]; which?: true }
  | { correction: { approve: ProposalRef; rest?: string } }
  | { signin: { company: string; access: "read" | "write" } }
  | { signout: string[] }
  | { resume: string }
  | { invitation: string }
  | { retry: { asked: string; company?: string } }
  | { connect: { company: string; name: string; asked: string } }
  | { together: { at: string; also: string[] } };

/**
 * A question of the agent's own: its words, the words to say, its buttons,
 * and the proposals that arrived with it, whose cards a page shows here.
 */
export type Question = {
  text: string;
  spoken: string;
  choices: Choice[];
  proposals?: ProposalRef[];
};

/** How long a request waits for its sign-in: the conversation's own time. */
export const RESUME_MS = 30 * 60000;

/** The User's words, quoted in a sentence of the agent's. */
export const quoted = (request: string) => {
  const said = request.replace(/\s+/g, " ").trim();
  // A question or exclamation that opens with "¿" or "¡" keeps its close.
  const words = /[¿¡]/.test(said) ? said : said.replace(/[.!?]+$/, "");
  return words.length > 120 ? `${words.slice(0, 119)}…` : words;
};

/** A yes to a sign-in may say whom to be: "sí, como Elena". */
export const PERSONA = { persona: true };

/** Any proposal, as a decision in words names one: for `isAnswer`. */
const ANY_PROPOSAL = [{ names: [], noun: "change" }];

/**
 * Whether these words answer something rather than ask for anything: a
 * yes or no, a decision on a proposal, "try again", "ok", or one of the
 * agent's own commands.
 */
function isAnswer(run: Run, words: string, catalog: readonly Nameable[] = []) {
  const connected = run.connections.map((c) => nameable(c, catalog));
  const command = connectCommand(words, { connected, catalog });
  return (
    yesOrNo(
      words,
      [...Object.values(SAYS_YES).flat(), ...SAYS_CONNECT],
      [],
      PERSONA,
    ) !== undefined ||
    readApproval(words, ANY_PROPOSAL) !== undefined ||
    tryAgain(words) ||
    acknowledgement(words) !== undefined ||
    !!accountCommand(words, connected) ||
    (!!command && (!("rest" in command) || !command.rest))
  );
}

/**
 * The request a consent at this Company is for, kept with it so the
 * agent can go on with it once the consent is given: the one place the
 * waiting request is set. It is always the User's own request, the one
 * that needed the access: never a yes, a no or a command. When `asked`
 * is one ("sí" to the model's own question), it is the request the User
 * made just before; with none, nothing waits.
 */
export function keepRequest(
  run: Run,
  connection: Connection,
  asked: string | undefined,
  consent: { access: "read" | "write"; scopes?: string[] | undefined },
  /** The request only reads (`Need.read`). */
  read = false,
  catalog: readonly Nameable[] = [],
): string | undefined {
  let request = asked?.trim();
  if (request && isAnswer(run, request, catalog)) {
    // The User's message before this one, in the model's context: this
    // one is its last only once the turn has answered (a turn that
    // failed hasn't added it).
    const users = run.history.filter((t) => t.role === "user");
    const before = (
      users.at(-1)?.content === asked ? users.at(-2) : users.at(-1)
    )?.content;
    request =
      before && !isAnswer(run, before, catalog) ? before.trim() : undefined;
  }
  if (!request) return undefined;
  connection.resume = {
    asked: request.slice(0, 2000),
    access: consent.access,
    at: Date.now(),
    // Each once and at most 16, as a sign-in's answer can carry them.
    ...(consent.scopes ? { scopes: boundedScopes(consent.scopes) } : {}),
    ...(read ? { read: true as const } : {}),
  };
  return request;
}

/**
 * Keeps the request that waits at this Company for what only the User
 * can do there, and asks about it: the one question per request, in the
 * conversation's language, with its button. A newer one for the request
 * takes the place of the older. Nothing when no consent would help.
 */
export function askNeed(
  run: Run,
  connection: Connection,
  need: Need,
  catalog: readonly Nameable[],
  asked: string | undefined,
  said?: string,
  /** The consent to ask for, when the User's words named it. */
  named?: { access: "read" | "write"; scopes?: string[] },
): Question | undefined {
  const consent = named ?? consentFor(connection, need);
  if (!consent) return undefined;
  // The request waits with this Company, to go on with once it's done.
  const request = keepRequest(
    run,
    connection,
    asked,
    consent,
    !!need.read,
    catalog,
  );
  const question = signInQuestion(
    run,
    connection,
    consent.access,
    catalog,
    request,
  );
  run.asking = {
    signin: { company: originOf(connection), access: consent.access },
  };
  // Asked with the account, it goes with the account; asked once the
  // Company no longer takes it, it is said signed out, and stays.
  recordAsked(
    run,
    connection,
    connection.accountToken && !connection.accountUnavailable
      ? [originOf(connection)]
      : [],
    { ...(said ? { said } : {}), ...question },
  );
  return question;
}

/**
 * The exact permissions a sign-in at this Company asks for besides its
 * access: the ones the request that waits there needs, when it waits for
 * this consent, as the sign-in itself reads them (`account-sign-in.ts`).
 */
export const askedScopes = (
  connection: Connection,
  access: "read" | "write",
): string[] | undefined =>
  connection.resume?.access === access && connection.resume.scopes?.length
    ? boundedScopes(connection.resume.scopes)
    : undefined;

/**
 * A sign-in's answer for the button that asks for it: what it asks for,
 * so a page or an app can say so without asking the agent again.
 */
export const signInAnswer = (
  connection: Connection,
  access: "read" | "write",
) => {
  const scopes = askedScopes(connection, access);
  return {
    signin: {
      company: originOf(connection),
      access,
      ...(scopes ? { scopes } : {}),
    },
  };
};

/** What a consent at this Company is, by where the User stands there now. */
export const consentAt = (connection: Connection, access: "read" | "write") =>
  consentKind(
    {
      account: !!connection.accountToken,
      lost: !!connection.accountUnavailable,
    },
    access,
  );

/**
 * The question before a consent at a Company, for a request or for none:
 * a sign-in, a sign-in again, change permission, or the access the
 * request needs, by what the User has there now. The scopes asked for are
 * the consent's, never named to the User: they are protocol words.
 */
export function signInQuestion(
  run: Run,
  connection: Connection,
  access: "read" | "write",
  catalog: readonly Nameable[],
  request?: string,
): Question {
  const name = companyName(connection);
  const language = languageOf(run);
  const words = { name, request: request ? quoted(request) : undefined };
  const spokenWords = { name, goOn: !!request };
  const kind = consentAt(connection, access);
  const text =
    kind === "signIn"
      ? say(language, "signInAsk", words)
      : kind === "again"
        ? say(language, "againAsk", words)
        : kind === "write"
          ? say(language, "writeAsk", words)
          : say(language, "accessAsk", words);
  const spoken =
    kind === "signIn"
      ? say(language, "signInAskSpoken", spokenWords)
      : kind === "again"
        ? say(language, "againAskSpoken", spokenWords)
        : kind === "write"
          ? say(language, "writeAskSpoken", spokenWords)
          : say(language, "accessAskSpoken", spokenWords);
  return {
    text,
    spoken,
    choices: [choice(run, signInAnswer(connection, access), catalog)],
  };
}

/**
 * After a sign-in or a second consent completes at a Company: the request
 * that waited for it, asked about again. Nothing is sent until the User
 * says yes; anything else drops it. Records the question, if there is one.
 */
export function askToResume(
  run: Run,
  connection: Connection,
  now = Date.now(),
) {
  const resume = connection.resume;
  if (!resume) return undefined;
  const profile = connection.company
    ? companyProfile(connection.company)
    : undefined;
  const granted = (connection.scopes ?? "").split(" ");
  if (
    resume.at + RESUME_MS < now ||
    !connection.accountToken ||
    (resume.access === "write" &&
      !canChange(profile, connection.scopes ?? "")) ||
    // The exact permissions it waited for, every one.
    resume.scopes?.some((s) => !granted.includes(s))
  ) {
    delete connection.resume;
    return undefined;
  }
  const name = companyName(connection);
  const origin = originOf(connection);
  const language = languageOf(run);
  // A read the User asked for goes on by itself: asking again whether to
  // read what they asked to read is one question too many. A change still
  // asks, though it ends in a proposal they approve.
  const read = !!resume.read;
  const words = { name, request: quoted(resume.asked) };
  const text = read
    ? say(language, "resumeReading", words)
    : say(language, "resumeAsk", words);
  const question: Question = {
    text,
    spoken: read
      ? spokenText(text, language)
      : say(language, "resumeAskSpoken", { name }),
    choices: [
      { label: say(language, "resumeButton"), answer: { resume: origin } },
    ],
  };
  run.asking = { resume: origin };
  // One question per request, and only the newest can be answered: an
  // earlier one about this request goes, one about another folds.
  const request = quoted(resume.asked);
  replaceGoOn(run, origin, request);
  // The User's own words, asked before this account was signed in. The
  // question is about the sign-in here, so it is kept as the account's:
  // signing out here, or losing the access, takes it away with the rest
  // (`forgetCompany`), and it no longer shows once it doesn't apply.
  recordAsked(run, connection, [origin], {
    ...question,
    goOn: {
      request,
      until: resume.at + RESUME_MS,
      // The client sends the answer itself, at once (`AgentMessage.goOn`).
      ...(read ? { auto: true as const } : {}),
    },
  });
  return question;
}

/** What answering the question did: an answer, a Direct Conversation, or go on. */
export type Answered =
  | { reply: Reply }
  | { direct: DirectAction; connection: Connection }
  | undefined;

/**
 * The User said yes to Iris's question whether to connect a Company: the
 * turn connects it (`chooseCompany`) and asks the request that waited
 * there, the User's own words of an earlier message.
 */
export function offered(
  turn: HeldTurn,
  offer: { company: string; name: string; asked: string },
) {
  turn.offer = offer;
}

/**
 * The User said no to looking at these Companies too: Iris doesn't ask
 * about them again in this conversation (`Run.notAlso`).
 */
export function saidNoTo(run: Run, origins: readonly string[]) {
  run.notAlso = [
    ...new Set([
      ...(run.notAlso ?? []),
      ...origins.map((o) => originOf({ url: o })),
    ]),
  ].slice(-16);
}

/** The one example of the demo's that is for two Companies at once. */
export const pairExample = (asked: string) =>
  demoExamplesFor(asked).some((example) => !!example.with);

/** The request that waited at a Company, now gone with the question. */
export function dropResume(run: Run, open: Asking | undefined) {
  if (open && "resume" in open) {
    const connection = connectionAt(run, open.resume);
    if (connection) delete connection.resume;
  }
}

/**
 * An answer of the agent's own, kept as the User's line and its answer.
 * `about` is the Company it is about; the model isn't told.
 */
export function says(
  turn: HeldTurn,
  about: Connection | undefined,
  text: string,
  said: string,
  extra: Record<string, unknown> = {},
  question?: Question,
): Answered {
  const run = turn.conversation;
  const full = question ? `${text} ${question.text}` : text;
  recordAsked(run, about, about?.accountToken ? [originOf(about)] : [], {
    said,
    text: full,
    ...(question ? { spoken: `${text} ${question.spoken}` } : {}),
    ...(question ? { choices: question.choices } : {}),
  });
  return {
    reply: ownAnswer(turn, full, question?.choices ?? [], {
      ...(question ? { spoken: `${text} ${question.spoken}` } : {}),
      ...extra,
    }),
  };
}

/** Goes on with the request that waited for the sign-in at a Company. */
export function resume(
  turn: HeldTurn,
  request: ChatRequest,
  company: string,
): Answered {
  const run = turn.conversation;
  const connection = connectionAt(run, company);
  const waited = connection?.resume;
  if (connection) delete connection.resume;
  if (!connection || !waited || waited.at + RESUME_MS < Date.now())
    return says(
      turn,
      connection,
      say(languageOf(run), "nothingToResume", {
        name: connection ? companyName(connection) : undefined,
      }),
      turn.message,
    );
  turn.asked = waited.asked;
  turn.typed = turn.message;
  if (!pairExample(waited.asked)) request.body.company = originOf(connection);
  return undefined;
}

/** §8.10: the User's answer to a Company's invitation to talk directly. */
export function invitation(
  turn: HeldTurn,
  company: string,
  accept: boolean,
): Answered {
  const run = turn.conversation;
  const connection = connectionAt(run, company);
  if (!connection || directState(connection).invitation === null)
    return says(
      turn,
      connection,
      say(languageOf(run), "invitationGone", {
        name: nameFor(run, originOf({ url: company })),
      }),
      turn.message,
    );
  return { direct: accept ? "accept" : "decline", connection };
}
