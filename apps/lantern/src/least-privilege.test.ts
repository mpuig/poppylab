import { expect } from "vitest";
import { readGrantSuite } from "@poppy-lab/pap-company/testing";
import { lantern } from "./lantern.js";

const orderId = "ord_LNB1001";
const change = { slot_id: "sat-1900" };

readGrantSuite(lantern, {
  read: {
    path: "/api/account/orders",
    tool: "my_orders",
    expected: {
      orders: expect.arrayContaining([
        expect.objectContaining({
          id: orderId,
          status: "scheduled",
          slot: expect.objectContaining({ id: "fri-1830" }),
        }),
      ]),
    },
  },
  change: {
    path: `/api/account/orders/${orderId}/changes`,
    tool: "change_order",
    body: change,
    args: { order_id: orderId, ...change },
  },
});
