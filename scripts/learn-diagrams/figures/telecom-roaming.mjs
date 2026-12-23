import { twoCompanies } from "../two-companies.mjs";

export default {
  name: "telecom-roaming",
  alt: "A customer asks what ten days of mobile data in Japan will cost and asks the agent not to buy anything yet. In separate Poppy sessions, the home carrier quotes a ten-day roaming pass on the customer’s plan at $40, while a travel eSIM provider quotes a ten-day data plan at $18. The agent reports both options without activating either.",
  caption:
    "The customer’s carrier and a travel eSIM provider quote the same ten-day trip in separate sessions.",
  draw: (variant) =>
    twoCompanies(variant, {
      request: [
        "“I’m in Japan for ten days. Compare my",
        "roaming pass with a travel eSIM. Don’t buy.”",
      ],
      agent: [
        "Checks the customer’s current mobile plan",
        "and requests a 10-day Japan data quote",
      ],
      companies: [
        {
          name: "Home carrier",
          details: ["10-day roaming", "pass on the", "existing plan"],
          outcome: ["$40 for 10 days"],
        },
        {
          name: "Travel eSIM",
          details: ["10-day 10 GB", "data-only eSIM", "for Japan"],
          outcome: ["$18 for 10 days"],
        },
      ],
      result: ["eSIM saves $22 (data only).", "Neither plan is activated."],
    }),
};
