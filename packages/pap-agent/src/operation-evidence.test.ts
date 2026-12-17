import { expect, it } from "vitest";
import { nextAutoApproval } from "./auto-approval";
import { checkoutTerms } from "./company-fixture";
import {
  MAX_OPERATION_EVIDENCE_ENTRIES,
  revisionUnavailable,
} from "./operation-evidence";
import {
  ClosedRevisionReplay,
  MAX_OPERATIONS,
  normalizeOperations,
  recordOperation,
  storedOperation,
} from "./operation-store";
import { transitionOperation } from "./operation-transitions";
import type { Connection, Operation } from "./run-types";
import { planOperationMerge } from "./run-operation-merge";

const offer = {
  operation_id: "secret_operation",
  revision: "secret_revision",
  terms: {
    total_cents: 1200,
    currency: "USD",
    nested: { b: "secret memo", a: 1 },
  },
  summary: "secret summary",
  expires_at: "2099-01-01T00:00:00Z",
};
const request = {
  url: "https://company.example/secret",
  body: { memo: "secret body" },
};
const connection = (): Connection => ({
  url: "https://company.example",
  user: "secret user",
});
const evict = (company: Connection) => {
  for (let i = 0; i < MAX_OPERATIONS; i++)
    recordOperation(company, { ...offer, operation_id: `other_${i}` }, request);
  expect(storedOperation(company, offer.operation_id)).toBeUndefined();
};
const select = (op: Operation) =>
  nextAutoApproval({
    operations: [op],
    instruction: { maxCents: 1500, currency: "USD" },
    signedIn: true,
    busy: false,
    decided: new Set(),
  });

it.each(["replacement", "eviction"])(
  "keeps immutable terms and expiry through %s and reload",
  (loss) => {
    const company = connection();
    recordOperation(company, offer, request);
    if (loss === "replacement")
      recordOperation(
        company,
        {
          ...offer,
          revision: "r2",
          terms: { ...offer.terms, total_cents: 1400 },
        },
        request,
      );
    else evict(company);
    const reloaded = JSON.parse(JSON.stringify(company)) as Connection;
    for (const changed of [
      { terms: { ...offer.terms, total_cents: 1700 } },
      { expires_at: "2099-02-01T00:00:00Z" },
    ])
      expect(() =>
        recordOperation(reloaded, { ...offer, ...changed }, request),
      ).toThrow(/immutable revision/);
    expect(
      recordOperation(
        reloaded,
        {
          ...offer,
          summary: "Reworded",
          terms: {
            nested: { a: 1, b: "secret memo" },
            currency: "USD",
            total_cents: 1200,
          },
        },
        request,
      ),
    ).toMatchObject({
      revision: offer.revision,
      summary: "Reworded",
      state: "proposed",
    });
  },
);

it("leaves later terms to the User after the Company refused their own approval", () => {
  const company = connection();
  const first = recordOperation(company, offer, request);
  transitionOperation(first, {
    kind: "company_refused",
    summary: "secret reason",
  });
  evict(company);
  const next = recordOperation(company, { ...offer, revision: "r2" }, request);
  expect(next.requiresHumanApproval).toBe(true);
  expect(next.agentDeclined).toBeUndefined();
  expect(select(next)).toBeNull();
  expect(JSON.stringify(company.operationEvidence)).not.toContain("secret");
});

it.each(["declined", "superseded"] as const)(
  "restores a legacy %s barrier without retaining private words",
  (event) => {
    const company = connection();
    const legacy: Operation = { ...offer, state: "proposed", request };
    company.operations = { [legacy.operation_id]: legacy };
    if (event === "declined")
      transitionOperation(legacy, {
        kind: "agent_declined",
        reason: "secret reason",
      });
    else
      transitionOperation(legacy, {
        kind: "replacement",
        approver: "agent",
        summary: "secret outcome",
      });
    expect(select(legacy)).toBeNull();
    evict(company);
    const evidence = JSON.stringify(company.operationEvidence);
    expect(evidence).not.toContain("secret");
    expect(evidence).not.toContain(offer.expires_at);
    const reloaded = JSON.parse(JSON.stringify(company)) as Connection;
    for (const revision of [offer.revision, "r2"]) {
      const replay = recordOperation(reloaded, { ...offer, revision }, request);
      expect(select(replay)).toBeNull();
      expect(replay).toMatchObject(
        event === "declined"
          ? { agentDeclined: {} }
          : { agentSuperseded: true },
      );
      expect(replay.agentDeclined?.reason).toBeUndefined();
    }
    expect(
      select(
        recordOperation(
          reloaded,
          { ...offer, operation_id: "unrelated", terms: checkoutTerms(1200) },
          request,
        ),
      ),
    ).toMatchObject({ kind: "approve" });
  },
);

