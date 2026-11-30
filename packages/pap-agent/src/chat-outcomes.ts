/**
 * Unknown outcomes: an approval sent whose result the agent never learned,
 * and what the User says they found out about it ("it was done").
 */
import { actOn } from "./account";
import { proposalName } from "./approval-question";
import type { HeldTurn } from "./chat-turn";
import { companyName, companyRef, originOf } from "./connections";
import { companiesView } from "./conversation-view";
import { languageOf } from "./language";
import { say } from "./lines";
import type { Run } from "./runtime";
import type { Caller } from "./web";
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
