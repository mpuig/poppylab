import { ProtocolError } from "@poppy-lab/pap-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const runtimeMocks = vi.hoisted(() => ({
  sendApproval: vi.fn(),
  askModel: vi.fn(),
}));

vi.mock("./runtime", async (original) => ({
  ...(await original<typeof import("./runtime")>()),
  sendApproval: runtimeMocks.sendApproval,
}));

vi.mock("@poppy-lab/llm-adapters/server", async (original) => ({
  ...(await original<typeof import("@poppy-lab/llm-adapters/server")>()),
  askModel: runtimeMocks.askModel,
}));

import { accountAction, actOn } from "./account";
import { runWithAgentRuntime } from "./runtime-config";
import { putStandingInstruction } from "./api";
import { v1 } from "./api-http";
import { chatTurn } from "./chat";
import { outcomeTurn } from "./chat-outcomes";
import type { HeldTurn } from "./chat-turn";
import { addConnection } from "./connections";
import { discovered } from "./company-fixture";
import { parseReading, readingInput } from "./message-reading";
import { outcomeAllowed } from "./operation-disclosure";
import { operationsNote, operationTermsTool } from "./operation-note";
import { noteOperationAccounts, recordOperation } from "./operation-store";
import { transitionOperation } from "./operation-transitions";
import { outcomeTool } from "./outcome-tool";
import { planOperationMerge } from "./run-operation-merge";
import { OPERATION_AUTHORITY_PREFIX } from "./run-backend";
import { answering } from "./reading-fixture";
import { RUN_LIMITS } from "./run-size";
import {
  acquireRun,
  configureBackend,
  createRun,
  loadRun,
  memoryBackend,
  releaseRun,
  visitorCookie,
  visitorOf,
  type Backend,
} from "./runs";
import type { Operation, Run } from "./runtime";
import { modelTurns } from "./session-memory";
import {
  recentAgentApprovals,
  setStandingInstruction,
} from "./standing-instruction-store";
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
    put(visitor, key, value, expected, expires, guard) {
      return inner.put(
        visitor,
        key,
        structuredClone(value),
        expected,
        expires,
        guard,
      );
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
    terms: {
      order_id: "ord_1",
      order_version: 1,
      from_slot: "fri-1830",
      to_slot: "fri-1830",
      from_items: [{ name: "Ramen", quantity: 1 }],
      to_items: [{ name: "Ramen", quantity: 2 }],
      before_total_cents: 600,
      new_total_cents: 1200,
      currency: "USD",
    },
    request: { url: `${COMPANY}/api/order`, body: { item: "ramen" } },
  };
}

async function approvalRun(operation = proposal()) {
  const cookies = {
    get: (name: string) =>
      name === visitorCookie() ? { value: "a".repeat(43) } : undefined,
    set: () => {},
  };
  const visitor = visitorOf(cookies)!;
  const caller = makeCaller(visitor);
  const store = copyingBackend();
  configureBackend(store);
  const { id, run, ...lock } = await createRun(visitor, COMPANY);
  const connection = run.connections[0]!;
  Object.assign(connection, {
    company: discovered(COMPANY, "Lantern Noodle Bar"),
    companyAccount: "private_company_account",
    accountToken: "private_refresh_token",
    scopes: "poppy:read poppy:write",
    operations: {
      op_1: operation,
    },
  });
  await releaseRun(visitor, { id, run, ...lock });
  const key = `run:${id}`;
  const load = async () => (await loadRun(visitor, id))!.run;
  const read = async () => (await load()).connections[0]!.operations!.op_1!;
  const action = (action: string, extra = {}) =>
    accountAction(
      {
        conversation: id,
        shown: COMPANY,
        read: async () => ({ action, id: "op_1", revision: "r1", ...extra }),
      },
      caller,
    );
  const decision = (decision: string) =>
    v1(
      new Request(
        `http://localhost:3000/api/v1/conversations/${id}/proposals/op_1/decision`,
        {
          method: "POST",
          headers: {
            origin: "http://localhost:3000",
            "content-type": "application/json",
          },
          body: JSON.stringify({ company: COMPANY, revision: "r1", decision }),
        },
      ),
      cookies,
    );
  const failNextWrite = () => {
    const put = store.put;
    store.put = async (...args) => {
      store.put = put;
      throw new Error(`storage interrupted: ${args[1]}`);
    };
  };
  return {
    visitor,
    caller,
    store,
    key,
    id,
    connection,
    load,
    read,
    action,
    decision,
    failNextWrite,
  };
}

