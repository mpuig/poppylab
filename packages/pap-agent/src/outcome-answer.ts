/**
 * The answer to a User who asks whether, or how, a change they asked for
 * was made: written by the agent's code from the stored state of each
 * change, never by a model. A model asked it answered from the turns it
 * was sent, or from what it inferred, and could tell terms that still
 * waited as done; the state is what was done.
 *
 * Whether a message is such a question is the routing model's word
 * (`aboutOutcome` in `routing.ts`), in any language. The answer is the
 * same few lines for every Company: each change's state, who decided,
 * and, for one that was made, what changed, worked out from its terms
 * (`termDifferences`). An item's name is the Company's, quoted as theirs.
 *
 * Plain data and no I/O.
 */
import { proposalName } from "./approval-question";
import { companyName } from "./connections";
import { quoteIn, type Language } from "./language";
import { say } from "./lines";
import { differenceText, termDifferences } from "./operation-presentation";
import type { Connection, Operation } from "./runtime";

/** How many changes the answer names, the latest first. */
export const OUTCOME_LIMIT = 3;

/** The changes of this conversation at these Companies, the latest first. */
export function changesAt(connections: readonly Connection[]) {
  return connections
    .flatMap((connection) =>
      Object.values(connection.operations ?? {})
        .filter((op) => op.state !== "superseded")
        .map((op) => ({ connection, op })),
    )
    .sort((a, b) => (b.op.changed ?? 0) - (a.op.changed ?? 0));
}

/**
 * Whether what a change was may be said to the User from its terms in
 * detail: proposed with the account signed in there now, never in a
 * Direct Conversation, as the model is told it (`wordsAllowed`). Its
 * name and amount, which the agent's questions say, always may.
 */
const detailed = (connection: Connection, op: Operation) =>
  !op.direct &&
  !!connection.accountToken &&
  !!connection.companyAccount &&
  op.account === connection.companyAccount;

/** One change's state, in the agent's own line. */
function outcomeLine(
  connection: Connection,
  op: Operation,
  language: Language,
  now: number,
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
        changes: detailed(connection, op)
          ? termDifferences(op).map(
              (d) =>
                `${d.named ? quoteIn(language, d.item) : d.item}${language === "fr" ? " : " : ": "}${differenceText(d)}`,
            )
          : [],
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

/**
 * The agent's answer about how the changes at these Companies ended: the
 * latest `OUTCOME_LIMIT`, a line each, and how many more there are. None
 * when there are none.
 */
export function outcomeAnswer(
  connections: readonly Connection[],
  language: Language,
  now = Date.now(),
) {
  const all = changesAt(connections);
  const named = all.slice(0, OUTCOME_LIMIT);
  const lines = named.flatMap(
    ({ connection, op }) => outcomeLine(connection, op, language, now) ?? [],
  );
  if (!lines.length) return undefined;
  const more = all.length - named.length;
  return {
    text: [
      ...lines,
      ...(more ? [say(language, "outcomeMore", { count: more })] : []),
    ].join("\n"),
    named,
  };
}
