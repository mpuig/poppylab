/**
 * The agent's questions: the one that waits for the User's answer
 * (`Asking`) and the shape of each (`Question`), what the agent asks about
 * a Company before a consent and after one, and the answers that go on
 * with the request that waited there or with a Company's invitation.
 */
import { boundedScopes, consentFor, type Need } from "./account-needs";
import { canResume, currentResume, matchesResumeAnswer } from "./chat-resume";
import type { ProposalRef } from "./approval-question";
import type { ChatRequest } from "./chat-body";
import { ownAnswer, replaceRequest, type HeldTurn } from "./chat-turn";
import type { Nameable } from "./company-names";
import { choice, type Answer, type Choice } from "./company-commands";
import { companyName, connectionAt, nameFor, originOf } from "./connections";
import type { DirectAction } from "./conversations";
import { demoExamplesFor } from "./demo-examples";
import { directState } from "./direct-state";
import { accountsIn } from "./history-provenance";
import { languageOf } from "./language";
import { say } from "./lines";
import { consentKind } from "./pending";
import { modelTurns } from "./session-memory";
import { spokenText } from "./spoken";
import type { Connection, Run } from "./runtime";
import {
  earlierRequest,
  recordAsked,
  replaceGoOn,
  type ReadKind,
} from "./transcript";
import {
  continueLoginTask,
  RESUME_MS,
  keepWaitingRequest,
  isCurrentWaitingRequest,
  dropWaitingRequest,
  waitingRequest,
} from "./task-memory";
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
 *   model chose; the request waits in `Run.waiting`. Nothing asks it any
 *   more; one open from before is still answered.
 * - `connect`: connect this Company, one of the catalog's that the request
 *   looked like it was for, or that the User's words didn't name exactly,
 *   and go on with the request that waited (`asked`, "" for none). Asked
 *   once; any other message drops it.
 * - `correction`: whether to decline this proposal, which the User's
 *   words may no longer want: they ran a no into a request (`rest`), or
 *   the model would have declined it with no new terms in its place
 *   (none), or they declined it with no question open. A yes declines
 *   it, and goes on with `rest`; a no keeps it.
 * - `which_company`: which of these Companies the request that waits in
 *   `Run.waiting` is for, by origin; each has its button.
 */
export type Asking =
  | { approve: ProposalRef[]; which?: true }
  | { correction: { approve: ProposalRef; rest?: string } }
  | { signin: { company: string; access: "read" | "write" } }
  | { signout: string[] }
  | {
      resume: string;
      resumeId?: string;
      taskId?: string;
      waitingSince?: number;
    }
  | { invitation: string }
  | { retry: { asked: string; company?: string } }
  | {
      connect: {
        company: string;
        name: string;
        asked: string;
        offerId?: string;
      };
    }
  | { together: { at: string; also: string[] } }
  | { which_company: string[] };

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

export { RESUME_MS } from "./task-memory";

/** A Company button can consume only the request held for that choice.
 * The old `together` question offers the primary alone or the entire group
 * in order. A connected origin by itself is not an offer. */
export function companyChoiceState(
  run: Pick<Run, "asking" | "waiting" | "removing">,
  answer: Extract<Answer, { company: string } | { together: string[] }>,
): "current" | "absent" | "stale" {
  const open = run.asking;
  if (!open && !run.waiting && !run.removing) return "absent";
  if (!open || !run.waiting || run.removing) return "stale";
  if ("company" in answer) {
    const origin = originOf({ url: answer.company });
    if ("which_company" in open && open.which_company.includes(origin))
      return "current";
    return "together" in open && open.together.at === origin
      ? "current"
      : "stale";
  }
  if (!("together" in open)) return "stale";
  const offered = [...open.together.also, open.together.at];
  return offered.length === answer.together.length &&
    answer.together.every((url, i) => originOf({ url }) === offered[i])
    ? "current"
    : "stale";
}

/** The User's words, quoted in a sentence of the agent's. */
export const quoted = (request: string) => {
  const said = request.replace(/\s+/g, " ").trim();
  // A question or exclamation that opens with "¿" or "¡" keeps its close.
  const words = /[¿¡]/.test(said) ? said : said.replace(/[.!?]+$/, "");
  return words.length > 120 ? `${words.slice(0, 119)}…` : words;
};

/**
 * The request a consent at this Company is for, kept with it so the
 * agent can go on with it once the consent is given: the one place the
 * waiting request is set. It is always the User's own request, the one
 * that needed the access: never a yes, a no or a command. When `asked`
 * is one (`kind`: "sí" to the model's own question, as the reading found
 * it), it is the preceding request only if it is still in model context
 * (`earlierRequest`); with none, nothing waits.
 */
export function keepRequest(
  run: Run,
  connection: Connection,
  asked: string | undefined,
  consent: { access: "read" | "write"; scopes?: string[] | undefined },
  /** The request only reads (`Need.read`). */
  read = false,
  /** What `asked` is: the User's request, or an answer or a command. */
  kind: ReadKind = "request",
): string | undefined {
  const request = (
    kind === "request" ? asked : asked && earlierRequest(run)
  )?.trim();
  if (!request) return undefined;
  const kept = keepWaitingRequest(
    run,
    connection,
    {
      asked: request.slice(0, 2000),
      access: consent.access,
      at: Date.now(),
      // Each once and at most 16, as a sign-in's answer can carry them.
      ...(consent.scopes ? { scopes: boundedScopes(consent.scopes) } : {}),
      ...(read ? { read: true as const } : {}),
    },
    accountsIn(run, connection, modelTurns(run)),
  );
  return kept ? request : undefined;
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
  /** What `asked` is: the User's request, or an answer or a command. */
  kind: ReadKind = "request",
): Question | undefined {
  const made = needQuestion(run, connection, need, catalog, asked, named, kind);
  if (!made) return undefined;
  recordAsked(run, connection, made.accounts, {
    ...(said ? { said } : {}),
    ...made.question,
  });
  return made.question;
}