describe("accountAction persistence failure handling", () => {
  beforeEach(() => {
    vi.stubEnv("NODE_ENV", "development");
    runtimeMocks.sendApproval.mockReset();
    runtimeMocks.askModel.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    configureBackend(memoryBackend());
  });

  it.each([
    [
      "Did the transfer go through?",
      "reports",
      "not_done",
      "not_done",
      "expired",
    ],
    [
      "Can you check if it went through",
      "reports",
      "done",
      "done",
      "succeeded",
    ],
    ["Did it go through?", "asks", null, "not_done", "expired"],
  ] as const)(
    "keeps the uncertainty fence for %j (read as %s/%s)",
    async (words, kind, found, outcome, state) => {
      const { action, id, read, store, visitor } = await approvalRun({
        ...proposal(),
        account: "private_company_account",
        accountWords: "tracked",
      });
      runtimeMocks.sendApproval.mockRejectedValueOnce(
        new Error("Lost the reply"),
      );
      expect((await action("approve")).status).toBe(502);
      const checkpoint = await read();
      expect(checkpoint.state).toBe("uncertain");
      const fence = () => store.list(visitor, OPERATION_AUTHORITY_PREFIX);
      const before = await fence();
      expect(before).toHaveLength(1);
      const held = await acquireRun(visitor, id);
      if (!held || held === "busy") throw new Error("Expected the run lock");
      const { input, ids } = readingInput(held.run, undefined, []);
      const reading = parseReading(
        JSON.stringify({
          outcome: { about: "change_1", kind, found },
          because: words,
        }),
        words,
        input,
        ids,
      );
      expect(reading?.outcome).toMatchObject({
        kind,
        found,
      });
      const turn: HeldTurn = {
        conversation: held.run,
        approval: { visitor, held },
        asked: words,
        message: words,
        typed: undefined,
        catalog: [],
        also: [],
        modelConfig: { apiKey: undefined, model: undefined },
        written: words,
        reading,
        provider: "anthropic",
        outcomesListed: true,
        scope: {
          trace: [],
          parts: [],
          stage: "test",
          knewLost: false,
          did: { changed: false, kept: 0 },
        },
      };
      expect(await outcomeTurn(turn)).toMatchObject({
        body: {
          mode: "own",
          text: expect.stringMatching(
            /I have no confirmation.*on the approval itself/,
          ),
        },
      });
      const tool = outcomeTool(turn, [COMPANY])!;
      expect(
        await tool.execute({ operation_id: "op_1", outcome }),
      ).toMatchObject({
        recorded: false,
        reason: kind === "reports" ? "confirmation_required" : "not_reported",
      });
      expect(turn.scope.did.changed).toBe(false);
      await releaseRun(visitor, held);
      expect(await read()).toEqual(checkpoint);
      expect(await fence()).toEqual(before);

      // The card's explicit, revision-bound decision still records the user's word.
      expect(await action("settle", { outcome })).toMatchObject({
        status: 200,
        body: {
          operation: { state, userSaid: { outcome } },
        },
      });
      expect(await read()).toMatchObject({
        state,
        userSaid: { outcome },
      });
      expect(await fence()).not.toEqual(before);
      expect(runtimeMocks.sendApproval).toHaveBeenCalledTimes(1);
    },
  );

  it("counts uncertain attempts, not provisional checkpoints, without identifying the account", async () => {
    const { action, store } = await approvalRun();
    const samples: unknown[] = [];
    await runWithAgentRuntime(
      {
        storage: store,
        serving: true,
        accountOrigins: [COMPANY],
        observe: (sample) => samples.push(sample),
      },
      async () => {
        runtimeMocks.sendApproval
          .mockRejectedValueOnce(new Error("private"))
          .mockRejectedValueOnce(new Error("private"))
          .mockResolvedValueOnce({
            operation_id: "op_1",
            revision: "r1",
            summary: "private",
          });
        expect((await action("approve")).status).toBe(502);
        expect((await action("retry")).status).toBe(502);
        expect((await action("retry")).status).toBe(200);
      },
    );
    expect(samples).toEqual(
      [
        "operation.checkpoint",
        "operation.uncertain",
        "operation.checkpoint",
        "operation.retry",
        "operation.retry_unresolved",
        "operation.checkpoint",
        "operation.retry",
        "operation.retry_confirmed",
      ].map((metric) => ({ schema: "poppy.conversation.v1", metric })),
    );
  });

  it.each([
    null,
    {},
    { summary: "Missing identity" },
    { operation_id: "another", summary: "Wrong operation" },
    { operation_id: "op_1", revision: "r0", summary: "Wrong revision" },
    { operation_id: "op_1" },
    { operation_id: "op_1", summary: "   " },
    { operation_id: "op_1", summary: "Processing", status: "pending" },
    { operation_id: "op_1", summary: "Ambiguous", error: "failed" },
  ])(
    "keeps the exact HTTP approval uncertain without a valid receipt (%j)",
    async (receipt) => {
      const { action, read } = await approvalRun();
      runtimeMocks.sendApproval.mockResolvedValueOnce(receipt);
      expect(await action("approve")).toMatchObject({
        status: 502,
        body: { code: "outcome_unknown", operationState: "uncertain" },
      });
      const checkpoint = await read();
      expect(checkpoint.state).toBe("uncertain");
      expect(checkpoint.result).toBeUndefined();
      expect((await action("decline")).status).toBe(409);
      expect((await action("approve")).status).toBe(409);
      runtimeMocks.sendApproval.mockResolvedValueOnce({
        operation_id: "op_1",
        revision: "r1",
        summary: "Confirmed",
      });
      expect((await action("retry")).status).toBe(200);
      expect(runtimeMocks.sendApproval.mock.calls[1]![1]).toMatchObject({
        approval: checkpoint.approval!,
        request: checkpoint.request!,
      });
      expect(await read()).toMatchObject({
        state: "succeeded",
        result: { summary: "Confirmed" },
      });
    },
  );

  it.each(["succeeded", "uncertain"] as const)(
    "keeps an exact retry after the Company's %s answer is not saved",
    async (outcome) => {
      const { read, action, decision, failNextWrite } = await approvalRun();
      let original: Operation | undefined;
      runtimeMocks.sendApproval.mockImplementationOnce(
        async (_connection, op: Operation) => {
          original = structuredClone(op);
          const durable = await read();
          expect(durable).toMatchObject({
            state: "uncertain",
            approval: op.approval!,
            request: op.request!,
          });
          expect(op.approval?.reference).toMatch(/^apr_/);
          expect((await action("decline")).status).toBe(409);
          failNextWrite();
          if (outcome === "uncertain") throw new Error("Lost the reply");
          return {
            operation_id: op.operation_id,
            summary: "Private Company receipt",
          };
        },
      );
      const first = await decision("approve");
      expect(first.status).toBe(503);
      const body = await first.json();
      expect(body).toEqual({
        code: "conversation_not_saved",
        error: expect.any(String),
        operationState: outcome,
      });
      expect(JSON.stringify(body)).not.toMatch(
        /private_|ramen|apr_|Private Company receipt/i,
      );
      expect(await read()).toMatchObject({
        state: "uncertain",
        approval: original!.approval!,
        request: original!.request!,
      });
      expect(await action("decline")).toMatchObject({
        status: 409,
        body: { code: "outcome_unknown" },
      });
      expect(await action("approve")).toMatchObject({
        status: 409,
        body: { code: "outcome_unknown" },
      });
      expect(runtimeMocks.sendApproval).toHaveBeenCalledTimes(1);
      runtimeMocks.sendApproval.mockImplementationOnce(
        async (_connection, op: Operation) => {
          expect(op.approval).toEqual(original!.approval);
          expect(op.request).toEqual(original!.request);
          return { operation_id: op.operation_id, summary: "Order placed" };
        },
      );
      expect(await action("retry")).toMatchObject({
        status: 200,
        body: { operation: { state: "succeeded" } },
      });
      expect(await read()).toMatchObject({
        state: "succeeded",
        approvedBy: { reference: original!.approval!.reference },
      });
      expect((await read()).request).toBeUndefined();
      expect(runtimeMocks.sendApproval).toHaveBeenCalledTimes(2);
    },
  );

  it.each(["storage failure", "lost lock"] as const)(
    "does not dispatch on initial checkpoint %s",
    async (scenario) => {
      const { store, visitor, id, key, action, read, load } =
        await approvalRun();
      const put = store.put;
      store.put = async (...args) => {
        const [v, name, value] = args;
        if (
          name === key &&
          (value as Run).connections[0]?.operations?.op_1?.state === "uncertain"
        ) {
          store.put = put;
          if (scenario === "storage failure")
            throw new Error("Failed checkpoint");
          const current = (await store.get(v, key))!;
          await put(
            v,
            key,
            { ...(current.value as Run), lockId: "new-lock" },
            current.version,
          );
        }
        return put(...args);
      };
      const answer = await action("approve");
      expect(answer.status).toBe(scenario === "storage failure" ? 503 : 409);
      expect(answer.body).toMatchObject({ dispatchState: "not_dispatched" });
      expect(answer.body).not.toHaveProperty("operationState");
      expect(runtimeMocks.sendApproval).not.toHaveBeenCalled();
      expect(await read()).toMatchObject({ state: "proposed" });
      expect((await read()).approval).toBeUndefined();
      if (scenario === "lost lock") {
        expect(await acquireRun(visitor, id)).toBe("busy");
        expect((await load()).lockId).toBe("new-lock");
      } else {
        expect(await action("decline")).toMatchObject({
          status: 200,
          body: { operation: { state: "declined" } },
        });
      }
    },
  );

  it.each([
    ["reservation", "remove"],
    ["reservation", "change"],
    ["checkpoint", "same value"],
    ["checkpoint", "remove and restore"],
    ["after checkpoint", "remove"],
  ] as const)(
    "authorizes only the checked instruction at the checkpoint (%s: %s)",
    async (phase, change) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      const { store, visitor, caller, key, connection, action, read } =
        await approvalRun();
      const rule = { maxCents: 1500, currency: "USD" };
      // Legacy account-bound instruction at version 1, with no generation ID.
      expect(
        await store.put(
          visitor,
          `instruction:${COMPANY}`,
          {
            ...rule,
            companyAccount: connection.companyAccount,
            at: Date.now(),
          },
          null,
        ),
      ).toBe(true);
      const second = await createRun(visitor, COMPANY);
      second.run.connections[0] = structuredClone(connection);
      expect(await releaseRun(visitor, second)).toBe(true);
      const edit = async () => {
        if (change === "remove" || change === "remove and restore")
          expect(
            (
              await putStandingInstruction(caller, second.id, {
                company: COMPANY,
                instruction: null,
              })
            ).ok,
          ).toBe(true);
        if (change !== "remove")
          expect(
            (
              await putStandingInstruction(caller, second.id, {
                company: COMPANY,
                instruction:
                  change === "change" ? { ...rule, maxCents: 1300 } : rule,
              })
            ).ok,
          ).toBe(true);
      };
      const put = store.put;
      store.put = async (...args) => {
        const matches =
          phase === "reservation"
            ? args[1].startsWith("agent-approvals:")
            : args[1] === key &&
              (args[2] as Run).connections[0]?.operations?.op_1?.state ===
                "uncertain";
        if (!matches) return put(...args);
        store.put = put;
        if (phase !== "after checkpoint") await edit();
        const saved = await put(...args);
        if (phase === "after checkpoint") await edit();
        return saved;
      };
      if (phase === "after checkpoint") {
        runtimeMocks.sendApproval.mockResolvedValueOnce({
          operation_id: "op_1",
          summary: "Order placed",
        });
        expect((await action("approve", { instruction: true })).status).toBe(
          200,
        );
        expect(runtimeMocks.sendApproval).toHaveBeenCalledOnce();
        expect(await read()).toMatchObject({ state: "succeeded" });
        expect(await recentAgentApprovals(visitor, COMPANY)).toHaveLength(1);
      } else {
        expect(await action("approve", { instruction: true })).toMatchObject({
          status: 409,
          body: { code: "not_covered", operation: { state: "proposed" } },
        });
        expect(runtimeMocks.sendApproval).not.toHaveBeenCalled();
        expect(await read()).toMatchObject({ state: "proposed" });
        expect((await read()).approval).toBeUndefined();
        expect(await recentAgentApprovals(visitor, COMPANY)).toEqual([]);
      }
    },
  );

  it("does not dispatch after losing the lock just after checkpointing a standing approval", async () => {
    const { store, visitor, key, connection, action, read } =
      await approvalRun();
    await setStandingInstruction(visitor, connection, {
      maxCents: 1500,
      currency: "USD",
    });
    const put = store.put;
    store.put = async (...args) => {
      const written = await put(...args);
      if (
        written &&
        args[1] === key &&
        (args[2] as Run).connections[0]?.operations?.op_1?.state === "uncertain"
      ) {
        store.put = put;
        const current = (await store.get(visitor, key))!;
        await put(
          visitor,
          key,
          { ...(current.value as Run), lockId: "new-lock" },
          current.version,
        );
      }
      return written;
    };
    const answer = await action("approve", { instruction: true });
    expect(answer).toMatchObject({
      status: 409,
      body: { code: "conversation_save_conflict" },
    });
    expect(answer.body).not.toHaveProperty("operationState");
    expect(runtimeMocks.sendApproval).not.toHaveBeenCalled();
    expect(await read()).toMatchObject({
      state: "uncertain",
      approval: { approver: "agent" },
    });
    expect(await recentAgentApprovals(visitor, COMPANY)).toHaveLength(1);
  });

  it("retains the standing allowance when storage commits the checkpoint but loses its acknowledgement", async () => {
    const { store, visitor, key, connection, action, read } =
      await approvalRun();
    await setStandingInstruction(visitor, connection, {
      maxCents: 1500,
      currency: "USD",
    });
    const put = store.put;
    store.put = async (...args) => {
      const written = await put(...args);
      if (
        written &&
        args[1] === key &&
        (args[2] as Run).connections[0]?.operations?.op_1?.state === "uncertain"
      ) {
        store.put = put;
        throw new Error("Checkpoint acknowledgement lost");
      }
      return written;
    };
    expect(await action("approve", { instruction: true })).toMatchObject({
      status: 503,
      body: { code: "conversation_not_saved" },
    });
    expect(runtimeMocks.sendApproval).not.toHaveBeenCalled();
    const checkpoint = await read();
    expect(checkpoint).toMatchObject({
      state: "uncertain",
      approval: { approver: "agent" },
    });
    const allowance = await recentAgentApprovals(visitor, COMPANY);
    expect(allowance).toHaveLength(1);
    runtimeMocks.sendApproval.mockResolvedValueOnce({
      operation_id: "op_1",
      summary: "Order placed",
    });
    expect((await action("retry")).status).toBe(200);
    expect(runtimeMocks.sendApproval.mock.calls[0]?.[1]).toMatchObject({
      approval: checkpoint.approval,
      request: checkpoint.request,
    });
    expect(await recentAgentApprovals(visitor, COMPANY)).toEqual(allowance);
  });

  it.each(["saved", "failed", "merged"] as const)(
    "returns a direct conversation refusal's standing allowance only if its checkpoint is durably replaced (%s)",
    async (save) => {
      const { store, visitor, id, connection, action, read, failNextWrite } =
        await approvalRun();
      await setStandingInstruction(visitor, connection, {
        maxCents: 1500,
        currency: "USD",
      });
      const held = await acquireRun(visitor, id);
      if (!held || held === "busy") throw new Error("Expected the run lock");
      held.run.connections[0]!.operations!.op_1!.request = {
        conversation: { endpoint: `${COMPANY}/conversations`, id: "thread" },
      };
      expect(await releaseRun(visitor, held)).toBe(true);
      runtimeMocks.sendApproval.mockImplementationOnce(async () => {
        if (save === "failed") failNextWrite();
        if (save === "merged") {
          const key = `run:${id}`;
          const put = store.put;
          store.put = async (...args) => {
            if (args[1] === key) {
              store.put = put;
              const current = (await store.get(visitor, key))!;
              const run = current.value as Run;
              // A concurrent reconciliation updates the uncertain operation
              // without taking the lease, making the final save's CAS lose.
              run.connections[0]!.operations!.op_1!.result = {
                summary: "Concurrent reconciliation still has no result",
              };
              expect(await put(visitor, key, run, current.version)).toBe(true);
            }
            return put(...args);
          };
        }
        throw new ProtocolError(409, "direct_conversation_open");
      });
      expect(await action("approve", { instruction: true })).toMatchObject({
        status: save === "failed" ? 503 : 409,
        body: {
          code:
            save === "failed"
              ? "conversation_not_saved"
              : "direct_conversation_open",
        },
      });
      const durable = await read();
      const allowance = await recentAgentApprovals(visitor, COMPANY);
      if (save === "saved") {
        expect(durable).toMatchObject({
          state: "proposed",
          notPerformed: "refused",
        });
        expect(allowance).toHaveLength(0);
        expect((await action("retry")).status).toBe(409);
        expect(runtimeMocks.sendApproval).toHaveBeenCalledTimes(1);
      } else {
        expect(durable).toMatchObject({
          state: "uncertain",
          approval: { approver: "agent" },
        });
        expect(allowance).toHaveLength(1);
        runtimeMocks.sendApproval.mockResolvedValueOnce({
          operation_id: "op_1",
          summary: "Order placed",
        });
        expect((await action("retry")).status).toBe(200);
        expect(runtimeMocks.sendApproval.mock.calls[1]?.[1]).toMatchObject({
          approval: durable.approval,
          request: durable.request,
        });
        expect(await recentAgentApprovals(visitor, COMPANY)).toEqual(allowance);
      }
    },
  );

  it.each(["before write", "after write"] as const)(
    "does not dispatch a first standing approval whose terms expire during checkpointing (%s)",
    async (phase) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      const deadline = Date.parse(proposal().expires_at);
      vi.setSystemTime(deadline - 1000);
      const { store, visitor, key, connection, action, read } =
        await approvalRun();
      await setStandingInstruction(visitor, connection, {
        maxCents: 1500,
        currency: "USD",
      });
      const put = store.put;
      const get = store.get;
      let reserved = false;
      let checkpointWrites = 0;
      store.put = async (...args) => {
        const written = await put(...args);
        if (written && args[1].startsWith("agent-approvals:")) reserved = true;
        if (
          written &&
          args[1] === key &&
          (args[2] as Run).connections[0]?.operations?.op_1?.state ===
            "uncertain"
        ) {
          checkpointWrites++;
          if (phase === "after write") vi.setSystemTime(deadline);
        }
        return written;
      };
      store.get = async (...args) => {
        const entry = await get(...args);
        if (phase === "before write" && reserved && args[1] === key)
          vi.setSystemTime(deadline);
        return entry;
      };
      expect(await action("approve", { instruction: true })).toMatchObject({
        status: 410,
        body: { code: "proposal_expired", operation: { state: "expired" } },
      });
      expect(runtimeMocks.sendApproval).not.toHaveBeenCalled();
      expect(checkpointWrites).toBe(phase === "before write" ? 0 : 1);
      expect(await read()).toMatchObject({ state: "expired" });
      expect((await read()).approval).toBeUndefined();
      expect(await recentAgentApprovals(visitor, COMPANY)).toHaveLength(0);
    },
  );

  it("still retries an exact standing approval after its terms expire", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const deadline = Date.parse(proposal().expires_at);
    vi.setSystemTime(deadline - 1000);
    const { visitor, connection, action, read } = await approvalRun();
    await setStandingInstruction(visitor, connection, {
      maxCents: 1500,
      currency: "USD",
    });
    runtimeMocks.sendApproval.mockRejectedValueOnce(new Error("Response lost"));
    expect((await action("approve", { instruction: true })).status).toBe(502);
    const checkpoint = await read();
    const allowance = await recentAgentApprovals(visitor, COMPANY);
    expect(allowance).toHaveLength(1);
    vi.setSystemTime(deadline);
    await setStandingInstruction(visitor, connection, null);
    runtimeMocks.sendApproval.mockResolvedValueOnce({
      operation_id: "op_1",
      summary: "Order placed",
    });
    expect((await action("retry")).status).toBe(200);
    expect(runtimeMocks.sendApproval.mock.calls[1]?.[1]).toMatchObject({
      approval: checkpoint.approval,
      request: checkpoint.request,
    });
    expect(await recentAgentApprovals(visitor, COMPANY)).toEqual(allowance);
  });

  it("preserves Retry-After and only the uncertain state over API v1", async () => {
    const { read, action, decision } = await approvalRun();
    const retryAfter = () =>
      Object.assign(new ProtocolError(429, "rate_limited"), {
        retryAt: Date.now() + 60_000,
      });
    runtimeMocks.sendApproval
      .mockRejectedValueOnce(retryAfter())
      .mockRejectedValueOnce(retryAfter());
    const first = await action("approve");
    expect(first).toMatchObject({
      status: 429,
      headers: { "Retry-After": "60" },
      body: {
        code: "outcome_unknown",
        next: "status",
        operationState: "uncertain",
      },
    });
    expect(first.body).not.toHaveProperty("operation");
    const retry = await decision("retry");
    expect(retry.status).toBe(429);
    expect(retry.headers.get("Retry-After")).toBe("60");
    expect(await retry.json()).toEqual({
      code: "outcome_unknown",
      error: expect.any(String),
      operationState: "uncertain",
    });
    expect(await read()).toMatchObject({ state: "uncertain" });
  });

  it("checkpoints standing approvals with the agent's identity", async () => {
    const { action, read, visitor, connection } = await approvalRun();
    await setStandingInstruction(visitor, connection, {
      maxCents: 1500,
      currency: "USD",
    });
    runtimeMocks.sendApproval.mockImplementationOnce(
      async (_connection, op: Operation) => {
        expect(await read()).toMatchObject({
          state: "uncertain",
          approval: { approver: "agent", reference: op.approval!.reference },
        });
        expect(op.approval).not.toHaveProperty("input_type");
        return { operation_id: op.operation_id, summary: "Order placed" };
      },
    );
    expect(await action("approve", { instruction: true })).toMatchObject({
      status: 200,
      body: {
        operation: { state: "succeeded", approvedBy: { approver: "agent" } },
      },
    });
    expect(runtimeMocks.sendApproval).toHaveBeenCalledTimes(1);
  });

  it.each(["chat", "v1"])(
    "does not publish an unrelated HTTP receipt through %s",
    async (channel) => {
      const { caller, id, visitor, read, decision } = await approvalRun();
      const ref = { company: COMPANY, proposal: "op_1", revision: "r1" };
      const held = await acquireRun(visitor, id);
      if (!held || held === "busy") throw new Error("Expected the run lock");
      held.run.asking = { approve: [ref] };
      await releaseRun(visitor, held);
      const unrelated = "Private receipt for a different operation";
      runtimeMocks.sendApproval.mockResolvedValueOnce({
        operation_id: "op_other",
        summary: unrelated,
      });
      if (channel === "chat") {
        const reply = await chatTurn(
          {
            conversation: id,
            read: async () => ({ answer: { approve: ref } }),
          },
          caller,
        );
        expect(JSON.stringify(reply.body)).not.toContain(unrelated);
      } else {
        const reply = await decision("approve");
        expect(reply.status).toBe(502);
        expect(await reply.text()).not.toContain(unrelated);
      }
      expect(runtimeMocks.sendApproval).toHaveBeenCalledTimes(1);
      expect(await read()).toMatchObject({
        state: "uncertain",
        approval: { approver: "user" },
      });
    },
  );

  it.each(["tap", "typed"] as const)(
    "checkpoints a %s approval through chat before acknowledging it",
    async (input) => {
      const { caller, id, visitor, load, read, failNextWrite } =
        await approvalRun();
      const held = await acquireRun(visitor, id);
      if (!held || held === "busy") throw new Error("Expected the run lock");
      const ref = { company: COMPANY, proposal: "op_1", revision: "r1" };
      held.run.asking = { approve: [ref] };
      await releaseRun(visitor, held);
      const words = "Yes, approve it";
      runtimeMocks.askModel.mockImplementationOnce(
        async (_provider, question: { prompt: string }) =>
          answering(question, "approve", words),
      );
      runtimeMocks.sendApproval.mockImplementationOnce(async () => {
        expect((await load()).busy).toBe(true);
        const stored = await read();
        expect(stored.state).toBe("uncertain");
        expect(stored.approval?.input_type ?? "tap").toBe(input);
        failNextWrite();
        return { operation_id: "op_1", summary: "Order placed" };
      });
      const answer = await chatTurn(
        {
          conversation: id,
          read: async () =>
            input === "tap"
              ? { answer: { approve: ref } }
              : {
                  message: words,
                  provider: "anthropic",
                  apiKey: "unused-test-key",
                },
        },
        caller,
      );
      expect(answer).toMatchObject({
        status: 503,
        body: { code: "conversation_not_saved", operationState: "succeeded" },
      });
      expect(runtimeMocks.sendApproval).toHaveBeenCalledTimes(1);
      expect((await read()).state).toBe("uncertain");
    },
  );

  it("retains the exact conversation approval when the holder never writes a final save", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { caller, visitor, id, action, read } = await approvalRun();
    const held = await acquireRun(visitor, id);
    if (!held || held === "busy") throw new Error("Expected the run lock");
    const connection = held.run.connections[0]!;
    const request = {
      conversation: { endpoint: `${COMPANY}/conversations`, id: "thread" },
    };
    connection.operations!.op_1!.request = request;
    runtimeMocks.sendApproval.mockResolvedValueOnce({
      operation_id: "op_1",
      summary: "Order placed",
    });
    const answer = await actOn(
      held.run,
      connection,
      { action: "approve", id: "op_1", revision: "r1" },
      caller,
      { visitor, held },
    );
    expect(answer.status).toBe(200);
    const saved = await read();
    expect(saved).toMatchObject({ state: "uncertain", request });
    // The process disappeared without saving or unlocking the run.
    vi.setSystemTime(held.run.busyUntil! + 1);
    expect(await action("decline")).toMatchObject({
      status: 409,
      body: { code: "outcome_unknown" },
    });
    runtimeMocks.sendApproval.mockImplementationOnce(
      async (_connection, op: Operation) => {
        expect(op.request).toEqual(request);
        expect(op.approval).toEqual(saved.approval);
        return { operation_id: op.operation_id, summary: "Original result" };
      },
    );
    expect(await action("retry")).toMatchObject({
      status: 200,
      body: { operation: { state: "succeeded" } },
    });
    expect(runtimeMocks.sendApproval).toHaveBeenCalledTimes(2);
  });

  it("checkpoints a proposal made within a typed turn, without saving partial state or overwriting a concurrent merge", async () => {
    const { store, key, caller, id, visitor, load } = await approvalRun();
    const held = await acquireRun(visitor, id);
    if (!held || held === "busy") throw new Error("Expected the run lock");
    const connection = held.run.connections[0]!;
    connection.operations!.op_new = proposal("op_new");
    held.run.title = "Local turn title";
    connection.token = "Local rotated access token";
    const put = store.put;
    store.put = async (...args) => {
      const [, name, value] = args;
      if (
        name === key &&
        (value as Run).connections[0]?.operations?.op_new?.state === "uncertain"
      ) {
        store.put = put;
        const current = (await store.get(visitor, key))!;
        const run = current.value as Run;
        run.connections[0]!.operations!.op_1!.state = "succeeded";
        expect(await put(visitor, key, run, current.version)).toBe(true);
      }
      return put(...args);
    };
    runtimeMocks.sendApproval.mockImplementationOnce(
      async (_connection, op: Operation) => {
        const stored = await load();
        expect(stored.title).toBeUndefined();
        expect(stored.connections[0]!.token).toBeUndefined();
        expect(stored.connections[0]!.user).toBe(connection.user);
        expect(stored.connections[0]!.companyAccount).toBe(
          connection.companyAccount,
        );
        expect(stored.lockId).toBe(held.lockId);
        expect(stored.connections[0]!.operations).toMatchObject({
          op_new: {
            state: "uncertain",
            approval: {
              reference: op.approval!.reference,
              input_type: "typed",
            },
          },
          op_1: { state: "succeeded" },
        });
        return { operation_id: "op_new", summary: "Order placed" };
      },
    );
    const answer = await actOn(
      held.run,
      connection,
      { action: "approve", id: "op_new", revision: "r1", input: "typed" },
      caller,
      { visitor, held },
    );
    expect(answer.status).toBe(200);
    expect(runtimeMocks.sendApproval).toHaveBeenCalledTimes(1);
    expect(await releaseRun(visitor, held)).toBe(true);
    const final = await load();
    expect(final.title).toBe(held.run.title);
    expect(final.connections[0]!.operations).toMatchObject({
      op_new: { state: "succeeded" },
      op_1: { state: "succeeded" },
    });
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
        operation_id: "op_1",
        summary: "Order placed.",
      });

      const realPut = store.put;
      let puts = 0;
      store.put = async (v, key, value, expected, expires) => {
        puts += 1;
        if (puts === 3) {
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
      expect(reply.body).not.toHaveProperty("dispatchState");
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
      // Acquire, checkpoint, then try to save the result and unlock.
      if (puts === 3) throw new Error("storage unavailable");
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
        source_account_id: "checking",
        recipient_id: "payee",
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
        accounts,
      );
      expect(tool?.description).toContain("op_1");
      expect(tool?.description).not.toMatch(/81\.00|synthetic B previous/);
      const retry = () =>
        accountAction(
          {
            conversation: held.id,
            shown: COMPANY,
            read: async () => ({ action: "retry", id: "op_1", revision: "r1" }),
          },
          caller,
        );
      if (scenario === "switched") {
        // A late receipt above can reconcile a send already in flight. A new
        // Retry would disclose the previous B account's details again.
        const blocked = await retry();
        expect(blocked).toMatchObject({
          status: 409,
          body: { code: "approval_account_changed" },
        });
        expect(JSON.stringify(blocked.body)).not.toContain(details);
        expect(runtimeMocks.sendApproval).not.toHaveBeenCalled();
        const after = (await loadRun(visitor, held.id))!.run;
        const pending = after.connections[0]!;
        expect(pending.operations!.op_1).toMatchObject({
          state: "uncertain",
          request,
          approval,
        });
        expect(operationTermsTool([pending], accounts)).toBeUndefined();
        expect(JSON.stringify(modelTurns(after))).not.toContain(details);
        return;
      }
      // With no known source revocation Retry still uses the exact approval.
      runtimeMocks.sendApproval.mockImplementationOnce(
        async (_connection, retry) => {
          expect(retry.approval).toEqual(approval);
          expect(retry.request).toEqual(request);
          return { operation_id: retry.operation_id, summary: result };
        },
      );
      const reply = await retry();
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
        "An approval for Lantern Noodle Bar has an unknown outcome, so Lantern Noodle Bar can't be removed yet: without Lantern Noodle Bar, that approval could never be retried, and the same change could be asked for twice. Sign in to Lantern Noodle Bar again and retry the same approval, which Lantern Noodle Bar performs at most once, or check with Lantern Noodle Bar and tell me whether the change was done.",
    });
  });
});
