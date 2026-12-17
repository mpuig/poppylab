/**
 * The agent asks, and the User can answer in words. Everything that waits
 * for the person (a proposal to approve, a sign-in, a request to go on
 * with after it, a Company's invitation, which Company a request is for,
 * a message to try again) becomes a question of the agent's own in the
 * conversation, with its buttons as quick replies, and the User's next
 * message can answer it.
 *
 * A typed answer is read by the conversation's model, in the reading of
 * the User's message (`message-reading.ts`): which of the question's
 * options it picks, by the agent's own ids, and what else it asks for.
 * The agent's code then guards what it does with it, by structure alone:
 * only the User's own typed message counts, never Company content, a
 * tool's result, a model's answer or a button's label; only an option of
 * the question that is open, which only the next message can answer; a
 * proposal only at the revision the question named; a decisive option
 * only with the User's own words for it (`because`), never from a message
 * that asks ("?"), and, but for a decline, never with anything else to do
 * besides: the rest is asked, and the question again after it. A decline
 * goes ahead with words besides, since declining moves nothing, and the
 * rest is asked after it. A proposal that is one of
 * several the question named is asked about alone before words decide
 * it. When the reading can't be taken, nothing is decided: a question
 * about an approval, a sign-out or a removal is asked again, with its
 * buttons, and the message waits to go on once it is answered.
 * With no model (demo mode), nothing typed is read: a question is
 * answered by its buttons.
 *
 * A decision goes through the account route's own handler (`actOn`), the
 * same one the card's button reaches: the same approver, the same check
 * of the terms, the same record.
 *
 * This module asks the question after a turn and sends the answer on to
 * the module that handles it: decisions (`chat-decisions.ts`), unknown
 * outcomes (`chat-outcomes.ts`), the agent's questions
 * (`chat-questions.ts`) and sign-in and account words (`chat-sign-in.ts`).
 * It also says which messages need no model (`withoutModel`).
 */
import { hasNeed, takeNeed } from "./account-needs";
import type { ProposalRef } from "./approval-question";
import type { ChatRequest } from "./chat-body";
import {
  askedKind,
  dropRequest,
  holdRequest,
  ownAnswer,
  readingOf,
  replaceRequest,
  type HeldTurn,
} from "./chat-turn";
import { pointsAt } from "./company-names";
import { choice } from "./company-commands";
import { companyName, connectionAt, nameFor, originOf } from "./connections";
import { demoExamplesFor } from "./demo-examples";
import { directState } from "./direct-state";
import { forgetAtOnce } from "./forget-tool";
import { nameable } from "./company-catalog";
import { languageOf } from "./language";
import { say } from "./lines";
import {
  asks,
  DECISIVE,
  openQuestion,
  type OpenQuestion,
  type Option,
} from "./message-reading";
import { appendHistory } from "./history-provenance";
import { localTaskRoute } from "./routing";
import { boundHistory } from "./session-memory";
import { taskControlReply } from "./task-control-reply";
import {
  changeTask,
  dropWaitingRequest,
  invalidateLoginContinuation,
} from "./task-memory";
import { TASK_CANCELLED, TASK_RESUMED } from "./task-routing-context";
import type { Connection, Operation, Run } from "./runtime";
import { spokenText } from "./spoken";
import { recordAsked, recordOwn } from "./transcript";
import type { Caller, Reply } from "./web";
import {
  approvalAgain,
  askApproval,
  askDecline,
  askedReply,
  askWithdrawal,
  decide,
  declineAgain,
  endedAsking,
  keepWaiting,
  keyOf,
  waitingProposals,
  type Before,
} from "./chat-decisions";
import {
  askNeed,
  dropResume,
  invitation,
  offered,
  pairExample,
  quoted,
  resume,
  saidNoTo,
  says,
  type Answered,
  type Asking,
  type Question,
} from "./chat-questions";
import { openSignIn, signOut, type AccountVerb } from "./chat-sign-in";