it("does not let a legacy card with no terms acquire terms under its old revision", () => {
  const company = connection();
  const legacy: Operation = { ...offer, state: "proposed", request };
  delete legacy.terms;
  company.operations = { [legacy.operation_id]: legacy };
  evict(company);
  expect(() => recordOperation(company, offer, request)).toThrow(
    /immutable revision/,
  );
  expect(
    recordOperation(company, { ...offer, revision: "r2" }, request).state,
  ).toBe("proposed");
});

const runWith = (company: Connection) => ({
  busy: false,
  calls: 0,
  expires: Date.now() + 60_000,
  connections: [company],
  history: [],
});
function merge(
  target: Connection,
  incoming: Connection,
  baseline = connection(),
) {
  const result = planOperationMerge(
    runWith(target),
    runWith(incoming),
    runWith(baseline),
  );
  if (result.kind === "too_large") throw Error("Expected a merged run");
  return result.run.connections[0]!;
}

it.each([false, true])(
  "merges historical evidence from both sides (swap: %s)",
  (swap) => {
    const baseline = connection();
    recordOperation(baseline, offer, request);
    const older = structuredClone(baseline);
    transitionOperation(storedOperation(older, offer.operation_id)!, {
      kind: "agent_declined",
      reason: "secret reason",
    });
    evict(older);
    const newer = structuredClone(baseline);
    recordOperation(newer, { ...offer, revision: "r2" }, request);
    const combined = swap
      ? merge(older, newer, baseline)
      : merge(newer, older, baseline);
    const replay = recordOperation(
      combined,
      { ...offer, revision: "r2" },
      request,
    );
    expect(replay.agentDeclined).toEqual({});
    expect(select(replay)).toBeNull();
    expect(() =>
      recordOperation(
        combined,
        { ...offer, expires_at: "2099-02-01T00:00:00Z" },
        request,
      ),
    ).toThrow(/immutable revision/);
  },
);

it("removes an actionable card if both branches observed different terms under its revision", () => {
  const first = connection();
  const second = connection();
  recordOperation(first, offer, request);
  recordOperation(
    second,
    { ...offer, terms: { ...offer.terms, total_cents: 1400 } },
    request,
  );
  const combined = merge(first, second);
  expect(storedOperation(combined, offer.operation_id)).toBeUndefined();
  expect(
    revisionUnavailable(combined, offer.operation_id, offer.revision),
  ).toBe(true);
  expect(
    recordOperation(combined, { ...offer, revision: "r2" }, request).state,
  ).toBe("proposed");
});

it.each([false, true])(
  "quarantines conflicting concurrent terms without losing retry (swap: %s)",
  (swap) => {
    const first = connection();
    const second = connection();
    const pending = recordOperation(first, offer, request);
    pending.approval = {
      approver: "agent",
      approved_at: 1,
      reference: "apr_existing",
    };
    transitionOperation(pending, { kind: "unknown" });
    const conflicting = {
      ...offer,
      terms: { ...offer.terms, total_cents: 1400 },
    };
    recordOperation(second, conflicting, request);
    const combined = swap ? merge(second, first) : merge(first, second);
    expect(storedOperation(combined, offer.operation_id)).toMatchObject(
      pending,
    );
    const kept = storedOperation(combined, offer.operation_id)!;
    transitionOperation(kept, {
      kind: "settled",
      outcome: "not_done",
      summary: "Checked",
    });
    normalizeOperations(combined);
    recordOperation(combined, { ...offer, revision: "r2" }, request);
    for (const candidate of [offer, conflicting])
      expect(() => recordOperation(combined, candidate, request)).toThrow(
        /immutable revision/,
      );
  },
);

it("fails closed when concurrent evidence exceeds the bound, preserving unresolved approvals", () => {
  const first = connection();
  const second = connection();
  const pending = recordOperation(first, offer, request);
  pending.approval = {
    approver: "user",
    approved_at: 1,
    reference: "apr_existing",
  };
  transitionOperation(pending, { kind: "unknown" });
  for (let i = 1; i < MAX_OPERATION_EVIDENCE_ENTRIES; i++)
    recordOperation(first, { ...offer, operation_id: `other_${i}` }, request);
  recordOperation(second, { ...offer, operation_id: "concurrent" }, request);
  const combined = merge(first, second);
  expect(combined.operationEvidence?.saturated).toBe(true);
  expect(Object.keys(combined.operationEvidence!.revisions)).toHaveLength(
    MAX_OPERATION_EVIDENCE_ENTRIES,
  );
  expect(Object.values(combined.operations ?? {})).toEqual([pending]);
  expect(() =>
    recordOperation(
      combined,
      { ...offer, operation_id: "concurrent" },
      request,
    ),
  ).toThrow(ClosedRevisionReplay);
});
