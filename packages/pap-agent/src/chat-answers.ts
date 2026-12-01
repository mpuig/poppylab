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
 *
 * This module asks the question after a turn and sends the answer on to
 * the module that handles it: decisions (`chat-decisions.ts`), unknown
 * outcomes (`chat-outcomes.ts`), the agent's questions
 * (`chat-questions.ts`) and sign-in and account words (`chat-sign-in.ts`).
 * It also says which messages need no model (`withoutModel`).
 */
import { hasNeed, takeNeed } from "./account-needs";
import { accountCommand } from "./account-command";
import type { ChatRequest } from "./chat-body";
import { holdRequest, ownAnswer, readingOf, type HeldTurn } from "./chat-turn";
import { answeredWith, pointsAt, type Nameable } from "./company-names";
import { choice } from "./company-commands";
import { companyName, connectionAt, nameFor, originOf } from "./connections";
import { demoExamplesFor } from "./demo-examples";
import { directState } from "./direct-state";
import { forgetAtOnce } from "./forget-tool";
import { nameable } from "./company-catalog";
import { languageOf } from "./language";
import { say } from "./lines";
import type { Connection, Operation, Run } from "./runtime";
import { pointsBack } from "./routing";
import { recordAsked, recordOwn } from "./transcript";
import { SAYS_CONNECT, SAYS_YES, yesOrNo } from "./typed-answers";
import type { Caller, Reply } from "./web";
import {
  askApproval,
  askWithdrawal,
  decide,
  endedAsking,
  keepWaiting,
  keyOf,
  onDecision,
  typedDecision,
  waitingProposals,
  type Before,
} from "./chat-decisions";
import {
  askNeed,
  dropResume,
  invitation,
  offered,
  pairExample,
  PERSONA,
  quoted,
  resume,
  saidNoTo,
  says,
  type Answered,
  type Asking,
  type Question,
} from "./chat-questions";
import { accountWords, openSignIn, signOut } from "./chat-sign-in";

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
 * Whether `askAfter` would find something to ask, without asking it: new
 * terms, terms to withdraw, a need at one of the Companies, or a fresh
 * invitation. The question it asks is one of these.
 */
export function asksAfter(
  turn: HeldTurn,
  was: Before,
  at: ReadonlyArray<{ connection: Connection }>,
  withdraw: ReadonlyArray<unknown> = [],
) {
  const fresh = waitingProposals(turn.conversation).some(
    ({ connection, op }) => !was.proposals.has(keyOf(connection, op)),
  );
  return (
    fresh ||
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
    if ("approve" in pressed)
      return decide(turn, caller, pressed.approve, "approve", said);
    if ("decline" in pressed)
      return decide(turn, caller, pressed.decline, "decline", said);
    if ("wait" in pressed) return keepWaiting(turn, caller, pressed.wait, said);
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
  // Words typed while a question of Iris's is open are its answer first,
  // in the language the reading finds: it is waited for here. A message
  // with no question open waits for it only where Iris answers it herself.
  if (open) await readingOf(turn);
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
    if (command) await readingOf(turn);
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
  // A decision in so many words on a proposal that waits, with no
  // question about it open, or a bare yes after words that asked
  // nothing: read the same way, before any model. An approval read so is
  // only asked about, once, naming the terms (`onDecision`).
  const read = typedDecision(run, undefined, written, turn.catalog);
  if (read) {
    await readingOf(turn);
    return onDecision(turn, caller, read, said);
  }
  // Anything else goes on, and the reading with it: what it decides is
  // decided before any Company is asked (`readFirst`).
  return undefined;
}

/**
 * What the reading of the User's message decides before the turn asks
 * anything of a Company or a model: with no question of Iris's open, Iris
 * forgets the conversation at once when it asks that, or answers a
 * message that only acknowledges or thanks. Once per turn, and after the
 * routing question, which runs while the reading does: a forget may leave
 * that question's answer unused. Nothing for a turn with no reading.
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
    return keepWaiting(turn, caller, ref, said);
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
    // "sí": there too; "no": only where the model chose. A reply that
    // needs what the question offered is asked it again; any other words
    // drop the question, and the request with it (`chooseCompany`).
    const answer = yesOrNo(written);
    if (answer === "yes")
      turn.together = [...open.together.also, open.together.at];
    if (answer === "no") {
      turn.together = [open.together.at];
      saidNoTo(run, open.together.also);
    }
    if (!answer) return askTogetherAgain(turn, open.together, written, said);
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
    // "Try again", as the reading of the User's words found it: the
    // request that failed is asked again.
    if (turn.reading?.command !== "try_again") return undefined;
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
  if (!goesOnTogether(run, open, written, catalog)) return undefined;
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
 * on from the request that waits (`pointsBack`): a few words that point
 * back at it, and name no Company but the ones the question offered. "¿y
 * en Lantern?" names another, connected or the catalog's: a new request.
 */
function goesOnTogether(
  run: Run,
  open: Extract<Asking, { together: unknown }>["together"],
  written: string,
  catalog: readonly Nameable[],
) {
  if (!run.waiting || !pointsBack(written)) return false;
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
  // Whether to look at another Company too, asked again (`askTogetherAgain`).
  if (
    open &&
    "together" in open &&
    !yesOrNo(written) &&
    goesOnTogether(run, open.together, written, catalog)
  )
    return true;
  // Whether to connect a Company that isn't connected: a no, or a yes with
  // no request waiting, needs no model.
  if (open && "connect" in open && !connectionAt(run, open.connect.company)) {
    const answer = yesOrNo(written, SAYS_CONNECT);
    if (answer === "no" || (answer === "yes" && !open.connect.asked))
      return true;
  }
  if (decided(typedDecision(run, undefined, written, catalog))) return true;
  return commands(written);
}