/**
 * What the agent asks once a turn has answered, if anything waits for the
 * User: a proposal the turn brought (with any that waited already), else
 * terms the User approved while asking for more (`HeldTurn.reask`), else
 * whether to decline terms they declined so (`HeldTurn.redecline`), else
 * a sign-in or the change permission the turn stopped for, else a
 * Company's invitation to talk directly. `at` are the turn's Companies,
 * with the lines each wrote, the one it ended at last. The question is
 * kept with the conversation and given for the answer to carry.
 */
export function askAfter(
  turn: HeldTurn,
  was: Before,
  at: ReadonlyArray<{ connection: Connection }>,
  /**
   * Terms the model would have declined with no new terms in their place
   * (`afterDeclines`): the first is asked about, after any new terms.
   */
  withdraw: ReadonlyArray<{ connection: Connection; op: Operation }> = [],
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
  if (withdraw[0]) return askWithdrawal(run, withdraw[0], catalog);
  if (turn.reask?.length) {
    const language = languageOf(run);
    const again = approvalAgain(turn, turn.reask, undefined, (what) =>
      say(language, "notApprovedYet", { what }),
    );
    if (again) return again;
  }
  if (turn.redecline) {
    const again = declineAgain(turn, turn.redecline);
    if (again) return again;
  }
  const later = askedLater(turn);
  if (later) return later;
  // What only the User can do at a Company, whichever tool learned of it
  // (`account-needs.ts`): the last Company the turn was at first.
  const needs = at.map(({ connection }) => ({
    connection,
    need: takeNeed(connection),
  }));
  for (const { connection, need } of needs.reverse()) {
    if (!need) continue;
    const question = askNeed(
      run,
      connection,
      need,
      catalog,
      turn.asked,
      undefined,
      undefined,
      askedKind(turn),
    );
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
 * Whether `askAfter` would find something to ask, without asking it: new
 * terms, terms to withdraw or to ask about again, a need at one of the
 * Companies, or a fresh invitation. The question it asks is one of these.
 */
export function asksAfter(
  turn: HeldTurn,
  was: Before,
  at: ReadonlyArray<{ connection: Connection }>,
  withdraw: ReadonlyArray<unknown> = [],
) {
  const waiting = waitingProposals(turn.conversation);
  const fresh = waiting.some(
    ({ connection, op }) => !was.proposals.has(keyOf(connection, op)),
  );
  const again = waiting.some(({ connection, op }) =>
    [...(turn.reask ?? []), ...(turn.redecline ? [turn.redecline] : [])].some(
      (ref) =>
        originOf({ url: ref.company }) === originOf(connection) &&
        ref.proposal === op.operation_id &&
        ref.revision === op.revision,
    ),
  );
  return (
    fresh ||
    again ||
    (!!turn.askLater && stillAsks(turn.conversation, turn.askLater.question)) ||
    withdraw.length > 0 ||
    at.some(({ connection }) => hasNeed(connection)) ||
    at.some(
      ({ connection }) =>
        directState(connection).invitation !== null &&
        !was.invited.has(originOf(connection)),
    )
  );
}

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
    const held = heldFor(run, open);
    if ("approve" in pressed)
      return decide(
        turn,
        caller,
        pressed.approve,
        "approve",
        said,
        false,
        held,
      );
    if ("decline" in pressed)
      return decide(
        turn,
        caller,
        pressed.decline,
        "decline",
        said,
        false,
        held,
      );
    if ("wait" in pressed) return keepWaiting(turn, caller, pressed.wait, said);
    if ("signin" in pressed)
      return openSignIn(turn, caller, pressed.signin, said);
    if ("signout" in pressed)
      return signOut(turn, caller, pressed.signout, said, held);
    if ("resume" in pressed) return resume(turn, request, pressed.resume, open);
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
  if (!request.example && invalidateLoginContinuation(run, written)) {
    turn.correctedLogin = true;
    if (open && ("resume" in open || "signin" in open)) return undefined;
  }
  const asked = openQuestion(run, open);
  const reads = !!turn.read || turn.reading !== undefined;
  // Explicit controls outrank inferred consent. A bare continuation blocked
  // by an older ended task can still answer the current Retry question.
  if (!request.example && turn.asked === message) {
    const task = localTaskRoute(run, written);
    if (task) {
      if (
        task.taskControl === "needRequest" &&
        reads &&
        asked &&
        "asking" in asked &&
        "retry" in asked.asking
      ) {
        await readingOf(turn);
        const retry = await answerOpen(turn, request, asked, caller, said);
        if (retry) return retry.answered;
      }
      dropRequest(run);
      delete run.removing;
      return { reply: await replyToTaskControl(turn, task) };
    }
  }
  // Other words typed while a question of Iris's is open are its answer
  // first, as the reading finds it: it is waited for here.
  if (asked && reads) {
    await readingOf(turn);
    const answered = await answerOpen(turn, request, asked, caller, said);
    if (answered) return answered.answered;
  }
  // A sign-in, change permission or access, as the reading found the
  // words, while the agent asks for a sign-in at that Company: an answer
  // to its question, as its button is. Any other of the agent's commands
  // is asked about where the Company is chosen (`chooseCompany`).
  const command = asked && reads ? accountCommandOf(turn) : undefined;
  if (
    body.companies === true &&
    command &&
    command.verb !== "signout" &&
    open &&
    "signin" in open &&
    command.named.every(
      (c) => originOf(c) === originOf({ url: open.signin.company }),
    )
  )
    return openSignIn(turn, caller, open.signin, said);
  // No model reads the words (demo mode): a question is answered by its
  // buttons, shown again. One of the demo's examples goes on as one.
  if (asked && !reads && !demoExamplesFor(written).length) {
    const again = askAgain(turn, asked, said, (choices) =>
      choices.length ? say(languageOf(run), "typedInDemo") : undefined,
    );
    if (again) return again;
  }
  dropResume(run, open);
  // With no question open: what the reading finds the words decide on a
  // proposal that waits, only ever asked about.
  if (!asked && reads && waitingProposals(run).length) {
    await readingOf(turn);
    const decided = unasked(turn, written, said);
    if (decided) return decided.answered;
  }
  // Anything else goes on, and the reading with it: what it decides is
  // decided before any Company is asked (`readFirst`).
  return undefined;
}

async function replyToTaskControl(
  turn: HeldTurn,
  route: NonNullable<ReturnType<typeof localTaskRoute>>,
): Promise<Reply> {
  const { conversation: run, asked, typed } = turn;
  await readingOf(turn);
  const action = route.taskControl;
  const words = taskControlReply(languageOf(run), action);
  const task = route.taskControl === "resumed" ? route.task : undefined;
  if (task) changeTask(run, "resumed", task.id);
  else if (
    action === "cancelled" ||
    action === "completed" ||
    action === "suspended"
  )
    changeTask(run, action);
  recordOwn(run, undefined, asked, words, false, typed !== null);
  if (task || action === "cancelled")
    appendHistory(
      run,
      undefined,
      [],
      { role: "user", content: asked },
      task
        ? {
            role: "assistant",
            content: TASK_RESUMED[task.topic],
            resumedTask: {
              topic: task.topic,
              companies: [...task.companies],
            },
          }
        : { role: "assistant", content: TASK_CANCELLED },
    );
  boundHistory(run);
  return ownAnswer(turn, words);
}

/**
 * One of the agent's account commands the reading found in the User's
 * own typed words (sign in, sign out, change permission, access), with
 * the connected Companies it is about; nothing for any other message, or
 * for a request that waited and that this message only goes on with.
 */
export function accountCommandOf(
  turn: HeldTurn,
): { verb: AccountVerb; named: Connection[] } | undefined {
  const command = turn.reading?.command;
  if (
    !command ||
    command === "forget" ||
    turn.written === undefined ||
    turn.asked !== turn.message
  )
    return undefined;
  const verb = ACCOUNT_VERBS[command.verb as keyof typeof ACCOUNT_VERBS];
  if (!verb) return undefined;
  const run = turn.conversation;
  return {
    verb,
    named: command.companies.flatMap(
      (origin) => connectionAt(run, origin) ?? [],
    ),
  };
}

/** The reading's account commands, as the agent's own code names them. */
const ACCOUNT_VERBS = {
  sign_in: "signin",
  sign_out: "signout",
  change_permission: "write",
  access: "access",
} as const satisfies Record<string, AccountVerb>;

/**
 * What the reading decides before the turn asks anything of a Company or
 * a model: with no question of Iris's open, Iris forgets the conversation
 * at once when it asks that, or answers a message that only acknowledges
 * or thanks. Once per turn, and after the routing question, which runs
 * while the reading does: a forget may leave that question's answer
 * unused. Nothing for a turn with no reading.
 */
export function readFirst(turn: HeldTurn): Promise<Reply | undefined> {
  return (turn.first ??= (async () => {
    const reading = await readingOf(turn);
    const run = turn.conversation;
    if (!reading || turn.open || turn.written === undefined) return undefined;
    if (reading.command === "forget") return forgetAtOnce(turn);
    // Only for the message itself, never a request that waited for it.
    const thanks =
      turn.asked === turn.message
        ? acknowledged(run, undefined, reading.only_acknowledges)
        : undefined;
    if (!thanks) return undefined;
    const answered = says(
      turn,
      undefined,
      say(languageOf(run), "acknowledged", { thanks: thanks === "thanks" }),
      turn.message,
    );
    return answered && "reply" in answered ? answered.reply : undefined;
  })());
}

/**
 * An acknowledgement the reading found (`only_acknowledges`), with no
 * question open, nothing waiting for the User and no question in the
 * agent's last words: its kind, or nothing.
 */
function acknowledged(
  run: Run,
  open: Asking | undefined,
  read: "ok" | "thanks" | null | undefined,
) {
  if (!read || open || waitingProposals(run).length) return undefined;
  if (run.connections.some((c) => c.resume)) return undefined;
  // A question anywhere in the agent's last words is answered by the
  // model, which asked it.
  if (endedAsking(run)) return undefined;
  return read;
}
/**
 * The last thing Iris said, when it is a question with buttons: the open
 * question's own words and buttons, with the Company and accounts it was
 * kept with.
 */
function lastQuestion(run: Run) {
  const last = [...(run.transcript ?? [])]
    .reverse()
    .find((entry) => entry.role === "assistant");
  return last?.choices?.length ? last : undefined;
}

/**
 * The User's typed message that waits for the answer to this question: a
 * reading of it that couldn't be taken asked the question again first
 * (`askAgain`, `holdRequest`). Only an approval's or a sign-out's: a
 * removal's waits as its `rest`.
 */
export function heldFor(run: Run, open: Asking | undefined) {
  return open &&
    ("approve" in open || "correction" in open || "signout" in open) &&
    run.waitingTyped &&
    run.waiting
    ? run.waiting
    : undefined;
}

/**
 * Iris asks its open question again, with the same buttons: the question
 * stays open, and what it waits on stays with it (`HeldTurn.askedAgain`).
 * Nothing is decided. `words` says why, from the buttons and the
 * question's words; nothing when the question has no buttons, or `words`
 * gives none.
 */
function askAgain(
  turn: HeldTurn,
  asked: Exclude<OpenQuestion, { none: true }>,
  said: string,
  words: (labels: string[], question: string) => string | undefined,
): Answered {
  const run = turn.conversation;
  const last = lastQuestion(run);
  const choices = last?.choices ?? [];
  const text = last
    ? words(
        choices.map((c) => c.label),
        last.again ?? last.content,
      )
    : undefined;
  if (!last || !text) return undefined;
  if ("asking" in asked) run.asking = asked.asking;
  else run.removing = asked.removing;
  turn.askedAgain = true;
  recordAsked(
    run,
    last.company ? { url: last.company } : undefined,
    last.accounts ?? [],
    { said, text, choices, again: last.again ?? last.content },
  );
  return { reply: ownAnswer(turn, text, choices) };
}

/**
 * Whether a question kept to ask again after the turn (`askLater`) still
 * asks about something: each Company it names is still connected, and
 * signed in for a sign-out.
 */
function stillAsks(run: Run, question: Exclude<OpenQuestion, { none: true }>) {
  const origins =
    "removing" in question
      ? question.removing.remove
      : "signout" in question.asking
        ? question.asking.signout
        : [];
  return origins.every((origin) => {
    const connection = connectionAt(run, origin);
    return (
      !!connection && ("removing" in question || !!connection.accountToken)
    );
  });
}

/**
 * Keeps the open question to ask again once the turn has answered the
 * rest of the message (`HeldTurn.askLater`): a sign-out or a removal the
 * words picked while asking for more. Nothing is done meanwhile.
 */
function askLater(
  turn: HeldTurn,
  question: Exclude<OpenQuestion, { none: true }>,
  besides: string,
  said: string,
) {
  const entry = lastQuestion(turn.conversation);
  if (entry) turn.askLater = { question, entry };
  replaceRequest(turn, besides, { show: said });
  return { answered: undefined };
}

/** The question kept to ask again after the turn, asked: its words and buttons. */
function askedLater(turn: HeldTurn): Question | undefined {
  const later = turn.askLater;
  const run = turn.conversation;
  if (!later || !stillAsks(run, later.question)) return undefined;
  const { question, entry } = later;
  if ("asking" in question) run.asking = question.asking;
  else run.removing = question.removing;
  const asked = {
    text: entry.again ?? entry.content,
    spoken:
      (!entry.again && entry.spoken) ||
      spokenText(entry.again ?? entry.content, languageOf(run)),
    choices: entry.choices ?? [],
  };
  recordAsked(
    run,
    entry.company ? { url: entry.company } : undefined,
    entry.accounts ?? [],
    asked,
  );
  return asked;
}

/**
 * The User's words as an answer to the agent's open question, as the
 * reading found it: `{ answered }` when they answer it, the turn's own
 * answer or none to go on with; nothing when they don't, and the message
 * goes on as one.
 */
async function answerOpen(
  turn: HeldTurn,
  request: ChatRequest,
  asked: Exclude<OpenQuestion, { none: true }>,
  caller: Caller,
  said: string,
): Promise<{ answered: Answered } | undefined> {
  const { conversation: run, reading } = turn;
  const { written } = request;
  const open = "asking" in asked ? asked.asking : undefined;
  const answer = reading?.answer;
  const language = languageOf(run);
  // Asked again, with the same buttons, when the words can't be read as
  // an answer to what can't be undone: an approval, a sign-out or a
  // removal. The message waits for the answer, and goes on after it. Any
  // other question gives way to the message.
  if (!reading || (answer && "invalid" in answer)) {
    const decisive = !open || "approve" in open || "signout" in open;
    const again = decisive
      ? askAgain(turn, asked, said, (_, question) =>
          say(language, "couldntRead", { question }),
        )
      : undefined;
    if (again) {
      // Every message that waits, the earlier first: none is dropped, so
      // Iris can keep her word to go on with them.
      const kept = (earlier: string | undefined) =>
        (earlier ? `${earlier}\n${written}` : written).slice(0, 4000);
      if (open) holdRequest(run, kept(heldFor(run, open)), true);
      else
        run.removing = {
          ...run.removing!,
          rest: kept(run.removing!.rest),
        };
      return { answered: again };
    }
    if (open && "together" in open) return together(turn, open, written, said);
    return undefined;
  }
  if (!answer) {
    if (open && "together" in open) return together(turn, open, written, said);
    return undefined;
  }
  // An answer that doesn't say which: asked again, naming each option.
  // A question with one button has no "which": it is asked again as it
  // was, its own words and button.
  if ("unclear" in answer) {
    const again = askAgain(turn, asked, said, (options, question) =>
      options.length > 1
        ? say(language, "whichOption", { options })
        : options.length
          ? question
          : undefined,
    );
    if (again) return { answered: again };
    if (open && "approve" in open) {
      // A card-only question (or a set with indistinguishable buttons)
      // has no quick replies to repeat. Refer back to the live revisions.
      const question = approvalAgain(turn, open.approve, said);
      if (question) return { answered: askedReply(turn, question) };
    }
    return undefined;
  }
  const option = answer.option;
  const besides = reading.besides ?? undefined;
  // A question never decides ("approve it?"): the User is asking. An
  // approval asked so is asked about again once the message is answered,
  // so nothing can pass for it meanwhile.
  if (DECISIVE.has(option.means) && asks(written)) {
    // A message that waited for this answer goes on with this one.
    const held = heldFor(run, open);
    if (held) goOnWith(turn, held, written, said);
    if (option.means === "approve" && option.proposal) {
      turn.reask = [option.proposal];
      return { answered: undefined };
    }
    return undefined;
  }
  // A sign-out or a removal that asks for more besides is not done: the
  // rest is asked, and the question again after it.
  if (besides && (option.means === "sign_out" || option.means === "remove"))
    return askLater(turn, asked, besides, said);
  if (!open) return { answered: removal(turn, option) };
  return answerWith(turn, request, open, option, caller, said);
}

/** The removal Iris asked about, answered as its button does (`chooseCompany`). */
function removal(turn: HeldTurn, option: Option): Answered {
  const companies = option.companies ?? [];
  turn.removal =
    option.means === "remove" ? { remove: companies } : { keep: companies };
  return undefined;
}

/** What the option the User's words picked does, for the question open. */
async function answerWith(
  turn: HeldTurn,
  request: ChatRequest,
  open: Asking,
  option: Option,
  caller: Caller,
  said: string,
): Promise<{ answered: Answered }> {
  const run = turn.conversation;
  const language = languageOf(run);
  const besides = turn.reading?.besides ?? undefined;
  const held = heldFor(run, open);
  const { means, proposal } = option;
  const company = option.companies?.[0];
  const done = (answered: Answered) => ({ answered });
  if ("approve" in open && proposal) {
    if (means === "approve" && besides) {
      // Approved while asking for more: nothing is approved, the rest is
      // asked, after any message that waited for this answer, and the
      // terms are asked about again after its answer.
      turn.reask = [proposal];
      goOnWith(turn, held, besides, said);
      return done(undefined);
    }
    // One of several the question named: never decided on words alone.
    // It is asked about once more, alone, its terms shown, and a message
    // that waited goes on waiting.
    const several = open.approve.length > 1;
    if (several && besides && means === "decline")
      return done(declineLater(turn, proposal, besides, said, held));
    if (several && held) turn.askedAgain = true;
    if (means === "approve") {
      if (several) {
        const question = approvalAgain(turn, [proposal], said);
        return done(question ? askedReply(turn, question) : undefined);
      }
      return done(
        await decide(turn, caller, proposal, "approve", said, true, held),
      );
    }
    if (several) return done(askDecline(turn, proposal, said));
    // A decline goes ahead, with words besides or not: declining moves
    // nothing. What else the words ask for is the turn's request after
    // it, after any message that waited for this answer.
    const then = [held, besides].filter(Boolean).join("\n") || undefined;
    return done(
      await decide(turn, caller, proposal, "decline", said, true, then),
    );
  }
  if ("correction" in open && proposal) {
    if (means === "decline") {
      // The words said now, else those the question was asked for.
      const rest = besides ?? open.correction.rest ?? held;
      return done(
        await decide(turn, caller, proposal, "decline", said, true, rest),
      );
    }
    return done(await keepWaiting(turn, caller, proposal, said));
  }
  if ("signin" in open) {
    if (means === "sign_in")
      return done(await openSignIn(turn, caller, open.signin, said));
    const connection = connectionAt(run, open.signin.company);
    const waited = connection?.resume?.asked;
    if (connection) dropWaitingRequest(run, connection);
    const name = nameFor(run, originOf({ url: open.signin.company }));
    const words = { name, waited: waited ? quoted(waited) : undefined };
    return done(
      says(
        turn,
        connection,
        open.signin.access === "read"
          ? say(language, "stayedSignedOut", words)
          : say(language, "accessUnchanged", words),
        said,
      ),
    );
  }
  if ("signout" in open) {
    if (means === "sign_out" && company)
      return done(await signOut(turn, caller, company, said, held));
    const names = open.signout.flatMap((origin) => {
      const c = connectionAt(run, origin);
      return c ? [companyName(c)] : [];
    });
    return done(
      says(turn, undefined, say(language, "stayedSignedIn", { names }), said),
    );
  }
  if ("resume" in open) {
    if (means === "resume")
      return done(resume(turn, request, open.resume, open));
    const connection = connectionAt(run, open.resume);
    const waited = connection?.resume?.asked;
    if (connection) dropWaitingRequest(run, connection);
    return done(
      says(
        turn,
        undefined,
        say(language, "didntResume", {
          name: nameFor(run, originOf({ url: open.resume })),
          waited: waited ? quoted(waited) : undefined,
        }),
        said,
      ),
    );
  }
  if ("invitation" in open)
    return done(
      invitation(turn, open.invitation, means === "accept_invitation"),
    );
  if ("retry" in open) {
    // The request that failed, asked again.
    replaceRequest(turn, open.retry.asked, { show: said });
    const at = open.retry.company;
    if (at && connectionAt(run, at) && !pairExample(turn.asked))
      request.body.company = at;
    return done(undefined);
  }
  if ("connect" in open) {
    if (means === "connect") {
      offered(turn, open.connect);
      return done(undefined);
    }
    // "No" to one that isn't connected: nothing is connected, and said so.
    if (connectionAt(run, open.connect.company)) return done(undefined);
    return done(
      says(
        turn,
        undefined,
        [
          say(language, "notConnectedThen", { names: [open.connect.name] }),
          ...(open.connect.asked ? [say(language, "restDropped")] : []),
        ].join(" "),
        said,
      ),
    );
  }
  if ("together" in open) {
    // There too, or only where the model chose.
    if (means === "look_there_too")
      turn.together = [...open.together.also, open.together.at];
    else {
      turn.together = [open.together.at];
      saidNoTo(run, open.together.also);
    }
    return done(undefined);
  }
  // Which Company the request that waits is for: as that one's button.
  if (company) turn.picked = company;
  return done(undefined);
}

/**
 * With no question open, what the reading finds the User's words decide
 * on a proposal that waits: never acted on, only asked about once. An
 * approval shows the terms, with their card, and asks (`approvalAgain`);
 * one that asks for more besides, or asks whether to, asks that, then
 * about the terms; a decline asks whether to decline them (`askDecline`),
 * and one that asks for more besides asks that, then whether to decline;
 * an approval that doesn't say which shows every one that waits. A yes or
 * a no to the model's own last words is the model's to read.
 */
function unasked(
  turn: HeldTurn,
  written: string,
  said: string,
): { answered: Answered } | undefined {
  const run = turn.conversation;
  const answer = turn.reading?.answer;
  if (!answer || "invalid" in answer) return undefined;
  if ("unclear" in answer) {
    if (endedAsking(run)) return undefined;
    const all = waitingProposals(run).map(({ connection, op }) => ({
      company: originOf(connection),
      proposal: op.operation_id,
      revision: op.revision,
    }));
    const question = approvalAgain(turn, all, said);
    return question ? { answered: askedReply(turn, question) } : undefined;
  }
  const { means, proposal } = answer.option;
  if (!proposal) return undefined;
  const besides = turn.reading?.besides ?? undefined;
  if (means === "approve" && asks(written)) {
    turn.reask = [proposal];
    return { answered: undefined };
  }
  if (asks(written)) return undefined;
  if (means === "decline")
    return {
      answered: besides
        ? declineLater(turn, proposal, besides, said)
        : askDecline(turn, proposal, said),
    };
  if (means !== "approve") return undefined;
  if (besides) {
    turn.reask = [proposal];
    replaceRequest(turn, besides, { show: said });
    return { answered: undefined };
  }
  const question = approvalAgain(turn, [proposal], said);
  return question ? { answered: askedReply(turn, question) } : undefined;
}

/**
 * A decline the words can't carry out alone (no question asked about it,
 * or one of several), with another request besides: nothing is declined,
 * the request is the turn's, after any message that waited for the answer
 * (`held`), and Iris asks once whether to decline after its answer
 * (`HeldTurn.redecline`), as an approval asked so is.
 */
function declineLater(
  turn: HeldTurn,
  proposal: ProposalRef,
  besides: string,
  said: string,
  held?: string,
): Answered {
  turn.redecline = proposal;
  goOnWith(turn, held, besides, said);
  return undefined;
}

/**
 * The turn goes on with what else the User's words ask for (`rest`),
 * after the message of theirs that waited for this answer (`heldFor`),
 * if one did: Iris said she would go on with it, and none is dropped.
 */
function goOnWith(
  turn: HeldTurn,
  held: string | undefined,
  rest: string,
  said: string,
) {
  replaceRequest(turn, held ? `${held}\n${rest}` : rest, { show: said });
}

/**
 * Iris asked whether to look at another Company too, and the words picked
 * neither: a reply that only goes on from the request is asked it again
 * (`askTogetherAgain`); any other is a new request, and the question goes.
 */
function together(
  turn: HeldTurn,
  open: Extract<Asking, { together: unknown }>,
  written: string,
  said: string,
): { answered: Answered } | undefined {
  const again = askTogetherAgain(turn, open.together, written, said);
  return again ? { answered: again } : undefined;
}

/**
 * A reply to "Shall I look at Harborline Bank as well?" that isn't a yes
 * or a no but goes on from the request that waits ("¿y cuánto me sobraría
 * exacto?"): it needs what the question offered as much as the request
 * did. It is never asked of the chosen Company alone, and never of the
 * others on its words alone, which never add a Company: the question is
 * asked again, briefly, and the reply waits with the request. Any other
 * reply is a new request, and the question goes.
 */
function askTogetherAgain(
  turn: HeldTurn,
  open: Extract<Asking, { together: unknown }>["together"],
  written: string,
  said: string,
): Answered {
  const { conversation: run, catalog } = turn;
  const at = connectionAt(run, open.at);
  const also = open.also.flatMap((origin) => connectionAt(run, origin) ?? []);
  const waiting = run.waiting;
  if (!at || !also.length || !waiting) return undefined;
  if (!goesOnTogether(turn, open, written)) return undefined;
  const words = say(languageOf(run), "lookThereTooFor", {
    names: also.map(companyName),
  });
  // The request as the model will be asked it, once the User says.
  holdRequest(run, `${waiting}\n${written}`.slice(0, 4000), !!run.waitingTyped);
  run.asking = { together: open };
  recordOwn(run, undefined, said, words, false);
  return {
    reply: ownAnswer(turn, words, [
      choice(run, { together: [...open.also, open.at] }, catalog),
      choice(run, { company: open.at }, catalog),
    ]),
  };
}

/**
 * Whether a reply to "Shall I look at Harborline Bank as well?" only goes
 * on from the request that waits, as the reading found it (`follows_on`),
 * and names no Company but the ones the question offered: one that names
 * another, connected or the catalog's, is a new request.
 */
function goesOnTogether(
  turn: HeldTurn,
  open: Extract<Asking, { together: unknown }>["together"],
  written: string,
) {
  const { conversation: run, catalog } = turn;
  if (!run.waiting || !turn.reading?.follows_on) return false;
  const offered = new Set(
    [open.at, ...open.also].map((url) => originOf({ url })),
  );
  const others = [
    ...run.connections.map((c) => nameable(c, catalog)),
    ...catalog.filter((c) => !connectionAt(run, c.url)),
  ].filter((c) => !offered.has(originOf(c)));
  return !others.some((c) => pointsAt(written, c));
}

/**
 * Whether the message can be answered with no model: a button that does
 * something itself, or one of demo mode's scripted examples, sent by its
 * button. Words the User types are always the model's to read: such a
 * turn takes no free-model turn and waits for no browser check.
 */
export function withoutModel(request: ChatRequest) {
  const { pressed, written } = request;
  if (pressed)
    return (
      !("company" in pressed) &&
      !("together" in pressed) &&
      !("resume" in pressed)
    );
  // Only an example's button runs its script: the same words typed are
  // for the selected model.
  return request.example && demoExamplesFor(written).length > 0;
}
