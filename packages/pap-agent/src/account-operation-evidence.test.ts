import { ProtocolError } from "@poppy-lab/pap-client";
import { afterEach, expect, it, vi } from "vitest";
import { accountAction } from "./account";
import { discovered } from "./company-fixture";
import {
  MAX_OPERATIONS,
  recordOperation,
  storedOperation,
} from "./operation-store";
import {
  acquireRun,
  configureBackend,
  createRun,
  loadRun,
  memoryBackend,
  releaseRun,
} from "./runs";
import type { Connection } from "./run-types";
import { setStandingInstruction } from "./standing-instruction-store";
import type { Caller } from "./web";

const { sendApproval } = vi.hoisted(() => ({ sendApproval: vi.fn() }));
vi.mock("./runtime", async (original) => ({
  ...(await original<typeof import("./runtime")>()),
  sendApproval,
}));

const company = "https://food.papsandbox.com";
const visitor = "operation_evidence_test";
const caller: Caller = {
  authentic: true,
  localDev: true,
  origin: "http://localhost:3000",
  ip: "127.0.0.1",
  user: () => visitor,
  signIns: { holds: () => false, bind: () => {}, release: () => {} },
};
const offer = (revision = "r1", cents = 1200, id = "op_1") => ({
  operation_id: id,
  revision,
  expires_at: "2099-01-01T00:00:00Z",
  terms: { total_cents: cents, currency: "USD" },
});
const propose = (
  connection: Connection,
  revision?: string,
  cents?: number,
  id?: string,
) =>
  recordOperation(connection, offer(revision, cents, id), {
    url: `${company}/api/order`,
    body: { amount: cents ?? 1200 },
  });
const evictOffers = (connection: Connection) => {
  for (let i = 0; i < MAX_OPERATIONS; i++)
    propose(connection, "r1", 1200, `other_${i}`);
  expect(storedOperation(connection, "op_1")).toBeUndefined();
};

async function setup() {
  vi.stubEnv("NODE_ENV", "development");
  configureBackend(memoryBackend());
  const initial = await createRun(visitor, company);
  const connection = initial.run.connections[0]!;
  Object.assign(connection, {
    company: discovered(company, "Sample"),
    companyAccount: "mock-account",
    accountToken: "mock-token",
    scopes: "poppy:read poppy:write",
  });
  propose(connection);
  await setStandingInstruction(visitor, connection, {
    maxCents: 1500,
    currency: "USD",
  });
  expect(await releaseRun(visitor, initial)).toBe(true);
  const update = async (change: (connection: Connection) => unknown) => {
    const held = await acquireRun(visitor, initial.id);
    if (!held || held === "busy") throw Error("Expected to acquire the run");
    change(held.run.connections[0]!);
    expect(await releaseRun(visitor, held)).toBe(true);
  };
  const approve = (id: string, revision: string, instruction = false) =>
    accountAction(
      {
        conversation: initial.id,
        shown: company,
        read: async () => ({
          action: "approve",
          id,
          revision,
          ...(instruction ? { instruction: true } : {}),
        }),
      },
      caller,
    );
  const reload = async () =>
    (await loadRun(visitor, initial.id))!.run.connections[0]!;
  return { approve, update, reload };
}

afterEach(() => {
  sendApproval.mockReset();
  vi.unstubAllEnvs();
  configureBackend(memoryBackend());
});

it.each(["replacement", "eviction"])(
  "does not send a stale account decision after %s and a modified replay",
  async (loss) => {
    const { approve, update } = await setup();
    await update((connection) => {
      if (loss === "replacement") propose(connection, "r2", 1400);
      else evictOffers(connection);
    });
    await update((connection) => {
      expect(() => propose(connection, "r1", 1700)).toThrow(
        /immutable revision/,
      );
    });
    const response = await approve("op_1", "r1");
    expect(response.status).toBe(loss === "replacement" ? 409 : 404);
    expect(sendApproval).not.toHaveBeenCalled();
  },
);

it.each(["declined", "superseded"])(
  "still requires a manual account decision when an agent approval was %s and the offer was evicted",
  async (answer) => {
    const { approve, reload, update } = await setup();
    const operation = answer === "declined" ? "op_1" : "replacement";
    const revision = answer === "declined" ? "r1" : "r2";
    sendApproval.mockRejectedValueOnce(
      answer === "declined"
        ? new ProtocolError(
            403,
            "approval_declined",
            undefined,
            undefined,
            undefined,
            { reason: "Company private reason" },
          )
        : new ProtocolError(
            403,
            "approval_required",
            undefined,
            undefined,
            offer(revision, 1200, operation),
          ),
    );
    const first = await approve("op_1", "r1", true);
    expect(first.body).toMatchObject({
      code: answer === "declined" ? "agent_approval_declined" : "terms_changed",
    });
    expect(sendApproval).toHaveBeenCalledTimes(1);
    sendApproval.mockClear();
    await update((connection) => {
      evictOffers(connection);
      expect(storedOperation(connection, operation)).toBeUndefined();
    });
    await update((connection) =>
      propose(connection, revision, 1200, operation),
    );
    expect(storedOperation(await reload(), operation)).toMatchObject(
      answer === "declined" ? { agentDeclined: {} } : { agentSuperseded: true },
    );
    expect(await approve(operation, revision, true)).toMatchObject({
      status: 409,
      body: { code: "not_covered" },
    });
    expect(sendApproval).not.toHaveBeenCalled();
    if (answer === "superseded") {
      await update((connection) => propose(connection));
      expect(await approve("op_1", "r1", true)).toMatchObject({
        status: 409,
        body: { code: "not_covered" },
      });
      expect(sendApproval).not.toHaveBeenCalled();
    }
    sendApproval.mockResolvedValueOnce({
      operation_id: operation,
      summary: "Mock success",
    });
    expect((await approve(operation, revision)).status).toBe(200);
    expect(sendApproval).toHaveBeenCalledTimes(1);
    expect(sendApproval.mock.calls[0]?.[1]).toMatchObject({
      request: { body: { amount: 1200 } },
      approval: { approver: "user" },
    });
  },
);
