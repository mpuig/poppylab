import { appendTrace } from "./protocol-event";
/**
 * Decisions on proposals: the ones that wait for the User, before and
 * after a turn, the question that asks for an approval, and the User's
 * decision, by a button or in words, sent through the account route's own
 * handler (`actOn`), as the card's button is.
 */
import { actOn } from "./account";
import {
  approvalQuestion,
  distinctApprovalLabels,
  proposalName,
  type ProposalRef,
} from "./approval-question";
import { ownAnswer, replaceRequest, type HeldTurn } from "./chat-turn";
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
import { languageOf, type Language } from "./language";
import { say } from "./lines";
import { lastAsked } from "./message-reading";
import { spokenText } from "./spoken";
import {
  canDecideOperation,
  operationActionable,
  operationDisclosure,
} from "./operation-policy";
import { approvalRequiresCard } from "./operation-terms";
import { operationAccounts, storedOperation } from "./operation-store";
import { PROPOSED_THEN, stillWaitingRead } from "./operation-note";
import type { Connection, Operation, Run } from "./runtime";
import type { ShownOperation } from "./shown-operation";
import { recordAsked, recordOutcome } from "./transcript";
import type { Caller } from "./web";
import { quoted, type Answered, type Question } from "./chat-questions";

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
  canDecideOperation(op) && Date.parse(op.expires_at) > now;

