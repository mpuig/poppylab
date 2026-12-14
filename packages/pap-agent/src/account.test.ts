import { ProtocolError } from "@poppy-lab/pap-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const runtimeMocks = vi.hoisted(() => ({
  sendApproval: vi.fn(),
}));

vi.mock("./runtime", async (original) => ({
  ...(await original<typeof import("./runtime")>()),
  sendApproval: runtimeMocks.sendApproval,
}));

import { accountAction } from "./account";
import type { HeldTurn } from "./chat-turn";
import { addConnection } from "./connections";
import { discovered } from "./company-fixture";
import { readingInput } from "./message-reading";
import { outcomeAllowed } from "./operation-disclosure";
import { operationsNote, operationTermsTool } from "./operation-note";
import { noteOperationAccounts, recordOperation } from "./operation-store";
import { transitionOperation } from "./operation-transitions";
import { outcomeTool } from "./outcome-tool";
import { planOperationMerge } from "./run-operation-merge";
import { RUN_LIMITS } from "./run-size";
import {
  configureBackend,
  createRun,
  loadRun,
  memoryBackend,
  releaseRun,
  type Backend,
} from "./runs";
import type { Operation, Run } from "./runtime";
import { modelTurns } from "./session-memory";
import { keepEarlierSignIn, recordOutcome, recordTurn } from "./transcript";
import type { Caller } from "./web";

const COMPANY = "https://food.papsandbox.com";

function copyingBackend(): Backend {
  const inner = memoryBackend();
  return {
    async get(visitor, key) {
      const entry = await inner.get(visitor, key);
      return entry ? structuredClone(entry) : undefined;
    },
    put(visitor, key, value, expected, expires) {
      return inner.put(visitor, key, structuredClone(value), expected, expires);
    },
    remove: (visitor, key, expected) => inner.remove(visitor, key, expected),
    async list(visitor, prefix) {
      return (await inner.list(visitor, prefix)).map(([k, v]) => [
        k,
        structuredClone(v),
      ]);
    },
    count: (visitor, key, windowMs) => inner.count(visitor, key, windowMs),
  };
}

function makeCaller(visitor = "visitor_account_test"): Caller {
  return {
    authentic: true,
    localDev: true,
    origin: "http://localhost:3000",
    ip: "127.0.0.1",
    user: () => visitor,
    signIns: {
      holds: () => false,
      bind: () => {},
      release: () => {},
    },
  };
}

function proposal(id = "op_1"): Operation {
  return {
    operation_id: id,
    revision: "r1",
    state: "proposed",
    expires_at: "2030-01-01T00:00:00Z",
    request: { url: `${COMPANY}/api/order`, body: { item: "ramen" } },
  };
}

