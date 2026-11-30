import { describe, expect, it } from "vitest";
import { connected } from "./company-fixture";
import { OUTCOME_LIMIT, outcomeAnswer } from "./outcome-answer";
import type { Connection, Operation } from "./runtime";

const food = "https://food.example";
const now = Date.parse("2026-11-30T12:00:00Z");
const terms = {
  order_id: "ord_1",
  from_slot: "Sat 12:00",
  to_slot: "Sat 12:00",
  from_items: [{ name: "Pork gyoza", quantity: 5 }],
  to_items: [{ name: "Pork gyoza", quantity: 6 }],
  before_total_cents: 4900,
  new_total_cents: 5500,
  currency: "USD",
};
const op = (
  id: string,
  state: Operation["state"],
  more: Partial<Operation> = {},
): Operation => ({
  operation_id: id,
  revision: "r1",
  state,
  terms,
  expires_at: new Date(now + 600000).toISOString(),
  changed: now,
  account: "acct_a",
  ...more,
});
const lantern = (ops: Operation[], account = "acct_a"): Connection => ({
  ...connected(food, "Lantern Noodle Bar", "poppy:read poppy:write"),
  companyAccount: account,
  operations: Object.fromEntries(ops.map((o) => [o.operation_id, o])),
});

describe("the agent's answer about how a change ended", () => {
  it("is nothing without changes, and leaves out terms newer ones replaced", () => {
    expect(outcomeAnswer([lantern([])], "en", now)).toBeUndefined();
    expect(
      outcomeAnswer([lantern([op("op_old", "superseded")])], "en", now),
    ).toBeUndefined();
  });

  it("says terms that wait again after a refusal, and terms that ran out while waiting", () => {
    const answer = outcomeAnswer(
      [
        lantern([
          op("op_again", "proposed", { notPerformed: "refused" }),
          op("op_late", "proposed", {
            expires_at: new Date(now - 1).toISOString(),
            changed: now - 1,
          }),
        ]),
      ],
      "es",
      now,
    );
    expect(answer?.text.split("\n")).toEqual([
      "No ha cambiado nada: Lantern Noodle Bar rechazó la solicitud aprobada, y el cambio de $55.00 en Lantern Noodle Bar vuelve a esperar tu aprobación.",
      "No cambió nada: las condiciones para el cambio de $55.00 en Lantern Noodle Bar caducaron.",
    ]);
  });

  it("says what changed only while the account that proposed it is signed in", () => {
    const done = op("op_done", "succeeded", {
      approvedBy: { approver: "agent" },
    });
    expect(outcomeAnswer([lantern([done])], "fr", now)?.text).toBe(
      "C'est fait : j'ai donné mon approbation pour la modification de $55.00 chez Lantern Noodle Bar selon votre instruction permanente, et la demande a été exécutée. Ce qui a changé : « Pork gyoza » : 5 → 6 (+1) ; Total : $49.00 → $55.00 (+$6.00).",
    );
    // Signed in again as someone else, or in a Direct Conversation: the
    // state alone.
    for (const c of [
      lantern([done], "acct_b"),
      lantern([{ ...done, direct: true }]),
    ])
      expect(outcomeAnswer([c], "en", now)?.text).toBe(
        "Done: I approved the $55.00 change at Lantern Noodle Bar on your standing instruction, and it was carried out.",
      );
  });

  it("names the latest few, and says how many more", () => {
    const many = Array.from({ length: OUTCOME_LIMIT + 2 }, (_, i) =>
      op(`op_${i}`, "declined", { changed: now - i }),
    );
    const lines = outcomeAnswer([lantern(many)], "ca", now)!.text.split("\n");
    expect(lines).toHaveLength(OUTCOME_LIMIT + 1);
    expect(lines.at(-1)).toBe("Hi ha 2 canvis més en aquesta conversa.");
  });
});
