import { ProtocolError } from "@poppy-lab/pap-client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { accountAction } from "./account";
import { MAX_ACCOUNT_OPERATION_AUTHORITY } from "./account-operation-authority";
import { checkoutTerms, discovered } from "./company-fixture";
import { recordOperation, storedOperation } from "./operation-store";
import type { Operation } from "./run-types";
import {
  inspectOperationRecovery,
  recoverOperationReservations,
} from "./operation-recovery";
import { importStateKey, sealedBackend } from "./sealed";
import { transitionOperation } from "./operation-transitions";
import { nodeBackend, OPERATION_AUTHORITY_PREFIX } from "./run-backend";
import {
  configureBackend,
  acquireRun,
  loadRun,
  moveConversations,
  createRun,
  memoryBackend,
  releaseRun,
  listConversations,
} from "./runs";
import { runWithAgentRuntime } from "./runtime-config";
import {
  recentAgentApprovals,
  setStandingInstruction,
} from "./standing-instruction-store";
import type { Caller } from "./web";

const { sendApproval } = vi.hoisted(() => ({ sendApproval: vi.fn() }));
vi.mock("./runtime", async (original) => ({
  ...(await original<typeof import("./runtime")>()),
  sendApproval,
}));

const company = "https://food.papsandbox.com";
const authorityKey = `${OPERATION_AUTHORITY_PREFIX}${company}`;
const visitor = "account_operation_authority_fixture";
const caller: Caller = {
  authentic: true,
  localDev: true,
  origin: "http://localhost:3000",
  ip: "127.0.0.1",
  user: () => visitor,
  signIns: { holds: () => false, bind: () => {}, release: () => {} },
};
const account = "private-verified-account";
const operationId = "private-operation-id";
const offer = (revision: string, id = operationId) => ({
  operation_id: id,
  revision,
  expires_at: "2099-01-01T00:00:00Z",
  terms: checkoutTerms(revision === "r1" ? 1000 : 1500),
});
const rule = { maxCents: 2000, currency: "USD" };
function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
const receipt = { operation_id: operationId, summary: "Private receipt" };
const decline = () =>
  new ProtocolError(403, "approval_declined", undefined, undefined, undefined, {
    reason: "Private refusal",
  });

async function start(
  revision = "r1",
  id = operationId,
  companyAccount = account,
  refused = false,
  tapOnly = false,
  terms: Record<string, unknown> = offer(revision, id).terms,
) {
  const held = await createRun(visitor, company);
  const connection = held.run.connections[0]!;
  Object.assign(connection, {
    company: discovered(company, "Sample"),
    accountToken: "private-token",
    companyAccount,
    scopes: "poppy:read poppy:write",
  });
  const op = recordOperation(
    connection,
    { ...offer(revision, id), terms },
    {
      url: `${company}/api/order`,
      body: { words: "Private request" },
    },
    tapOnly ? { tapOnly: true } : {},
  );
  if (refused)
    transitionOperation(op, {
      kind: "company_refused",
      summary: "Legacy refusal",
    });
  expect(await releaseRun(visitor, held)).toBe(true);
  const approve = (
    automatic = false,
    action = "approve",
    outcome?: string,
    bucket = visitor,
  ) =>
    accountAction(
      {
        conversation: held.id,
        shown: company,
        read: async () => ({
          id,
          revision,
          action,
          ...(outcome ? { outcome } : {}),
          ...(automatic ? { instruction: true } : {}),
        }),
      },
      { ...caller, user: () => bucket },
    ).then((reply) => ({
      ...reply,
      body: reply.body as { code?: string; operationState?: string },
    }));
  return {
    id: held.id,
    approve,
    connection,
    setRule: (value: typeof rule | null = rule) =>
      setStandingInstruction(visitor, connection, value),
  };
}

beforeEach(() => {
  vi.stubEnv("NODE_ENV", "development");
  configureBackend(memoryBackend());
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  sendApproval.mockReset();
  configureBackend(memoryBackend());
});

it.each([false, true])(
  "keeps a Company refusal manual across runs and rule replacement (agent: %s)",
  async (automatic) => {
    const first = await start();
    const second = await start("r2");
    await first.setRule();
    sendApproval.mockRejectedValueOnce(decline());
    expect((await first.approve(automatic)).body.code).toBe(
      automatic ? "agent_approval_declined" : "approval_declined",
    );
    expect(await recentAgentApprovals(visitor, company)).toEqual([]);
    await second.setRule(null);
    await second.setRule();
    expect(await second.approve(true)).toMatchObject({
      status: 409,
      body: { code: "not_covered" },
    });
    expect(sendApproval).toHaveBeenCalledTimes(1);
    sendApproval.mockResolvedValueOnce(receipt);
    expect((await second.approve()).status).toBe(200);
  },
);

it("blocks automation across a second conversation and retains manual approval for a tap-only proposal", async () => {
  const first = await start("r1", operationId, account, false, true);
  const other = await start();
  await first.setRule();
  expect((await first.approve(true)).body.code).toBe("not_covered");
  expect((await other.approve(true)).body.code).toBe("not_covered");
  const typed = await accountAction(
    {
      conversation: first.id,
      shown: company,
      read: async () => ({
        action: "approve",
        input: "typed",
        id: operationId,
        revision: "r1",
      }),
    },
    caller,
  );
  expect(typed).toMatchObject({
    status: 409,
    body: { code: "manual_review_required" },
  });
  expect(sendApproval).not.toHaveBeenCalled();
  sendApproval.mockResolvedValueOnce(receipt);
  expect((await first.approve()).status).toBe(200);
  expect(sendApproval).toHaveBeenCalledTimes(1);
});

it("keeps an unknown effect manual even when a client requests standing approval directly", async () => {
  const terms = { currency: "USD", total_cents: 1, effect: "opaque" };
  const pending = await start("r1", operationId, account, false, false, terms);
  await pending.setRule();
  sendApproval.mockResolvedValue(receipt);
  expect(await pending.approve(true)).toMatchObject({
    status: 409,
    body: { code: "not_covered" },
  });
  expect(sendApproval).not.toHaveBeenCalled();
  expect(await recentAgentApprovals(visitor, company)).toEqual([]);
  expect(await pending.approve()).toMatchObject({
    status: 200,
    body: { operation: { terms, state: "succeeded" } },
  });
  expect(sendApproval).toHaveBeenCalledOnce();
});

