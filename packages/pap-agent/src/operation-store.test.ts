import { describe, expect, it, vi } from "vitest";
import { nextAutoApproval } from "./auto-approval";
import {
  outcomeUnknown,
  ProposalsFull,
  recordOperation,
  UnchangedProposal,
} from "./operation-store";
import type { Operation } from "./runtime";

const remote = {
  operation_id: "op_1",
  revision: "r1",
  terms: { total_cents: 1450, currency: "USD" },
  expires_at: new Date(Date.now() + 60_000).toISOString(),
};
const request = { url: "https://x.example/orders", body: {} };
const approval = {
  approver: "agent" as const,
  approved_at: 1791487260,
  reference: "apr_1",
};
const proposed = () => {
  const run: { operations?: Record<string, Operation> } = {};
  return { run, op: recordOperation(run, remote, request) };
};

it("notes when the proposal came, and again when its terms change", () => {
  const clock = vi.spyOn(Date, "now");
  try {
    const start = Date.parse(remote.expires_at) - 60_000;
    clock.mockReturnValue(start + 1000);
    const { run, op } = proposed();
    expect(op.changed).toBe(start + 1000);
    clock.mockReturnValue(start + 2000);
    expect(
      recordOperation(run, { ...remote, revision: "r2" }, request).changed,
    ).toBe(start + 2000);
  } finally {
    clock.mockRestore();
  }
});

it("keeps a declined agent approval when the same revision is proposed again", () => {
  const { run, op } = proposed();
  op.agentDeclined = { reason: "Approve money moves yourself." };
  const again = recordOperation(run, remote, request);
  expect(again).toMatchObject({
    state: "proposed",
    agentDeclined: { reason: "Approve money moves yourself." },
  });
  expect(run.operations!.op_1).toBe(again);
});

it("keeps the approval as first sent when the same revision is proposed again", () => {
  const { run, op } = proposed();
  // As after a request the Company refused: nothing performed, terms wait.
  op.approval = approval;
  expect(recordOperation(run, remote, request)).toMatchObject({
    state: "proposed",
    approval,
  });
});

it("keeps why the standing instruction left the terms to the User for the same revision only", () => {
  const { run, op } = proposed();
  op.notApplied = "the total, $14.50, is over your limit of $10.00";
  // The same terms again: the Inspector's line was written, and isn't again.
  expect(recordOperation(run, remote, request).notApplied).toBe(op.notApplied);
  // New terms are checked anew.
  expect(
    recordOperation(run, { ...remote, revision: "r2" }, request),
  ).not.toHaveProperty("notApplied");
});

const dearer = {
  ...remote,
  revision: "r2",
  terms: { total_cents: 1600, currency: "USD" },
};
const uncertain = () => {
  const { run, op } = proposed();
  op.approval = approval;
  op.state = "uncertain";
  return { run, op };
};

it.each([
  ["the same revision", remote],
  ["a new revision", dearer],
])(
  "leaves an approval with an unknown outcome as it is when %s is proposed again (Operations v3 §7)",
  (_name, again) => {
    const { run, op } = uncertain();
    const { changed, offered } = op;
    const kept = recordOperation(run, again, {
      url: "https://x.example/orders",
      body: { asked: "again" },
    });
    // Still the approved revision, with the approval and request Retry sends.
    expect(kept).toBe(op);
    expect(run.operations!.op_1).toBe(op);
    expect(kept).toEqual({
      ...remote,
      state: "uncertain",
      request,
      approval,
      changed,
      offered,
    });
    // Nothing asks for an approval: not the card, not the User's rule.
    expect(
      nextAutoApproval({
        operations: Object.values(run.operations!),
        instruction: { maxCents: 3000, currency: "USD" },
        signedIn: true,
        busy: false,
        decided: new Set(),
      }),
    ).toBeNull();
  },
);

it("says so, not that a proposal waits, when the outcome is unknown", () => {
  const { run } = uncertain();
  const told = outcomeUnknown(recordOperation(run, dearer, request));
  expect(told).toEqual({
    status: "outcome_unknown",
    operation_id: "op_1",
    // The terms the approval was for, never the ones offered since.
    terms: remote.terms,
    note: expect.stringContaining("outcome is unknown"),
  });
  expect(told.note).toContain("Nothing new was proposed");
  expect(told.note).toContain("retry the same approval");
  // Or the User checks with the Company and says what they found (§7).
  expect(told.note).toContain("say what they found");
  // What the User can do, never a control to press (`lines.test.ts`).
  expect(told.note).not.toMatch(/press|button|card|“Retry/i);
});

it("takes the operation as proposed when it answers the approval itself: that outcome is known", () => {
  const { run } = uncertain();
  expect(recordOperation(run, remote, request, true)).toMatchObject({
    state: "proposed",
    approval,
  });
});

it.each(["proposed", "declined", "refused", "expired"] as const)(
  "offers a %s operation again when the Company proposes it again",
  (state) => {
    for (const again of [remote, dearer]) {
      const { run, op } = proposed();
      op.state = state;
      expect(recordOperation(run, again, request)).toMatchObject({
        state: "proposed",
        revision: again.revision,
        terms: again.terms,
      });
    }
  },
);

it("starts a new revision without the approval but keeps the decline", () => {
  const { run, op } = proposed();
  op.approval = approval;
  op.agentDeclined = { reason: "Approve money moves yourself." };
  const next = recordOperation(run, { ...remote, revision: "r2" }, request);
  expect(next.revision).toBe("r2");
  expect(next).not.toHaveProperty("approval");
  // §6: no agent approval of a new revision without asking the User.
  expect(next.agentDeclined).toEqual({
    reason: "Approve money moves yourself.",
  });
  expect(
    nextAutoApproval({
      operations: [next],
      instruction: { maxCents: 3000, currency: "USD" },
      signedIn: true,
      busy: false,
      decided: new Set(),
    }),
  ).toBeNull();
  // The same new revision without the decline is one the rule would take.
  expect(
    nextAutoApproval({
      operations: [recordOperation({}, { ...remote, revision: "r2" }, request)],
      instruction: { maxCents: 3000, currency: "USD" },
      signedIn: true,
      busy: false,
      decided: new Set(),
    }),
  ).toMatchObject({ kind: "approve" });
});

