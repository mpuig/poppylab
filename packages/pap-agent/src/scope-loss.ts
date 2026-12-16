import type { Connection, Run } from "./run-types";
import { UserFacingError } from "./user-error";

/** Connection-only transport links to the live run, never the saved copy. */
const owners = new WeakMap<Connection, Run>();
const losses = new WeakMap<
  Run,
  { controller: AbortController; connections: Set<Connection> }
>();

function lossState(run: Run) {
  let state = losses.get(run);
  if (!state) {
    state = { controller: new AbortController(), connections: new Set() };
    losses.set(run, state);
  }
  return state;
}

export function bindScopeLoss(run: Run) {
  for (const connection of run.connections) owners.set(connection, run);
}

export function scopeLossOwner(connection: Connection) {
  const run = owners.get(connection);
  if (run?.connections.includes(connection)) return run;
}

export function scopeLossSignal(run: Run) {
  return lossState(run).controller.signal;
}

export function lostScopesAt(run: Run) {
  return losses.get(run)?.connections ?? [];
}

export function signalScopeLoss(run: Run, connection: Connection) {
  const { controller, connections } = lossState(run);
  connections.add(connection);
  const error = new AccountScopeReduced();
  controller.abort(error);
  return error;
}

export class AccountScopeReduced extends UserFacingError {
  override name = "AccountScopeReduced";
  constructor() {
    super(
      "The Company reduced your permissions. Ask again to continue with the remaining access.",
    );
  }
}