it("rejects typed decisions on unfamiliar terms but approves the exact card manually", async () => {
  const terms = { total_cents: 1000, currency: "USD" };
  const first = await start("r1", operationId, account, false, false, terms);
  for (const action of ["approve", "decline"]) {
    expect(
      await accountAction(
        {
          conversation: first.id,
          shown: company,
          read: async () => ({
            action,
            id: operationId,
            revision: "r1",
            input: "typed",
          }),
        },
        caller,
      ),
    ).toMatchObject({
      status: 409,
      body: { code: "manual_review_required" },
    });
  }
  expect(sendApproval).not.toHaveBeenCalled();
  sendApproval.mockResolvedValueOnce(receipt);
  expect(await first.approve()).toMatchObject({
    status: 200,
    body: {
      operation: {
        revision: "r1",
        state: "succeeded",
        terms,
      },
    },
  });
  expect(sendApproval).toHaveBeenCalledTimes(1);
});

it("keeps both IDs manual when the Company's replacement of an agent approval changes IDs", async () => {
  const first = await start();
  const other = await start("r2", "replacement-id");
  const replay = await start("r2");
  await first.setRule();
  sendApproval.mockRejectedValueOnce(
    new ProtocolError(
      403,
      "approval_required",
      undefined,
      undefined,
      offer("r2", "replacement-id"),
    ),
  );
  expect((await first.approve(true)).body.code).toBe("terms_changed");
  expect((await other.approve(true)).body.code).toBe("not_covered");
  expect((await replay.approve(true)).body.code).toBe("not_covered");
  expect(sendApproval).toHaveBeenCalledTimes(1);
});

it.each([false, true])(
  "excludes a second automatic send while the first send is not even checkpointed (agent: %s)",
  async (automatic) => {
    const store = memoryBackend();
    configureBackend(store);
    const first = await start();
    const second = await start("r2");
    await first.setRule();
    const reserved = gate();
    const resume = gate();
    const put = store.put;
    store.put = async (...args) => {
      const written = await put(...args);
      if (written && args[1] === authorityKey) {
        store.put = put;
        reserved.resolve();
        await resume.promise;
      }
      return written;
    };
    sendApproval.mockResolvedValueOnce(receipt);
    const pending = first.approve(automatic);
    try {
      await reserved.promise;
      expect((await second.approve(true)).body.code).toBe("not_covered");
      expect((await second.approve()).body.code).toBe("approval_unsettled");
      expect(sendApproval).not.toHaveBeenCalled();
    } finally {
      resume.resolve();
    }
    expect((await pending).status).toBe(200);
    expect((await second.approve(true)).body.code).toBe("not_covered");
    expect(sendApproval).toHaveBeenCalledTimes(1);
  },
);

it("releases the fence if the standing-instruction checkpoint loses its authority", async () => {
  const store = memoryBackend();
  configureBackend(store);
  const first = await start();
  const second = await start("r2");
  await first.setRule();
  const put = store.put;
  store.put = async (...args) => {
    if (args[1] === `run:${first.id}` && args[5]) {
      store.put = put;
      await first.setRule();
    }
    return put(...args);
  };
  expect((await first.approve(true)).body.code).toBe("not_covered");
  expect(sendApproval).not.toHaveBeenCalled();
  expect(await recentAgentApprovals(visitor, company)).toEqual([]);
  sendApproval.mockResolvedValueOnce(receipt);
  expect((await second.approve(true)).status).toBe(200);
});

it("does not reopen automatic dispatch when the confirmed performance cannot be saved to the run", async () => {
  const store = memoryBackend();
  configureBackend(store);
  const first = await start();
  const second = await start("r2");
  await first.setRule();
  sendApproval.mockImplementationOnce(async () => {
    const put = store.put;
    store.put = async (...args) => {
      if (args[1] === `run:${first.id}`) {
        store.put = put;
        throw Error("Final save failed");
      }
      return put(...args);
    };
    return receipt;
  });
  expect((await first.approve()).status).toBe(503);
  await store.remove(visitor, `run:${first.id}`);
  expect((await second.approve(true)).body.code).toBe("not_covered");
  expect(sendApproval).toHaveBeenCalledTimes(1);
});

it.each(["done", "not_done"])(
  "holds a manual send across conversations until durable settlement: %s",
  async (outcome) => {
    const first = await start();
    const second = await start("r2");
    sendApproval
      .mockRejectedValueOnce(Error("Response lost"))
      .mockResolvedValueOnce(receipt);
    expect((await first.approve()).status).toBe(502);
    expect((await second.approve()).body.code).toBe("approval_unsettled");
    expect((await first.approve(false, "settle", outcome)).status).toBe(200);
    expect((await second.approve()).status).toBe(
      outcome === "done" ? 409 : 200,
    );
    expect(sendApproval).toHaveBeenCalledTimes(outcome === "done" ? 1 : 2);
  },
);

it("fences an automatic send if account authority changes during the checkpoint", async () => {
  const store = memoryBackend();
  configureBackend(store);
  const first = await start();
  await first.setRule();
  const put = store.put;
  store.put = async (...args) => {
    if (args[1] === `run:${first.id}` && args[5]?.authority) {
      store.put = put;
      const row = (await store.get(visitor, authorityKey))!;
      await put(
        visitor,
        authorityKey,
        Object.fromEntries(
          Object.keys(row.value as object).map((key) => [key, true]),
        ),
        row.version,
      );
    }
    return put(...args);
  };
  expect((await first.approve(true)).body.code).toBe("not_covered");
  expect(sendApproval).not.toHaveBeenCalled();
  expect(await recentAgentApprovals(visitor, company)).toEqual([]);
});

it("keeps a retry exact and writes its refusal without adding to the quota", async () => {
  const first = await start();
  const second = await start("r2");
  await first.setRule();
  sendApproval
    .mockRejectedValueOnce(Error("No reply"))
    .mockRejectedValueOnce(decline());
  expect((await first.approve(true)).status).toBe(502);
  expect((await second.approve(true)).body.code).toBe("not_covered");
  const before = await recentAgentApprovals(visitor, company);
  expect(before).toHaveLength(1);
  expect((await first.approve(false, "retry")).body.code).toBe(
    "agent_approval_declined",
  );
  expect(sendApproval.mock.calls[1]?.[1].approval).toEqual(
    sendApproval.mock.calls[0]?.[1].approval,
  );
  expect(await recentAgentApprovals(visitor, company)).toEqual(before);
  expect((await second.approve(true)).body.code).toBe("not_covered");
});

