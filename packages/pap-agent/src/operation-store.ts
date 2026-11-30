import { originOf } from "./connections";
import { changesNothing } from "./operation-presentation";
import type { Connection, Operation } from "./runtime";
import { validateOperation } from "./operation-validation";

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

/** What the model is told when a proposal it asked for would change nothing. */
export const unchangedResult = () => ({
  status: "no_change",
  note: "Nothing was proposed: these terms change nothing, since what they would set is already so. Don't ask for the same change again; tell the user it is already that way, or ask what they want instead.",
});

/**
 * What the model is told with terms that wait for the User. The agent's
 * own question about them follows its answer, so a question of the
 * model's in the same answer would be a second one, and the User's reply
 * could be to either: the model asks first, or asks nothing.
 */
export const APPROVAL_NOTE =
  "Nothing was done. The agent asks the user right after your answer whether to approve these exact terms; your words can't approve it. Ask the user nothing in this answer, so their reply is to that question.";

/**
 * Validates and stores an operation from approval_required (Operations v3).
 * One whose approval was sent with an unknown outcome is returned as stored,
 * still `uncertain`: callers tell the model that with `outcomeUnknown`.
 */
export function recordOperation(
  connection: {
    operations?: Record<string, Operation>;
    companyAccount?: string | undefined;
  },
  raw: unknown,
  request: NonNullable<Operation["request"]>,
  /** The operation is the Company's answer to an approval, not to a request. */
  answersApproval = false,
  /**
   * The Company's names for its terms' fields (`term-labels.ts`); without
   * them, new terms for the same action keep the ones it had.
   */
  labels?: Record<string, string>,
) {
  const previous =
    connection.operations?.[
      (raw as { operation_id?: string } | undefined)?.operation_id ?? ""
    ];
  const clean = validateOperation(raw, previous);
  // §7: while an approval's outcome is unknown, nothing new is approved or
  // put to the User. The operation in answer to another request for the
  // action, in the same revision or a new one, doesn't say whether the
  // approval was performed. So it isn't kept: what is stored stays, with the
  // approval Retry resends. Only an answer to that approval settles it.
  if (previous?.state === "uncertain" && !answersApproval) return previous;
  if (Date.parse(clean.expires_at) <= Date.now())
    throw new Error("Invalid proposal response");
  // Never a card that changes nothing: "from Thursday to Thursday".
  if (changesNothing({ ...clean, state: "proposed" }))
    throw new UnchangedProposal();
  // The same revision again (the model asked twice) keeps its approval, so
  // it goes out as first sent (§7), unless the Company declined it (§6:
  // never sent again). A new revision needs a new approval.
  const same = previous?.revision === clean.revision ? previous : undefined;
  const op: Operation = {
    ...clean,
    state: "proposed",
    request,
    changed: Date.now(),
    ...(labels && Object.keys(labels).length
      ? { labels }
      : previous?.labels
        ? { labels: previous.labels }
        : {}),
    // Whose sign-in these terms came to, in Iris's own name for it.
    ...(connection.companyAccount
      ? { account: connection.companyAccount }
      : {}),
    // When this revision first came: the same one again keeps it (one
    // stored before revisions were timed stays untimed).
    ...(!same
      ? { offered: Date.now() }
      : same.offered !== undefined
        ? { offered: same.offered }
        : {}),
    ...(same?.approval && same.state !== "refused"
      ? { approval: same.approval }
      : {}),
    // The same terms again: the Inspector already says why the User's
    // standing instruction left them to the User.
    ...(same?.notApplied ? { notApplied: same.notApplied } : {}),
    // §6: once the Company declined an agent approval, Iris must not
    // approve a new revision for the same action without asking the User,
    // so the decline stays with the operation whatever the revision.
    ...(previous?.agentDeclined
      ? { agentDeclined: previous.agentDeclined }
      : {}),
    // §5: the same once the Company answered an agent approval with new
    // terms, so asking for them again doesn't hand them back to the rule.
    ...(previous?.agentSuperseded
      ? { agentSuperseded: previous.agentSuperseded }
      : {}),
  };
  const ops = (connection.operations ??= {});
  // Bounded, newest last. An approval whose outcome is unknown is never
  // dropped to make room (§7): it stays until its outcome is known.
  const settled = Object.keys(ops).filter(
    (id) => id !== op.operation_id && !mustReconcile(ops[id]!),
  );
  const over = Object.keys(ops).length + (previous ? 0 : 1) - MAX_OPERATIONS;
  if (!previous && over > settled.length) throw new ProposalsFull();
  for (const id of settled.slice(0, Math.max(0, over))) delete ops[id];
  ops[op.operation_id] = op;
  return op;
}

/** How many proposals a connection keeps. */
export const MAX_OPERATIONS = 20;
/**
 * An operation the agent has to find out about before anything new is
 * approved for its action (§7): an approval of it was sent, and what came
 * of it isn't known.
 */
const mustReconcile = (op: Operation) => op.state === "uncertain";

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

/**
 * What the model is told when the operation it asked for again is still
 * `uncertain`: the terms the approval was for, never the ones offered since,
 * and that no new proposal waits.
 */
export const outcomeUnknown = (op: Operation) => ({
  status: "outcome_unknown",
  operation_id: op.operation_id,
  ...(op.summary ? { summary: op.summary } : {}),
  terms: op.terms,
  note: "An approval of these terms was already sent and its outcome is unknown: the change may have been made. Nothing new was proposed, so there is nothing to approve: what the Company answered now doesn't say whether that approval was performed. Tell the user what is unknown and what they can do: retry the same approval, which the Company performs at most once, or check with the Company whether the change was made and say what they found, which settles it as their word. Don't ask for the change again.",
});

type Proposals = Pick<Connection, "url" | "operations" | "operationAccounts">;

/**
 * The Companies whose accounts could be in one of this connection's
 * proposals, when one of them is another Company's; none otherwise.
 */
export const operationAccounts = (
  connection: Pick<Connection, "operationAccounts">,
  id: string | undefined,
): readonly string[] => connection.operationAccounts?.[id ?? ""] ?? [];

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
export function keepUncertainOperations(
  connection: Pick<Connection, "operations" | "operationAccounts">,
) {
  const unknown = Object.entries(connection.operations ?? {}).filter(
    ([, op]) => op.state === "uncertain",
  );
  connection.operations = Object.fromEntries(unknown);
  const accounts = connection.operationAccounts;
  const listed = Object.fromEntries(
    unknown.flatMap(([id]) => (accounts?.[id] ? [[id, accounts[id]]] : [])),
  );
  if (Object.keys(listed).length) connection.operationAccounts = listed;
  else delete connection.operationAccounts;
}

/**
 * New terms that answer an approval hold what the approved ones held: the
 * Company wrote them for the same request. Under the same operation ID
 * they are listed already; under another, they are listed as the first.
 */
export function inheritOperationAccounts(
  connection: Proposals,
  from: string,
  to: string,
) {
  const had = operationAccounts(connection, from);
  if (from === to || !had.length) return;
  connection.operationAccounts = {
    ...connection.operationAccounts,
    [to]: [...new Set([...had, ...operationAccounts(connection, to)])],
  };
}
