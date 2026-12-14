import { randomId } from "@poppy-lab/pap-client";
import { companyProfile } from "@poppy-lab/pap-core";
import { runModel } from "@poppy-lab/llm-adapters/server";
import { agentName } from "./agent";
import { accountNote } from "./account-permissions";
import { forgetNeed } from "./account-needs";
import { companyRef, originOf } from "./connections";
import { companiesView, lostAccess } from "./conversation-view";
import { demoPayBill } from "./demo-pay-bill";
import { modelProvider } from "./free-model";
import { readable } from "./demo-text";
import { offeredTools } from "./routing";
import { connect, type Connection, type Operation } from "./runtime";
import {
  modelTools,
  newParts,
  recording,
  SEVERAL_LIMITS,
  severalNote,
  severalSteps,
  type Call,
  type Part,
} from "./several";
import { turnAccounts } from "./transcript";
import { withoutTerms } from "./approval-question";
import { askAfter } from "./chat-answers";
import { answerWithState, before, freshProposals } from "./chat-decisions";
import {
  answerLanguage,
  companyTools,
  readingOf,
  companiesNow,
  recordCompanyTurn,
  turnAddressed,
  turnState,
  VOICE_STYLE_NOTE,
  type HeldTurn,
} from "./chat-turn";
import { languageNote, languageOf } from "./language";
import { noAnswer } from "./no-answer";
import { say } from "./lines";
import {
  operationsNote,
  operationTermsTool,
  waitingReminder,
} from "./operation-note";
import { ProposalsFull } from "./operation-store";
import { boundHistory, watched, withMemory } from "./session-memory";
import { calculateTool } from "./calculate-tool";
import { amountCheck } from "./amount-check";
import { spokenText } from "./spoken";
import { json } from "./web";
import { beginRoutedTask } from "./task-memory";

/**
 * A turn whose task needs several Companies (`several.ts`): the tools of
 * each, every call made with its own Company's Session and sign-in, and
 * an answer that says what went to each. `companies` is in the order the
 * task uses them; `at` is the one it ends at, whose state the answer
 * carries as any turn's, and the page gets all of theirs.
 */