it("returns the fence and the allowance after confirmed nonperformance without a Company approval decline", async () => {
  const first = await start();
  const second = await start("r2");
  await first.setRule();
  sendApproval.mockRejectedValueOnce(new ProtocolError(409, "out_of_stock"));
  expect((await first.approve(true)).body.code).toBe("not_performed");
  expect(await recentAgentApprovals(visitor, company)).toEqual([]);
  sendApproval.mockResolvedValueOnce(receipt);
  expect((await second.approve(true)).status).toBe(200);
  expect(sendApproval).toHaveBeenCalledTimes(2);
});

it("promotes a surviving legacy refusal but does not apply it to a different verified account", async () => {
  const store = memoryBackend();
  configureBackend(store);
  const legacy = await start("r1", operationId, account, true);
  const same = await start("r2");
  const other = await start("r2", operationId, "another-account");
  await same.setRule();
  expect(await store.get(visitor, authorityKey)).toBeUndefined();
  expect((await same.approve(true)).body.code).toBe("not_covered");
  await store.remove(visitor, `run:${legacy.id}`);
  expect((await same.approve(true)).body.code).toBe("not_covered");
  await other.setRule();
  sendApproval.mockResolvedValueOnce(receipt);
  expect((await other.approve(true)).status).toBe(200);
  expect(sendApproval).toHaveBeenCalledTimes(1);
});

it("reclaims an abandoned slot at capacity without dropping another account's evidence", async () => {
  const store = memoryBackend();
  configureBackend(store);
  const first = await start();
  const retained = Object.fromEntries(
    Array.from({ length: MAX_ACCOUNT_OPERATION_AUTHORITY - 1 }, (_, i) => [
      `prior-${i}`,
      "done",
    ]),
  );
  await store.put(
    visitor,
    authorityKey,
    {
      ...retained,
      abandoned: { claim: "x".repeat(43), manual: false, prepareUntil: 1 },
    },
    null,
  );
  sendApproval.mockResolvedValueOnce(receipt);
  expect((await first.approve()).status).toBe(200);
  expect((await store.get(visitor, authorityKey))?.value).toMatchObject(
    retained,
  );
  expect(
    (await inspectOperationRecovery(store, visitor, company)).counts.done,
  ).toBe(MAX_ACCOUNT_OPERATION_AUTHORITY);
  expect(sendApproval).toHaveBeenCalledTimes(1);
});

it("continues to fence sends without reclaimable markers on an older adapter", async () => {
  const store = { ...memoryBackend() };
  delete store.atomicAuthority;
  configureBackend(store);
  const first = await start();
  sendApproval.mockRejectedValueOnce(Error("No reply"));
  expect((await first.approve()).status).toBe(502);
  expect(JSON.stringify(await store.get(visitor, authorityKey))).not.toContain(
    "prepareUntil",
  );
  expect(
    (await inspectOperationRecovery(store, visitor, company)).counts.pending,
  ).toBe(1);
});

it("does not silently evict blocks to make room for new automatic approvals", async () => {
  const store = memoryBackend();
  configureBackend(store);
  const first = await start();
  await first.setRule();
  await store.put(
    visitor,
    authorityKey,
    Object.fromEntries(
      Array.from({ length: MAX_ACCOUNT_OPERATION_AUTHORITY }, (_, i) => [
        `digest-${i}`,
        true,
      ]),
    ),
    null,
  );
  expect((await first.approve(true)).body.code).toBe("not_covered");
  expect((await first.approve()).body.code).toBe("approval_unsettled");
  expect(
    Object.keys((await store.get(visitor, authorityKey))!.value as object),
  ).toHaveLength(MAX_ACCOUNT_OPERATION_AUTHORITY);
  expect(sendApproval).not.toHaveBeenCalled();
});

it.each([false, true])(
  "fences a paused checkpoint after recovery, even for a manual decision (automatic: %s)",
  async (automatic) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const store = memoryBackend();
    configureBackend(store);
    const first = await start();
    const second = await start("r2");
    await first.setRule();
    const put = store.put;
    const paused = gate();
    const resume = gate();
    store.put = async (...args) => {
      if (args[5]?.authority?.replace) {
        store.put = put;
        paused.resolve();
        await resume.promise;
      }
      return put(...args);
    };
    const pending = first.approve(automatic);
    try {
      await paused.promise;
      expect(
        (await inspectOperationRecovery(store, visitor, company)).counts
          .preparing,
      ).toBe(1);
      expect(
        (await recoverOperationReservations(store, visitor, company)).status,
      ).toBe("unchanged");
      vi.setSystemTime(Date.now() + 121_000);
      expect(
        (await inspectOperationRecovery(store, visitor, company)).counts
          .reclaimable,
      ).toBe(1);
      expect(
        await recoverOperationReservations(store, visitor, company),
      ).toEqual({ status: "recovered", recovered: 1 });
      expect(
        (await recoverOperationReservations(store, visitor, company)).status,
      ).toBe("unchanged");
      sendApproval.mockResolvedValueOnce(receipt);
      expect((await second.approve()).status).toBe(200);
    } finally {
      resume.resolve();
    }
    expect((await pending).body.code).toBe(
      automatic ? "not_covered" : "approval_unsettled",
    );
    expect(sendApproval).toHaveBeenCalledTimes(1);
    expect(
      (await inspectOperationRecovery(store, visitor, company)).counts.done,
    ).toBe(1);
  },
);

