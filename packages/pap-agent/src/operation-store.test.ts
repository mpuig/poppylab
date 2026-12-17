import { describe, expect, it, vi } from "vitest";
import { nextAutoApproval } from "./auto-approval";
import { checkoutTerms } from "./company-fixture";
import {
  ClosedRevisionReplay,
  MAX_CLOSED_REVISIONS,
  MAX_OPERATIONS,
  normalizeOperations,
  ProposalsFull,
  recordOperation,
  UnchangedProposal,
} from "./operation-store";
import { outcomeUnknown } from "./operation-model-result";
import { transitionOperation } from "./operation-transitions";
import type { Operation } from "./runtime";

const remote = {
  operation_id: "op_1",
  revision: "r1",
  terms: checkoutTerms(1450),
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
  const op: Operation = recordOperation(run, remote, request);
  return { run, op };
};

it("retains the tap-only floor through reload, terms replacement and removal of the card", () => {
  const { run } = proposed();
  recordOperation(run, remote, request, { tapOnly: true });
  const copy = structuredClone(run);
  delete copy.operations;
  const floor = { tapOnly: true, requiresHumanApproval: true };
  expect(recordOperation(copy, remote, request)).toMatchObject(floor);
  expect(
    recordOperation(copy, { ...remote, revision: "r2" }, request),
  ).toMatchObject(floor);
});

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

it("does not replace the disclosed request behind the same tap-only revision", () => {
  const { run } = proposed();
  const card = recordOperation(run, remote, request, { tapOnly: true });
  for (const changed of [
    { ...request, body: { extra: "undisclosed" } },
    { ...request, url: "https://x.example/other" },
  ]) {
    expect(() => recordOperation(run, remote, changed)).toThrow(/request/);
    expect(run.operations!.op_1).toBe(card);
    expect(card.request).toEqual(request);
  }
});

it("drops a prior typed decision when the same proposal becomes tap-only", () => {
  const { run, op } = proposed();
  op.approval = { ...approval, approver: "user", input_type: "typed" };
  const card = recordOperation(run, remote, request, { tapOnly: true });
  expect(card.tapOnly).toBe(true);
  expect(card.approval).toBeUndefined();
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
  terms: checkoutTerms(1600),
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
      recordedOrder: op.recordedOrder,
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
  const kept = recordOperation(run, dearer, request);
  if (kept.state !== "uncertain") throw new Error("Expected unknown outcome");
  const told = outcomeUnknown(kept);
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
  const { run, op } = uncertain();
  expect(recordOperation(run, dearer, request, { answers: op })).toBe(op);
  const next = recordOperation(run, remote, request, { answers: op });
  expect(next.state).toBe("proposed");
  expect(next).not.toHaveProperty("approval");
});

