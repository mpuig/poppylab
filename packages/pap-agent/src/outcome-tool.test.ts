import { expect, it } from "vitest";
import type { HeldTurn } from "./chat-turn";
import { connected } from "./company-fixture";
import { outcomeTool } from "./outcome-tool";
import type { Connection, Operation } from "./runtime";
import type { Caller } from "./web";

it("record_outcome neither names nor looks up a direct operation", async () => {
  const url = "https://bank.example";
  const ordinary: Operation = {
    operation_id: "op_ordinary",
    revision: "r1",
    state: "uncertain",
    expires_at: "2027-01-01T00:00:00Z",
    account: "acct_a",
  };
  const direct: Operation = {
    ...ordinary,
    operation_id: "op_direct",
    direct: true,
    terms: {
      recipient_name: "Private recipient",
      amount_cents: 8100,
      currency: "USD",
    },
  };
  const connection: Connection = {
    ...connected(url, "Bank", "poppy:read poppy:write"),
    companyAccount: "acct_a",
    operations: { op_ordinary: ordinary, op_direct: direct },
  };
  const turn = { conversation: { connections: [connection] } } as HeldTurn;
  // Direct IDs are rejected before consulting the message reading or account handler.
  const caller = {} as Caller;
  const tool = outcomeTool(turn, caller, [], [url])!;
  expect(tool.description).toContain("op_ordinary");
  expect(tool.description).not.toMatch(/op_direct|Private recipient|81\.00/);
  expect(
    await tool.execute({ operation_id: "op_direct", outcome: "done" }),
  ).toMatchObject({
    recorded: false,
    reason: "not_found",
  });
  expect(connection.operations?.op_direct).toBe(direct);
  delete connection.operations!.op_ordinary;
  expect(outcomeTool(turn, caller, [], [url])).toBeUndefined();
});