it.each([false, true])(
  "distinguishes a failed checkpoint from a lost acknowledgement across restart (committed: %s)",
  async (committed) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const snapshot = { value: [], save() {} };
    const store = nodeBackend(snapshot);
    configureBackend(store);
    const first = await start();
    const second = await start("r2");
    const put = store.put;
    store.put = async (...args) => {
      if (args[5]?.authority?.replace) {
        store.put = put;
        if (committed) expect(await put(...args)).toBe(true);
        throw Error("Storage unavailable");
      }
      return put(...args);
    };
    expect((await first.approve()).status).toBe(503);
    expect(sendApproval).not.toHaveBeenCalled();
    vi.setSystemTime(Date.now() + 121_000);
    const restored = nodeBackend(snapshot);
    configureBackend(restored);
    const report = await inspectOperationRecovery(restored, visitor, company);
    expect(report.counts).toMatchObject({
      pending: committed ? 1 : 0,
      reclaimable: committed ? 0 : 1,
    });
    expect(report.evidence.retryEvidence).toBe(committed ? 1 : 0);
    expect(JSON.stringify(report)).not.toMatch(
      /private|papsandbox|account_operation|apr_/i,
    );
    await restored.remove(visitor, `run:${first.id}`);
    sendApproval.mockResolvedValueOnce(receipt);
    expect((await second.approve()).status).toBe(committed ? 409 : 200);
    expect(sendApproval).toHaveBeenCalledTimes(committed ? 0 : 1);
    const after = await inspectOperationRecovery(restored, visitor, company);
    expect(after.counts.unmatched).toBe(committed ? 1 : 0);
    expect(
      (await recoverOperationReservations(restored, visitor, company))
        .recovered,
    ).toBe(0);
  },
);

it("preserves a sealed checkpoint after a lost response and permits only the original retry", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const inner = memoryBackend();
  const store = sealedBackend(
    inner,
    importStateKey(Buffer.alloc(32, 7).toString("base64url")),
  );
  configureBackend(store);
  const first = await start();
  const second = await start("r2");
  sendApproval
    .mockRejectedValueOnce(Error("Lost"))
    .mockResolvedValueOnce(receipt);
  expect((await first.approve()).status).toBe(502);
  vi.setSystemTime(Date.now() + 121_000);
  expect(
    (await recoverOperationReservations(store, visitor, company)).status,
  ).toBe("unchanged");
  expect((await second.approve()).body.code).toBe("approval_unsettled");
  expect(JSON.stringify(await inner.list(visitor, ""))).not.toMatch(
    /private|manual|claim|uncertain/,
  );
  expect((await first.approve(false, "retry")).status).toBe(200);
  expect(sendApproval.mock.calls[0]?.[1].approval).toEqual(
    sendApproval.mock.calls[1]?.[1].approval,
  );
  expect(
    (await inspectOperationRecovery(store, visitor, company)).evidence
      .confirmed,
  ).toBe(1);
});

const replacementError = (id: string, revision = "r2") =>
  new ProtocolError(
    403,
    "approval_required",
    undefined,
    undefined,
    offer(revision, id),
  );

// Expected [card, account fence] after a first response or the same response
// on Retry. The fake sits at the transport boundary, *after* checkpointing.
type Result = readonly [
  Operation["state"],
  "free" | "manual" | "done" | "pending",
];
const unknown = ["uncertain", "pending"] as const;
const complete = ["succeeded", "done"] as const;
const review = ["proposed", "manual"] as const;
const responses = [
  ["receipt", () => receipt, complete, complete],
  ["lost", () => Error("No reply"), unknown, unknown],
  ["timeout", () => new ProtocolError(408, undefined), unknown, unknown],
  ["limited", () => new ProtocolError(429, undefined), unknown, unknown],
  ["unavailable", () => new ProtocolError(503, undefined), unknown, unknown],
  [
    "conflict",
    () => new ProtocolError(409, "out_of_stock"),
    ["proposed", "free"],
    unknown,
  ],
  ["same terms", () => replacementError(operationId, "r1"), review, review],
  ["declined", decline, ["refused", "manual"], ["refused", "manual"]],
  [
    "new revision",
    () => replacementError(operationId),
    ["proposed", "free"],
    unknown,
  ],
  [
    "new ID",
    () => replacementError("another"),
    ["superseded", "free"],
    unknown,
  ],
] as const satisfies readonly (readonly [
  string,
  () => Error | typeof receipt,
  Result,
  Result,
])[];

for (const automatic of [false, true])
  for (const retry of [false, true]) {
    it.each(responses)(
      `checks durable decision and recovery (agent: ${automatic}, retry: ${retry}): %s`,
      async (name, response, initial, repeated) => {
        const store = memoryBackend();
        configureBackend(store);
        const first = await start();
        const second = await start("r2");
        await first.setRule();
        const saved = async () =>
          storedOperation(
            (await loadRun(visitor, first.id))!.run.connections[0]!,
            operationId,
          )!;
        const inspect = () => inspectOperationRecovery(store, visitor, company);
        const checkpoints: Operation[] = [];
        sendApproval.mockImplementation(async () => {
          // Assert outside this callback: a thrown assertion here could be
          // mistaken by the real handler for another lost network reply.
          checkpoints.push(structuredClone(await saved()));
          if (retry && checkpoints.length === 1)
            throw Error("Initial response lost");
          const result = response();
          if (result instanceof Error) throw result;
          return result;
        });
        expect((await first.approve(false, "retry")).body.code).toBe(
          "nothing_to_retry",
        );
        expect(sendApproval).not.toHaveBeenCalled();
        await first.approve(automatic);
        if (retry) {
          expect((await saved()).state).toBe("uncertain");
          expect((await first.approve(false, "decline")).status).toBe(409);
          expect((await first.approve()).status).toBe(409);
          expect((await second.approve()).body.code).toBe("approval_unsettled");
          expect((await second.approve(true)).body.code).toBe("not_covered");
          expect(sendApproval).toHaveBeenCalledOnce();
          await first.approve(false, "retry");
        }
        const count = retry ? 2 : 1;
        expect(sendApproval).toHaveBeenCalledTimes(count);
        expect(checkpoints).toHaveLength(count);
        const original = checkpoints[0]!;
        expect(original).toMatchObject({
          operation_id: operationId,
          revision: "r1",
          authorityClaim: expect.any(String),
          request: { url: `${company}/api/order` },
          approval: {
            approver: automatic ? "agent" : "user",
            reference: expect.any(String),
          },
        });
        for (const [i, checkpoint] of checkpoints.entries()) {
          const exact = {
            approval: original.approval,
            authorityClaim: original.authorityClaim,
            revision: original.revision,
            operation_id: original.operation_id,
            request: original.request,
            terms: original.terms,
          };
          expect(checkpoint).toMatchObject({ ...exact, state: "uncertain" });
          expect(sendApproval.mock.calls[i]![1]).toMatchObject(exact);
        }
        const [state, fence]: Result =
          automatic && name === "declined"
            ? review
            : automatic && !retry && name === "new revision"
              ? review
              : automatic && !retry && name === "new ID"
                ? ["superseded", "manual"]
                : retry
                  ? repeated
                  : initial;
        const final = await saved();
        expect(final.state).toBe(state);
        expect(final.revision).toBe(
          !retry && name === "new revision" ? "r2" : "r1",
        );
        expect(final.userSaid).toBeUndefined();
        const { counts, evidence } = await inspect();
        expect(counts).toMatchObject({
          preparing: 0,
          unmatched: 0,
          retryInterlocks: 0,
          reclaimable: 0,
        });
        const keys = ["done", "manual", "pending"] as const;
        expect(keys.filter((k) => counts[k] > 0)).toEqual(
          fence === "free" ? [] : [fence],
        );
        expect(evidence.confirmed).toBe(Number(fence === "done"));
        expect(evidence.retryEvidence).toBe(Number(fence === "pending"));
        expect(await recentAgentApprovals(visitor, company)).toHaveLength(
          Number(
            automatic && (retry || fence === "done" || fence === "pending"),
          ),
        );
        if (fence === "pending") {
          expect(final.approval).toEqual(original.approval);
          expect(final.request).toEqual(original.request);
          expect((await second.approve()).body.code).toBe("approval_unsettled");
        } else expect((await first.approve(false, "retry")).status).toBe(409);
        if (fence !== "free")
          expect((await second.approve(true)).body.code).toBe("not_covered");
        expect(
          (await recoverOperationReservations(store, visitor, company)).status,
        ).toBe("unchanged");
        expect(sendApproval).toHaveBeenCalledTimes(count);
      },
    );
  }