describe("accountAction persistence failure handling", () => {
  beforeEach(() => {
    vi.stubEnv("NODE_ENV", "development");
    runtimeMocks.sendApproval.mockReset();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    configureBackend(memoryBackend());
  });

  it("does not return success when releaseRun fails with RunNotSaved (failed)", async () => {
    const store = copyingBackend();
    configureBackend(store);
    const visitor = "visitor_save_fail";
    const held = await createRun(visitor, COMPANY);
    held.run.connections[0]!.operations = { op_1: proposal("op_1") };
    await releaseRun(visitor, held);

    // First put is acquireRun's lock write; second put is releaseRun's save.
    const realPut = store.put;
    let puts = 0;
    store.put = async (v, key, value, expected, expires) => {
      puts += 1;
      if (puts === 2) throw new Error("storage unavailable");
      return realPut(v, key, value, expected, expires);
    };

    const reply = await accountAction(
      {
        conversation: held.id,
        shown: COMPANY,
        read: async () => ({
          action: "decline",
          id: "op_1",
          revision: "r1",
        }),
      },
      makeCaller(visitor),
    );

    expect(reply.status).toBe(503);
    expect(reply.headers?.["Cache-Control"]).toBe("no-store");
    expect(reply.body).toMatchObject({
      code: "conversation_not_saved",
    });
    expect(reply.body).not.toHaveProperty("operationState");
  });

  it("returns 507 conversation_too_large when releaseRun fails with RunNotSaved (too_large)", async () => {
    const store = copyingBackend();
    configureBackend(store);
    const visitor = "visitor_too_large";
    const held = await createRun(visitor, COMPANY);
    held.run.connections[0]!.operations = { op_1: proposal("op_1") };
    await releaseRun(visitor, held);

    // Grow the stored run so the next releaseRun exceeds RUN_LIMITS.bytes.
    const stored = (await store.get(visitor, `run:${held.id}`))!;
    const run = stored.value as {
      transcript?: Array<{ role: "assistant"; content: string }>;
    };
    run.transcript = [
      { role: "assistant", content: "x".repeat(RUN_LIMITS.bytes) },
    ];
    await store.put(visitor, `run:${held.id}`, run, stored.version);

    const reply = await accountAction(
      {
        conversation: held.id,
        shown: COMPANY,
        read: async () => ({
          action: "decline",
          id: "op_1",
          revision: "r1",
        }),
      },
      makeCaller(visitor),
    );

    expect(reply.status).toBe(507);
    expect(reply.body).toMatchObject({
      code: "conversation_too_large",
    });
  });

  it("does not return success for remove when releaseRun fails with RunNotSaved", async () => {
    const store = copyingBackend();
    configureBackend(store);
    const visitor = "visitor_remove_fail";
    const held = await createRun(visitor, COMPANY);
    await releaseRun(visitor, held);

    const realPut = store.put;
    let puts = 0;
    store.put = async (v, key, value, expected, expires) => {
      puts += 1;
      if (puts === 2) throw new Error("storage unavailable");
      return realPut(v, key, value, expected, expires);
    };

    const reply = await accountAction(
      {
        conversation: held.id,
        shown: COMPANY,
        read: async () => ({ action: "remove", company: COMPANY }),
      },
      makeCaller(visitor),
    );

    expect(reply.status).toBe(503);
    expect(reply.body).toMatchObject({
      code: "conversation_not_saved",
    });
  });

  it("surfaces RunNotSaved from letIn when releaseRun fails on early refusal", async () => {
    const store = copyingBackend();
    configureBackend(store);
    const visitor = "visitor_letin_fail";
    const held = await createRun(visitor, COMPANY);
    await releaseRun(visitor, held);

    const realPut = store.put;
    let puts = 0;
    store.put = async (v, key, value, expected, expires) => {
      puts += 1;
      if (puts === 2) throw new Error("storage unavailable");
      return realPut(v, key, value, expected, expires);
    };

    const reply = await accountAction(
      {
        conversation: held.id,
        shown: COMPANY,
        read: async () => {
          throw new Error("bad json");
        },
      },
      makeCaller(visitor),
    );

    expect(reply.status).toBe(503);
    expect(reply.body).toMatchObject({
      code: "conversation_not_saved",
    });
  });

  it.each([
    { reason: "storage failure", status: 503, code: "conversation_not_saved" },
    { reason: "lost lock", status: 409, code: "conversation_save_conflict" },
  ])(
    "reports $reason after an approval without replaying it",
    async ({ status, code }) => {
      const store = copyingBackend();
      configureBackend(store);
      const visitor = "visitor_approve_save_fail";
      const held = await createRun(visitor, COMPANY);
      const connection = held.run.connections[0]!;
      connection.company = discovered(COMPANY, "Lantern Noodle Bar");
      connection.accountToken = "refresh_test";
      connection.scopes = "poppy:read poppy:write";
      connection.operations = { op_1: proposal("op_1") };
      await releaseRun(visitor, held);

      runtimeMocks.sendApproval.mockResolvedValueOnce({
        summary: "Order placed.",
      });

      const realPut = store.put;
      let puts = 0;
      store.put = async (v, key, value, expected, expires) => {
        puts += 1;
        if (puts === 2) {
          if (status === 503) throw new Error("storage unavailable");
          const current = (await store.get(v, key))!;
          await realPut(
            v,
            key,
            {
              ...(current.value as Run),
              title: "Newer conversation",
              busy: false,
            },
            current.version,
          );
        }
        return realPut(v, key, value, expected, expires);
      };

      const reply = await accountAction(
        {
          conversation: held.id,
          shown: COMPANY,
          read: async () => ({
            action: "approve",
            id: "op_1",
            revision: "r1",
          }),
        },
        makeCaller(visitor),
      );

      expect(runtimeMocks.sendApproval).toHaveBeenCalledTimes(1);
      expect(reply.status).toBe(status);
      expect(reply.body).toMatchObject({ code, operationState: "succeeded" });
      if (status === 409) {
        const latest = (await loadRun(visitor, held.id))?.run;
        expect(latest?.title).toBe("Newer conversation");
        expect(latest?.connections[0]?.operations?.op_1?.state).toBe(
          "succeeded",
        );
      }
    },
  );

  it("includes operationState when retry went out with unknown outcome and releaseRun fails", async () => {
    const store = copyingBackend();
    configureBackend(store);
    const visitor = "visitor_retry_save_fail";
    const held = await createRun(visitor, COMPANY);
    const connection = held.run.connections[0]!;
    connection.company = discovered(COMPANY, "Lantern Noodle Bar");
    connection.accountToken = "refresh_test";
    connection.scopes = "poppy:read poppy:write";
    connection.operations = {
      op_1: {
        ...proposal("op_1"),
        state: "uncertain",
        approval: { approved_at: 1, reference: "apr_1" },
      },
    };
    await releaseRun(visitor, held);

    runtimeMocks.sendApproval.mockRejectedValueOnce(new Error("timeout"));

    const realPut = store.put;
    let puts = 0;
    store.put = async (v, key, value, expected, expires) => {
      puts += 1;
      if (puts === 2) throw new Error("storage unavailable");
      return realPut(v, key, value, expected, expires);
    };

    const reply = await accountAction(
      {
        conversation: held.id,
        shown: COMPANY,
        read: async () => ({
          action: "retry",
          id: "op_1",
          revision: "r1",
        }),
      },
      makeCaller(visitor),
    );

    expect(runtimeMocks.sendApproval).toHaveBeenCalledTimes(1);
    expect(reply.status).toBe(503);
    expect(reply.body).toMatchObject({
      code: "conversation_not_saved",
      operationState: "uncertain",
    });
  });

  it.each(["switched", "legacy", "unchanged"] as const)(
    "reconciles a stored approval without restoring lost account words (%s)",
    async (scenario) => {
      configureBackend(copyingBackend());
      const visitor = "visitor_retry_account_continuity";
      const caller = makeCaller(visitor);
      const held = await createRun(visitor, COMPANY);
      const { run } = held;
      const a = run.connections[0]!;
      a.company = discovered(COMPANY, "Lantern Noodle Bar");
      a.accountToken = "refresh_A";
      a.companyAccount = "account_A";
      a.scopes = "poppy:read poppy:write";
      const bank = "https://bank.example";
      const b = addConnection(run, bank);
      b.companyAccount = "account_B_old";
      b.accountToken = "refresh_B_old";
      const details = "synthetic B previous account detail";
      const result = `Paid ${details}`;
      const terms = {
        recipient_name: details,
        amount_cents: 8100,
        currency: "USD",
      };
      const request = { url: `${COMPANY}/api/order`, body: terms };
      const op = recordOperation(
        a,
        {
          operation_id: "op_1",
          revision: "r1",
          summary: details,
          terms,
          expires_at: new Date(Date.now() + 60_000).toISOString(),
        },
        request,
      );
      const accounts = [COMPANY, bank];
      noteOperationAccounts(a, new Set(), accounts);
      const approval = { approved_at: 1, reference: "apr_1" };
      op.approval = approval;
      transitionOperation(op, { kind: "unknown" });

      if (scenario === "switched") {
        recordTurn(run, b, "Check my account", details);
        const baseline = structuredClone(run);
        const stale = structuredClone(baseline);
        keepEarlierSignIn(run, b);
        b.companyAccount = "account_B_new";
        b.accountToken = "refresh_B_new";
        expect(JSON.stringify(modelTurns(run))).not.toContain(details);
        expect(op.state).toBe("uncertain");

        // A retry result from a stale holder still wins, but cannot restore
        // disclosure. Also cover a reset that never saw the operation.
        const staleA = stale.connections[0]!;
        const staleOp = staleA.operations!.op_1!;
        transitionOperation(staleOp, {
          kind: "performed",
          approver: "user",
          summary: result,
        });
        recordOutcome(stale, staleA, staleOp, "performed", result);
        expect(JSON.stringify(modelTurns(stale))).toContain(result);
        for (const sawOperation of [true, false]) {
          const latest = structuredClone(run);
          if (!sawOperation) {
            delete latest.connections[0]!.operations;
            delete latest.connections[0]!.operationAccounts;
          }
          const merged = planOperationMerge(latest, stale, baseline);
          expect(merged.kind).toBe("ready");
          if (merged.kind !== "ready") throw new Error(merged.kind);
          const mergedA = merged.run.connections[0]!;
          expect(mergedA.operations?.op_1?.state).toBe("succeeded");
          expect(operationTermsTool([mergedA], accounts)).toBeUndefined();
          expect(JSON.stringify(modelTurns(merged.run))).not.toContain(details);
        }
      } else if (scenario === "legacy") {
        // This stored approval lacks even an origin list. Matching the
        // current account at A isn't proof that the terms are safe.
        delete op.accountWords;
        delete a.operationAccounts;
      }
      await releaseRun(visitor, held);

      const reloaded = (await loadRun(visitor, held.id))!.run;
      const tool = outcomeTool(
        { conversation: reloaded } as HeldTurn,
        caller,
        [],
        accounts,
      );
      expect(tool?.description).toContain("op_1");
      expect(tool?.description).not.toMatch(/81\.00|synthetic B previous/);
      // A's approval is still exactly the one that can be retried.
      runtimeMocks.sendApproval.mockImplementationOnce(
        async (_connection, retry) => {
          expect(retry.approval).toEqual(approval);
          expect(retry.request).toEqual(request);
          return { summary: result };
        },
      );
      const reply = await accountAction(
        {
          conversation: held.id,
          shown: COMPANY,
          read: async () => ({ action: "retry", id: "op_1", revision: "r1" }),
        },
        caller,
      );
      expect(reply.status).toBe(200);
      expect(reply.body).toMatchObject({ operation: { state: "succeeded" } });
      if (scenario === "unchanged")
        expect(reply.body).toMatchObject({
          operation: { result: { summary: result } },
        });
      else expect(JSON.stringify(reply.body)).not.toContain(details);
      expect(runtimeMocks.sendApproval).toHaveBeenCalledTimes(1);
      const after = (await loadRun(visitor, held.id))!.run;
      const afterA = after.connections[0]!;
      const settled = afterA.operations!.op_1!;
      expect(settled.request).toBeUndefined();
      expect(operationsNote([afterA])).toContain("the Company performed it");
      const termsTool = operationTermsTool([afterA], accounts);
      const reading = readingInput(after, undefined, []).input;
      if (scenario === "unchanged") {
        expect(outcomeAllowed(afterA, settled)).toBe(true);
        expect(JSON.stringify(await termsTool!.execute({}))).toContain(details);
        expect(JSON.stringify(modelTurns(after))).toContain(result);
        expect(reading.outcomes).toMatchObject([{ kind: "payment" }]);
      } else {
        expect(outcomeAllowed(afterA, settled)).toBe(false);
        expect(termsTool).toBeUndefined();
        expect(JSON.stringify(after.history)).not.toContain(details);
        expect(JSON.stringify(modelTurns(after))).not.toContain(details);
        expect(reading.outcomes).toMatchObject([{ kind: "change" }]);
      }
    },
  );

  it("does not offer a completed operation returned in answer to another approval", async () => {
    configureBackend(copyingBackend());
    const visitor = "visitor_stale_replacement";
    const held = await createRun(visitor, COMPANY);
    const connection = held.run.connections[0]!;
    connection.company = discovered(COMPANY, "Lantern Noodle Bar");
    connection.accountToken = "refresh_test";
    connection.scopes = "poppy:read poppy:write";
    const remote = {
      operation_id: "op_done",
      revision: "r1",
      terms: { item: "ramen" },
      expires_at: "2030-01-01T00:00:00Z",
    };
    connection.operations = {
      op_1: proposal(),
      op_done: {
        ...remote,
        state: "succeeded",
        result: { summary: "Already done" },
      },
    };
    await releaseRun(visitor, held);
    runtimeMocks.sendApproval.mockRejectedValueOnce(
      new ProtocolError(403, "approval_required", undefined, undefined, remote),
    );
    const approve = (id: string) =>
      accountAction(
        {
          conversation: held.id,
          shown: COMPANY,
          read: async () => ({ action: "approve", id, revision: "r1" }),
        },
        makeCaller(visitor),
      );
    expect((await approve("op_1")).body).toMatchObject({
      code: "not_performed",
      operation: { operation_id: "op_1" },
    });
    expect((await approve("op_done")).body).toMatchObject({
      code: "outcome_known",
      operation: { state: "succeeded", result: { summary: "Already done" } },
    });
    expect(runtimeMocks.sendApproval).toHaveBeenCalledTimes(1);
  });

  it("refuses remove with 409 approval_unsettled telling a signed-out User to sign in first", async () => {
    const store = copyingBackend();
    configureBackend(store);
    const visitor = "visitor_remove_signed_out_uncertain";
    const held = await createRun(visitor, COMPANY);
    const connection = held.run.connections[0]!;
    connection.company = discovered(COMPANY, "Lantern Noodle Bar");
    connection.operations = {
      op_1: {
        ...proposal("op_1"),
        state: "uncertain",
        approval: { approved_at: 1, reference: "apr_1" },
      },
    };
    await releaseRun(visitor, held);

    const reply = await accountAction(
      {
        conversation: held.id,
        shown: COMPANY,
        read: async () => ({ action: "remove", company: COMPANY }),
      },
      makeCaller(visitor),
    );

    expect(reply.status).toBe(409);
    expect(reply.body).toMatchObject({
      code: "approval_unsettled",
      error:
        "An approval sent to Lantern Noodle Bar has an unknown outcome, so Lantern Noodle Bar can't be removed yet: without Lantern Noodle Bar, that approval could never be retried, and the same change could be asked for twice. Sign in to Lantern Noodle Bar again and retry the same approval, which Lantern Noodle Bar performs at most once, or check with Lantern Noodle Bar and tell me whether the change was done.",
    });
  });
});
