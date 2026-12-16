import { afterEach, beforeEach, expect, vi } from "vitest";
import { readGrantSuite } from "@poppy-lab/pap-company/testing";
import { northwind } from "./northwind.js";

const bookingReference = "NW7K2P";
const flightId = "flt_na402_20270518";
const change = { flight_id: flightId, additional_pieces: 1 };

// The private trip list only includes future departures.
beforeEach(() => vi.setSystemTime(new Date("2027-05-01T12:00:00Z")));
afterEach(() => vi.useRealTimers());

readGrantSuite(northwind, {
  read: {
    path: "/api/account/bookings",
    tool: "upcoming_trips",
    expected: {
      trips: expect.arrayContaining([
        expect.objectContaining({
          booking_reference: bookingReference,
          status: "confirmed",
          itinerary: expect.arrayContaining([
            expect.objectContaining({ id: flightId, checked_bags: 1 }),
          ]),
        }),
      ]),
    },
  },
  change: {
    path: `/api/account/bookings/${bookingReference}/baggage`,
    tool: "add_baggage",
    body: change,
    args: { booking_reference: bookingReference, ...change },
  },
});
