/**
 * Decisions on proposals: the ones that wait for the User, before and
 * after a turn, the question that asks for an approval, and the User's
 * decision, by a button or in words, sent through the account route's own
 * handler (`actOn`), as the card's button is.
 */
import { actOn } from "./account";
import {
  approvalQuestion,
  named,
  proposalName,
  whichQuestion,
  type ProposalRef,
} from "./approval-question";
import { ownAnswer, type HeldTurn } from "./chat-turn";
import type { Nameable } from "./company-names";
import { choice } from "./company-commands";
import {
  companyName,
  companyRef,
  connectionAt,
  nameFor,
  originOf,
} from "./connections";
import { companiesView } from "./conversation-view";
import { directState } from "./direct-state";
import { nameable } from "./company-catalog";
import { languageOf, type Language } from "./language";
import { say } from "./lines";
import { spokenText } from "./spoken";
import { operationAccounts } from "./operation-store";
import { PROPOSED_THEN, stillWaitingRead } from "./operation-note";
import type { Connection, Operation, Run } from "./runtime";
import type { ShownOperation } from "./shown-operation";
import { recordAsked, recordOutcome } from "./transcript";
import { approvalUnasked, readApproval } from "./typed-answers";
import type { Caller } from "./web";
import {
  quoted,
  type Answered,
  type Asking,
  type Question,
} from "./chat-questions";

/** What a turn knew before it ran: its proposals, and its invitations. */
export type Before = { proposals: Set<string>; invited: Set<string> };

export const keyOf = (connection: Connection, op: Operation) =>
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

export const live = (op: Operation, now = Date.now()) =>
  op.state === "proposed" && Date.parse(op.expires_at) > now;

/** The proposals that wait for the User, in the order they came. */
export function waitingProposals(run: Run, now = Date.now()) {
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

/**
 * A model's answer as the User gets it and as the model's context keeps
 * it, from what the agent's record says, never from what the answer says:
 *
 * - Terms the model read this turn (`operation_terms`) that still wait
 *   for the User get the agent's own line after the answer, that nothing
 *   of them is done. Whatever the answer said of them, the User reads the
 *   state from the agent. A model is asked only on a turn that isn't
 *   about how a change ended: that one is the code's alone
 *   (`outcomeTurn`), so the line never follows a model's answer to that
 *   question, and on any other turn it is the agent's word on terms the
 *   model saw along the way.
 * - A turn that brought terms is kept for the model with the agent's line
 *   that they were then put to the User (`PROPOSED_THEN`): the question
 *   is no turn of the model's, and the answer alone ("here it is", after
 *   "approve it") can read as an approval.
 */
export function answerWithState(
  answer: string,
  read: ReadonlyArray<{ connection: Connection; op: Operation }>,
  brought: readonly Operation[],
  language: Language,
): { text: string; told?: string } {
  const waiting = stillWaitingRead(read, brought);
  const text = waiting.length
    ? `${answer}\n\n${say(language, "notDoneYet", {
        names: waiting.map(({ connection, op }) =>
          proposalName(op, companyName(connection), language),
        ),
      })}`
    : answer;
  return brought.length
    ? { text, told: `${text}\n\n${PROPOSED_THEN}` }
    : { text };
}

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
export function askApproval(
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

/**
 * Asks whether to withdraw terms the model would have declined with no
 * new terms in their place (`decline-tool.ts`), naming them, with their
 * card, a choice to decline and one to keep them. A yes declines them as
 * the User's own decline, a no keeps them (`keepWaiting`), and any other
 * message leaves them waiting (`Asking`'s `correction`, with no `rest`).
 */
export function askWithdrawal(
  run: Run,
  { connection, op }: { connection: Connection; op: Operation },
  catalog: readonly Nameable[],
): Question {
  const language = languageOf(run);
  const text = say(language, "withdrawAsk", {
    what: proposalName(op, companyName(connection), language),
  });
  const ref = refOf(connection, op);
  const question = {
    text,
    spoken: spokenText(text, language),
    choices: [
      choice(run, { decline: ref }, catalog),
      choice(run, { wait: ref }, catalog),
    ],
    proposals: [ref],
  };
  run.asking = { correction: { approve: ref } };
  recordAsked(run, connection, accountsOf(connection, op), question);
  return question;
}

/**
 * The User kept terms the agent asked whether to decline: said so, and
 * asked about once more, as they wait. Terms that no longer wait at that
 * revision are said to, as a decline of them would.
 */
export async function keepWaiting(
  turn: HeldTurn,
  caller: Caller,
  ref: ProposalRef,
  said: string,
): Promise<Answered> {
  const run = turn.conversation;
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
 * Whether the agent's last words asked the User something ("¿Te añado
 * una ración?"): a reply to them is the model's to read, which asked it.
 */
export function endedAsking(run: Run) {
  const last = [...(run.transcript ?? [])]
    .reverse()
    .find((entry) => entry.role === "assistant");
  return !!last && /[?？¿]/.test(last.content);
}

/**
 * The User's words as a decision on a proposal: on the ones the open
 * question named, or, with none open, on every one that waits, when the
 * words decide in so many words and point at one (`readApproval`), or
 * are a bare yes after words of the agent's that asked nothing
 * (`approvalUnasked`). With no question open, an approval is only ever
 * asked about (`onDecision`).
 */
export function typedDecision(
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
  const named = targets.map((t) => t.named);
  const which = open ? !!open.which : refs.length > 1;
  const read =
    readApproval(written, named, which, { unasked: !open }) ??
    (open || endedAsking(run)
      ? undefined
      : approvalUnasked(written, named, which));
  return read ? { read, targets, refs, unasked: !open } : undefined;
}

/** What a decision read from the User's words does. */
export async function onDecision(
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
  // An approval with no question open: the agent's last words didn't put
  // these terms to the User, or the User spoke of something since ("solo
  // dos piezas"), so a yes may not be to them. They are shown now, with
  // their card, and asked about once; nothing is approved until a yes to
  // that question (Operations v3 §5: an approval is of the terms shown).
  const target = "decision" in read ? targets[read.picked] : undefined;
  if (
    unasked &&
    target?.connection &&
    target.op &&
    "decision" in read &&
    read.decision === "approve"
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
  const listedOnes = targets.flatMap((a) =>
    a.connection && a.op ? [{ connection: a.connection, op: a.op }] : [],
  );
  // An approval with no question open that doesn't say which: every one
  // that waits is shown again, terms and card, and asked about, so the
  // reference that picks one answers a question that showed its terms.
  if (
    unasked &&
    "unclear" in read &&
    read.unclear === "approve" &&
    listedOnes.length
  ) {
    const question = askApproval(run, listedOnes, [], turn.catalog, said)!;
    return {
      reply: ownAnswer(turn, question.text, question.choices, {
        spoken: question.spoken,
        proposals: question.proposals,
      }),
    };
  }
  if ("unclear" in read) {
    // An answer, but not which: asked again, naming each.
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
 * The User's decision on one proposal, at the revision the question
 * named: through the account route's own handler, as the card's button.
 */
export async function decide(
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
