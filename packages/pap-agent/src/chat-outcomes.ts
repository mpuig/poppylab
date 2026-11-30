/**
 * Outcomes: an approval sent whose result the agent never learned, what
 * the User says they found out about it ("it was done"), and the User's
 * question about how a change ended, answered from the agent's record.
 */
import { askModel } from "@poppy-lab/llm-adapters/server";
import { actOn } from "./account";
import { proposalName } from "./approval-question";
import { ownAnswer, type HeldTurn } from "./chat-turn";
import { companyName, companyRef, originOf } from "./connections";
import { companiesView } from "./conversation-view";
import { modelProvider } from "./free-model";
import { languageOf } from "./language";
import { say } from "./lines";
import { operationAccounts } from "./operation-store";
import { changesAt, outcomeAnswer } from "./outcome-answer";
import { aboutOutcome } from "./routing";
import type { Connection, Run } from "./runtime";
import { boundHistory } from "./session-memory";
import { recordAsked } from "./transcript";
import type { Caller, Reply } from "./web";
import { says, type Answered } from "./chat-questions";

/**
 * The approvals sent whose outcome is unknown, at any of the
 * conversation's Companies: the Company the page has selected says
 * nothing of which one the User's words are about.
 */
export function unknownOutcomes(run: Run) {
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
export async function settleInWords(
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

/** The question whether a message is about an outcome: a line, quickly. */
const OUTCOME_ASK = { timeout: 10000, maxOutputTokens: 32, reasoning: 1024 };

/**
 * A question about how a change ended ("did it go through?", "¿qué cambió
 * al final?"), answered by the agent's code from the stored state, with no
 * main model and no Company asked (`outcomeAnswer`): the answer can't tell
 * terms that wait as done, nor say a difference wrong. Only when the
 * turn's Companies hold changes of this conversation, and the routing
 * model says the message asks about that and nothing else
 * (`Routed.aboutOutcome`), or, when no routing question was asked, the
 * same model asked only that (`aboutOutcome`). Demo mode, a routing call
 * that gave no word, or a question that fails leave the turn to the
 * model, with its guard (`answerWithState`).
 */
export async function outcomeTurn(
  turn: HeldTurn,
  connections: readonly Connection[],
): Promise<Reply | undefined> {
  const run = turn.conversation;
  if (turn.provider === "demo" || turn.aboutOutcome === null) return undefined;
  if (!changesAt(connections).length) return undefined;
  const about =
    turn.aboutOutcome ??
    (await aboutOutcome(
      (question) =>
        askModel(
          modelProvider(turn.provider),
          question,
          turn.modelConfig,
          OUTCOME_ASK,
        ),
      turn.asked,
    ));
  turn.aboutOutcome = about ?? null;
  if (!about) return undefined;
  const language = languageOf(run);
  const answer = outcomeAnswer(connections, language);
  if (!answer) return undefined;
  turn.scope.trace.push(
    "Answered from the agent's record: the message asks how a change ended · no model or Company asked",
  );
  // Its terms are what an account showed: kept with those accounts.
  const accounts = [
    ...new Set(
      answer.named.flatMap(({ connection, op }) => [
        ...(connection.accountToken ? [originOf(connection)] : []),
        ...operationAccounts(connection, op.operation_id),
      ]),
    ),
  ];
  recordAsked(run, answer.named[0]!.connection, accounts, {
    ...(turn.typed === null ? {} : { said: turn.typed ?? turn.asked }),
    text: answer.text,
  });
  boundHistory(run);
  return ownAnswer(turn, answer.text, [], companiesView(run));
}
