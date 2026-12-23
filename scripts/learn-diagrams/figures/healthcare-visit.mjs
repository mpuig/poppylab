import { twoCompanies } from "../two-companies.mjs";

export default {
  name: "healthcare-visit",
  alt: "A patient asks to book a dermatology appointment next week and share recent blood test results. In a Poppy session, the clinic checks slots and books Tuesday at 10:00, returning a link to its private patient portal. The patient uploads the clinical report directly in the clinic’s portal so sensitive results never pass through the agent.",
  caption:
    "The agent handles appointment scheduling, while sensitive clinical records stay in the clinic’s own portal.",
  draw: (variant) =>
    twoCompanies(variant, {
      request: [
        "“Book a dermatology visit next week",
        "and share my recent blood test.”",
      ],
      agent: [
        "Checks clinic availability and asks for",
        "the clinic’s secure upload link",
      ],
      companies: [
        {
          name: "Clinic scheduling",
          details: ["Books Tuesday 10:00,", "sends portal", "upload link"],
          outcome: ["Visit booked"],
        },
        {
          name: "Patient portal",
          channel: "Direct by patient",
          direct: true,
          details: ["Patient signs in,", "uploads report", "directly"],
          outcome: ["Records stay", "off the agent"],
        },
      ],
      result: [
        "Appointment confirmed for Tuesday 10:00.",
        "Clinical results stay private.",
      ],
    }),
};
