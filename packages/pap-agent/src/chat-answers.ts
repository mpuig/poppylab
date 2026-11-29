/**
 * The agent asks, and the User can answer in words. Everything that waits
 * for the person (a proposal to approve, a sign-in, a request to go on
 * with after it, a Company's invitation, a message to try again) becomes
 * a question of the agent's own in the conversation, with its buttons as
 * quick replies, and the User's next message can answer it.
 *
 * The answer is read here, by fixed rules (`typed-answers.ts`), from the
 * User's own words and nothing else: never Company content, a tool's
 * result or a model's answer, and never a button's label. It is bound to
 * the question asked (`Run.asking`), at the revision it named, and only
 * the next message can answer it: any other drops the question, and the
 * proposal goes on waiting. This runs before any model is asked, and no
 * model ever sees an approval as something it can do.
 *
 * A decision goes through the account route's own handler (`actOn`), the
 * same one the card's button reaches: the same approver, the same check
 * of the terms, the same record.
 */
import { companyProfile } from "@poppy-lab/pap-core";
import { actOn } from "./account";
import { createSignInLink } from "./sign-in-links";
import { accountCommand } from "./account-command";
import { connectCommand } from "./connect-command";
import { consentFor, signsIn, takeNeed, type Need } from "./account-needs";
import { canChange, canRequestChanges } from "./account-permissions";
import {
  approvalQuestion,
  named,
  proposalName,
  whichQuestion,
  type ProposalRef,
} from "./approval-question";
import type { ChatRequest } from "./chat-body";
import { ownAnswer, type HeldTurn } from "./chat-turn";
import { answeredWith, type Nameable } from "./company-names";
import { choice, type Choice } from "./company-commands";
import {
  companyName,
  companyRef,
  connectionAt,
  nameFor,
  originOf,
} from "./connections";
import { companiesView } from "./conversation-view";
import type { DirectAction } from "./conversations";
import { demoExamplesFor } from "./demo-examples";
import { directState } from "./direct-state";
import { nameable } from "./company-catalog";
import { languageOf, type Language } from "./language";
import { say } from "./lines";
import { spokenText } from "./spoken";
import { operationAccounts } from "./operation-store";
import type { Connection, Operation, Run } from "./runtime";
import type { ShownOperation } from "./shown-operation";
import { recordAsked, recordOutcome, replaceGoOn } from "./transcript";
import {
  acknowledgement,
  readApproval,
  SAYS_CONNECT,
  SAYS_YES,
  saysOutcome,
  tryAgain,
  yesOrNo,
} from "./typed-answers";
import type { Caller, Reply } from "./web";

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
 * - `correction`: whether the User's words declined this proposal, and
 *   asked for `rest` instead; a yes declines it and goes on with `rest`.
 */
export type Asking =
  | { approve: ProposalRef[]; which?: true }
  | { correction: { approve: ProposalRef; rest: string } }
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

/** What a turn knew before it ran: its proposals, and its invitations. */
export type Before = { proposals: Set<string>; invited: Set<string> };

const keyOf = (connection: Connection, op: Operation) =>
  `${originOf(connection)} ${op.operation_id} ${op.revision}`;

/** The conversation's proposals and invitations, before a turn. */
export const before = (run: Run): Before => ({
  proposals: new Set(
    run.connections.flatMap((c) =>
      Object.values(c.operations ?? {}).map((op) => keyOf(c, op)),
    ),
  ),
  invited: new Set(
    run.connections
      .filter((c) => directState(c).invitation !== null)
      .map(originOf),
  ),
});

const live = (op: Operation, now = Date.now()) =>
  op.state === "proposed" && Date.parse(op.expires_at) > now;

/** The proposals that wait for the User, in the order they came. */
function waitingProposals(run: Run, now = Date.now()) {
  return run.connections
    .flatMap((connection) =>
      Object.values(connection.operations ?? {})
        .filter((op) => live(op, now))
        .map((op) => ({ connection, op })),
    )
    .sort((a, b) => (a.op.changed ?? 0) - (b.op.changed ?? 0));
}

/**
 * The proposals a turn brought that wait for the User: the ones the
 * agent's question after its answer asks about (`askAfter`).
 */
export const freshProposals = (run: Run, was: Before) =>
  waitingProposals(run)
    .filter(({ connection, op }) => !was.proposals.has(keyOf(connection, op)))
    .map(({ op }) => op);

const refOf = (connection: Connection, op: Operation): ProposalRef => ({
  company: originOf(connection),
  proposal: op.operation_id,
  revision: op.revision,
});

/** The Companies whose accounts could be in what a proposal says. */
const accountsOf = (connection: Connection, op: Operation) => [
  ...new Set([
    ...(connection.accountToken ? [originOf(connection)] : []),
    ...operationAccounts(connection, op.operation_id),
  ]),
];

/** The buttons for proposals: approve and decline each, at most eight. */
function decisionChoices(
  run: Run,
  waiting: ReadonlyArray<{ connection: Connection; op: Operation }>,
  catalog: readonly Nameable[],
) {
  return waiting
    .flatMap(({ connection, op }) => [
      choice(run, { approve: refOf(connection, op) }, catalog),
      choice(run, { decline: refOf(connection, op) }, catalog),
    ])
    .slice(0, 8);
}

/**
 * Asks about proposals that wait: `fresh` ones first, then the others.
 * Records the question, keeps what it named, and gives it for the answer.
 */