/** The proposals that wait for the User, in the order they came. */
export function waitingProposals(run: Run, now = Date.now()) {
  return run.connections
    .flatMap((connection) =>
      Object.values(connection.operations ?? {})
        .filter(
          (op) =>
            live(op, now) && operationActionable(run, connection, op, now),
        )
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
  if (waiting.some(({ op }) => approvalRequiresCard(op))) return [];
  const language = languageOf(run);
  const distinguish = waiting.length > 1;
  const choices = waiting.flatMap(({ connection, op }) => {
    const ref = refOf(connection, op);
    return [
      choice(run, { approve: ref }, catalog, distinguish),
      choice(run, { decline: ref }, catalog, distinguish),
    ];
  });
  return distinctApprovalLabels(
    choices.map(({ label }) => label),
    language,
  )
    ? choices.slice(0, 8)
    : [];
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
  const choices = decisionChoices(run, all, catalog);
  const asked = approvalQuestion(
    words(fresh),
    words(others),
    Date.now(),
    languageOf(run),
    !choices.length,
  );
  if (!asked) return undefined;
  const question = {
    text: lead ? `${lead} ${asked.text}` : asked.text,
    spoken: lead ? `${lead} ${asked.spoken}` : asked.spoken,
    choices: asked.cardOnly ? [] : choices,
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
  if (approvalRequiresCard(op))
    return askApproval(run, [{ connection, op }], [], catalog)!;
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
  const op = decisionOperation(run, connection, ref.proposal);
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

/**
 * Whether the agent's last words asked the User something ("¿Te añado
 * una ración?"): a reply to them is the model's to read, which asked it.
 */
export const endedAsking = (run: Run) => lastAsked(run);

/** A proposal that waits, at the revision a reference names. */
function waitingAtRef(run: Run, ref: ProposalRef) {
  const connection = connectionAt(run, ref.company);
  const op = connection?.operations?.[ref.proposal];
  return connection &&
    op &&
    live(op) &&
    op.revision === ref.revision &&
    operationActionable(run, connection, op)
    ? { connection, op }
    : undefined;
}

/**
 * The User approved a proposal with no question about it open, while
 * asking for more besides, or as one of several a question named: nothing
 * is approved. Its terms are shown, with its card, and asked about once,
 * alone (`lead` before them); only a yes to that
 * question approves (Operations v3 §5: an approval is of the terms
 * shown). Nothing when it no longer waits at that revision.
 */
export function approvalAgain(
  turn: HeldTurn,
  refs: readonly ProposalRef[],
  said?: string,
  lead?: (what: string) => string,
): Question | undefined {
  const run = turn.conversation;
  const asked = refs.flatMap((ref) => waitingAtRef(run, ref) ?? []);
  if (!asked.length) return undefined;
  const first = asked[0]!;
  // Only these: a yes to the question approves the one it names, once
  // its terms are shown, and never one of several.
  return askApproval(
    run,
    asked,
    [],
    turn.catalog,
    said,
    lead?.(
      proposalName(first.op, companyName(first.connection), languageOf(run)),
    ),
  );
}

/**
 * The question whether to decline a proposal: its words, a choice to
 * decline it and one to leave it waiting. Recorded, and kept open (`Asking`'s
 * `correction`). A yes declines it, as the User's own decline.
 */
function declineQuestion(
  run: Run,
  ref: ProposalRef,
  catalog: readonly Nameable[],
  said?: string,
): Question {
  const connection = connectionAt(run, ref.company);
  const op = connection?.operations?.[ref.proposal];
  if (
    connection &&
    op &&
    op.revision === ref.revision &&
    live(op) &&
    operationActionable(run, connection, op) &&
    approvalRequiresCard(op)
  )
    return askApproval(run, [{ connection, op }], [], catalog, said)!;
  const name = connection
    ? companyName(connection)
    : nameFor(run, originOf({ url: ref.company }));
  const language = languageOf(run);
  const what = op
    ? proposalName(op, name, language)
    : say(language, "proposalAt", { name });
  const text = say(language, "declineAsk", { what });
  const choices = [
    choice(run, { decline: ref }, catalog),
    choice(run, { wait: ref }, catalog),
  ];
  run.asking = { correction: { approve: ref } };
  recordAsked(
    run,
    connection,
    connection && op ? accountsOf(connection, op) : [],
    { ...(said !== undefined ? { said } : {}), text, choices },
  );
  return { text, spoken: spokenText(text, language), choices };
}

/**
 * Asks once whether to decline a proposal the User's words decline when
 * the words alone can't: Iris didn't ask about it, or it was one of
 * several her question named.
 */
export function askDecline(
  turn: HeldTurn,
  ref: ProposalRef,
  said: string,
): Answered {
  const question = declineQuestion(turn.conversation, ref, turn.catalog, said);
  return askedReply(turn, question);
}

/**
 * Asks whether to decline a proposal the User's words declined while
 * asking for more (`HeldTurn.redecline`), once that is answered: only
 * while it still waits at the revision they declined.
 */
export function declineAgain(
  turn: HeldTurn,
  ref: ProposalRef,
): Question | undefined {
  if (!waitingAtRef(turn.conversation, ref)) return undefined;
  return declineQuestion(turn.conversation, ref, turn.catalog);
}

/** A question asked as a turn's own answer, with its cards. */
export const askedReply = (turn: HeldTurn, question: Question): Answered => ({
  reply: ownAnswer(turn, question.text, question.choices, {
    spoken: question.spoken,
    ...(question.proposals?.length ? { proposals: question.proposals } : {}),
  }),
});
function decisionOperation(
  run: Run,
  connection: Connection | undefined,
  id: string,
) {
  const op = connection && storedOperation(connection, id);
  return connection &&
    op &&
    operationActionable(run, connection, op) &&
    operationDisclosure(op) === "full"
    ? op
    : undefined;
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
   * week"), or a message of theirs that waited for this answer: once the
   * proposal is declined or done, the turn goes on with it, as a new
   * request, after the agent's line about the decision.
   */
  then?: string,
): Promise<Answered> {
  const run = turn.conversation;
  const connection = connectionAt(run, ref.company);
  const op = decisionOperation(run, connection, ref.proposal);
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
    appendTrace(scope.trace, trace);
    scope.did.before = scope.did.before ? `${scope.did.before} ${text}` : text;
    replaceRequest(turn, then!, "already-shown");
    return undefined;
  };
  // The rest goes on only with a model to ask it: with none this turn
  // (demo mode, or the free model's check or limits not passed), it is
  // said not to have been asked.
  const goes = !!then && turn.provider !== "demo";
  // What the User asked for besides, when it can't go on now: said, so
  // it is never dropped without a word.
  const notAsked = then
    ? ` ${say(language, turn.freeRefused ? "notAskedFree" : "restNotAsked", { request: quoted(then) })}`
    : "";
  const record = (text: string, extra: Record<string, unknown> = {}) => {
    if (goes && decision === "decline") return goOn(text);
    recordAsked(run, connection, accounts, { said, text: text + notAsked });
    return { reply: ownAnswer(turn, text + notAsked, [], extra) };
  };
  if (!connection || !op)
    return record(say(language, "proposalGone", { what, ...done }));
  // Terms other than the ones asked about: never approved for the User.
  if (op.revision !== ref.revision) {
    const changed = say(language, "termsChanged", { name, ...done });
    if (live(op)) {
      const question = askApproval(
        run,
        [{ connection, op }],
        waitingProposals(run).filter((w) => w.op !== op),
        turn.catalog,
        said,
        changed + notAsked,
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
  // A structured chat answer cannot substitute for the separate approval
  // of a tap-only card. An exact explicit decline remains a local action.
  const manual =
    (decision === "approve" && op.tapOnly) ||
    (typed && approvalRequiresCard(op));
  if (manual) {
    const review = askApproval(
      run,
      [{ connection, op }],
      waitingProposals(run).filter((w) => w.op !== op),
      turn.catalog,
      said,
      undefined,
    );
    if (review) return askedReply(turn, review);
  }
  if (turn.noDecisions || manual) {
    const text = say(language, "notSent", { name, ...done });
    recordAsked(run, connection, accounts, { said, text });
    return { reply: ownAnswer(turn, text, []) };
  }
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
    turn.approval,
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
      text + notAsked,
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
  if (goes && (now.state === "declined" || now.state === "succeeded"))
    return goOn(text, trace);
  // Its outcome unknown, the approval refused, or no model to ask it: the
  // message that waited is said not to have been asked.
  return remaining(
    turn,
    connection,
    accounts,
    said,
    text + notAsked,
    extra,
    op,
  );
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
    proposalName(op, companyName(c), language, left.length > 1),
  );
  const candidates = decisionChoices(run, left, turn.catalog);
  const follow = approvalQuestion(
    [],
    left.map(({ connection: c, op }) => ({
      op,
      company: companyName(c),
    })),
    Date.now(),
    language,
    !candidates.length,
  );
  const choices = follow?.cardOnly ? [] : candidates;
  const later =
    (follow?.cardOnly ? follow.text : undefined) ??
    (left.length === 1
      ? say(language, "stillWaitsOne", { what: names[0]! })
      : say(language, "stillWaitMany", { names }));
  const question = {
    text: `${text} ${later}`,
    spoken: follow?.cardOnly
      ? `${spokenText(text, language)} ${follow.spoken}`
      : spokenText(`${text} ${later}`, language),
    choices,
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
      ...(follow?.cardOnly && { spoken: question.spoken }),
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
