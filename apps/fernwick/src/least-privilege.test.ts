import { expect } from "vitest";
import { readGrantSuite } from "@poppy-lab/pap-company/testing";
import { fernwick } from "./fernwick.js";

readGrantSuite(fernwick, {
  resources: { "espi_meter_UP-E1": "yes" },
  read: {
    path: "/api/account/account",
    tool: "account",
    expected: {
      customer: { id: "elena" },
      meters: [
        expect.objectContaining({ usage_point_id: "UP-E1", plan: "flat" }),
      ],
    },
  },
  change: {
    path: "/api/account/plan",
    tool: "change_plan",
    body: {
      usage_point_id: "UP-E1",
      plan: "time-of-use",
      idempotency_key: "read-only-plan-change",
    },
  },
});
