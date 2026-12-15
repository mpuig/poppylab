/** Storage-level transitions, not permission to dispatch. The account tests
 * exercise the stricter command, checkpoint and reconciliation boundaries. */
import { expect, it } from "vitest";
import { transitionOperation } from "./operation-transitions";
import {
  OPERATION_STATES,
  type Operation,
  type OperationState,
} from "./run-types";

type Event = Parameters<typeof transitionOperation>[1];
const summary = "Fixture outcome";
const approver = "agent";
const events = {
  send: { kind: "send" },
  performed: { kind: "performed", summary, approver },
  unknown: { kind: "unknown" },
  retry_unresolved: { kind: "retry_unresolved", summary, approver },
  agent_declined: { kind: "agent_declined", reason: "review" },
  company_refused: { kind: "company_refused", summary },
  superseded: { kind: "superseded", summary },
  replacement: { kind: "replacement", summary, approver },
  waits: { kind: "waits", summary, why: "refused" },
  declined: { kind: "declined" },
  expired: { kind: "expired", summary },
  settled: { kind: "settled", outcome: "done", summary },
  instruction_not_applied: {
    kind: "instruction_not_applied",
    reason: "review",
  },
} as const satisfies Record<Event["kind"], Event>;
const cases: Event[] = [
  ...Object.values(events),
  { kind: "settled", outcome: "not_done", summary },
];

// Model the allowed destinations by source, independently of the reducer's guards.
type Row = Partial<Record<Event["kind"] | "not_done", OperationState>>;
const table: Record<OperationState, Row> = {
  proposed: {
    send: "proposed",
    performed: "succeeded",
    unknown: "uncertain",
    agent_declined: "proposed",
    company_refused: "refused",
    superseded: "superseded",
    replacement: "proposed",
    waits: "proposed",
    declined: "declined",
    expired: "expired",
    instruction_not_applied: "proposed",
  },
  uncertain: {
    send: "uncertain",
    performed: "succeeded",
    unknown: "uncertain",
    retry_unresolved: "uncertain",
    agent_declined: "proposed",
    company_refused: "refused",
    superseded: "superseded",
    expired: "expired",
    settled: "succeeded",
    not_done: "expired",
  },
  succeeded: {},
  declined: {},
  refused: {},
  expired: {},
  superseded: {},
};
const approval = { approver, reference: "original", approved_at: 123 } as const;
const request = { url: "https://shop.example/action", body: { count: 1 } };
function card(state: OperationState): Operation {
  return {
    operation_id: "order",
    revision: "rev",
    terms: { count: 1 },
    state,
    expires_at: "2099-01-01T00:00:00Z",
    accountWords: "withheld",
    ...(state === "uncertain" || state === "proposed"
      ? { request: structuredClone(request), approval: { ...approval } }
      : {}),
  };
}

it.each(OPERATION_STATES)(
  "checks every storage event from %s, including rejected writes",
  (source) => {
    for (const event of cases) {
      const key =
        event.kind === "settled" && event.outcome === "not_done"
          ? "not_done"
          : event.kind;
      const dest = table[source][key];
      const op = card(source);
      const original = structuredClone(op);
      if (!dest) {
        expect(() => transitionOperation(op, event, 456)).toThrow(
          "Invalid operation transition",
        );
        expect(op).toEqual(original);
        continue;
      }
      transitionOperation(op, event, 456);
      expect(op, key).toMatchObject({
        operation_id: original.operation_id,
        revision: original.revision,
        terms: original.terms,
        state: dest,
        accountWords: "withheld",
      });
      expect(op.request).toEqual(
        dest === "uncertain" || dest === "proposed" ? request : undefined,
      );
      expect(op.userSaid).toEqual(
        event.kind === "settled"
          ? { outcome: event.outcome, at: 456 }
          : undefined,
      );
      if (dest === "uncertain") expect(op.approval).toEqual(approval);
      if (dest === "succeeded")
        expect(op.approvedBy).toMatchObject({
          approver,
          reference: approval.reference,
        });
      if (key === "not_done" || dest === "superseded")
        expect(op.settledApprovalReference).toBe(approval.reference);
      if (
        dest === "expired" ||
        dest === "declined" ||
        dest === "superseded" ||
        key === "agent_declined"
      )
        expect(op.approval).toBeUndefined();
      if (key === "agent_declined")
        expect(op.agentDeclined?.reason).toBe("review");
      if (key === "retry_unresolved" || key === "replacement")
        expect(op.agentSuperseded).toBe(true);
    }
  },
);
