import { twoCompanies } from "../two-companies.mjs";

export default {
  name: "public-services-case",
  alt: "A resident asks what documents are needed for a housing grant and wants to submit the application. In a Poppy session, the public agency lists required documents, checks eligibility criteria and reports that formal filing is excluded for agents. The resident signs in directly on the government portal with legal identity to submit and sign the application.",
  caption:
    "The agent prepares the checklist and tracks status; legal identity and formal filing stay on the public portal.",
  draw: (variant) =>
    twoCompanies(variant, {
      request: [
        "“What do I need for the housing grant,",
        "and can you submit my application?”",
      ],
      agent: [
        "Reads eligibility rules, document checklist",
        "and excluded-task notice from the agency",
      ],
      companies: [
        {
          name: "Public agency",
          details: ["Checklist, deadlines", "and official", "portal URL"],
          outcome: ["Filing excluded", "for agents"],
        },
        {
          name: "Citizen portal",
          channel: "Direct by citizen",
          direct: true,
          details: ["National ID sign-in", "and signed", "application"],
          outcome: ["Application", "legally filed"],
        },
      ],
      result: [
        "Checklist ready and portal link provided.",
        "Only the citizen signs and files.",
      ],
    }),
};
