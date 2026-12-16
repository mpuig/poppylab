import { expect } from "vitest";
import { readGrantSuite } from "@poppy-lab/pap-company/testing";
import { harborline } from "./harborline.js";

readGrantSuite(harborline, {
  read: {
    path: "/api/account/accounts",
    tool: "accounts",
    expected: {
      customer: { id: "elena" },
      accounts: [
        expect.objectContaining({ id: "acc_HLB_A100", balance_cents: 1284500 }),
        expect.objectContaining({ id: "acc_HLB_A200", balance_cents: 4250000 }),
      ],
    },
  },
  change: {
    path: "/api/account/transfers",
    tool: "transfer_between_accounts",
    body: {
      source_account_id: "acc_HLB_A100",
      destination_account_id: "acc_HLB_A200",
      amount_cents: 50000,
      idempotency_key: "read-only-transfer",
    },
  },
});
