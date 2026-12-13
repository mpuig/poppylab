/** Deterministic PAP 1.0 Company Agent for Northwind Air. */
import type {
  ConversationHandler,
  ConversationTurn,
  TurnResult,
} from "@poppy-lab/pap-company";
import {
  FICTION_NOTICE,
  PHONE,
  PHONE_HOURS,
  travelInformationFor,
} from "./data.ts";

type Deps = {
  nextTrip: (account: string) => Record<string, unknown> | undefined;
  loyalty: (account: string) => unknown;
  status: (number: string, date: string) => unknown;
};

export const agentRequests = [
  {
    request: "flight_status",
    description: "Fictional status and gate for a flight number and date.",
    fields: { flight_number: "For example NA 402", date: "YYYY-MM-DD" },
    scopes: [],
  },
  {
    request: "travel_information",
    description: "Baggage, check-in or fare-condition information.",
    fields: { topic: "baggage, check_in or fares" },
    scopes: [],
  },
  {
    request: "trip_summary",
    description: "The signed-in customer's upcoming fictional booking.",
    fields: {},
    scopes: ["bookings:read"],
  },
  {
    request: "loyalty_summary",
    description: "Loyalty balance, tier and points due to expire.",
    fields: {},
    scopes: ["profile:read"],
  },
] as const;

/** What each scope lets the agent do, in the consent page's plain words. */
const permissions: Record<string, string> = {
  "bookings:read": "see your trips and bookings",
  "profile:read": "see your loyalty points and preferences",
};

export function northwindAgent(deps: Deps): ConversationHandler {
  // §8.11. A customer who is signed in is told which permission is
  // missing, not to sign in.
  const needs = (
    turn: ConversationTurn,
    scopes: string[],
  ): TurnResult | undefined => {
    const missing = scopes.filter((scope) => !turn.scopes.includes(scope));
    if (turn.account && !missing.length) return undefined;
    return {
      replies: [
        turn.account
          ? {
              text: `You're signed in, but you haven't allowed this agent to ${missing.map((s) => permissions[s] ?? s).join(" or ")}. Allow it from your agent, then send the request again.`,
              data: { error: "insufficient_scope", scopes },
            }
          : {
              text: "That needs your fictional Northwind account. Sign in with the listed read permission, then send the request again.",
              data: { error: "sign_in_required", scopes },
            },
      ],
      authorization: scopes.join(" "),
    };
  };
  const help = (note?: string): TurnResult => ({
    replies: [
      {
        text: `${note ? `${note} ` : ""}I'm Northwind's automated travel desk. I can tell you a flight's status and gate, the baggage, check-in and fare rules, your upcoming trip and your loyalty balance. To talk to a person, ask for one.`,
        data: { requests: agentRequests, notice: FICTION_NOTICE },
      },
    ],
  });
  return (turn) => {
    const data = turn.message.data ?? {};
    const request = typeof data.request === "string" ? data.request : undefined;
    switch (request) {
      case undefined:
      case "help":
        return help(
          turn.message.text && !request
            ? "I can't read written messages, only the requests I handle."
            : undefined,
        );
      case "flight_status": {
        if (
          typeof data.flight_number !== "string" ||
          typeof data.date !== "string"
        )
          return {
            replies: [
              {
                text: "Send flight_number and date.",
                data: {
                  error: "invalid_request",
                  fields: agentRequests[0].fields,
                },
              },
            ],
          };
        const status = deps.status(data.flight_number, data.date);
        return status
          ? {
              replies: [
                {
                  text: `Here is the fictional status for ${data.flight_number}.`,
                  data: { flight: status, notice: FICTION_NOTICE },
                },
              ],
            }
          : {
              replies: [
                {
                  text: "I couldn't find that fictional flight and date.",
                  data: { error: "flight_not_found" },
                },
              ],
            };
      }
      case "travel_information": {
        const topic = data.topic;
        const information = travelInformationFor(topic);
        return information
          ? {
              replies: [
                {
                  text: information.title,
                  data: { topic, ...information, notice: FICTION_NOTICE },
                },
              ],
            }
          : {
              replies: [
                {
                  text: "Choose baggage, check_in or fares.",
                  data: { error: "unknown_topic" },
                },
              ],
            };
      }
      case "trip_summary": {
        const missing = needs(turn, ["bookings:read"]);
        if (missing) return missing;
        const booking = deps.nextTrip(turn.account!);
        return {
          replies: [
            {
              text: booking
                ? "Here is your upcoming fictional trip."
                : "You have no upcoming fictional trips.",
              data: { booking: booking ?? null, notice: FICTION_NOTICE },
            },
          ],
        };
      }
      case "loyalty_summary": {
        const missing = needs(turn, ["profile:read"]);
        if (missing) return missing;
        return {
          replies: [
            {
              text: "Here is your fictional Northwind loyalty account.",
              data: {
                loyalty: deps.loyalty(turn.account!),
                notice: FICTION_NOTICE,
              },
            },
          ],
        };
      }
      default:
        return help(`Northwind doesn't handle “${request.slice(0, 64)}”.`);
    }
  };
}

export const handoff = {
  text: `Nobody can join this fictional conversation. Call ${PHONE} (${PHONE_HOURS}).`,
  data: { handoff: "unavailable", phone: PHONE, hours: PHONE_HOURS },
};
