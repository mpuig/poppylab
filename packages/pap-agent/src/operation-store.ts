import { createHash } from "node:crypto";
import { originOf } from "./connections";
import { changesNothing } from "./operation-presentation";
import type { Connection, Operation, OperationState } from "./run-types";
import {
  compareCodeUnits,
  validateOperation,
  validateRevision,
} from "./operation-validation";

/**
 * A proposal whose terms change nothing: its before is its after. It is
 * never kept, so never shown to the User to approve.
 */
export class UnchangedProposal extends Error {
  constructor() {
    super("Proposal changes nothing");
    this.name = "UnchangedProposal";
  }
}

type Operations = Pick<
  Connection,
  "operations" | "operationAccounts" | "companyAccount" | "retiredActions"
>;

// Never rotate away replay protection. At capacity stop accepting new actions
// on this connection, but allow outstanding approvals to be reconciled.
const MAX_RETIRED = 256;
const fingerprint = (id: string) =>
  createHash("sha256").update(id).digest("base64url");

export function retiredAction(connection: Operations, id: string) {
  return connection.retiredActions?.includes(fingerprint(id)) ?? false;
}

export function mergeRetiredActions(current: Operations, stale: Operations) {
  if (!stale.retiredActions?.length) return;
  current.retiredActions = [
    ...new Set([...(current.retiredActions ?? []), ...stale.retiredActions]),
  ].slice(0, MAX_RETIRED);
}

export function retireAction(connection: Operations, op: Operation) {
  if (op.state !== "succeeded") return;
  const retired = (connection.retiredActions ??= []);
  const key = fingerprint(op.operation_id);
  if (retired.length < MAX_RETIRED && !retired.includes(key)) retired.push(key);
}

type OfferContext = {
  answers?: Operation;
  labels?: Record<string, string> | undefined;
  direct?: true;
};

export const storedOperation = (connection: Operations, id: string) =>
  own(connection.operations, id);

function own<T>(entries: Record<string, T> | undefined, id: string) {
  return entries && Object.hasOwn(entries, id) ? entries[id] : undefined;
}

/** An unresolved legacy record cannot establish that its account context survived. */
export function accountWordsWithheld(
  op: Partial<Pick<Operation, "accountWords" | "state" | "userSaid">>,
) {
  return (
    op.accountWords === "withheld" ||
    (op.accountWords !== "tracked" &&
      (op.state === "uncertain" || op.userSaid !== undefined))
  );
}

/** Records only a new proposal; a replay of a completed or unresolved operation leaves it untouched. */
export function recordOperation(
  connection: Operations,
  raw: unknown,
  request: NonNullable<Operation["request"]>,
  { answers, labels, direct }: OfferContext = {},
) {
  const clean = validateOperation(raw);
  const previous = storedOperation(connection, clean.operation_id);
  const retired = connection.retiredActions;
  if (
    retiredAction(connection, clean.operation_id) ||
    (!previous && retired && retired.length >= MAX_RETIRED)
  )
    throw new Error("Operation no longer available on this connection");
  validateRevision(clean, previous);
  if (hasState(previous, "succeeded")) return previous;
  // §7: an answer to a retry with different terms does not resolve it.
  const answeringUncertain = mustReconcile(answers);
  if (
    answeringUncertain &&
    (answers.operation_id !== clean.operation_id ||
      answers.revision !== clean.revision)
  )
    return answers;
  if (mustReconcile(previous) && answers !== previous) return previous;

  const now = Date.now();
  if (Date.parse(clean.expires_at) <= now)
    throw new Error("Invalid proposal response");
  if (changesNothing({ ...clean, state: "proposed" }))
    throw new UnchangedProposal();

  const same = previous?.revision === clean.revision ? previous : undefined;
  // Never reuse an approval the Company already answered. When we do keep
  // an approval, keep the exact request that carried it as well (§6–7).
  const approval =
    !answers && same?.state === "proposed" ? same.approval : undefined;
  const provenance = answers ?? same;
  const account = provenance ? provenance.account : connection.companyAccount;
  const withheld = [answers, previous].some(
    (op) => op && accountWordsWithheld(op),
  );
  const termLabels =
    (labels && Object.keys(labels).length ? labels : undefined) ??
    answers?.labels ??
    previous?.labels;
  const agentDeclined = answers?.agentDeclined ?? previous?.agentDeclined;
  const agentSuperseded = answers?.agentSuperseded || previous?.agentSuperseded;
  const ops = connection.operations ?? {};
  const entries = Object.values(ops);
  const over = entries.length + (previous ? 0 : 1) - MAX_OPERATIONS;
  const evictable = entries.filter(
    (entry) => entry !== previous && !mustReconcile(entry),
  );
  if (!previous && over > evictable.length) throw new ProposalsFull();

  const op: Operation<"proposed"> = {
    ...clean,
    state: "proposed",
    request:
      (approval || (same?.direct && !direct)) && same?.request
        ? same.request
        : request,
    changed: now,
    // A persistent tie-breaker: multiple updates can share one millisecond.
    recordedOrder:
      Math.max(0, ...entries.map((entry) => entry.recordedOrder ?? 0)) + 1,
    ...(!same
      ? { offered: now }
      : same.offered !== undefined
        ? { offered: same.offered }
        : {}),
    ...(termLabels ? { labels: termLabels } : {}),
    ...(account ? { account } : {}),
    ...(withheld
      ? { accountWords: "withheld" }
      : account
        ? { accountWords: "tracked" }
        : {}),
    ...(direct || previous?.direct || answers?.direct ? { direct: true } : {}),
    ...(approval ? { approval } : {}),
    ...(same?.notApplied ? { notApplied: same.notApplied } : {}),
    ...(agentDeclined ? { agentDeclined } : {}),
    ...(agentSuperseded ? { agentSuperseded } : {}),
  };
  const accounts = answers && [
    ...new Set([
      ...operationAccounts(connection, answers.operation_id),
      ...operationAccounts(connection, op.operation_id),
    ]),
  ];
  if (over > 0) {
    for (const entry of evictable.sort(compareOperationAge).slice(0, over)) {
      retireAction(connection, entry);
      delete ops[entry.operation_id];
      if (connection.operationAccounts)
        delete connection.operationAccounts[entry.operation_id];
    }
  }
  (connection.operations ??= ops)[op.operation_id] = op;
  if (accounts?.length)
    (connection.operationAccounts ??= {})[op.operation_id] = accounts;
  return op;
}

