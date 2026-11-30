import { describe, expect, it } from "vitest";
import { amountCheck } from "./amount-check";
import type { Run } from "./runtime";

const run = { connections: [] } as unknown as Run;
const line =
  "I couldn't work out one of the figures reliably, so I've left it out. Ask me again and I'll calculate it.";

describe("an answer that still states an amount with no source", () => {
  it("keeps what had a source, and drops a lead-in left with nothing after it", () => {
    const check = amountCheck(run, [], ['{"balance_cents":1234500}']);
    expect(
      check.final(
        "Your balance is $12,345.00.\n\nHere's what's left:\n- $12,164.22\n\nAnything else?",
        "en",
      ),
    ).toBe(`${line}\n\nYour balance is $12,345.00.\n\nAnything else?`);
    // A lead-in with something kept after it stays.
    expect(check.final("The figures:\n- $12,345.00\n- $12,164.22", "en")).toBe(
      `${line}\n\nThe figures:\n- $12,345.00`,
    );
  });

  it("is left as it is when every amount has a source", () => {
    const check = amountCheck(run, [], ['{"balance_cents":1234500}']);
    expect(check.final("About $12,000 left.", "en")).toBe(
      "About $12,000 left.",
    );
  });
});
