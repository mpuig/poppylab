import { afterEach, expect, it, vi } from "vitest";
import { onlyConnection } from "./connections";
import { companiesView } from "./conversation-view";
import {
  ClosedRevisionReplay,
  recordOperation,
  storedOperation,
} from "./operation-store";
import { transitionOperation } from "./operation-transitions";
import {
  acquireRun,
  configureBackend,
  createRun,
  loadRun,
  memoryBackend,
  releaseRun,
} from "./runs";
import { approvalFor } from "./transport";

const url = "https://company.example";
const proposal = (revision: string) => ({
  operation_id: "op_1",
  revision,
  terms: { memo: `private-${revision}` },
  expires_at: new Date(Date.now() + 600_000).toISOString(),
});
const request = { url, body: { private: "do not copy to evidence" } };

async function holders() {
  vi.useFakeTimers();
  configureBackend(memoryBackend());
  const created = await createRun("v", url);
  const connection = onlyConnection(created.run);
  Object.assign(connection, {
    companyAccount: "alpha",
    accountToken: "token-1",
    consentVersion: 1,
  });
  recordOperation(connection, proposal("r1"), request);
  await releaseRun("v", created);
  const first = await acquireRun("v", created.id);
  vi.advanceTimersByTime(121_000);
  const second = await acquireRun("v", created.id);
  if (!first || first === "busy" || !second || second === "busy")
    throw Error("Expected both holders");
  return { first, second };
}

afterEach(() => {
  vi.useRealTimers();
  configureBackend(memoryBackend());
});

it.each([true, false])(
  "does not reopen a performed operation for a later proposal (stale first: %s)",
  async (staleFirst) => {
    const { first, second } = await holders();
    const performed = storedOperation(onlyConnection(second.run), "op_1")!;
    approvalFor(performed);
    transitionOperation(performed, {
      kind: "performed",
      approver: "user",
      summary: "Original terms performed",
    });
    vi.advanceTimersByTime(1_000);
    recordOperation(onlyConnection(first.run), proposal("r2"), request);
    for (const held of staleFirst ? [first, second] : [second, first])
      await releaseRun("v", held);
    const { run } = (await loadRun("v", first.id))!;
    expect(storedOperation(onlyConnection(run), "op_1")).toEqual(performed);
  },
);

it.each([true, false])(
  "keeps both references for a raced same-revision send (stale first: %s)",
  async (staleFirst) => {
    const { first, second } = await holders();
    const references = [first, second].map(({ run }) => {
      const op = storedOperation(onlyConnection(run), "op_1")!;
      const sent = approvalFor(op);
      transitionOperation(op, { kind: "unknown" });
      return sent.reference;
    });
    expect(new Set(references).size).toBe(2);
    for (const held of staleFirst ? [first, second] : [second, first])
      await releaseRun("v", held);
    const { run } = (await loadRun("v", first.id))!;
    const primary = storedOperation(onlyConnection(run), "op_1")!;
    expect(primary.state).toBe("uncertain");
    expect(run.displacedApprovals).toHaveLength(1);
    expect(
      new Set([
        primary.approval?.reference,
        run.displacedApprovals?.[0]?.reference,
      ]),
    ).toEqual(new Set(references));
    expect(companiesView(run).connections[0]!.operations).toHaveLength(1);
  },
);

it.each([
  [true, true],
  [true, false],
  [false, true],
  [false, false],
])(
  "keeps a newer success and old evidence (stale first: %s, account changed: %s)",
  async (staleFirst, accountChanged) => {
    const { first, second } = await holders();
    const older = storedOperation(onlyConnection(first.run), "op_1")!;
    const sent = approvalFor(older);
    transitionOperation(older, { kind: "unknown" });
    const current = onlyConnection(second.run);
    if (accountChanged)
      Object.assign(current, {
        companyAccount: "beta",
        accountToken: "token-2",
        consentVersion: 2,
        operations: {},
      });
    const successful = recordOperation(current, proposal("r2"), request);
    const performed = approvalFor(successful);
    transitionOperation(successful, {
      kind: "performed",
      approver: "user",
      summary: "New terms performed",
    });
    for (const held of staleFirst ? [first, second] : [second, first])
      await releaseRun("v", held);
    const { run } = (await loadRun("v", first.id))!;
    expect(storedOperation(onlyConnection(run), "op_1")).toEqual(successful);
    expect(run.displacedApprovals).toEqual([
      {
        origin: url,
        operation_id: "op_1",
        revision: "r1",
        reference: sent.reference,
        approved_at: sent.approved_at,
      },
    ]);
    const view = companiesView(run);
    expect(view.connections[0]!.operations).toMatchObject([
      {
        revision: "r2",
        state: "succeeded",
        approvedBy: { reference: performed.reference },
      },
    ]);
    for (const secret of ["private-r1", sent.reference, "alpha", "token-1"])
      expect(JSON.stringify(view)).not.toContain(secret);
  },
);

it.each([
  [true, true],
  [true, false],
  [false, true],
  [false, false],
])(
  "only applies settlement to its own attempt (stale first: %s, same attempt: %s)",
  async (staleFirst, sameAttempt) => {
    const { first, second } = await holders();
    const older = storedOperation(onlyConnection(first.run), "op_1")!;
    const newer = storedOperation(onlyConnection(second.run), "op_1")!;
    const sent = approvalFor(older);
    if (sameAttempt) newer.approval = { ...older.approval! };
    else approvalFor(newer);
    transitionOperation(older, { kind: "unknown" });
    transitionOperation(newer, { kind: "unknown" });
    transitionOperation(newer, {
      kind: "settled",
      outcome: "not_done",
      summary: "Checked",
    });
    for (const held of staleFirst ? [first, second] : [second, first])
      await releaseRun("v", held);
    const { run } = (await loadRun("v", first.id))!;
    expect(storedOperation(onlyConnection(run), "op_1")).toMatchObject({
      state: "expired",
      userSaid: { outcome: "not_done" },
    });
    if (sameAttempt) expect(run.displacedApprovals).toBeUndefined();
    else
      expect(run.displacedApprovals).toMatchObject([
        { reference: sent.reference },
      ]);
  },
);

it.each([true, false])(
  "keeps a late revision closure while newer terms remain offered (stale first: %s)",
  async (staleFirst) => {
    const { first, second } = await holders();
    const older = storedOperation(onlyConnection(first.run), "op_1")!;
    transitionOperation(older, { kind: "declined" });
    const fresh = recordOperation(
      onlyConnection(second.run),
      proposal("r2"),
      request,
    );
    for (const held of staleFirst ? [first, second] : [second, first])
      await releaseRun("v", held);
    const current = onlyConnection((await loadRun("v", first.id))!.run);
    expect(storedOperation(current, "op_1")).toEqual(fresh);
    expect(current.closedRevisions).toHaveLength(1);
    expect(() =>
      recordOperation(
        current,
        { ...proposal("r1"), expires_at: older.expires_at },
        request,
      ),
    ).toThrow(ClosedRevisionReplay);
  },
);