for (const automatic of [false, true])
  for (const outcome of ["done", "not_done"] as const) {
    it.each(["lost", "new revision", "new ID"])(
      `settles without a receipt or a send (agent: ${automatic}, ${outcome}): %s`,
      async (kind) => {
        const store = memoryBackend();
        configureBackend(store);
        const first = await start();
        await first.setRule();
        sendApproval
          .mockRejectedValueOnce(Error("No reply"))
          .mockRejectedValueOnce(
            kind === "lost"
              ? Error("Lost again")
              : replacementError(kind === "new ID" ? "other" : operationId),
          );
        expect((await first.approve(automatic)).status).toBe(502);
        await first.approve(false, "retry");
        const saved = async () =>
          storedOperation(
            (await loadRun(visitor, first.id))!.run.connections[0]!,
            operationId,
          )!;
        const original = await saved();
        expect(original.state).toBe("uncertain");
        expect((await first.approve(false, "settle", outcome)).status).toBe(
          200,
        );
        const final = await saved();
        const done = outcome === "done";
        expect(final.state).toBe(done ? "succeeded" : "expired");
        expect(final.userSaid?.outcome).toBe(outcome);
        expect(final.request).toBeUndefined();
        expect(
          done ? final.approvedBy?.reference : final.settledApprovalReference,
        ).toBe(original.approval!.reference);
        const n = kind === "new ID" ? 2 : 1;
        const manualOnly = !done && automatic && kind !== "lost";
        const { counts, evidence } = await inspectOperationRecovery(
          store,
          visitor,
          company,
        );
        expect(counts).toMatchObject({
          pending: 0,
          retryInterlocks: 0,
          done: done ? n : 0,
          manual: manualOnly ? n : 0,
        });
        expect(evidence).toMatchObject({
          confirmed: 0,
          retryEvidence: 0,
          reportedDone: Number(done),
          reportedNotDone: Number(!done),
        });
        for (const command of ["retry", "approve", "decline", "settle"]) {
          expect(
            (
              await first.approve(
                false,
                command,
                command === "settle" ? (done ? "not_done" : "done") : undefined,
              )
            ).status,
          ).toBe(409);
        }
        expect(await saved()).toEqual(final);
        expect(sendApproval).toHaveBeenCalledTimes(2);
      },
    );
  }

it.each([true, false])(
  "ties replacement IDs to the unresolved retry until exact settlement (agent: %s)",
  async (automatic) => {
    const first = await start();
    const second = await start("r2", "replacement");
    await first.setRule();
    sendApproval
      .mockRejectedValueOnce(Error("Lost"))
      .mockRejectedValueOnce(replacementError("replacement"))
      .mockResolvedValueOnce({ ...receipt, operation_id: "replacement" });
    expect((await first.approve(automatic)).status).toBe(502);
    expect((await first.approve(false, "retry")).body.code).toBe(
      "new_terms_after_retry",
    );
    expect((await second.approve()).body.code).toBe("approval_unsettled");
    expect((await second.approve(true)).body.code).toBe("not_covered");
    expect(sendApproval).toHaveBeenCalledTimes(2);
    expect((await first.approve(false, "settle", "not_done")).status).toBe(200);
    if (automatic)
      expect((await second.approve(true)).body.code).toBe("not_covered");
    expect((await second.approve(!automatic)).status).toBe(200);
  },
);

it("revokes a replacement preparation already racing with a retry, even on lost fence acknowledgement", async () => {
  const store = memoryBackend();
  configureBackend(store);
  const first = await start();
  const second = await start("r2", "replacement");
  sendApproval
    .mockRejectedValueOnce(Error("Lost"))
    .mockRejectedValueOnce(replacementError("replacement"));
  await first.approve();
  const paused = gate(),
    resume = gate();
  const put = store.put;
  store.put = async (...args) => {
    if (args[1] === `run:${second.id}` && args[5]?.authority) {
      paused.resolve();
      await resume.promise;
    }
    const wrote = await put(...args);
    if (
      wrote &&
      args[1] === authorityKey &&
      JSON.stringify(args[2]).includes('"linked":true')
    ) {
      store.put = put;
      throw Error("Lost fence acknowledgement");
    }
    return wrote;
  };
  const racing = second.approve();
  try {
    await paused.promise;
    expect((await first.approve(false, "retry")).body.code).toBe(
      "new_terms_after_retry",
    );
  } finally {
    resume.resolve();
  }
  expect((await racing).body.code).toBe("approval_unsettled");
  expect(sendApproval).toHaveBeenCalledTimes(2);
});

const destination = "signed_in_destination";

