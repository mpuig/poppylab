/**
 * Outcomes: the User's question about how a change ended, answered from
 * the agent's record. What the User says they found out about an
 * approval whose outcome is unknown is the model's to record, with its
 * tool and its guard (`outcome-tool.ts`).
 */
import { ownAnswer, readingOf, type HeldTurn } from "./chat-turn";
import { originOf } from "./connections";
import { companiesView } from "./conversation-view";
import { languageOf } from "./language";
import { spans } from "./message-reading";
import { operationAccounts } from "./operation-store";
import { outcomeAllowed, outcomeLine } from "./outcome-answer";
import { boundHistory } from "./session-memory";
import { recordOwnTold } from "./transcript";
import type { Reply } from "./web";

/**
 * Whether the words that carry the reading's outcome are the User's own,
 * of the request this turn answers: the message they typed, or the
 * request that waited, which a Company's name answered (`turn.asked`).
 */
export const reportedIn = (
  turn: Pick<HeldTurn, "asked" | "written">,
  because: string | null,
) => spans(turn.asked, because) || spans(turn.written, because);

/**
 * A message that asks how one change of this conversation ended ("did it
 * go through?"), answered by the agent's code from that change's stored
 * state, with no main model and no Company asked (`outcomeLine`): the
 * answer can't tell terms that wait as done, nor say a difference wrong.
 *
 * Which change, if any, is the reading's word (`message-reading.ts`), of
 * the request this turn answers (`reportedIn`): the message, or the
 * request that waited for the User to say which Company it was for,
 * from the agent's own list of the conversation's changes and with no
 * Company content. Only for a change named on that list that the code may
 * answer about (`outcomeAllowed`), and only when the User asks: a User
 * who reports what they found out ("I checked, it went through") is the
 * model's, which records it with `record_outcome`. Anything else, demo
 * mode, no change named, or no reading in time, leaves the turn to the
 * model, with its guard (`answerWithState`).
 */
export async function outcomeTurn(turn: HeldTurn): Promise<Reply | undefined> {
  const run = turn.conversation;
  // With no change listed, the reading can name none: not waited for.
  if (turn.provider === "demo" || !turn.outcomesListed) return undefined;
  const reading = await readingOf(turn);
  const read = reading?.outcome;
  if (!read || !reportedIn(turn, reading.because)) return undefined;
  const { connection, op } = read.about;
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
