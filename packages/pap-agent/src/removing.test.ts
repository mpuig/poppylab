import { describe, expect, it } from "vitest";
import { connected } from "./company-fixture";
import { removalRefusal, removeCompany } from "./removing";
import type { Operation, Run } from "./runtime";

const food = "https://food.papsandbox.com";

function uncertain(id = "op_1"): Operation {
  return {
    operation_id: id,
    revision: "r1",
    state: "uncertain",
    expires_at: "2030-01-01T00:00:00Z",
    request: { url: `${food}/api/order`, body: { item: "ramen" } },
    approval: { approved_at: 1, reference: "apr_1" },
  };
}

function runWith(scopes?: string): Run {
  const connection = connected(food, "Lantern Noodle Bar", scopes);
  connection.operations = { op_1: uncertain("op_1") };
  return {
    protocol: "1.0",
    visitor: "visitor_removing_test",
    epoch: "epoch_1",
    expires: Date.now() + 60_000,
    calls: 0,
    busy: false,
    connections: [connection],
    history: [],
  };
}

describe("removalRefusal and removeCompany with uncertain approvals", () => {
  it("says the approval can be retried after signing in again, or settled in the User's word", async () => {
    const run = runWith(undefined);
    const connection = run.connections[0]!;

    const result = await removeCompany(run, connection);

    expect(result.refused).toEqual({
      code: "approval_unsettled",
      error:
        "An approval sent to Lantern Noodle Bar has an unknown outcome, so Lantern Noodle Bar can't be removed yet: without Lantern Noodle Bar, that approval could never be retried, and the same change could be asked for twice. Sign in to Lantern Noodle Bar again and retry the same approval, which Lantern Noodle Bar performs at most once, or check with Lantern Noodle Bar and tell me whether the change was done.",
    });
    expect("operations" in result && result.operations).toEqual([
      connection.operations!.op_1,
    ]);
    expect(run.connections).toHaveLength(1);
  });

  it("says the approval can be retried, or settled in the User's word, when still signed in", () => {
    const run = runWith("poppy:read poppy:write");
    const connection = run.connections[0]!;

    const refusal = removalRefusal(connection);

    expect(refusal?.refused).toEqual({
      code: "approval_unsettled",
      error:
        "An approval sent to Lantern Noodle Bar has an unknown outcome, so Lantern Noodle Bar can't be removed yet: without Lantern Noodle Bar, that approval could never be retried, and the same change could be asked for twice. Retry the same approval, which Lantern Noodle Bar performs at most once, or check with Lantern Noodle Bar and tell me whether the change was done.",
    });
  });

  it("says it in the conversation's language", async () => {
    const run = {
      ...runWith("poppy:read poppy:write"),
      language: "es" as const,
    };
    const result = await removeCompany(run, run.connections[0]!);
    expect(result.refused?.error).toMatch(
      /^Una aprobación enviada a Lantern Noodle Bar tiene un resultado desconocido/,
    );
  });
});
