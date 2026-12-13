import { describe, expect, it } from "vitest";
import type { ConversationState } from "../../shared/types.ts";
import {
  accountReceiptKey,
  loadAccountReceipts,
  recordAccountReceipts,
} from "./account-receipts.ts";

const completed: ConversationState = {
  id: "conversation",
  active: true,
  companies: [],
  removed: [],
  messages: [],
  proposals: [
    {
      id: "proposal",
      company: { origin: "https://company.example", name: "Company" },
      revision: "1",
      result: "Done, reference AC-123.",
      terms: { quantity: 1 },
      spoken: "One item",
      state: "succeeded",
      expiresAt: "2030-01-01",
    },
  ],
};

describe("account receipts", () => {
  it("does not adopt unowned legacy data and isolates accounts and origins", () => {
    const values = new Map([
      ["poppy_voice_receipts_v1", JSON.stringify([{ id: "unowned" }])],
    ]);
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => {
        values.set(key, value);
      },
    };
    const owner = accountReceiptKey("https://lab.example", "alice");
    expect(loadAccountReceipts(storage, owner)).toEqual([]);
    const recorded = recordAccountReceipts(storage, owner, [], completed);
    expect(recorded).toMatchObject([
      { conversationId: "conversation", reference: "AC-123" },
    ]);
    expect(recordAccountReceipts(storage, owner, recorded, completed)).toBe(
      recorded,
    );
    expect(
      loadAccountReceipts(
        storage,
        accountReceiptKey("https://lab.example/path", "alice"),
      ),
    ).toEqual(recorded);
    expect(
      loadAccountReceipts(
        storage,
        accountReceiptKey("https://lab.example", "bob"),
      ),
    ).toEqual([]);
    expect(
      loadAccountReceipts(
        storage,
        accountReceiptKey("https://other.example", "alice"),
      ),
    ).toEqual([]);
  });
});
