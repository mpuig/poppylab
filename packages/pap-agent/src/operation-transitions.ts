import { accountWordsWithheld } from "./operation-store";
import type { Operation } from "./run-types";
import { observe } from "./observe";

type Approver = NonNullable<Operation["approvedBy"]>["approver"];

type OperationEvent =
  | { kind: "send" }
  | { kind: "performed"; approver: Approver; rule?: string; summary: string }
  | { kind: "unknown" }
  | { kind: "retry_unresolved"; approver?: Approver; summary: string }
  | { kind: "agent_declined"; reason?: string }
  | { kind: "company_refused" | "superseded"; summary: string }
  | { kind: "replacement"; approver: Approver; summary: string }
  | {
      kind: "waits";
      why: NonNullable<Operation["notPerformed"]>;
      summary: string;
    }
  | { kind: "declined" }
  | { kind: "expired"; summary?: string }
  | {
      kind: "settled";
      outcome: NonNullable<Operation["userSaid"]>["outcome"];
      summary: string;
    }
  | { kind: "instruction_not_applied"; reason: string };

/** Mutates the held operation so references used by the run keep seeing its outcome. */
export function transitionOperation(
  op: Operation,
  event: OperationEvent,
  now = Date.now(),
) {
  const allowed =
    event.kind === "settled" || event.kind === "retry_unresolved"
      ? op.state === "uncertain"
      : event.kind === "declined" ||
          event.kind === "waits" ||
          event.kind === "replacement" ||
          event.kind === "instruction_not_applied"
        ? op.state === "proposed"
        : op.state === "proposed" || op.state === "uncertain";
  if (!allowed)
    throw new Error(
      `Invalid operation transition: ${op.state} / ${event.kind}`,
    );

  // Keep the disclosure decision when reconciliation changes the state.
  if (accountWordsWithheld(op)) op.accountWords = "withheld";

  // A waiting note only describes the terms while they are still waiting.
  const forgetWaiting = () => {
    if (op.notPerformed) delete op.result;
    delete op.notPerformed;
  };
  const finish = (
    state: Exclude<Operation["state"], "proposed" | "uncertain">,
    summary?: string,
  ) => {
    op.state = state;
    delete op.request;
    delete op.notPerformed;
    if (summary === undefined) delete op.result;
    else op.result = { summary };
  };
  const performed = (approver: Approver, summary: string, rule?: string) => {
    finish("succeeded", summary);
    op.approvedBy = {
      approver,
      ...(rule ? { rule } : {}),
      ...(op.approval?.reference ? { reference: op.approval.reference } : {}),
    };
  };

  switch (event.kind) {
    case "send":
      forgetWaiting();
      op.changed = now;
      break;
    case "performed":
      performed(event.approver, event.summary, event.rule);
      break;
    case "unknown":
      op.state = "uncertain";
      break;
    case "retry_unresolved":
      if (event.approver === "agent") op.agentSuperseded = true;
      op.result = { summary: event.summary };
      break;
    case "agent_declined":
      op.state = "proposed";
      op.agentDeclined = event.reason ? { reason: event.reason } : {};
      delete op.approval;
      delete op.notPerformed;
      delete op.result;
      break;
    case "company_refused":
      finish("refused", event.summary);
      break;
    case "superseded":
      if (op.approval?.approver === "agent") op.agentSuperseded = true;
      finish("superseded", event.summary);
      if (op.approval) op.settledApprovalReference = op.approval.reference;
      delete op.approval;
      break;
    case "declined":
      finish("declined", "Declined. No approval was sent to the Company.");
      op.changed = now;
      delete op.approval;
      break;
    case "expired":
      finish("expired", event.summary);
      delete op.approval;
      break;
    case "replacement":
      op.notPerformed = "new_terms";
      if (event.approver === "agent") {
        op.agentSuperseded = true;
        delete op.result;
      } else op.result = { summary: event.summary };
      break;
    case "waits":
      op.notPerformed = event.why;
      op.result = { summary: event.summary };
      break;
    case "settled":
      observe(
        event.outcome === "done"
          ? "operation.settled_done"
          : "operation.settled_not_done",
      );
      op.userSaid = { outcome: event.outcome, at: now };
      op.changed = now;
      if (event.outcome === "done")
        performed(op.approval?.approver ?? "user", event.summary);
      else {
        finish("expired", event.summary);
        if (op.approval) op.settledApprovalReference = op.approval.reference;
        delete op.approval;
      }
      break;
    case "instruction_not_applied":
      op.notApplied = event.reason;
      break;
  }
}