function askApproval(
  run: Run,
  fresh: ReadonlyArray<{ connection: Connection; op: Operation }>,
  others: ReadonlyArray<{ connection: Connection; op: Operation }>,
  catalog: readonly Nameable[],
  said?: string,
  lead?: string,
): Question | undefined {
  const all = [...fresh, ...others];
  const words = (list: ReadonlyArray<(typeof all)[number]>) =>
    list.map(({ connection, op }) => ({
      op,
      company: companyName(connection),
    }));
  const asked = approvalQuestion(
    words(fresh),
    words(others),
    Date.now(),
    languageOf(run),
  );
  if (!asked) return undefined;
  const question = {
    text: lead ? `${lead} ${asked.text}` : asked.text,
    spoken: lead ? `${lead} ${asked.spoken}` : asked.spoken,
    choices: decisionChoices(run, all, catalog),
    // The new ones arrived here; the others' cards are where they came.
    proposals: fresh.map(({ connection, op }) => refOf(connection, op)),
  };
  run.asking = {
    approve: all.map(({ connection, op }) => refOf(connection, op)),
    ...(all.length > 1 ? { which: true as const } : {}),
  };
  recordAsked(
    run,
    all[0]!.connection,
    [
      ...new Set(
        all.flatMap(({ connection, op }) => accountsOf(connection, op)),
      ),
    ],
    { said, ...question },
  );
  return question;
}

/** The User's words, quoted in a sentence of the agent's. */
const quoted = (request: string) => {
  const said = request.replace(/\s+/g, " ").trim();
  // A question or exclamation that opens with "¿" or "¡" keeps its close.
  const words = /[¿¡]/.test(said) ? said : said.replace(/[.!?]+$/, "");
  return words.length > 120 ? `${words.slice(0, 119)}…` : words;
};

/** A yes to a sign-in may say whom to be: "sí, como Elena". */
const PERSONA = { persona: true };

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
    ...(consent.scopes ? { scopes: consent.scopes } : {}),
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
    consent.scopes,
  );
  run.asking = {
    signin: { company: originOf(connection), access: consent.access },
  };
  recordAsked(
    run,
    connection,
    connection.accountToken ? [originOf(connection)] : [],
    { ...(said ? { said } : {}), ...question },
  );
  return question;
}

/**
 * The question before a consent at a Company, for a request or for none:
 * a sign-in, a sign-in again, change permission, or access to the exact
 * scopes named, by what the User has there now.
 */
function signInQuestion(
  run: Run,
  connection: Connection,
  access: "read" | "write",
  catalog: readonly Nameable[],
  request?: string,
  scopes?: readonly string[],
): Question {
  const name = companyName(connection);
  const language = languageOf(run);
  const words = { name, request: request ? quoted(request) : undefined };
  const spokenWords = { name, goOn: !!request };
  const kind = !connection.accountToken
    ? access === "write"
      ? "write"
      : "signIn"
    : connection.accountUnavailable
      ? "again"
      : access === "write"
        ? "write"
        : "access";
  const text =
    kind === "signIn"
      ? say(language, "signInAsk", words)
      : kind === "again"
        ? say(language, "againAsk", words)
        : kind === "write"
          ? say(language, "writeAsk", words)
          : say(language, "accessAsk", { ...words, scopes: scopes ?? [] });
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
    choices: [
      choice(
        run,
        { signin: { company: originOf(connection), access } },
        catalog,
      ),
    ],
  };
}

/**
 * What the agent asks once a turn has answered, if anything waits for the
 * User: a proposal the turn brought (with any that waited already), else
 * a sign-in or the change permission the turn stopped for, else a
 * Company's invitation to talk directly. `at` are the turn's Companies,
 * with the lines each wrote, the one it ended at last. The question is
 * kept with the conversation and given for the answer to carry.
 */
export function askAfter(
  turn: HeldTurn,
  was: Before,
  at: ReadonlyArray<{ connection: Connection }>,
): Question | undefined {
  const { conversation: run, catalog } = turn;
  const waiting = waitingProposals(run);
  const fresh = waiting.filter(
    ({ connection, op }) => !was.proposals.has(keyOf(connection, op)),
  );
  if (fresh.length)
    return askApproval(
      run,
      fresh,
      waiting.filter((w) => !fresh.includes(w)),
      catalog,
    );
  // What only the User can do at a Company, whichever tool learned of it
  // (`account-needs.ts`): the last Company the turn was at first.
  const needs = at.map(({ connection }) => ({
    connection,
    need: takeNeed(connection),
  }));
  for (const { connection, need } of needs.reverse()) {
    if (!need) continue;
    const question = askNeed(run, connection, need, catalog, turn.asked);
    if (question) return question;
  }
  for (const { connection } of [...at].reverse()) {
    if (
      directState(connection).invitation === null ||
      was.invited.has(originOf(connection))
    )
      continue;
    const name = companyName(connection);
    const origin = originOf(connection);
    const question = {
      text: say(languageOf(run), "invitationAsk", { name }),
      spoken: say(languageOf(run), "invitationAskSpoken", { name }),
      choices: [
        choice(run, { invitation: { company: origin, accept: true } }, catalog),
        choice(
          run,
          { invitation: { company: origin, accept: false } },
          catalog,
        ),
      ],
    };
    run.asking = { invitation: origin };
    recordAsked(
      run,
      connection,
      connection.accountToken ? [origin] : [],
      question,
    );
    return question;
  }
  return undefined;
}

/**
 * The proposals a turn that failed brought, asked about as any turn's
 * are: their terms are shown, with their cards and buttons, so none waits
 * that the User hasn't seen.
 */