it.each([false, true])(
  "quarantines late replacements after lease expiry (reacquired: %s)",
  async (reacquire) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const first = await start();
    const second = await start("r2", "replacement");
    await first.setRule();
    let moved;
    sendApproval
      .mockImplementationOnce(async () => {
        vi.setSystemTime(Date.now() + 125000);
        if (reacquire) {
          const held = await acquireRun(visitor, first.id);
          if (!held || held === "busy") throw Error("No lease");
          await releaseRun(visitor, held);
        }
        moved = await moveConversations(visitor, destination);
        throw replacementError("replacement");
      })
      .mockResolvedValueOnce({ ...receipt, operation_id: "replacement" });
    await first.approve(true);
    expect(moved).toEqual({ moved: 2, skipped: 0 });
    await setStandingInstruction(destination, second.connection, rule);
    expect(
      (await second.approve(true, "approve", undefined, destination)).body.code,
    ).toBe("not_covered");
    expect(sendApproval).toHaveBeenCalledTimes(1);
  },
);

it.each(["receipt", "replacement"])(
  "does not strand a transferred manual retry: %s",
  async (mode) => {
    const first = await start();
    const second = await start("r2", "unrelated");
    let moved;
    sendApproval
      .mockRejectedValueOnce(Error("Lost"))
      .mockImplementationOnce(async () => {
        moved = await moveConversations(visitor, destination);
        if (mode === "replacement") throw replacementError("replacement");
        return receipt;
      })
      .mockResolvedValueOnce({ ...receipt, operation_id: "unrelated" });
    await first.approve();
    await first.approve(false, "retry");
    expect(moved).toEqual({ moved: 0, skipped: 2 });
    await moveConversations(visitor, destination);
    if (mode === "replacement")
      expect(
        (await first.approve(false, "settle", "not_done", destination)).status,
      ).toBe(200);
    expect(
      (await second.approve(false, "approve", undefined, destination)).status,
    ).toBe(200);
  },
);

it("does not import a preparation fenced before its checkpoint", async () => {
  const s = memoryBackend();
  configureBackend(s);
  const first = await start();
  const second = await start("r2");
  const put = s.put;
  s.put = async (...args) => {
    const result = await put(...args);
    if (
      result &&
      args[0] === visitor &&
      args[1] === authorityKey &&
      JSON.stringify(args[2]).includes("prepareUntil")
    ) {
      s.put = put;
      await moveConversations(visitor, destination);
    }
    return result;
  };
  expect((await first.approve()).status).toBe(409);
  await moveConversations(visitor, destination);
  expect(sendApproval).not.toHaveBeenCalled();
  sendApproval.mockResolvedValueOnce(receipt);
  expect(
    (await second.approve(false, "approve", undefined, destination)).status,
  ).toBe(200);
});

it("does not automate a replacement learned by a busy sibling during handoff", async () => {
  const first = await start();
  const second = await start("r2", "replacement");
  await first.setRule();
  let moved: number | undefined;
  sendApproval.mockImplementationOnce(async () => {
    moved = (await moveConversations(visitor, destination)).moved;
    throw replacementError("replacement");
  });
  await first.approve(true);
  expect(moved).toBe(0);
  await moveConversations(visitor, destination);
  expect(await listConversations(destination)).toHaveLength(2);
  await setStandingInstruction(destination, second.connection, rule);
  expect(
    (await second.approve(true, "approve", undefined, destination)).body.code,
  ).toBe("not_covered");
  expect(sendApproval).toHaveBeenCalledTimes(1);
});

it.each([
  ["done", true],
  ["not_done", true],
  ["done", false],
  ["not_done", false],
] as const)(
  "reconciles the exact settled claim across an unrelated merge: %s, atomic %s",
  async (outcome, atomic) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const s = { ...memoryBackend() };
    if (!atomic) delete s.atomicAuthority;
    configureBackend(s);
    const first = await start();
    const second = await start("r2");
    sendApproval
      .mockRejectedValueOnce(Error("Lost"))
      .mockResolvedValueOnce(receipt);
    await first.approve();
    const stale = await acquireRun(visitor, first.id);
    if (!stale || stale === "busy") throw Error("Expected lease");
    vi.setSystemTime(Date.now() + 125000);
    recordOperation(stale.run.connections[0]!, offer("r1", "other"), {
      url: company + "/api/order",
      body: {},
    });
    const put = s.put;
    let raced = false;
    s.put = async (...args) => {
      if (
        args[1] === `run:${first.id}` &&
        (!atomic || args[5]?.authority) &&
        !(args[2] as { busy: boolean }).busy
      ) {
        s.put = put;
        raced = true;
        await releaseRun(visitor, stale);
      }
      return put(...args);
    };
    expect((await first.approve(false, "settle", outcome)).status).toBe(200);
    expect(raced).toBe(true);
    expect(
      (await inspectOperationRecovery(s, visitor, company)).counts.pending,
    ).toBe(0);
    expect((await second.approve()).status).toBe(
      outcome === "done" ? 409 : 200,
    );
    expect(sendApproval).toHaveBeenCalledTimes(outcome === "done" ? 1 : 2);
  },
);

it.each(["both", "partial", "interrupted"])(
  "stages linked authority before publishing a moved run: %s",
  async (kind) => {
    const store = sealedBackend(
      memoryBackend(),
      importStateKey(Buffer.alloc(32, 5).toString("base64url")),
    );
    configureBackend(store);
    const first = await start();
    const second = await start("r2", "replacement");
    sendApproval
      .mockRejectedValueOnce(Error("Lost"))
      .mockRejectedValueOnce(replacementError("replacement"));
    await first.approve();
    await first.approve(false, "retry");
    if (kind === "partial") await acquireRun(visitor, first.id);
    if (kind === "interrupted") {
      const put = store.put;
      store.put = async (...args) => {
        if (args[0] === destination && args[1] === authorityKey) {
          store.put = put;
          throw Error("Interrupted");
        }
        return put(...args);
      };
      await expect(moveConversations(visitor, destination)).rejects.toThrow(
        "Interrupted",
      );
    }
    await moveConversations(visitor, destination);
    expect(
      (await second.approve(false, "approve", undefined, destination)).body
        .code,
    ).toBe("approval_unsettled");
    await setStandingInstruction(destination, second.connection, rule);
    expect(
      (await second.approve(true, "approve", undefined, destination)).body.code,
    ).toBe("not_covered");
    expect(sendApproval).toHaveBeenCalledTimes(2);
  },
);

