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
import { outcomeAllowed, outcomeLine } from "./outcome-answer";
import { askOutcome, OUTCOME_TIMEOUT_MS } from "./outcome-question";
import type { Connection, Run } from "./runtime";
import { boundHistory } from "./session-memory";
import { recordOwnTold } from "./transcript";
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

/** The outcome question's bounds: a short object, quickly. */
const OUTCOME_ASK = { maxOutputTokens: 48, reasoning: 1024 };

/**
 * A message that asks how one change of this conversation ended ("did it
 * go through?"), answered by the agent's code from that change's stored
 * state, with no main model and no Company asked (`outcomeLine`): the
 * answer can't tell terms that wait as done, nor say a difference wrong.
 *
 * Which change, if any, is the model's word, from the agent's own list of
 * the conversation's changes and with no Company content
 * (`askOutcome`). Only for a change named on that list that the code may
 * answer about (`outcomeAllowed`), and only when the User asks: a User
 * who reports what they found out ("I checked, it went through") is the
 * model's, which records it with `record_outcome`. Anything else, demo
 * mode, no change to list, or no answer in time, leaves the turn to the
 * model, with its guard (`answerWithState`).
 */
export async function outcomeTurn(
  turn: HeldTurn,
  connections: readonly Connection[],
): Promise<Reply | undefined> {
  const run = turn.conversation;
  if (turn.provider === "demo") return undefined;
  const read = await askOutcome(
    (question) =>
      askModel(modelProvider(turn.provider), question, turn.modelConfig, {
        ...OUTCOME_ASK,
        timeout: OUTCOME_TIMEOUT_MS,
      }),
    turn.asked,
    connections,
  );
  if (!read) return undefined;
  const { connection, op } = read;
  if (read.kind === "reports") {
    turn.scope.trace.push(
      `The message reports how ${op.operation_id} ended · the model records it`,
    );
    return undefined;
  }
  if (!outcomeAllowed(connection, op)) return undefined;
  const text = outcomeLine(connection, op, languageOf(run));
  if (!text) return undefined;
  turn.scope.trace.push(
    `Answered from the agent's record: the message asks how ${op.operation_id} ended · no model or Company asked`,
  );
  // Its terms are what an account showed: kept with those accounts, and
  // told to the model, so a follow-up ("cancel that one") has it.
  const accounts = [
    ...new Set([
      originOf(connection),
      ...operationAccounts(connection, op.operation_id),
    ]),
  ];
  recordOwnTold(
    run,
    connection,
    accounts,
    turn.asked,
    text,
    turn.typed !== null,
  );
  boundHistory(run);
  return ownAnswer(turn, text, [], companiesView(run));
}