function compareOperationAge(a: Operation, b: Operation) {
  return (
    (a.changed ?? a.offered ?? 0) - (b.changed ?? b.offered ?? 0) ||
    (a.recordedOrder ?? 0) - (b.recordedOrder ?? 0) ||
    compareCodeUnits(a.operation_id, b.operation_id)
  );
}

/** How many proposals a connection keeps. */
export const MAX_OPERATIONS = 20;
/**
 * An operation the agent has to find out about before anything new is
 * approved for its action (§7): an approval of it was sent, and what came
 * of it isn't known.
 */
const mustReconcile = (op: Operation | undefined) => hasState(op, "uncertain");

function hasState<State extends OperationState>(
  op: Operation | undefined,
  state: State,
): op is Operation<State> {
  return op?.state === state;
}

/**
 * A new proposal with nowhere to keep it: every place a connection has
 * for proposals holds an approval whose outcome isn't known yet, and none
 * of those may be forgotten (§7). Nothing was recorded, and nothing was
 * performed: the Company only proposed it.
 */
export class ProposalsFull extends Error {
  readonly code = "proposals_full";
  constructor() {
    super("Proposals full: every one kept has an unknown outcome");
    this.name = "ProposalsFull";
  }
}

type Proposals = Pick<Connection, "url" | "operations" | "operationAccounts">;

/**
 * The Companies whose accounts could be in one of this connection's
 * proposals, when one of them is another Company's; none otherwise.
 */
export const operationAccounts = (
  connection: Pick<Connection, "operationAccounts">,
  id: string | undefined,
): readonly string[] => own(connection.operationAccounts, id ?? "") ?? [];

/**
 * Notes whose accounts could be in the proposals a turn left with this
 * connection: every one that isn't in `before`, the proposals it had when
 * the turn began. `accounts` are the turn's (`accountsIn`): a model is
 * sent the turns with every Company, so the request it makes of this one
 * can name what it read with another's account, and the Company's terms
 * then repeat it. A proposal is listed only when one of the accounts is
 * another Company's; this Company's own reset drops its proposals anyway.
 *
 * A Company keeps an operation under its ID, with what it was first asked
 * for, so a proposal that comes again under the same ID keeps the
 * accounts it had. What is listed for a proposal that is gone goes too.
 */
export function noteOperationAccounts(
  connection: Proposals,
  before: ReadonlySet<Operation>,
  accounts: readonly string[],
) {
  const own = originOf(connection);
  const foreign = accounts.some((origin) => origin !== own);
  const listed: Record<string, string[]> = {};
  for (const [id, op] of Object.entries(connection.operations ?? {})) {
    const had = operationAccounts(connection, id);
    const now = before.has(op) || !foreign ? [] : accounts;
    if (had.length || now.length) listed[id] = [...new Set([...had, ...now])];
  }
  if (Object.keys(listed).length) connection.operationAccounts = listed;
  else delete connection.operationAccounts;
}

/**
 * Clears a connection's proposals except approvals that were sent and whose
 * outcome isn't known (`state === "uncertain"`), along with the account
 * taint entries listed for those that stay. Used by every account reset so
 * an in-flight approval isn't lost and asked for a second time
 * (Operations v3 §7).
 */
export function keepUncertainOperations(connection: Operations) {
  for (const op of Object.values(connection.operations ?? {}))
    retireAction(connection, op);
  const unknown = Object.entries(connection.operations ?? {}).filter(([, op]) =>
    mustReconcile(op),
  );
  connection.operations = Object.fromEntries(unknown);
  const accounts = connection.operationAccounts;
  const listed = Object.fromEntries(
    unknown.flatMap(([id]) => {
      const held = own(accounts, id);
      return held ? [[id, held] as const] : [];
    }),
  );
  if (Object.keys(listed).length) connection.operationAccounts = listed;
  else delete connection.operationAccounts;
}