it("resolves a replacement learned after transfer without orphaning the claim", async () => {
  const first = await start();
  const second = await start("r2", "replacement");
  sendApproval
    .mockRejectedValueOnce(Error("Lost"))
    .mockRejectedValueOnce(replacementError("replacement"))
    .mockResolvedValueOnce({ ...receipt, operation_id: "replacement" });
  await first.approve();
  await moveConversations(visitor, destination);
  expect(
    (await first.approve(false, "retry", undefined, destination)).body.code,
  ).toBe("new_terms_after_retry");
  expect(
    (await first.approve(false, "settle", "not_done", destination)).status,
  ).toBe(200);
  expect(
    (await second.approve(false, "approve", undefined, destination)).status,
  ).toBe(200);
});

it("interlocks the account before Retry even if both replacement writes fail", async () => {
  const s = memoryBackend();
  configureBackend(s);
  const first = await start();
  const second = await start("r2", "replacement");
  const other = await start("r2", "replacement", "other-account");
  await first.setRule();
  sendApproval
    .mockRejectedValueOnce(Error("Lost"))
    .mockRejectedValueOnce(replacementError("replacement"))
    .mockResolvedValueOnce({ ...receipt, operation_id: "replacement" });
  await first.approve(true);
  const put = s.put;
  let failures = 0;
  s.put = async (...args) => {
    if (args[1] === authorityKey && failures < 2) {
      failures++;
      throw Error("Offline");
    }
    return put(...args);
  };
  expect((await first.approve(false, "retry")).status).toBe(503);
  s.put = put;
  expect(failures).toBe(2);
  expect(
    (await inspectOperationRecovery(s, visitor, company)).counts
      .retryInterlocks,
  ).toBe(1);
  expect((await second.approve(true)).body.code).toBe("not_covered");
  expect((await second.approve()).body.code).toBe("approval_unsettled");
  expect((await other.approve()).status).toBe(200);
});

it("strengthens both IDs when a late receipt wins over a local report", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const snapshot = { value: [], save() {} };
  const s = nodeBackend(snapshot);
  configureBackend(s);
  const first = await start();
  const second = await start("r2", "replacement");
  sendApproval
    .mockRejectedValueOnce(Error("Lost"))
    .mockRejectedValueOnce(replacementError("replacement"))
    .mockResolvedValueOnce(receipt);
  await first.approve();
  await first.approve(false, "retry");
  const pause = gate(),
    resume = gate(),
    put = s.put;
  s.put = async (...args) => {
    if (
      args[1] === `run:${first.id}` &&
      args[5]?.authority &&
      !(args[2] as { busy: boolean }).busy
    ) {
      s.put = put;
      pause.resolve();
      await resume.promise;
    }
    return put(...args);
  };
  const pending = first.approve(false, "retry");
  try {
    await pause.promise;
    vi.setSystemTime(Date.now() + 125000);
    expect((await first.approve(false, "settle", "not_done")).status).toBe(200);
  } finally {
    resume.resolve();
  }
  expect((await pending).status).toBe(409);
  const restored = nodeBackend(snapshot);
  configureBackend(restored);
  expect(
    await inspectOperationRecovery(restored, visitor, company),
  ).toMatchObject({ counts: { done: 2 }, evidence: { confirmed: 1 } });
  expect((await second.approve()).body.code).toBe("approval_unsettled");
});

it.each(["same", "decline"])(
  "reconciles an exact refusal despite an unrelated merged proposal: %s",
  async (kind) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const s = memoryBackend();
    configureBackend(s);
    const first = await start();
    const second = await start("r2");
    const stale = await acquireRun(visitor, first.id);
    if (!stale || stale === "busy") throw Error("Expected lease");
    vi.setSystemTime(Date.now() + 125000);
    recordOperation(stale.run.connections[0]!, offer("r1", "other"), {
      url: company + "/api/order",
      body: {},
    });
    sendApproval
      .mockImplementationOnce(async () => {
        await releaseRun(visitor, stale);
        throw kind === "same" ? replacementError(operationId, "r1") : decline();
      })
      .mockResolvedValueOnce(receipt);
    expect((await first.approve()).body.code).toBe(
      kind === "same" ? "approval_not_accepted" : "approval_declined",
    );
    expect(
      (await inspectOperationRecovery(s, visitor, company)).counts,
    ).toMatchObject({ manual: 1, pending: 0 });
    expect((await second.approve()).status).toBe(200);
  },
);

it.each(["active", "sweep", "restart"])(
  "preserves CR12 restrictions at upgrade: %s",
  async (kind) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const snapshot = { value: [], save() {} };
    const s = nodeBackend(snapshot);
    configureBackend(s);
    const first = await start();
    await first.setRule();
    sendApproval.mockRejectedValueOnce(Error("Lost"));
    await first.approve(true);
    const held = await acquireRun(visitor, first.id);
    if (!held || held === "busy") throw Error("Expected lease");
    const op = held.run.connections[0]!.operations![operationId]!;
    delete op.authorityV2;
    if (kind !== "active") {
      transitionOperation(op, {
        kind: "retry_unresolved",
        approver: "agent",
        summary: "New revision",
      });
      transitionOperation(op, {
        kind: "settled",
        outcome: "not_done",
        summary: "Reported",
      });
      const current = (await s.get(visitor, authorityKey))!;
      await s.put(visitor, authorityKey, {}, current.version);
    }
    await releaseRun(visitor, held);
    if (kind !== "active") vi.setSystemTime(Date.now() + 8 * 86400000);
    if (kind === "restart") configureBackend(nodeBackend(snapshot));
    else {
      await listConversations(visitor);
      await listConversations(visitor);
    }
    const second = await start(
      "r2",
      kind === "active" ? "replacement" : operationId,
    );
    await second.setRule();
    expect((await second.approve(kind !== "active")).status).toBe(409);
    expect(sendApproval).toHaveBeenCalledTimes(1);
  },
);

it("closes a linked replacement permanently on a confirmed original retry", async () => {
  const first = await start();
  const second = await start("r2", "replacement");
  sendApproval
    .mockRejectedValueOnce(Error("Lost"))
    .mockRejectedValueOnce(replacementError("replacement"))
    .mockResolvedValueOnce(receipt);
  await first.approve();
  await first.approve(false, "retry");
  expect((await first.approve(false, "retry")).status).toBe(200);
  expect((await second.approve()).body.code).toBe("approval_unsettled");
});

