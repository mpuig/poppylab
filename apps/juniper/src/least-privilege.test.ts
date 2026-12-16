import { expect } from "vitest";
import { readGrantSuite } from "@poppy-lab/pap-company/testing";
import { juniperCompany } from "./juniper.js";

readGrantSuite(juniperCompany({ portal: true }), {
  read: {
    path: "/api/account/basket",
    tool: "my_basket",
    expected: {
      items: expect.arrayContaining([
        expect.objectContaining({ id: "coffee", quantity: 1 }),
      ]),
    },
  },
  change: {
    path: "/api/account/basket-change",
    tool: "propose_basket_quantity",
    body: { product_id: "coffee", quantity: 2 },
  },
});
