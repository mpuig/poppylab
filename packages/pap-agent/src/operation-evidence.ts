import { createHash } from "node:crypto";
import { closesRevision } from "./operation-policy";
import { immutableRevisionTerms } from "./operation-validation";
import type { Connection, Operation } from "./run-types";

type Ledger = Pick<Connection, "closedRevisions" | "operationEvidence">;
type Evidence = NonNullable<Connection["operationEvidence"]>;
type ManualOnly = Evidence["manual"][string];
type Offer = Pick<
  Operation,
  "operation_id" | "revision" | "terms" | "expires_at"
>;

// Each index is bounded. If recording more would lose evidence, stop taking
// proposals on this connection, without touching any already-sent approvals.
export const MAX_OPERATION_EVIDENCE_ENTRIES = 512;
export const MAX_CLOSED_REVISIONS = 256;
export const fingerprint = (value: string) =>
  createHash("sha256").update(value).digest("base64url");
const revisionKey = (id: string, revision: string) =>
  fingerprint(JSON.stringify([id, revision]));
const termsDigest = (op: Offer) => fingerprint(immutableRevisionTerms(op));
const evidenceOf = (ledger: Ledger): Evidence =>
  (ledger.operationEvidence ??= { revisions: {}, manual: {} });

export class ClosedRevisionReplay extends Error {
  constructor() {
    super("Operation revision is not open for approval on this connection");
    this.name = "ClosedRevisionReplay";
  }
}

/** A requested replacement must be new even if old immutable terms match. */
export function knownRevision(ledger: Ledger, id: string, revision: string) {
  return (
    ledger.operationEvidence?.revisions[revisionKey(id, revision)] !== undefined
  );
}

export function assertHistoricalRevision(ledger: Ledger, offer: Offer) {
  const known =
    ledger.operationEvidence?.revisions[
      revisionKey(offer.operation_id, offer.revision)
    ];
  if (known !== undefined && known !== termsDigest(offer))
    throw Error("Company changed immutable revision");
}

export const revisionUnavailable = (
  ledger: Ledger,
  id: string,
  revision: string,
) => {
  const key = revisionKey(id, revision);
  return (
    ledger.operationEvidence?.saturated === true ||
    ledger.operationEvidence?.revisions[key] === null ||
    (ledger.closedRevisions?.length ?? 0) >= MAX_CLOSED_REVISIONS ||
    (ledger.closedRevisions?.includes(key) ?? false)
  );
};

function rememberRevision(ledger: Ledger, key: string, digest: string | null) {
  const evidence = evidenceOf(ledger);
  const known = evidence.revisions[key];
  if (known !== undefined) {
    if (known !== digest) evidence.revisions[key] = null;
  } else if (
    Object.keys(evidence.revisions).length < MAX_OPERATION_EVIDENCE_ENTRIES
  ) {
    evidence.revisions[key] = digest;
  } else evidence.saturated = true;
}

function rememberManualOnly(ledger: Ledger, key: string, flags: ManualOnly) {
  const evidence = evidenceOf(ledger);
  const known = evidence.manual[key];
  if (
    known ||
    Object.keys(evidence.manual).length < MAX_OPERATION_EVIDENCE_ENTRIES
  )
    evidence.manual[key] = { ...known, ...flags };
  else evidence.saturated = true;
}

export function rememberSupersededAgentApproval(ledger: Ledger, id: string) {
  rememberManualOnly(ledger, fingerprint(id), { superseded: true });
}

export function applyManualOnly(ledger: Ledger, op: Operation) {
  const flags = ledger.operationEvidence?.manual[fingerprint(op.operation_id)];
  if (flags?.declined) op.agentDeclined ??= {};
  if (flags?.superseded) op.agentSuperseded = true;
  if (flags?.tapOnly) op.tapOnly = true;
  if (flags?.refused || flags?.tapOnly) op.requiresHumanApproval = true;
}

function rememberClosure(ledger: Ledger, key: string) {
  const closed = (ledger.closedRevisions ??= []);
  if (closed.length < MAX_CLOSED_REVISIONS && !closed.includes(key))
    closed.push(key);
}

export function closeSupersededRevision(ledger: Ledger, op: Operation) {
  rememberClosure(ledger, revisionKey(op.operation_id, op.revision));
}

export function rememberOperation(ledger: Ledger, op: Operation) {
  const key = revisionKey(op.operation_id, op.revision);
  rememberRevision(ledger, key, termsDigest(op));
  if (closesRevision(op)) rememberClosure(ledger, key);
  const refused = op.state === "refused" || op.requiresHumanApproval;
  if (op.agentDeclined || op.agentSuperseded || refused || op.tapOnly)
    rememberManualOnly(ledger, fingerprint(op.operation_id), {
      ...(op.tapOnly ? { tapOnly: true } : {}),
      ...(refused ? { refused: true } : {}),
      ...(op.agentDeclined ? { declined: true } : {}),
      ...(op.agentSuperseded ? { superseded: true } : {}),
    });
}

export function rememberOperations(
  connection: Ledger & Pick<Connection, "operations">,
) {
  for (const op of Object.values(connection.operations ?? {}))
    rememberOperation(connection, op);
}

export function mergeOperationEvidence(
  current: Ledger & Pick<Connection, "operations">,
  incoming: Ledger & Pick<Connection, "operations">,
) {
  // Capture both sides before card merge precedence can drop either one.
  rememberOperations(current);
  const evidence = incoming.operationEvidence;
  if (evidence) {
    for (const [key, digest] of Object.entries(evidence.revisions))
      rememberRevision(current, key, digest);
    for (const [key, flags] of Object.entries(evidence.manual))
      rememberManualOnly(current, key, flags);
    if (evidence.saturated) evidenceOf(current).saturated = true;
  }
  for (const digest of incoming.closedRevisions ?? [])
    rememberClosure(current, digest);
  for (const op of Object.values(incoming.operations ?? {}))
    rememberOperation(current, op);
}
