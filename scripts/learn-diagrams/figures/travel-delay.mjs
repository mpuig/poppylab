import { twoCompanies } from "../two-companies.mjs";

export default {
  name: "travel-delay",
  alt: "A traveller asks an agent to arrange late check-in and move an airport pickup. In separate Poppy sessions the hotel confirms check-in after midnight, but the car service has no driver for 00:30 on Saturday. The original Friday pickup remains booked. The agent reports both results and asks whether to look for another ride.",
  caption:
    "The hotel can confirm late arrival even when the car service cannot move the pickup.",
  draw: (variant) =>
    twoCompanies(variant, {
      request: [
        "“My flight is late. Keep my room",
        "and move my airport pickup.”",
      ],
      agent: [
        "Requests late arrival for Friday’s stay",
        "and a Saturday pickup at 00:30 local time",
      ],
      companies: [
        {
          name: "Hotel",
          details: ["Holds Friday’s", "room past", "midnight"],
          outcome: ["Late arrival", "confirmed"],
        },
        {
          name: "Car service",
          details: ["Has no driver", "for Saturday", "at 00:30"],
          outcome: ["Friday pickup", "still booked"],
        },
      ],
      result: [
        "“Your room is held. The pickup hasn’t",
        "changed. Shall I look for another ride?”",
      ],
    }),
};
