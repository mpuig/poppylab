import { connectionAt, originOf } from "./connections";
import { accountWordsWithheld, operationAccounts } from "./operation-store";
import type { Connection, Operation, Run, Turn } from "./runtime";

/** Direct operations have state metadata but no terms or model-operated controls. */
export const outsideDirectConversation = (op: Pick<Operation, "direct">) =>
  !op.direct;

function accountAvailable(connection: Connection | undefined) {
  return !!connection?.accountToken && !connection.accountUnavailable;
}

/** The agent may describe terms only for the account that received them. */
export function outcomeAllowed(connection: Connection, op: Operation) {
  return (
    outsideDirectConversation(op) &&
    !accountWordsWithheld(op) &&
    op.state !== "superseded" &&
    accountAvailable(connection) &&
    !!connection.companyAccount &&
    op.account === connection.companyAccount &&
    // An uncertain operation can survive a reset of another account it
    // includes. Its stored origins cannot prove continuity of those accounts,
    // even after the user reports how it ended.
    !(
      (op.state === "uncertain" || op.userSaid !== undefined) &&
      operationAccounts(connection, op.operation_id).some(
        (origin) => origin !== originOf(connection),
      )
    )
  );
}

/** A model tool may additionally use only accounts the turn already holds. */
export function wordsAllowed(
  connection: Connection,
  op: Operation,
  accounts: readonly string[],
) {
  return (
    outcomeAllowed(connection, op) &&
    [
      originOf(connection),
      ...operationAccounts(connection, op.operation_id),
    ].every((origin) => accounts.includes(origin))
  );
}

/** Replace a direct result (including a refusal reason) before it can enter history. */
export function outcomeHistoryTurn(
  connection: Connection,
  op: Partial<
    Pick<
      Operation,
      "direct" | "account" | "accountWords" | "state" | "userSaid"
    >
  >,
  outcome: "performed" | "declined",
  content: string,
): Turn | undefined {
  if (!outsideDirectConversation(op)) {
    const company =
      connection.company?.document.organization.name ?? "the Company";
    content =
      outcome === "performed"
        ? `(An operation proposed in the user's direct conversation with ${company} was approved and performed.)`
        : `(The Company declined an operation proposed in the user's direct conversation with ${company}. Nothing was performed.)`;
  } else if (
    accountWordsWithheld(op) ||
    (op.account !== undefined &&
      (!accountAvailable(connection) ||
        op.account !== connection.companyAccount))
  ) {
    return undefined;
  }
  return { role: "assistant", content, outcome: true, disclosureChecked: true };
}

/** Account resets remove stale turns; also reject outcomes with unavailable accounts. */
export function outcomeHistoryAllowed(
  run: Pick<Run, "connections">,
  turn: Turn,
) {
  return (
    !turn.outcome ||
    (turn.accounts ?? []).every((origin) =>
      accountAvailable(connectionAt(run, origin)),
    )
  );
}

/** Neither approval outcomes nor direct activity become durable model memory. */
export const summaryTurnAllowed = (turn: Turn) => !turn.outcome && !turn.direct;