/**
 * Button-only sign-in prompt for Native turns: never persists `connection.resume`
 * via `keepRequest()` and never sets `run.asking`, so typed "yes" cannot start
 * OAuth and `canContinueRead(run)` stays true.
 */
export function signInButtonQuestion(
  run: Run,
  connection: Connection,
  need: Need,
  catalog: readonly Nameable[],
): Question | undefined {
  const consent = consentFor(connection, need);
  if (!consent) return undefined;
  const question = signInQuestion(run, connection, consent.access, catalog);
  recordAsked(
    run,
    connection,
    connection.accountToken && !connection.accountUnavailable
      ? [originOf(connection)]
      : [],
    question,
  );
  return question;
}

/**
 * The same, kept and asked but not yet recorded: the question, and the
 * accounts it goes with, for a caller that records it after the turn's
 * answer (`ask_account`, `chat-sign-in.ts`).
 */
export function needQuestion(
  run: Run,
  connection: Connection,
  need: Need,
  catalog: readonly Nameable[],
  asked: string | undefined,
  named?: { access: "read" | "write"; scopes?: string[] },
  kind: ReadKind = "request",
): { question: Question; accounts: string[] } | undefined {
  const consent = named ?? consentFor(connection, need);
  if (!consent) return undefined;
  // The request waits with this Company, to go on with once it's done.
  const request = keepRequest(
    run,
    connection,
    asked,
    consent,
    !!need.read,
    kind,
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
  return {
    question,
    accounts:
      connection.accountToken && !connection.accountUnavailable
        ? [originOf(connection)]
        : [],
  };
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
  run?: Run,
) => {
  const scopes =
    !run || waitingRequest(run, connection)
      ? askedScopes(connection, access)
      : undefined;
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
    choices: [choice(run, signInAnswer(connection, access, run), catalog)],
  };
}

/** A successful grant does not own the next conversational turn. An old
 * callback must neither consume a newer wait nor replace a different question.
 * Pending authorizations written before wait binding have no resumeId. */
export function finishSignInWait(
  run: Run,
  connection: Connection,
  pending: NonNullable<Connection["auth"]>,
) {
  const id = pending.resumeId;
  if (id === null || (id !== undefined && id !== connection.resume?.resumeId))
    return;
  const open = run.asking;
  const origin = originOf(connection);
  const related =
    !open ||
    ("signin" in open &&
      open.signin.company === origin &&
      open.signin.access === connection.resume?.access) ||
    ("resume" in open &&
      open.resume === origin &&
      open.resumeId === connection.resume?.resumeId);
  if (!related || run.removing || run.waiting) {
    // Do not retire a suspended task's wait when another task owns focus.
    if (waitingRequest(run, connection)) dropWaitingRequest(run, connection);
    return;
  }
  return askToResume(run, connection);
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
  const resume = waitingRequest(run, connection, now);
  if (!resume) return undefined;
  if (
    !canResume(connection, resume) ||
    !isCurrentWaitingRequest(run, connection, now)
  ) {
    dropWaitingRequest(run, connection);
    return undefined;
  }
  const name = companyName(connection);
  const origin = originOf(connection);
  const language = languageOf(run);
  // A read the User asked for goes on by itself: asking again whether to
  // read what they asked to read is one question too many. A change still
  // asks, though it ends in a proposal they approve.
  const read = !!resume.read;
  const resumeId = (resume.resumeId ??= crypto.randomUUID());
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
      {
        label: say(language, "resumeButton"),
        answer: { resume: origin, resumeId },
      },
    ],
  };
  run.asking = {
    resume: origin,
    resumeId,
    ...(resume.taskId
      ? { taskId: resume.taskId, waitingSince: resume.at }
      : {}),
  };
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
    if (connection) dropWaitingRequest(run, connection);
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
  open: Asking | undefined,
): Answered {
  const run = turn.conversation;
  const connection = connectionAt(run, company);
  const pressed = request.pressed;
  const current = currentResume(run, open);
  const waited =
    connection &&
    current?.connection === connection &&
    (!pressed || ("resume" in pressed && matchesResumeAnswer(open, pressed)))
      ? waitingRequest(run, connection)
      : undefined;
  if (!connection || !waited?.taskId)
    return says(
      turn,
      connection,
      say(languageOf(run), "nothingToResume", {
        name: connection ? companyName(connection) : undefined,
      }),
      turn.message,
    );
  dropWaitingRequest(run, connection);
  continueLoginTask(run, waited.taskId, waited.asked, waited.companies);
  turn.resumeCompanies = waited.companies;
  replaceRequest(turn, waited.asked, { show: turn.message });
  if (waited.companies.length === 1 && !pairExample(waited.asked))
    request.body.company = originOf(connection);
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