it.each(["overflow", "superseded"])(
  "keeps replacement restrictions after history retirement: %s",
  async (kind) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const store = sealedBackend(
      memoryBackend(),
      importStateKey(Buffer.alloc(32, 3).toString("base64url")),
    );
    configureBackend(store);
    const first = await start();
    await first.setRule();
    const id = kind === "overflow" ? "replacement" : operationId;
    if (kind === "overflow") {
      const prior = Object.fromEntries(
        Array.from({ length: 510 }, (_, i) => [`prior-${i}`, "done"]),
      );
      await store.put(
        visitor,
        authorityKey,
        {
          ...prior,
          abandoned: {
            claim: "a".repeat(43),
            manual: false,
            prepareUntil: Date.now() + 30000,
          },
        },
        null,
      );
    } else {
      sendApproval.mockRejectedValueOnce(Error("Lost"));
      expect((await first.approve(true)).status).toBe(502);
    }
    sendApproval.mockRejectedValueOnce(replacementError(id));
    if (kind === "overflow") {
      expect((await first.approve(true)).body.code).toBe("terms_changed");
      expect(
        (await inspectOperationRecovery(store, visitor, company)).status,
      ).toBe("saturated");
    } else {
      expect((await first.approve(false, "retry")).body.code).toBe(
        "new_terms_after_retry",
      );
      expect((await first.approve(false, "settle", "not_done")).status).toBe(
        200,
      );
    }
    vi.setSystemTime(Date.now() + 8 * 86400000);
    await listConversations(visitor);
    await listConversations(visitor);
    await recoverOperationReservations(store, visitor, company);
    expect(await store.get(visitor, `run:${first.id}`)).toBeUndefined();
    const second = await start("r2", id);
    expect((await second.approve(true)).body.code).toBe("not_covered");
    if (kind === "overflow") {
      expect(
        (await inspectOperationRecovery(store, visitor, company)).overflow,
      ).toBe("automatic");
      sendApproval.mockResolvedValueOnce({ ...receipt, operation_id: id });
      expect((await second.approve()).status).toBe(200);
    }
  },
);

it("commits settlement together with its authority and never uses a separate release write", async () => {
  const store = memoryBackend();
  configureBackend(store);
  const first = await start();
  const second = await start("r2");
  sendApproval
    .mockRejectedValueOnce(Error("Lost"))
    .mockResolvedValueOnce(receipt);
  await first.approve();
  const put = store.put;
  store.put = async (...args) => {
    if (args[1] === authorityKey)
      throw Error("Separate authority write failed");
    return put(...args);
  };
  expect((await first.approve(false, "settle", "not_done")).status).toBe(200);
  store.put = put;
  expect(
    (await inspectOperationRecovery(store, visitor, company)).counts.pending,
  ).toBe(0);
  expect((await second.approve()).status).toBe(200);
});

it("repairs an old split settlement only against the unchanged run and owner", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const store = memoryBackend();
  configureBackend(store);
  const first = await start();
  sendApproval.mockRejectedValueOnce(Error("Lost"));
  await first.approve();
  const pending = (await store.get(visitor, authorityKey))!;
  await first.approve(false, "settle", "not_done");
  expect(
    await store.put(visitor, authorityKey, pending.value, pending.version + 1),
  ).toBe(true);
  await acquireRun(visitor, first.id);
  expect(
    (await inspectOperationRecovery(store, visitor, company)).counts.repairable,
  ).toBe(0);
  vi.setSystemTime(Date.now() + 125000);
  expect(
    (await inspectOperationRecovery(store, visitor, company)).counts.repairable,
  ).toBe(1);
  const put = store.put;
  store.put = async (...args) => {
    store.put = put;
    const key = `run:${first.id}`;
    const current = (await store.get(visitor, key))!;
    await put(visitor, key, current.value, current.version);
    return put(...args);
  };
  expect(
    (await recoverOperationReservations(store, visitor, company)).status,
  ).toBe("conflict");
  expect(
    (await recoverOperationReservations(store, visitor, company)).recovered,
  ).toBe(1);
  expect(
    (await recoverOperationReservations(store, visitor, company)).recovered,
  ).toBe(0);
});

it("rebases independent manual reservations without resending either", async () => {
  const first = await start();
  const second = await start("r2", "other");
  sendApproval.mockImplementation(async (_c, op) => ({
    ...receipt,
    operation_id: op.operation_id,
  }));
  expect(
    (await Promise.all([first.approve(), second.approve()])).map(
      (r) => r.status,
    ),
  ).toEqual([200, 200]);
  expect(sendApproval).toHaveBeenCalledTimes(2);
});

it("classifies a retry answered by the same terms using the replacement object", async () => {
  const events: string[] = [];
  await runWithAgentRuntime(
    { storage: memoryBackend(), observe: (e) => events.push(e.metric) },
    async () => {
      const first = await start();
      sendApproval
        .mockRejectedValueOnce(Error("Lost"))
        .mockRejectedValueOnce(replacementError(operationId, "r1"));
      await first.approve();
      const response = await first.approve(false, "retry");
      expect(response.body.code).toBe("approval_not_accepted");
      expect(response.body.operationState).toBeUndefined();
      expect(events.filter((e) => e.startsWith("operation.retry_"))).toEqual([
        "operation.retry_refused",
      ]);
    },
  );
});

it("keeps only metadata and restores the block without a run or instruction", async () => {
  const snapshot = { value: [], save() {} };
  const store = nodeBackend(snapshot);
  configureBackend(store);
  const first = await start();
  await first.setRule();
  sendApproval.mockRejectedValueOnce(decline());
  expect((await first.approve()).body.code).toBe("approval_declined");
  await first.setRule(null);
  await store.remove(visitor, `run:${first.id}`);
  const persisted = await store.get(visitor, authorityKey);
  expect(Object.entries(persisted?.value as Record<string, unknown>)).toEqual([
    [expect.stringMatching(/^[A-Za-z0-9_-]{43}$/), true],
  ]);
  expect(JSON.stringify(persisted)).not.toMatch(
    /private|receipt|request|refusal|apr_/i,
  );
  const restored = nodeBackend(snapshot);
  expect((await restored.get(visitor, authorityKey))?.value).toEqual(
    persisted?.value,
  );
  configureBackend(restored);
  const second = await start("r2");
  await second.setRule();
  expect((await second.approve(true)).body.code).toBe("not_covered");
  expect(sendApproval).toHaveBeenCalledTimes(1);
});