it.each(["proposed", "refused", "expired"] as const)(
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

  it("rejects completed action IDs after card eviction and reload", () => {
    const { run, op } = proposed();
    op.state = "succeeded";
    for (let n = 1; n <= 25; n++) recordOperation(run, offered(n), request);
    const restarted = structuredClone(run);
    expect(restarted.operations!.op_1).toBeUndefined();
    for (const offer of [remote, dearer])
      expect(() => recordOperation(restarted, offer, request)).toThrow(
        "no longer available",
      );
  });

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
      recordOperation(run, offered(4), request, {
        answers: run.operations!.op_later_4!,
      }),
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

it.each(["performed", "settled"] as const)(
  "does not reopen a succeeded operation after %s, even past its expiry",
  (kind) => {
    const run = { companyAccount: "a", operations: {} } as {
      companyAccount: string;
      operations: Record<string, Operation>;
    };
    const op: Operation = recordOperation(run, remote, request, {
      direct: true,
      labels: { total_cents: "Total" },
    });
    op.approval = approval;
    transitionOperation(op, { kind: "send" });
    if (kind === "performed")
      transitionOperation(op, {
        kind,
        approver: "agent",
        rule: "My rule",
        summary: "Done",
      });
    else {
      transitionOperation(op, { kind: "unknown" });
      transitionOperation(op, {
        kind,
        outcome: "done",
        summary: "You said it was done",
      });
    }
    const before = structuredClone(op);
    const clock = vi
      .spyOn(Date, "now")
      .mockReturnValue(Date.parse(remote.expires_at) + 1);
    try {
      expect(
        recordOperation(
          run,
          { ...remote, summary: "Changed copy" },
          { url: "elsewhere", body: {} },
        ),
      ).toBe(op);
      expect(() => recordOperation(run, dearer, request)).toThrow(
        "Performed operation changed",
      );
      expect(() =>
        recordOperation(run, { ...remote, terms: {} }, request),
      ).toThrow("immutable");
      expect(() => transitionOperation(op, { kind: "send" })).toThrow(
        "Invalid operation transition",
      );
      expect(run.operations.op_1).toEqual(before);
      expect(op).not.toHaveProperty("request");
    } finally {
      clock.mockRestore();
    }
  },
);

it("uses update age even for numeric IDs stored in enumeration order, with same-tick updates ordered last", () => {
  const clock = vi
    .spyOn(Date, "now")
    .mockReturnValue(Date.parse(remote.expires_at) - 1000);
  try {
    const run: { operations?: Record<string, Operation> } = {};
    for (const id of [
      "999",
      "100",
      ...Array.from({ length: 18 }, (_, i) => String(i + 1)),
    ]) {
      recordOperation(run, { ...remote, operation_id: id }, request);
    }
    recordOperation(run, { ...remote, operation_id: "999" }, request);
    recordOperation(run, { ...remote, operation_id: "800" }, request);
    expect(run.operations).toHaveProperty("999");
    expect(run.operations).not.toHaveProperty("100");
    expect(run.operations).toHaveProperty("1");
  } finally {
    clock.mockRestore();
  }
});

it("keeps the approval's exact request and keeps cross-account and Direct provenance on replacement", () => {
  const run: {
    companyAccount: string;
    operationAccounts: Record<string, string[]>;
    operations?: Record<string, Operation>;
  } = {
    companyAccount: "a",
    operationAccounts: { op_1: ["https://other.example"] },
  };
  const first = recordOperation(run, remote, request, { direct: true });
  first.approval = approval;
  const anotherRequest = { url: "https://x.example/other", body: {} };
  const repeated = recordOperation(run, remote, anotherRequest);
  expect(repeated).toMatchObject({
    request,
    approval,
    direct: true,
    account: "a",
  });
  const next = recordOperation(
    run,
    { ...dearer, operation_id: "new_id" },
    request,
    { answers: repeated },
  );
  expect(next).toMatchObject({ request, direct: true, account: "a" });
  expect(next).not.toHaveProperty("approval");
  expect(run.operationAccounts.new_id).toEqual(["https://other.example"]);
});

it("keeps an unresolved send intact until a known answer, then requires a fresh approval", () => {
  const { run, op } = proposed();
  op.approval = approval;
  transitionOperation(op, { kind: "send" });
  transitionOperation(op, { kind: "unknown" });
  transitionOperation(op, {
    kind: "retry_unresolved",
    approver: "agent",
    summary: "Retry returned new terms",
  });
  expect(recordOperation(run, dearer, request)).toBe(op);
  expect(op).toMatchObject({
    request,
    approval,
    state: "uncertain",
    agentSuperseded: true,
  });
  expect(() => transitionOperation(op, { kind: "declined" })).toThrow();
  transitionOperation(
    op,
    {
      kind: "settled",
      outcome: "not_done",
      summary: "You said it was not done",
    },
    100,
  );
  expect(op).not.toHaveProperty("request");
  expect(op).not.toHaveProperty("approval");
  expect(op).toMatchObject({
    state: "expired",
    userSaid: { outcome: "not_done", at: 100 },
  });
  const next = recordOperation(run, dearer, request);
  expect(next).toMatchObject({
    state: "proposed",
    revision: dearer.revision,
    request,
    agentSuperseded: true,
  });
  expect(next).not.toHaveProperty("approval");
  expect(next).not.toHaveProperty("userSaid");
});

it.each(["declined", "not_done"] as const)(
  "does not reopen an identical revision after %s, even on a new turn",
  (decision) => {
    const connection = { companyAccount: "a" };
    const op: Operation = recordOperation(connection, remote, request);
    if (decision === "declined") {
      transitionOperation(op, { kind: "declined" });
    } else {
      op.approval = approval;
      transitionOperation(op, { kind: "unknown" });
      transitionOperation(op, {
        kind: "settled",
        outcome: "not_done",
        summary: "Checked with the Company",
      });
    }
    const before = structuredClone(op);
    const replay = recordOperation(connection, remote, {
      ...request,
      body: { replay: true },
    });
    expect(replay).toBe(op);
    expect(replay).toEqual(before);
    expect(
      nextAutoApproval({
        operations: [replay],
        instruction: { maxCents: 3000, currency: "USD" },
        signedIn: true,
        busy: false,
        decided: new Set(),
      }),
    ).toBeNull();
    expect(recordOperation(connection, dearer, request).state).toBe("proposed");
  },
);

it.each(["replacement", "eviction"] as const)(
  "retains an explicit closure after %s of the card",
  (loss) => {
    const connection: Parameters<typeof recordOperation>[0] = {};
    const op = recordOperation(connection, remote, request);
    transitionOperation(op, { kind: "declined" });
    if (loss === "replacement") {
      expect(recordOperation(connection, dearer, request).state).toBe(
        "proposed",
      );
    } else {
      op.changed = 0;
      for (let i = 0; i < MAX_OPERATIONS; i++)
        recordOperation(
          connection,
          { ...remote, operation_id: `new_${i}` },
          request,
        );
      expect(connection.operations?.[remote.operation_id]).toBeUndefined();
    }
    expect(() => recordOperation(connection, remote, request)).toThrow(
      ClosedRevisionReplay,
    );
    expect(connection.closedRevisions).toHaveLength(1);
  },
);

it("bounds closed revisions without dropping unresolved sends", () => {
  const connection: Parameters<typeof recordOperation>[0] = {};
  const pending = recordOperation(connection, remote, request);
  transitionOperation(pending, { kind: "unknown" });
  for (let i = 0; i < MAX_CLOSED_REVISIONS; i++) {
    const op = recordOperation(
      connection,
      { ...remote, operation_id: `closed_${i}` },
      request,
    );
    transitionOperation(op, { kind: "declined" });
    normalizeOperations(connection);
  }
  expect(connection.closedRevisions).toHaveLength(MAX_CLOSED_REVISIONS);
  expect(() => recordOperation(connection, dearer, request)).not.toThrow();
  expect(recordOperation(connection, dearer, request)).toBe(pending);
  expect(() =>
    recordOperation(connection, { ...remote, operation_id: "fresh" }, request),
  ).toThrow(ClosedRevisionReplay);
  transitionOperation(pending, {
    kind: "settled",
    outcome: "not_done",
    summary: "Checked",
  });
  normalizeOperations(connection);
  expect(pending.state).toBe("expired");
  expect(connection.closedRevisions).toHaveLength(MAX_CLOSED_REVISIONS);
});
