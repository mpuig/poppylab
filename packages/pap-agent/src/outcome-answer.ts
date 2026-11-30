/**
 * The answer to a User who asks whether, or how, one change they asked
 * for was made: written by the agent's code from that change's stored
 * state, never by a model. A model asked it answered from the turns it
 * was sent, or from what it inferred, and could tell terms that still
 * waited as done; the state is what was done.
 *
 * Which change a message asks about is the model's word, from the agent's
 * own list (`outcome-question.ts`). The answer is one line, the same for
 * every Company: the change's state, who decided, and, for one that was
 * made, what the approved terms changed (`termDifferences`). An item's
 * name is the Company's, quoted as theirs.
 *
 * Plain data and no I/O.
 */
import { proposalName } from "./approval-question";
import { companyName } from "./connections";
import { quoteIn, type Language } from "./language";
import { say } from "./lines";
import { differenceText, termDifferences } from "./operation-presentation";
import type { Connection, Operation } from "./runtime";

/**
 * Whether the agent's code may answer about a change: proposed with the
 * account signed in there now, and never in a Direct Conversation, as
 * the model is told it (`wordsAllowed`). Any other is the model's turn,
 * which the operations note tells its state.
 */
export const outcomeAllowed = (connection: Connection, op: Operation) =>
  !op.direct &&
  op.state !== "superseded" &&
  !!connection.accountToken &&
  !connection.accountUnavailable &&
  !!connection.companyAccount &&
  op.account === connection.companyAccount;

/** One change's state, in the agent's own line. */
export function outcomeLine(
  connection: Connection,
  op: Operation,
  language: Language,
  now = Date.now(),
) {
  const name = companyName(connection);
  const what = proposalName(op, name, language);
  switch (op.state) {
    case "proposed":
      return Date.parse(op.expires_at) > now
        ? say(language, "outcomeWaits", {
            what,
            name,
            refused: op.notPerformed === "refused",
          })
        : say(language, "outcomeExpired", { what, yourWord: false });
    case "succeeded":
      return say(language, "outcomeDone", {
        what,
        name,
        by: op.userSaid
          ? "yourWord"
          : op.approvedBy?.approver === "agent"
            ? "agent"
            : "you",
        changes: termDifferences(op).map(
          (d) =>
            `${d.named ? quoteIn(language, d.item) : d.item}${language === "fr" ? " : " : ": "}${differenceText(d)}`,
        ),
      });
    case "declined":
      return say(language, "outcomeDeclined", {
        what,
        byAgent: op.declinedBy?.decider === "agent",
      });
    case "refused":
      return say(language, "outcomeRefused", { what, name });
    case "expired":
      return say(language, "outcomeExpired", {
        what,
        yourWord: op.userSaid?.outcome === "not_done",
      });
    case "uncertain":
      return say(language, "outcomeUncertain", { what, name });
    case "superseded":
      return undefined;
  }
}
