import { twoCompanies } from "../two-companies.mjs";

export default {
  name: "insurance-claim",
  alt: "A traveller asks to check whether her policy covers a four-hour flight delay and open a claim. In separate Poppy sessions, the airline provides the official delay confirmation for flight NW 412, and the insurer checks the policy terms and opens a claim for review. The insurer sets the payout decision, not the agent.",
  caption:
    "The agent gathers the delay record from the airline and opens a claim; the insurer decides coverage and payout.",
  draw: (variant) =>
    twoCompanies(variant, {
      request: [
        "“My flight was delayed four hours. Does",
        "my travel policy cover it? Open a claim.”",
      ],
      agent: [
        "Fetches the delay confirmation from the airline",
        "and submits the claim details to the insurer",
      ],
      companies: [
        {
          name: "Airline",
          details: ["Confirms a 4h 20m", "delay on flight", "NW 412"],
          outcome: ["Delay record", "issued"],
        },
        {
          name: "Insurer",
          details: ["Checks cover for", "delays over", "three hours"],
          outcome: ["Claim opened", "for review"],
        },
      ],
      result: ["Claim #CL-4082 is open.", "The insurer decides the payout."],
    }),
};