export async function severalTurn(
  turn: HeldTurn,
  companies: Connection[],
  at: Connection,
) {
  const { scope, conversation, catalog, provider } = turn;
  beginRoutedTask(conversation, turn.asked, companies.map(originOf));
  for (const company of companies) forgetNeed(company);
  // The reading's language, for the note and the stream, before any word.
  await readingOf(turn);
  scope.parts = newParts(
    companies.map((c) => ({
      connection: c,
      ref: companyRef(conversation, originOf(c)),
      key: catalog.find((l) => originOf(l) === originOf(c))?.key,
    })),
  );
  const parts = scope.parts;
  scope.knewLost = !!at.accountUnavailable;
  scope.stage = "pap";
  // The task spans each of them: each is asked what the task needs of it.
  const addressed = turnAddressed(turn, companies);
  for (const part of parts) {
    try {
      part.tools = await connect(
        part.connection,
        part.trace,
        part.shown,
        addressed,
      );
    } catch (error) {
      scope.failure = { connection: part.connection, error };
      throw error;
    }
    part.connection.offered = offeredTools(part.tools);
    // A note, or a question about the conversation, is offered only the
    // tools that read (`companyTools`).
    part.tools = companyTools(turn, part.tools);
  }
  conversation.calls++;
  const calls: Call[] = [];
  const stop: { full?: { connection: Connection; error: ProposalsFull } } = {};
  const tools = parts.map((part) =>
    recording(part, calls, (c, error) => {
      scope.failure = { connection: c, error };
      if (error instanceof ProposalsFull)
        stop.full ??= { connection: c, error };
    }),
  );
  if (provider === "demo") {
    // Demo mode's one example across two Companies: the bill at the
    // first, its payment at the second (`demo-pay-bill.ts`). The answer
    // is about the one where something waits for the User, a sign-in
    // under the answer, or else where the task ended.
    const signedIn = (part: Part) =>
      !!part.connection.accountToken && !part.connection.accountUnavailable;
    const [biller, bank] = parts as [Part, Part];
    const done = await demoPayBill(
      {
        tools: tools[0]!,
        name: biller.ref.name,
        signedIn: signedIn(biller),
      },
      { tools: tools[1]!, name: bank.ref.name, signedIn: signedIn(bank) },
      randomId,
      readable,
    );
    const end = done.at === "biller" ? biller : bank;
    scope.connection = end.connection;
    scope.knewLost = end.knewLost;
    return severalAnswer(turn, end.connection, done.text, calls, true, []);
  }
  scope.stage = "provider";
  const offered = modelTools(parts, tools);
  for (const { part, count } of offered.left)
    part.trace.push(
      `Offered the model ${Object.keys(part.tools).length - count} of ${part.ref.name}'s ${Object.keys(part.tools).length} tools · at most ${SEVERAL_LIMITS.tools} in a turn with several Companies`,
    );
  if (scope.did.before) turn.stream?.line(scope.did.before);
  // The changes whose terms the model read with `operation_terms`.
  const read: Array<{ connection: Connection; op: Operation }> = [];
  // Every amount the answer states has to come from what the turn holds.
  const check = amountCheck(
    conversation,
    scope.trace,
    [turn.message, turn.asked, turn.typed ?? ""],
    turn.asked,
  );
  check.sources.push(scope.did.before ?? "");
  // Whether the model said or did anything: a turn that did is never
  // asked again (`withMemory`).
  const ran = { any: false };
  let wrote = false;
  const stream = turn.stream;
  // Each sentence checked for an amount with no source before it is sent.
  const checked = stream ? check.streamed((s) => stream.text(s)) : undefined;
  const onText = checked
    ? (piece: string) => {
        wrote = true;
        checked.push(piece);
      }
    : undefined;
  // The conversation's newest turns, after the summary of the earlier
  // ones (`session-memory.ts`). Its memory lines are the turn's own.
  const text = await withMemory(
    turn,
    scope.trace,
    (context) => {
      scope.context = context;
      // The Companies' own words for the changes asked for at them, as a
      // tool's result marked as Company content, never in the system
      // context.
      const terms = operationTermsTool(
        parts.map((part) => part.connection),
        turnAccounts(
          conversation,
          parts.map((part) => part.connection),
          context,
        ),
        (told) => read.push(...told),
      );
      // What waits for the User, said again next to their message.
      const waiting = waitingReminder(parts.map((part) => part.connection));
      // Whose each tool is and what may cross between them (§10.1), then
      // the User's account at each, as a turn with one is told.
      const told = [
        severalNote(parts),
        ...parts.map(({ connection: c }) =>
          accountNote(c.company!.document.organization.name, {
            signedIn: !!c.accountToken,
            lost: !!c.accountUnavailable,
            granted: c.scopes ?? "",
            profile: companyProfile(c.company!),
          }),
        ),
        // What became of the changes asked for at them, as stored.
        operationsNote(
          parts.map((part) => part.connection),
          Date.now(),
          !!terms,
        ),
        turn.voice ? VOICE_STYLE_NOTE : undefined,
        // The language the agent's own lines are in.
        languageNote(turn.reading?.language),
      ]
        .filter(Boolean)
        .join("\n\n");
      check.sources.push(
        told,
        waiting ?? "",
        ...context.map(({ content }) => content),
      );
      return runModel(
        modelProvider(provider),
        [
          ...context.map(({ role, content }) => ({ role, content })),
          ...(waiting ? [{ role: "user" as const, content: waiting }] : []),
          { role: "user", content: turn.asked },
        ],
        check.tools(
          watched(
            {
              ...offered.tools,
              ...(terms ? { operation_terms: terms } : {}),
              // Arithmetic on amounts, exact: never the model's own.
              calculate: calculateTool(),
            },
            ran,
          ),
        ),
        {
          ...turn.modelConfig,
          name: agentName(),
          steps: SEVERAL_LIMITS.steps,
          onText,
          // No answer from the model, even asked again: what was done where.
          unanswered: () =>
            noAnswer(
              languageOf(conversation),
              calls.map((c) => ({ ...c, company: c.company.name })),
            ),
          // An amount with no source: asked once more, with `calculate`.
          recheck: (answer) => check.recheck(answer),
          context: told,
        },
      );
    },
    () => !ran.any && !wrote,
  )
    .then((answer) => {
      // The answer's last sentence, which nothing after it ended.
      checked?.end();
      return check.final(answer, languageOf(conversation));
    })
    .catch((error: unknown) => {
      throw stop.full?.error ?? error;
    });
  // A proposal with nowhere to keep it ends the turn with the agent's own
  // words, whatever the model went on to say (`ProposalsFull`).
  if (stop.full) {
    scope.failure = stop.full;
    throw stop.full.error;
  }
  return severalAnswer(turn, at, text, calls, false, read);
}