export function askAboutBrought(
  turn: HeldTurn,
  was: Before,
): Question | undefined {
  const run = turn.conversation;
  const waiting = waitingProposals(run);
  const fresh = waiting.filter(
    ({ connection, op }) => !was.proposals.has(keyOf(connection, op)),
  );
  return fresh.length
    ? askApproval(
        run,
        fresh,
        waiting.filter((w) => !fresh.includes(w)),
        turn.catalog,
      )
    : undefined;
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
 * The User's answer to the agent's open question, by a button or in their
 * own words. `open` is the question, taken from the run as this message
 * came in. Answers the turn itself, turns it into a Direct Conversation
 * action, or lets it go on: with the request that waited, when the answer
 * was to go on or to try again, or as the message it is.
 */
export async function answerQuestion(
  turn: HeldTurn,
  request: ChatRequest,
  open: Asking | undefined,
  caller: Caller,
): Promise<Answered> {
  const { conversation: run, message } = turn;
  const { pressed, written, direct, body } = request;
  if (direct) {
    dropResume(run, open);
    return undefined;
  }
  // What the User said: their words, or the label of the button.
  const said = message;
  if (pressed) {
    if ("approve" in pressed)
      return decide(turn, caller, pressed.approve, "approve", said);
    if ("decline" in pressed)
      return decide(turn, caller, pressed.decline, "decline", said);
    if ("signin" in pressed)
      return openSignIn(turn, caller, pressed.signin, said);
    if ("signout" in pressed)
      return signOut(turn, caller, pressed.signout, said);
    if ("resume" in pressed) return resume(turn, request, pressed.resume);
    if ("invitation" in pressed)
      return invitation(
        turn,
        pressed.invitation.company,
        pressed.invitation.accept,
      );
    // The button for the chosen Company alone, to Iris asking whether to
    // look at others too: a no to those, for the conversation.
    if (
      "company" in pressed &&
      open &&
      "together" in open &&
      originOf({ url: pressed.company }) === originOf({ url: open.together.at })
    )
      saidNoTo(run, open.together.also);
    // The button of Iris's question whether to connect a Company: the
    // request that waited goes on there once it is connected.
    if (
      "connect" in pressed &&
      open &&
      "connect" in open &&
      originOf({ url: pressed.connect }) ===
        originOf({ url: open.connect.company })
    )
      offered(turn, open.connect);
    dropResume(run, open);
    return undefined;
  }
  // "sign out of Harborline", "request change permission", "dame acceso":
  // asked first, whatever question is open, unless the words are a yes to
  // the sign-in it asks about.
  if (
    body.companies === true &&
    !(
      open &&
      "signin" in open &&
      yesOrNo(written, SAYS_YES.signin, [], PERSONA)
    )
  ) {
    const command = accountCommand(
      written,
      run.connections.map((c) => nameable(c, turn.catalog)),
    );
    // "request change permission" while the agent asks for just that, at
    // that Company: an answer to its question, as a yes is.
    if (
      command &&
      open &&
      "signin" in open &&
      command.verb !== "signout" &&
      command.named.every(
        (n) => originOf(n) === originOf({ url: open.signin.company }),
      )
    )
      return openSignIn(turn, caller, open.signin, said);
    if (command) {
      dropResume(run, open);
      return accountWords(turn, command, said);
    }
  }
  const answered = await answerOpen(turn, request, open, caller, said);
  if (answered || turn.asked !== message) return answered;
  // "It was done", "it wasn't done": what the User found out about an
  // approval whose outcome is unknown (Operations v3 §7). Only with no
  // question of the agent's open: a reply is its question's first ("done"
  // to a sign-in is about the sign-in), and settling an outcome can't be
  // taken back. The card's buttons say it with no question about which.
  const outcome = open ? undefined : saysOutcome(written);
  if (outcome && unknownOutcomes(run).length)
    return settleInWords(turn, caller, outcome, said);
  // A decision in so many words on a proposal that waits, with no
  // question about it open: read the same way, before any model.
  const read = typedDecision(run, undefined, written, turn.catalog);
  if (read) return onDecision(turn, caller, read, said);
  // "ok", "gracias": with nothing waiting and no question just asked,
  // nothing for a model to do.
  const thanks = acknowledged(run, open, written);
  if (thanks)
    return says(
      turn,
      undefined,
      say(languageOf(run), "acknowledged", { thanks: thanks === "thanks" }),
      said,
    );
  return undefined;
}

/** The proposals a decision can be about, and their names to read it by. */
function decisionTargets(
  run: Run,
  refs: readonly ProposalRef[],
  catalog: readonly Nameable[],
) {
  return refs.map((ref) => {
    const connection = connectionAt(run, ref.company);
    const op = connection?.operations?.[ref.proposal];
    const names = connection
      ? (() => {
          const n = nameable(connection, catalog);
          return [n.name, n.alias ?? "", ...(n.words ?? [])].filter(Boolean);
        })()
      : [nameFor(run, originOf({ url: ref.company }))];
    return {
      ref,
      connection,
      op,
      named: op ? named(op, names) : { names, noun: "change" },
    };
  });
}

/**
 * The User's words as a decision on a proposal: on the ones the open
 * question named, or, with none open, on every one that waits, when the
 * words decide in so many words and point at one (`readApproval`).
 */
function typedDecision(
  run: Run,
  open: Extract<Asking, { approve: unknown }> | undefined,
  written: string,
  catalog: readonly Nameable[],
) {
  const refs =
    open?.approve ??
    waitingProposals(run).map(({ connection, op }) => refOf(connection, op));
  if (!refs.length) return undefined;
  const targets = decisionTargets(run, refs, catalog);
  const read = readApproval(
    written,
    targets.map((t) => t.named),
    open ? !!open.which : refs.length > 1,
    { unasked: !open },
  );
  return read ? { read, targets, refs, unasked: !open } : undefined;
}

/**
 * Whether the User was shown this revision of a proposal: a question of
 * the agent's brought its card, or asked about it with its buttons. Only
 * a revision they saw can be approved in words with no question open
 * (Operations v3 §5: the terms are shown before an approval).
 */
function shownToUser(run: Run, ref: ProposalRef) {
  const same = (r: unknown) =>
    !!r &&
    typeof r === "object" &&
    "company" in r &&
    "proposal" in r &&
    "revision" in r &&
    originOf({ url: String(r.company) }) === originOf({ url: ref.company }) &&
    r.proposal === ref.proposal &&
    r.revision === ref.revision;
  return (run.transcript ?? []).some(
    (entry) =>
      entry.proposals?.some(same) ||
      entry.choices?.some((c) =>
        same("approve" in c.answer ? c.answer.approve : undefined),
      ),
  );
}

/** What a decision read from the User's words does. */
async function onDecision(
  turn: HeldTurn,
  caller: Caller,
  {
    read,
    targets,
    refs,
    unasked,
  }: NonNullable<ReturnType<typeof typedDecision>>,
  said: string,
): Promise<Answered> {
  const run = turn.conversation;
  // An approval, with no question open, of terms the User never saw:
  // they are shown now, and asked about, and nothing is approved.
  const target = "decision" in read ? targets[read.picked] : undefined;
  if (
    unasked &&
    target?.connection &&
    target.op &&
    "decision" in read &&
    read.decision === "approve" &&
    !shownToUser(run, target.ref)
  ) {
    const { connection, op } = target;
    const question = askApproval(
      run,
      [{ connection, op }],
      waitingProposals(run).filter((w) => w.op !== op),
      turn.catalog,
      said,
    )!;
    return {
      reply: ownAnswer(turn, question.text, question.choices, {
        spoken: question.spoken,
        proposals: question.proposals,
      }),
    };
  }
  if ("unclear" in read) {
    // An answer, but not which: asked again, naming each.
    const listedOnes = targets.flatMap((a) =>
      a.connection && a.op ? [{ connection: a.connection, op: a.op }] : [],
    );
    const again = whichQuestion(
      listedOnes.map(({ connection, op }) => ({
        op,
        company: companyName(connection),
      })),
      read.unclear,
      languageOf(run),
    );
    const question = {
      ...again,
      choices: decisionChoices(run, listedOnes, turn.catalog),
    };
    run.asking = { approve: [...refs], which: true };
    recordAsked(
      run,
      listedOnes[0]?.connection,
      [
        ...new Set(
          listedOnes.flatMap(({ connection, op }) =>
            accountsOf(connection, op),
          ),
        ),
      ],
      { said, ...question },
    );
    return {
      reply: ownAnswer(turn, question.text, question.choices, {
        spoken: question.spoken,
      }),
    };
  }
  if ("unsure" in read) {
    // A pause, or a no run into a request: asked once, never guessed.
    const { ref, connection, op } = targets[read.picked]!;
    const name = connection
      ? companyName(connection)
      : nameFor(run, originOf({ url: ref.company }));
    const language = languageOf(run);
    const what = op
      ? proposalName(op, name, language)
      : say(language, "proposalAt", { name });
    const text = say(language, "correctionAsk", { what, request: read.rest });
    run.asking = { correction: { approve: ref, rest: read.rest } };
    recordAsked(
      run,
      connection,
      connection && op ? accountsOf(connection, op) : [],
      {
        said,
        text,
      },
    );
    return { reply: ownAnswer(turn, text) };
  }
  return decide(
    turn,
    caller,
    targets[read.picked]!.ref,
    read.decision,
    said,
    true,
    read.rest,
  );
}

/**
 * "ok", "thanks", with no question open, nothing waiting for the User
 * and no question in the agent's last words: the kind of
 * acknowledgement, or nothing.
 */
function acknowledged(run: Run, open: Asking | undefined, written: string) {
  if (open || waitingProposals(run).length) return undefined;
  if (run.connections.some((c) => c.resume)) return undefined;
  // A question anywhere in the agent's last words ("¿Lo miro? Dime cuál.")
  // is answered by the model, which asked it.
  const last = run.transcript?.at(-1);
  if (last?.role === "assistant" && /[?？¿]/.test(last.content))
    return undefined;
  return acknowledgement(written);
}

/** The User's words as an answer to the agent's open question, if they are one. */
async function answerOpen(
  turn: HeldTurn,
  request: ChatRequest,
  open: Asking | undefined,
  caller: Caller,
  said: string,
): Promise<Answered> {
  const { conversation: run } = turn;
  const { written, body } = request;
  if (open && "approve" in open) {
    const read = typedDecision(run, open, written, turn.catalog);
    return read ? onDecision(turn, caller, read, said) : undefined;
  }
  if (open && "correction" in open) {
    // A plain yes or no: "approve" would answer the proposal, not this.
    const answer = yesOrNo(written);
    const { approve: ref, rest } = open.correction;
    if (answer === "yes")
      return decide(turn, caller, ref, "decline", said, true, rest);
    if (answer !== "no") return undefined;
    const connection = connectionAt(run, ref.company);
    const op = connection?.operations?.[ref.proposal];
    if (!connection || !op || !live(op) || op.revision !== ref.revision)
      return decide(turn, caller, ref, "decline", said, true);
    const kept = say(languageOf(run), "correctionKept", {
      what: proposalName(op, companyName(connection), languageOf(run)),
    });
    const question = askApproval(
      run,
      [],
      [{ connection, op }],
      turn.catalog,
      said,
      kept,
    )!;
    return {
      reply: ownAnswer(turn, question.text, question.choices, {
        spoken: question.spoken,
      }),
    };
  }
  if (open && "signin" in open) {
    const answer = yesOrNo(written, SAYS_YES.signin, [], PERSONA);
    if (answer === "yes") return openSignIn(turn, caller, open.signin, said);
    if (answer === "no") {
      const connection = connectionAt(run, open.signin.company);
      const waited = connection?.resume?.asked;
      if (connection) delete connection.resume;
      const name = nameFor(run, originOf({ url: open.signin.company }));
      const words = { name, waited: waited ? quoted(waited) : undefined };
      return says(
        turn,
        connection,
        open.signin.access === "read"
          ? say(languageOf(run), "stayedSignedOut", words)
          : say(languageOf(run), "accessUnchanged", words),
        said,
      );
    }
    return undefined;
  }
  if (open && "signout" in open) {
    const answer = yesOrNo(written, SAYS_YES.signout);
    const companies = open.signout.flatMap((origin) => {
      const c = connectionAt(run, origin);
      return c ? [c] : [];
    });
    if (answer === "yes" && companies.length === 1)
      return signOut(turn, caller, originOf(companies[0]!), said);
    if (answer === "no")
      return says(
        turn,
        undefined,
        say(languageOf(run), "stayedSignedIn", {
          names: companies.map(companyName),
        }),
        said,
      );
    const picked = answeredWith(
      written,
      companies.map((c) => nameable(c, turn.catalog)),
    );
    if (companies.length > 1 && picked.length === 1)
      return signOut(turn, caller, originOf(picked[0]!), said);
    return undefined;
  }
  if (open && "resume" in open) {
    const answer = yesOrNo(written, SAYS_YES.resume);
    if (answer === "yes") return resume(turn, request, open.resume);
    const connection = connectionAt(run, open.resume);
    const waited = connection?.resume?.asked;
    if (connection) delete connection.resume;
    if (answer === "no")
      return says(
        turn,
        undefined,
        say(languageOf(run), "didntResume", {
          name: nameFor(run, originOf({ url: open.resume })),
          waited: waited ? quoted(waited) : undefined,
        }),
        said,
      );
    return undefined;
  }
  if (open && "invitation" in open) {
    const answer = yesOrNo(written, SAYS_YES.invitation);
    if (answer) return invitation(turn, open.invitation, answer === "yes");
    return undefined;
  }
  if (open && "together" in open) {
    // "sí": there too; "no": only where the model chose. Any other words
    // drop the question, and the request with it (`chooseCompany`).
    const answer = yesOrNo(written);
    if (answer === "yes")
      turn.together = [...open.together.also, open.together.at];
    if (answer === "no") {
      turn.together = [open.together.at];
      saidNoTo(run, open.together.also);
    }
    return undefined;
  }
  if (open && "connect" in open) {
    const answer = yesOrNo(written, SAYS_CONNECT);
    if (answer === "yes") offered(turn, open.connect);
    // "No" to one that isn't connected: nothing is connected, and said so.
    if (answer === "no" && !connectionAt(run, open.connect.company))
      return says(
        turn,
        undefined,
        [
          say(languageOf(run), "notConnectedThen", {
            names: [open.connect.name],
          }),
          ...(open.connect.asked ? [say(languageOf(run), "restDropped")] : []),
        ].join(" "),
        said,
      );
    return undefined;
  }
  if (open && "retry" in open) {
    if (!tryAgain(written)) return undefined;
    turn.asked = open.retry.asked;
    turn.typed = said;
    const company = open.retry.company;
    if (company && connectionAt(run, company) && !pairExample(turn.asked))
      body.company = company;
    return undefined;
  }
  return undefined;
}

/**
 * The User said yes to Iris's question whether to connect a Company: the
 * turn connects it (`chooseCompany`) and asks the request that waited
 * there, the User's own words of an earlier message.
 */
function offered(
  turn: HeldTurn,
  offer: { company: string; name: string; asked: string },
) {
  turn.offer = offer;
}

/**
 * The User said no to looking at these Companies too: Iris doesn't ask
 * about them again in this conversation (`Run.notAlso`).
 */
function saidNoTo(run: Run, origins: readonly string[]) {
  run.notAlso = [
    ...new Set([
      ...(run.notAlso ?? []),
      ...origins.map((o) => originOf({ url: o })),
    ]),
  ].slice(-16);
}

/** The one example of the demo's that is for two Companies at once. */
const pairExample = (asked: string) =>
  demoExamplesFor(asked).some((example) => !!example.with);

/** The request that waited at a Company, now gone with the question. */
function dropResume(run: Run, open: Asking | undefined) {
  if (open && "resume" in open) {
    const connection = connectionAt(run, open.resume);
    if (connection) delete connection.resume;
  }
}

/**
 * An answer of the agent's own, kept as the User's line and its answer.
 * `about` is the Company it is about; the model isn't told.
 */
function says(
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

/**
 * The approvals sent whose outcome is unknown, at any of the
 * conversation's Companies: the Company the page has selected says
 * nothing of which one the User's words are about.
 */
function unknownOutcomes(run: Run) {
  return run.connections.flatMap((connection) =>
    Object.values(connection.operations ?? {})
      .filter((op) => op.state === "uncertain")
      .map((op) => ({ connection, op })),
  );
}

/** How many unknown outcomes the answer to ambiguous words names. */
const NAMED_OUTCOMES = 3;

/**
 * The User says what they found out about an approval whose outcome was
 * unknown: through the account route's own handler (`settle`), as the
 * card's buttons. With more than one such approval, a bare "it was done"
 * doesn't say which, so nothing is recorded: the answer names them and
 * asks which change it was. The User's next words, which name it, go to
 * the model, which records it with its own tool (`outcome-tool.ts`).
 */
async function settleInWords(
  turn: HeldTurn,
  caller: Caller,
  outcome: "done" | "not_done",
  said: string,
): Promise<Answered> {
  const run = turn.conversation;
  const language = languageOf(run);
  const unknown = unknownOutcomes(run);
  if (unknown.length !== 1)
    return says(
      turn,
      undefined,
      say(language, "whichOutcome", {
        count: unknown.length,
        names: unknown
          .slice(0, NAMED_OUTCOMES)
          .map(({ connection, op }) =>
            proposalName(op, companyName(connection), language),
          ),
      }),
      said,
    );
  const { connection, op } = unknown[0]!;
  const name = companyName(connection);
  const what = proposalName(op, name, language);
  const answer = await actOn(
    run,
    connection,
    {
      action: "settle",
      company: connection.url,
      id: op.operation_id,
      revision: op.revision,
      outcome,
    },
    caller,
  );
  const result = (answer.body ?? {}) as { trace?: string[]; error?: unknown };
  const trace = result.trace ?? [];
  const from = companyRef(run, originOf(connection));
  const text =
    answer.status === 200
      ? say(
          language,
          outcome === "done" ? "outcomeSaidDone" : "outcomeSaidNotDone",
          { what, name },
        )
      : typeof result.error === "string"
        ? result.error
        : say(language, "chatFailed");
  return says(turn, connection, text, said, {
    trace,
    traces: [{ from, trace }],
    ...companiesView(run),
  });
}

/**
 * The User's decision on one proposal, at the revision the question
 * named: through the account route's own handler, as the card's button.
 */
async function decide(
  turn: HeldTurn,
  caller: Caller,
  ref: ProposalRef,
  decision: "approve" | "decline",
  said: string,
  /** The User answered in their own words, not with a button. */
  typed = false,
  /**
   * What the User asked for besides, after declining ("no, only this
   * week"): once the proposal no longer waits, the turn goes on with it,
   * as a new request, after the agent's line about the decline.
   */
  then?: string,
): Promise<Answered> {
  const run = turn.conversation;
  const connection = connectionAt(run, ref.company);
  const op = connection?.operations?.[ref.proposal];
  const name = connection
    ? companyName(connection)
    : nameFor(run, originOf({ url: ref.company }));
  const language = languageOf(run);
  const what = op
    ? proposalName(op, name, language)
    : say(language, "proposalAt", { name });
  const done = { approve: decision === "approve" };
  const accounts = connection && op ? accountsOf(connection, op) : [];
  // The decline said first, as the agent's own line, and then the rest.
  const goOn = (text: string, trace: readonly string[] = []) => {
    recordAsked(run, connection, accounts, { said, text });
    // The model, asked the rest, knows the proposal no longer waits.
    if (connection && op?.state === "declined")
      recordOutcome(
        run,
        connection,
        op,
        "declined",
        `(The user declined ${proposalName(op, name)}. Nothing was done, and it no longer waits.)`,
      );
    const { scope } = turn;
    scope.trace.push(...trace);
    scope.did.before = scope.did.before ? `${scope.did.before} ${text}` : text;
    turn.asked = then!;
    turn.typed = null;
    return undefined;
  };
  const record = (text: string, extra: Record<string, unknown> = {}) => {
    if (then && decision === "decline") return goOn(text);
    recordAsked(run, connection, accounts, { said, text });
    return { reply: ownAnswer(turn, text, [], extra) };
  };
  if (!connection || !op)
    return record(say(language, "proposalGone", { what, ...done }));
  // What the User asked for besides, when it can't go on now: said, so
  // it is never dropped without a word.
  const notAsked = then
    ? ` ${say(language, "restNotAsked", { request: quoted(then) })}`
    : "";
  // Terms other than the ones asked about: never approved for the User.
  if (op.revision !== ref.revision) {
    const changed = `${say(language, "termsChanged", { name, ...done })}${notAsked}`;
    if (live(op)) {
      const question = askApproval(
        run,
        [{ connection, op }],
        waitingProposals(run).filter((w) => w.op !== op),
        turn.catalog,
        said,
        changed,
      )!;
      return {
        reply: ownAnswer(turn, question.text, question.choices, {
          spoken: question.spoken,
          proposals: question.proposals,
        }),
      };
    }
    return record(changed);
  }
  if (op.state !== "proposed" || (decision === "decline" && !live(op)))
    return record(settled(op, what, name, done.approve, language));
  const answer = await actOn(
    run,
    connection,
    {
      action: decision,
      company: ref.company,
      id: ref.proposal,
      revision: ref.revision,
      // The approval says how the User gave it; nothing else differs.
      ...(typed ? { input: "typed" } : {}),
    },
    caller,
  );
  const result = (answer.body ?? {}) as {
    operation?: ShownOperation;
    code?: string;
    error?: unknown;
    trace?: string[];
    history?: unknown;
    log?: unknown;
  };
  const from = companyRef(run, originOf(connection));
  const trace = result.trace ?? [];
  const extra = {
    trace,
    // The lines are the Company's, though the words are the agent's.
    traces: [{ from, trace }],
    ...companiesView(run),
    ...(result.history !== undefined ? { history: result.history } : {}),
    ...(result.log !== undefined ? { log: result.log } : {}),
  };
  const now = result.operation ?? op;
  const text =
    answer.status === 200 && now.state === "succeeded"
      ? say(language, "performed", { what, name })
      : answer.status === 200 && result.code === "approval_declined"
        ? say(language, "approvalRefused", { name })
        : answer.status === 200 && now.state === "declined"
          ? say(language, "declined", { name })
          : typeof result.error === "string" && result.error
            ? result.error
            : say(language, "notSent", { name, ...done });
  // New terms in answer to the approval: asked about, as any proposal is.
  const next =
    result.code === "terms_changed" && result.operation
      ? connection.operations?.[result.operation.operation_id]
      : undefined;
  if (next && live(next)) {
    const question = askApproval(
      run,
      [{ connection, op: next }],
      waitingProposals(run).filter((w) => w.op !== next),
      turn.catalog,
      said,
      text,
    )!;
    return {
      reply: ownAnswer(turn, question.text, question.choices, {
        ...extra,
        spoken: question.spoken,
        proposals: question.proposals,
      }),
    };
  }
  // Once decided, what else waits is asked about; after a refusal the
  // card and these words say what to do, and nothing else is asked.
  if (answer.status !== 200) {
    recordAsked(run, connection, accounts, { said, text: text + notAsked });
    return { reply: ownAnswer(turn, text + notAsked, [], extra) };
  }
  if (then && now.state === "declined") return goOn(text, trace);
  return remaining(turn, connection, accounts, said, text, extra, op);
}

/** After one decision: what else the question named and still waits. */
function remaining(
  turn: HeldTurn,
  connection: Connection,
  accounts: string[],
  said: string,
  text: string,
  extra: Record<string, unknown>,
  decided: Operation,
): Answered {
  const run = turn.conversation;
  const left = waitingProposals(run).filter((w) => w.op !== decided);
  if (!left.length) {
    recordAsked(run, connection, accounts, { said, text });
    return { reply: ownAnswer(turn, text, [], extra) };
  }
  const language = languageOf(run);
  const names = left.map(({ connection: c, op }) =>
    proposalName(op, companyName(c), language),
  );
  const follow =
    left.length === 1
      ? say(language, "stillWaitsOne", { what: names[0]! })
      : say(language, "stillWaitMany", { names });
  const question = {
    text: `${text} ${follow}`,
    spoken: spokenText(`${text} ${follow}`, language),
    choices: decisionChoices(run, left, turn.catalog),
  };
  run.asking = {
    approve: left.map(({ connection: c, op }) => refOf(c, op)),
    ...(left.length > 1 ? { which: true as const } : {}),
  };
  recordAsked(
    run,
    connection,
    [
      ...new Set([
        ...accounts,
        ...left.flatMap(({ connection: c, op }) => accountsOf(c, op)),
      ]),
    ],
    { said, ...question },
  );
  return {
    reply: ownAnswer(turn, question.text, question.choices, {
      ...extra,
    }),
  };
}

/** Why a proposal takes no answer any more, in the agent's words. */
function settled(
  op: Operation,
  what: string,
  name: string,
  approve: boolean,
  language: Language,
) {
  switch (op.state) {
    case "succeeded":
      return say(language, "alreadyApproved", {
        what,
        name,
        byAgent: op.approvedBy?.approver === "agent",
      });
    case "declined":
      return say(language, "alreadyDeclined", { what, name });
    case "uncertain":
      return say(language, "outcomeUnknown", { what, name });
    case "proposed":
    case "expired":
      return say(language, "expired", { what, approve });
    default:
      return say(language, "noLongerWaits", { what, approve });
  }
}

/**
 * "Yes" to a sign-in, typed or with its button: the sign-in starts here,
 * through the account route's own handler, as the button's does. The
 * answer carries the Company's page (`signIn`) for the User's browser or
 * app to open at once: only it can, and the agent never sees a password.
 * The question stays open, with its button, should the page not open.
 */
async function openSignIn(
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
    choice(
      run,
      { signin: { company: origin, access: asked.access } },
      turn.catalog,
    ),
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

/** Signs out at one Company, through the account route's own handler. */
async function signOut(
  turn: HeldTurn,
  caller: Caller,
  company: string,
  said: string,
): Promise<Answered> {
  const run = turn.conversation;
  const connection = connectionAt(run, company);
  const name = connection
    ? companyName(connection)
    : nameFor(run, originOf({ url: company }));
  const language = languageOf(run);
  if (!connection?.accountToken)
    return says(
      turn,
      undefined,
      say(language, "notSignedIn", { names: [name] }),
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
  // What the conversation shows after the sign-out comes first, then this.
  return says(turn, undefined, text, said, {
    trace,
    traces: [{ from, trace }],
    ...companiesView(run),
    ...(result.history !== undefined ? { history: result.history } : {}),
    ...(result.log !== undefined ? { log: result.log } : {}),
  });
}

/** Goes on with the request that waited for the sign-in at a Company. */
function resume(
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
function invitation(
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

/** "sign out of Harborline", "sign in to Lantern": the agent asks first. */
function accountWords(
  turn: HeldTurn,
  command: NonNullable<ReturnType<typeof accountCommand>>,
  said: string,
): Answered {
  const run = turn.conversation;
  const catalog = turn.catalog;
  const language = languageOf(run);
  const named = command.named.flatMap((n) => {
    const c = connectionAt(run, n.url);
    return c ? [c] : [];
  });
  if (command.verb === "write" || command.verb === "access")
    return accessWords(turn, command.verb, named, said);
  if (command.verb === "signout") {
    const signedIn = (named.length ? named : run.connections).filter(
      (c) => c.accountToken,
    );
    if (!signedIn.length)
      return says(
        turn,
        undefined,
        named.length
          ? say(language, "notSignedIn", { names: named.map(companyName) })
          : say(language, "notSignedInAnywhere"),
        said,
      );
    if (signedIn.length > 1) {
      const question = {
        text: say(language, "whichSignOut", {
          names: signedIn.map(companyName),
        }),
        spoken: "",
        choices: signedIn.map((c) =>
          choice(run, { signout: originOf(c) }, catalog),
        ),
      };
      question.spoken = question.text;
      run.asking = { signout: signedIn.map(originOf) };
      recordAsked(run, undefined, [], { said, ...question });
      return { reply: ownAnswer(turn, question.text, question.choices) };
    }
    const connection = signedIn[0]!;
    const name = companyName(connection);
    const question = {
      text: say(language, "signOutAsk", { name }),
      spoken: say(language, "signOutAskSpoken", { name }),
      choices: [choice(run, { signout: originOf(connection) }, catalog)],
    };
    run.asking = { signout: [originOf(connection)] };
    recordAsked(run, undefined, [], { said, ...question });
    return {
      reply: ownAnswer(turn, question.text, question.choices, {
        spoken: question.spoken,
      }),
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
    return says(
      turn,
      undefined,
      named.length
        ? say(language, "noSignInOffered", { names: named.map(companyName) })
        : run.connections.length
          ? say(language, "nothingToSignIn")
          : say(language, "noCompanyYet"),
      said,
    );
  if (targets.length > 1) {
    const question = {
      text: say(language, "whichSignIn", { names: targets.map(companyName) }),
      choices: targets.map((c) =>
        choice(
          run,
          { signin: { company: originOf(c), access: "read" } },
          catalog,
        ),
      ),
    };
    recordAsked(run, undefined, [], { said, ...question });
    return { reply: ownAnswer(turn, question.text, question.choices) };
  }
  const connection = targets[0]!;
  const signedIn = !!connection.accountToken && !connection.accountUnavailable;
  const more =
    signedIn &&
    canRequestChanges(
      companyProfile(connection.company!),
      connection.scopes ?? "",
    );
  if (signedIn && !more)
    return says(
      turn,
      connection,
      say(language, "alreadySignedIn", { name: companyName(connection) }),
      said,
    );
  const access = more ? "write" : "read";
  const question = signInQuestion(run, connection, access, catalog);
  run.asking = { signin: { company: originOf(connection), access } };
  recordAsked(run, connection, signedIn ? [originOf(connection)] : [], {
    said,
    ...question,
  });
  return {
    reply: ownAnswer(turn, question.text, question.choices, {
      spoken: question.spoken,
    }),
  };
}

/**
 * "request change permission", "pide permiso para hacer cambios", "dame
 * acceso a mis transacciones": the same ask as a tool's need would give
 * (`askNeed`), for the Company the words name or the one there is. A
 * request that waits at a Company for something only the User can do is
 * asked about again, with what it waited for.
 */
function accessWords(
  turn: HeldTurn,
  verb: "write" | "access",
  named: Connection[],
  said: string,
): Answered {
  const run = turn.conversation;
  const { catalog } = turn;
  const language = languageOf(run);
  const reply = (question: Question) => ({
    reply: ownAnswer(turn, question.text, question.choices, {
      spoken: question.spoken,
    }),
  });
  const pool = (named.length ? named : run.connections).filter(signsIn);
  if (!pool.length)
    return says(
      turn,
      undefined,
      named.length
        ? say(language, "noSignInOffered", { names: named.map(companyName) })
        : run.connections.length
          ? say(language, "nothingToSignIn")
          : say(language, "noCompanyYet"),
      said,
    );
  const now = Date.now();
  const waiting = pool.filter(
    (c) =>
      c.resume &&
      c.resume.at + RESUME_MS > now &&
      (verb === "access" || c.resume.access === "write"),
  );
  if (waiting.length === 1) {
    const c = waiting[0]!;
    const waited = c.resume!;
    const need: Need = !c.accountToken
      ? { kind: "signin" }
      : c.accountUnavailable
        ? { kind: "again" }
        : { kind: "scopes", scopes: waited.scopes ?? [] };
    if (waited.read) need.read = true;
    const question = askNeed(run, c, need, catalog, waited.asked, said, {
      access: waited.access,
      ...(waited.scopes ? { scopes: waited.scopes } : {}),
    });
    if (question) return reply(question);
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
    return says(
      turn,
      c,
      verb === "access"
        ? say(language, "alreadySignedIn", { name })
        : canChange(profileOf(c), c.scopes ?? "")
          ? say(language, "canChangeAlready", { name })
          : say(language, "noChangePermission", { name }),
      said,
    );
  }
  if (targets.length > 1) {
    const question = {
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
    };
    recordAsked(run, undefined, [], { said, ...question });
    return { reply: ownAnswer(turn, question.text, question.choices) };
  }
  const { c, consent } = targets[0]!;
  const question = askNeed(
    run,
    c,
    lost(c) ? { kind: "again" } : { kind: "scopes", scopes: [] },
    catalog,
    undefined,
    said,
    consent,
  )!;
  return reply(question);
}

/**
 * Whether the message can be answered with no model: a button that does
 * something itself, an answer to the open question, one of the agent's
 * own commands, or one of demo mode's scripted examples, sent by its
 * button. Such a turn takes no free-model turn and waits for no browser
 * check.
 */
export function withoutModel(
  run: Run,
  request: ChatRequest,
  open: Asking | undefined,
  catalog: readonly Nameable[],
  commands: (message: string) => boolean,
) {
  const { pressed, written } = request;
  if (pressed)
    return (
      !("company" in pressed) &&
      !("together" in pressed) &&
      !("resume" in pressed)
    );
  // Only an example's button runs its script: the same words typed are
  // for the selected model.
  if (request.example && demoExamplesFor(written).length) return true;
  // One of the agent's own commands, whatever question is open.
  if (
    accountCommand(
      written,
      run.connections.map((c) => nameable(c, catalog)),
    )
  )
    return true;
  // A decision, unless the User asked for more besides: that goes on to
  // the model once the decision is made.
  const decided = (d: ReturnType<typeof typedDecision>) =>
    !!d && !("decision" in d.read && d.read.rest);
  if (open && "approve" in open)
    return decided(typedDecision(run, open, written, catalog));
  if (open && "correction" in open) return yesOrNo(written) === "no";
  if (open && ("signin" in open || "signout" in open || "invitation" in open))
    if (
      yesOrNo(written, Object.values(SAYS_YES).flat(), [], {
        persona: "signin" in open,
      })
    )
      return true;
  if (open && "resume" in open && yesOrNo(written) === "no") return true;
  // Whether to connect a Company that isn't connected: a no, or a yes with
  // no request waiting, needs no model.
  if (open && "connect" in open && !connectionAt(run, open.connect.company)) {
    const answer = yesOrNo(written, SAYS_CONNECT);
    if (answer === "no" || (answer === "yes" && !open.connect.asked))
      return true;
  }
  if (decided(typedDecision(run, undefined, written, catalog))) return true;
  if (acknowledged(run, open, written)) return true;
  return commands(written);
}
