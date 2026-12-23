import { twoCompanies } from "../two-companies.mjs";

export default {
  name: "retail-offers",
  alt: "A shopper asks for a comparison, not a purchase. The agent requests Friday delivery quotes for the same one-kilogram bag of coffee in separate Poppy sessions. Store A quotes $18 plus $6 delivery. Store B quotes $22 including delivery. Store B costs $2 less in total. Neither store receives an order.",
  caption:
    "The lower shelf price becomes the higher delivered price once the agent includes Friday delivery.",
  draw: (variant) =>
    twoCompanies(variant, {
      request: [
        "“Compare Friday delivery prices",
        "for my usual coffee. Don’t order yet.”",
      ],
      agent: [
        "Asks each store for a Friday delivery quote",
        "for the same 1 kg bag",
      ],
      companies: [
        {
          name: "Store A",
          details: ["$18 per bag", "plus $6 for", "Friday delivery"],
          outcome: ["$24 delivered"],
        },
        {
          name: "Store B",
          details: ["$22 per bag,", "Friday delivery", "included"],
          outcome: ["$22 delivered"],
        },
      ],
      result: [
        "Store B costs $2 less delivered.",
        "The agent places no order.",
      ],
    }),
};
