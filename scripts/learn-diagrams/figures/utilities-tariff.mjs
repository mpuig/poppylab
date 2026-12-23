import { twoCompanies } from "../two-companies.mjs";

export default {
  name: "utilities-tariff",
  alt: "A customer asks whether another electricity tariff would be cheaper based on last year’s usage, without switching yet. In separate Poppy sessions, the current supplier provides monthly usage totals and the current annual cost of $1,680, while a competing supplier prices the same usage profile on an off-peak tariff at $1,490. The agent reports a $190 estimated saving and makes no contract change.",
  caption:
    "The agent uses last year’s usage summary to compare tariffs without switching the contract.",
  draw: (variant) =>
    twoCompanies(variant, {
      request: [
        "“Would another electricity tariff save me",
        "money this year? Don’t switch yet.”",
      ],
      agent: [
        "Reads last year’s usage summary and asks",
        "for a quote on the same consumption profile",
      ],
      companies: [
        {
          name: "Current supplier",
          details: ["12-month usage", "totals and", "current flat rate"],
          outcome: ["$1,680 / year"],
        },
        {
          name: "Competing supplier",
          details: ["Quotes that usage", "on an off-peak", "tariff"],
          outcome: ["$1,490 / year"],
        },
      ],
      result: ["Estimated saving: $190 a year.", "No contract is changed."],
    }),
};
