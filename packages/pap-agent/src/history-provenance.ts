import { cameFrom, from, originOf } from "./connections";
import type { Connection, Run, Turn } from "./runtime";

/**
 * The Companies whose accounts could be in a turn of the model's context.
 * A turn stored before turns listed them is taken to hold its own
 * Company's, when that one is signed in now.
 */
export const accountsOfTurn = (run: Pick<Run, "connections">, turn: Turn) =>
  turn.accounts ??
  run.connections
    .filter((c) => c.accountToken && cameFrom(turn, c))
    .map(originOf);

/**
 * The Companies whose accounts could be in what a turn with `connection`
 * says: its own, when it is signed in, and those of the turns a model was
 * sent with it (`context`). A model is sent the last turns of the whole
 * conversation, whichever Company each was with, so its answer to a turn
 * with one Company can repeat what it read with another's account. The
 * demo's rules are sent none, and answer from the turn's own Company.
 */
export const accountsIn = (
  run: Pick<Run, "connections">,
  connection: Connection,
  context: readonly Turn[] = [],
) => [
  ...new Set([
    ...(connection.accountToken ? [originOf(connection)] : []),
    ...context.flatMap((turn) => accountsOfTurn(run, turn)),
  ]),
];

/**
 * The same for a turn with several Companies: what it says, and every
 * request it made, can hold what it read at any of them.
 */
export const turnAccounts = (
  run: Pick<Run, "connections">,
  turn: readonly Connection[],
  context: readonly Turn[] = [],
) => [
  ...new Set([
    ...turn.flatMap((c) => accountsIn(run, c, context)),
    // A turn with no Company (`chat-own.ts`) holds its context's.
    ...context.flatMap((t) => accountsOfTurn(run, t)),
  ]),
];

/**
 * Adds turns to the model's context, each with the Company it was with
 * and the Companies whose accounts could be in it.
 */
export function appendHistory(
  run: Run,
  connection: Pick<Connection, "url"> | undefined,
  accounts: readonly string[],
  ...turns: Turn[]
) {
  run.history.push(
    ...turns.map((turn) => ({
      ...turn,
      ...(connection ? from(connection) : {}),
      accounts: [...accounts],
    })),
  );
}