it("keeps new terms that answered an agent approval with the User when they are proposed again", () => {
  const { run, op } = proposed();
  op.agentSuperseded = true;
  // The model asks again and gets the same revision, or a later one.
  for (const revision of ["r1", "r3"]) {
    const again = recordOperation(run, { ...remote, revision }, request);
    expect(again).toMatchObject({ revision, agentSuperseded: true });
    expect(
      nextAutoApproval({
        operations: [again],
        instruction: { maxCents: 3000, currency: "USD" },
        signedIn: true,
        busy: false,
        decided: new Set(),
      }),
    ).toBeNull();
  }
});

it("drops an approval the Company declined, so it is never sent again", () => {
  const { run, op } = proposed();
  op.approval = { ...approval, approver: "user" };
  op.state = "refused";
  expect(recordOperation(run, remote, request)).not.toHaveProperty("approval");
});

describe("the proposals a connection keeps", () => {
  const offered = (n: number) => ({
    ...remote,
    operation_id: `op_later_${n}`,
  });
  const sent = (op: Operation) => {
    op.approval = approval;
    op.state = "uncertain";
  };

  it("keeps the newest twenty, the oldest going first", () => {
    const { run } = proposed();
    for (let n = 1; n <= 25; n++) recordOperation(run, offered(n), request);
    expect(Object.keys(run.operations!)).toEqual(
      Array.from({ length: 20 }, (_, i) => `op_later_${i + 6}`),
    );
  });

  it("never drops an approval whose outcome is unknown (§7), however many proposals come after it", () => {
    const { run, op } = uncertain();
    for (let n = 1; n <= 25; n++) recordOperation(run, offered(n), request);
    expect(run.operations!.op_1).toBe(op);
    expect(Object.keys(run.operations!)).toHaveLength(20);
    // The same action asked for again: still not up for approval.
    expect(recordOperation(run, dearer, request)).toMatchObject({
      state: "uncertain",
      revision: "r1",
      approval,
    });
  });

  it("refuses a new proposal when every place holds an approval whose outcome is unknown", () => {
    const run: { operations?: Record<string, Operation> } = {};
    for (let n = 1; n <= 20; n++)
      sent(recordOperation(run, offered(n), request));
    const before = structuredClone(run.operations);
    expect(() => recordOperation(run, remote, request)).toThrow(ProposalsFull);
    expect(run.operations).toEqual(before);
    // One of them asked for again is answered as it is kept.
    expect(recordOperation(run, offered(3), request)).toMatchObject({
      operation_id: "op_later_3",
      state: "uncertain",
    });
    // And an answer to one of the approvals still settles it.
    expect(
      recordOperation(run, { ...offered(4), revision: "r2" }, request, true),
    ).toMatchObject({ operation_id: "op_later_4", state: "proposed" });
  });

  it("makes room for a new proposal by dropping a settled one, never an unknown outcome", () => {
    const run: { operations?: Record<string, Operation> } = {};
    for (let n = 1; n <= 20; n++) {
      const op = recordOperation(run, offered(n), request);
      if (n !== 7) sent(op);
    }
    recordOperation(run, remote, request);
    expect(run.operations).not.toHaveProperty("op_later_7");
    expect(Object.keys(run.operations!)).toHaveLength(20);
    expect(run.operations!.op_1).toMatchObject({ state: "proposed" });
  });
});

it.each([
  ["a recurring day", { kind: "delivery", from: "Thursday", to: "Thursday" }],
  [
    "a quantity",
    {
      kind: "basket",
      product_id: "p_1",
      product_name: "Oranges",
      from_quantity: 2,
      quantity: 2,
      unit: "bag",
    },
  ],
  ["a pair by name", { from_plan: "flat", to_plan: "flat", currency: "USD" }],
  [
    "a pair before and after",
    { seat_before: "12A", seat_after: "12A", booking_id: "b_1" },
  ],
  [
    "an order's slot and dishes",
    {
      order_id: "o_1",
      from_slot: "sun-1300",
      to_slot: "sun-1300",
      from_items: [{ name: "Ramen", quantity: 1 }],
      to_items: [{ name: "Ramen", quantity: 1 }],
      before_total_cents: 1400,
      new_total_cents: 1400,
    },
  ],
])("never keeps a proposal whose before is its after: %s", (_, terms) => {
  const run: { operations?: Record<string, Operation> } = {};
  expect(() => recordOperation(run, { ...remote, terms }, request)).toThrow(
    UnchangedProposal,
  );
  expect(run.operations).toBeUndefined();
});

it.each([
  ["a new day", { kind: "delivery", from: "Thursday", to: "Saturday" }],
  ["terms with no before or after", remote.terms],
  [
    "a slot that stays, with a dish added",
    {
      order_id: "o_1",
      from_slot: "sun-1300",
      to_slot: "sun-1300",
      from_items: [{ name: "Ramen", quantity: 1 }],
      to_items: [{ name: "Ramen", quantity: 2 }],
    },
  ],
])("keeps one that changes something: %s", (_, terms) => {
  const run: { operations?: Record<string, Operation> } = {};
  expect(recordOperation(run, { ...remote, terms }, request).terms).toEqual(
    terms,
  );
});
