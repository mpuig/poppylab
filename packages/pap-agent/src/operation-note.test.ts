import { describe, expect, it } from "vitest";
import { connected } from "./company-fixture";
import { NOTE_LIMITS, operationsNote } from "./operation-note";
import type { Operation } from "./runtime";

const food = "https://food.example";
const bank = "https://bank.example";
const at = Date.parse("2026-11-30T12:00:00Z");
const op = (
  id: string,
  state: Operation["state"],
  more: Partial<Operation> = {},
): Operation => ({
  operation_id: id,
  revision: "r1",
  state,
  summary: `Change ${id}`,
  expires_at: new Date(at + 600000).toISOString(),
  changed: at,
  ...more,
});
const lantern = (...ops: Operation[]) => ({
  ...connected(food, "Lantern Noodle Bar", "poppy:read poppy:write"),
  operations: Object.fromEntries(ops.map((o) => [o.operation_id, o])),
});
const lines = (note: string | undefined) => note?.split("\n").slice(1);

describe("the operations note", () => {
  it("is nothing without operations", () => {
    expect(operationsNote([lantern()], [food], at)).toBeUndefined();
  });

  it("says each change's state and who approved it, from what is stored", () => {
    const note = operationsNote(
      [
        lantern(
          op("op_user", "succeeded", {
            approvedBy: { approver: "user" },
            result: { summary: "Added one ice cream." },
            changed: at - 1,
          }),
          op("op_rule", "succeeded", {
            approvedBy: { approver: "agent" },
            changed: at - 2,
          }),
          op("op_wait", "proposed", { changed: at - 3 }),
          op("op_no", "declined", { changed: at - 4 }),
          op("op_unknown", "uncertain", { changed: at - 5 }),
        ),
      ],
      [food],
      at,
    );
    expect(note).toMatch(/^Operations note: .*It is authoritative/);
    expect(lines(note)).toEqual([
      "- Lantern Noodle Bar: “Change op_user”. done: the user approved it, and the Company performed it. Result: “Added one ice cream.”.",
      "- Lantern Noodle Bar: “Change op_rule”. done: approved on the user's standing instruction, and the Company performed it.",
      "- Lantern Noodle Bar: “Change op_wait”. waiting for the user's approval; nothing is done yet.",
      "- Lantern Noodle Bar: “Change op_no”. declined by the user; nothing was done.",
      "- Lantern Noodle Bar: “Change op_unknown”. the user's approval was sent and its outcome is unknown: the change may or may not have been made.",
    ]);
  });

  it("says the User's own word on an outcome as theirs, and terms that ran out", () => {
    const note = operationsNote(
      [
        lantern(
          op("op_done", "succeeded", {
            userSaid: { outcome: "done", at },
            changed: at - 1,
          }),
          op("op_not", "expired", {
            userSaid: { outcome: "not_done", at },
            changed: at - 2,
          }),
          op("op_late", "proposed", {
            expires_at: new Date(at - 1).toISOString(),
            changed: at - 3,
          }),
        ),
      ],
      [food],
      at,
    );
    expect(lines(note)).toEqual([
      "- Lantern Noodle Bar: “Change op_done”. done, on the user's word after checking with the Company; the Company didn't confirm it.",
      "- Lantern Noodle Bar: “Change op_not”. not done, on the user's word after checking with the Company; its approval won't be sent again.",
      "- Lantern Noodle Bar: “Change op_late”. its terms ran out before any approval; nothing was done.",
    ]);
  });

  it("lists the latest few, without the ones newer terms replaced", () => {
    const many = Array.from({ length: 8 }, (_, i) =>
      op(`op_${i}`, "declined", { changed: at + i }),
    );
    const note = operationsNote(
      [lantern(...many, op("op_old", "superseded", { changed: at + 99 }))],
      [food],
      at,
    );
    expect(lines(note)).toHaveLength(NOTE_LIMITS.operations);
    expect(lines(note)![0]).toContain("op_7");
    expect(note).not.toContain("op_old");
  });

  it("never brings in an account the turn doesn't hold, nor a Direct Conversation's words", () => {
    const c = lantern(
      op("op_mixed", "succeeded", {
        result: { summary: "Paid with memo from the bank" },
        changed: at - 1,
      }),
      op("op_direct", "succeeded", { direct: true, changed: at - 2 }),
    );
    c.operationAccounts = { op_mixed: [food, bank] };
    const note = operationsNote([c], [food], at);
    expect(lines(note)).toEqual([
      "- Lantern Noodle Bar: a change. done: the user approved it, and the Company performed it.",
      "- Lantern Noodle Bar: a change proposed in the user's direct conversation. done: the user approved it, and the Company performed it.",
    ]);
    // A turn that holds both accounts already is told the words.
    expect(operationsNote([c], [food, bank], at)).toContain(
      "Paid with memo from the bank",
    );
    // Signed out there, an approval of unknown outcome stays, and its
    // words are that account's: the state alone.
    const out = {
      ...connected(food, "Lantern Noodle Bar"),
      operations: { op_kept: op("op_kept", "uncertain") },
    };
    expect(lines(operationsNote([out], [], at))).toEqual([
      "- Lantern Noodle Bar: a change. the user's approval was sent and its outcome is unknown: the change may or may not have been made.",
    ]);
  });

  it("quotes a Company's words on one line, cut short", () => {
    const note = operationsNote(
      [
        lantern(
          op("op_long", "declined", { summary: `a\n${"x".repeat(400)}` }),
        ),
      ],
      [food],
      at,
    );
    expect(lines(note)).toHaveLength(1);
    expect(lines(note)![0]!.length).toBeLessThan(NOTE_LIMITS.words + 120);
  });
});