/**
 * The answer to a turn with several Companies, kept as any turn is:
 * each step and each piece of Company content with its own Company,
 * "Data" with each call's, and the turn as holding what any of them
 * showed with the User's account.
 */
function severalAnswer(
  turn: HeldTurn,
  at: Connection,
  answered: string,
  calls: Call[],
  demo: boolean,
  /** The changes whose terms the model read (`operationTermsTool`). */
  read: ReadonlyArray<{ connection: Connection; op: Operation }>,
) {
  const { scope, conversation } = turn;
  // The question about the proposals the turn brought says their terms,
  // with their cards: a model's answer doesn't say them again.
  const fresh = demo
    ? []
    : freshProposals(conversation, scope.before ?? before(conversation));
  // The state of what waits, from the agent's record, after an answer
  // that read its terms; and the model's copy of a turn that proposed.
  const { text, told } = answerWithState(
    fresh.length
      ? withoutTerms(answered, fresh, languageOf(conversation)) ||
          say(languageOf(conversation), "changeReady")
      : answered,
    read,
    fresh,
    languageOf(conversation),
  );
  const { parts, trace } = scope;
  const exact = calls.length
    ? JSON.stringify(calls).slice(0, 20000)
    : undefined;
  const steps = severalSteps(parts, trace);
  const content = parts.flatMap((part) =>
    part.shown.map((entry) => ({ ...entry, company: part.ref.origin })),
  );
  // Said in the language the answer is in, and kept with it.
  const spokenIn = answerLanguage(turn);
  const spoken = spokenText(text, spokenIn);
  recordCompanyTurn(turn, at, text, {
    spokenIn: spokenIn ?? null,
    company: content,
    steps,
    turn: parts.map((part) => part.connection),
    demo,
    data: exact,
    context: scope.context,
    typed: turn.typed,
    told,
  });
  boundHistory(conversation);
  // What waits for the User now, asked in the agent's own words: a
  // proposal at any of them, or the sign-in the task stopped for.
  const question = askAfter(turn, scope.before ?? before(conversation), [
    ...parts
      .filter((part) => part.connection !== at)
      .map((part) => ({ connection: part.connection })),
    ...parts
      .filter((part) => part.connection === at)
      .map((part) => ({ connection: part.connection })),
  ]);
  // Any of them may have stopped taking the sign-in during the turn.
  let lost: Record<string, unknown> = {};
  for (const part of parts) {
    const gone = lostAccess(conversation, part.connection, part.knewLost);
    if (!gone) continue;
    const { operations, ...rest } = gone;
    lost = {
      ...lost,
      ...rest,
      ...(part.connection === at ? { operations } : {}),
    };
  }
  const from = companyRef(conversation, originOf(at));
  return json(
    {
      text,
      spoken,
      language: languageOf(conversation),
      ...(question ? { question } : {}),
      ...(exact !== undefined ? { data: exact } : {}),
      trace: [...trace, ...parts.flatMap((part) => part.trace)],
      // Each Company's own lines, for the Inspector to say whose.
      traces: [
        ...(trace.length ? [{ from, trace }] : []),
        ...parts.map((part) => ({ from: part.ref, trace: part.trace })),
      ],
      steps,
      using: parts.map((part) => part.ref),
      mode: turn.provider,
      from,
      ...(scope.did.before ? { before: scope.did.before } : {}),
      ...turnState(at, conversation),
      company: parts.flatMap((part) =>
        part.shown.map((entry) => ({ ...entry, from: part.ref })),
      ),
      ...companiesNow(turn),
      ...lost,
      // Each Company's state, its proposals among it: a proposal at
      // each makes its own card in the transcript.
      ...companiesView(conversation),
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
