import { describe, expect, it } from "vitest";
import { connected } from "./company-fixture";
import { outcomeAllowed, outcomeLine } from "./outcome-answer";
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
const lantern = (account = "acct_a"): Connection => ({
  ...connected(food, "Lantern Noodle Bar", "poppy:read poppy:write"),
  companyAccount: account,
});

describe("the agent's answer about how one change ended", () => {
  it("says terms that wait again after a refusal, and terms that ran out while waiting", () => {
    expect(
      outcomeLine(
        lantern(),
        op("op_again", "proposed", { notPerformed: "refused" }),
        "es",
        now,
      ),
    ).toBe(
      "No ha cambiado nada: Lantern Noodle Bar rechazó la solicitud aprobada, y el cambio de $55.00 en Lantern Noodle Bar vuelve a esperar tu aprobación.",
    );
    expect(
      outcomeLine(
        lantern(),
        op("op_late", "proposed", {
          expires_at: new Date(now - 1).toISOString(),
        }),
        "es",
        now,
      ),
    ).toBe(
      "No cambió nada: las condiciones para el cambio de $55.00 en Lantern Noodle Bar caducaron.",
    );
  });

  it("says what the approved terms changed", () => {
    expect(
      outcomeLine(
        lantern(),
        op("op_done", "succeeded", { approvedBy: { approver: "agent" } }),
        "fr",
        now,
      ),
    ).toBe(
      "C'est fait : j'ai donné mon approbation pour la modification de $55.00 chez Lantern Noodle Bar selon votre instruction permanente, et la demande a été exécutée. D'après les conditions approuvées : « Pork gyoza » : 5 → 6 (+1) ; Total : $49.00 → $55.00 (+$6.00).",
    );
  });

  it("is the code's only while the account that proposed it is signed in, outside a Direct Conversation", () => {
    const done = op("op_done", "succeeded");
    expect(outcomeAllowed(lantern(), done)).toBe(true);
    expect(outcomeAllowed(lantern("acct_b"), done)).toBe(false);
    expect(outcomeAllowed(lantern(), { ...done, direct: true })).toBe(false);
    expect(outcomeAllowed(connected(food, "Lantern Noodle Bar"), done)).toBe(
      false,
    );
    expect(outcomeAllowed(lantern(), { ...done, state: "superseded" })).toBe(
      false,
    );
  });
});
