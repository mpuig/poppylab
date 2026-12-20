/**
 * Northwind Air: a fully fictional PAP 1.0 airline Company. It uses the shared
 * gateway for discovery, Direct Sign-In, Sessions, DPoP tokens, conversations
 * and Operations v3. No endpoint sells, changes, cancels or charges a real ticket.
 */
import type { Context, Hono } from "hono";
import type {
  CompanyDefinition,
  CompanyMountContext,
  Session,
} from "@poppy-lab/pap-company";
import {
  approvalRequiredResponse,
  MCP_PATH,
  logoUri,
  mcpToolRowsHtml,
} from "@poppy-lab/pap-company";
import { logo } from "./logo.ts";
import {
  airports,
  customers,
  fareBrands,
  FICTION_NOTICE,
  flightSchedule,
  northwindPersona,
  PHONE,
  PHONE_HOURS,
  travelInformationFor,
  type FareCode,
  type PassengerPreference,
  type SeedBooking,
} from "./data.ts";
import {
  datesInWindow,
  dynamicFlightsFor,
  resolveBookableFlight,
  resolveFlight,
  resolveFlightByNumber,
  type ScheduleFlight,
} from "./dynamic-schedule.ts";
import { hasValidConnections } from "./flight-itinerary.ts";
import {
  consentExpiredPage,
  consentPage,
  fontSources,
  flightsPage,
  forAgentsPage,
  homePage,
  pageHeaders,
} from "./site.ts";
import { howItWorksPage, type AgentGuide } from "./how-it-works.ts";
import { browserSignInHint, browserSignInScope } from "@poppy-lab/pap-core";
import { mountPortal } from "./portal.ts";
import { northwindAgent } from "./agent.ts";
import { skills } from "./skills.ts";

export { airports, customers, fareBrands, flightSchedule } from "./data.ts";

export type FlightInventory = {
  version: number;
  economy_cents: number;
  business_cents: number;
  economy_available: number;
  business_available: number;
  available_seats: string[];
  status: string;
  gate: string;
};
export type BookingCancellation = {
  paid_cents: number;
  fare_paid_cents: number;
  baggage_paid_cents: number;
  upgrade_paid_cents: number;
  cancellation_fee_cents: number;
  fare_refund_cents: number;
  baggage_refund_cents: number;
  upgrade_refund_cents: number;
  refund_cents: number;
  currency: "USD";
};
export type Booking = Omit<
  SeedBooking,
  "preference" | "fare_paid_cents" | "baggage_paid_cents" | "upgrade_paid_cents"
> & {
  version: number;
  status: "confirmed" | "cancelled";
  preference: PassengerPreference;
  cabins: Record<string, "Economy" | "Business">;
  fare_paid_cents?: number;
  baggage_paid_cents?: Record<string, number>;
  upgrade_paid_cents?: Record<string, number>;
  cancellation?: BookingCancellation;
};
type State = {
  bookings?: Record<string, Booking[]>;
  inventory?: Record<string, FlightInventory>;
};

const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const usd = (cents: number) => `USD ${(cents / 100).toFixed(2)}`;
/** The refund terms of an upgrade: in the proposal the passenger approves, and on "How it works". */
const UPGRADE_REFUND_TERMS =
  "The fictional upgrade is refundable only if Northwind Air cancels this segment.";
const CHECK_IN_CLOSES_BEFORE_DEPARTURE_MS = 75 * 60_000;
const BAGGAGE_REFUND_CUTOFF_MS = 24 * 60 * 60 * 1000;
const SAVER_TAX_REFUND_CENTS = 4200;
const FLEX_CANCELLATION_FEE_CENTS = 5000;
const dateOf = (iso: string) => iso.slice(0, 10);
const flightById = (id: string) => resolveFlight(id);
const airportByCode = (code: string) =>
  airports.find((airport) => airport.code === code);
/** The inventory count that a passenger in this cabin takes a seat from. */
const seatsLeft = (cabin: "Economy" | "Business") =>
  cabin === "Business" ? "business_available" : "economy_available";

function farePriceCents(stock: FlightInventory, fare: FareCode): number {
  return fare === "AURORA"
    ? stock.business_cents
    : stock.economy_cents + (fare === "FLEX" ? 9600 : 0);
}

function beforeDeparture(flightId: string, now: number, cutoffMs = 0) {
  const flight = flightById(flightId);
  return !!flight && now < Date.parse(flight.departure) - cutoffMs;
}

function bookingPayments(booking: Booking) {
  const baggageByFlight = booking.baggage_paid_cents ?? {};
  const upgradeByFlight = booking.upgrade_paid_cents ?? {};
  const baggagePaidCents = Object.values(baggageByFlight).reduce(
    (sum, cents) => sum + cents,
    0,
  );
  const upgradePaidCents = Object.values(upgradeByFlight).reduce(
    (sum, cents) => sum + cents,
    0,
  );
  const farePaidCents =
    booking.fare_paid_cents ??
    Math.max(0, booking.paid_cents - baggagePaidCents - upgradePaidCents);
  return {
    farePaidCents,
    baggageByFlight,
    baggagePaidCents,
    upgradeByFlight,
    upgradePaidCents,
  };
}

function cancellationQuote(
  booking: Booking,
  inventory: Record<string, FlightInventory>,
  now: number,
) {
  const {
    farePaidCents,
    baggageByFlight,
    baggagePaidCents,
    upgradeByFlight,
    upgradePaidCents,
  } = bookingPayments(booking);
  const fareRefundCents =
    booking.fare === "SAVER"
      ? Math.min(farePaidCents, SAVER_TAX_REFUND_CENTS)
      : booking.fare === "FLEX"
        ? Math.max(0, farePaidCents - FLEX_CANCELLATION_FEE_CENTS)
        : farePaidCents;
  const cancellationFeeCents = farePaidCents - fareRefundCents;
  let baggageRefundCents = 0;
  for (const [flightId, cents] of Object.entries(baggageByFlight)) {
    if (cents <= 0) continue;
    const flight = flightById(flightId);
    if (
      flight &&
      Date.parse(flight.departure) - now >= BAGGAGE_REFUND_CUTOFF_MS
    )
      baggageRefundCents += cents;
  }
  let upgradeRefundCents = 0;
  for (const [flightId, cents] of Object.entries(upgradeByFlight)) {
    if (cents <= 0) continue;
    if (
      booking.flight_ids.includes(flightId) &&
      inventory[flightId]?.status === "cancelled"
    )
      upgradeRefundCents += cents;
  }
  const refundCents = fareRefundCents + baggageRefundCents + upgradeRefundCents;
  return {
    farePaidCents,
    baggagePaidCents,
    upgradePaidCents,
    cancellationFeeCents,
    fareRefundCents,
    baggageRefundCents,
    upgradeRefundCents,
    refundCents,
  };
}

function cancellationSummary(
  booking: Booking,
  quote: ReturnType<typeof cancellationQuote>,
  finality: string,
) {
  if (quote.baggagePaidCents === 0 && quote.upgradePaidCents === 0)
    return `Cancel booking ${booking.reference}. Refund ${usd(quote.refundCents)} after a ${usd(quote.cancellationFeeCents)} fee. ${finality} ${FICTION_NOTICE}`;
  const fareName = fareBrands[booking.fare].name;
  const parts: string[] = [
    booking.fare === "SAVER"
      ? `${usd(quote.fareRefundCents)} unused taxes from the non-refundable ${fareName} fare`
      : quote.cancellationFeeCents > 0
        ? `${usd(quote.fareRefundCents)} from the ${fareName} fare after a ${usd(quote.cancellationFeeCents)} cancellation fee`
        : `${usd(quote.fareRefundCents)} from the ${fareName} fare`,
  ];
  if (quote.baggagePaidCents > 0) {
    if (quote.baggageRefundCents === quote.baggagePaidCents)
      parts.push(`${usd(quote.baggageRefundCents)} refundable baggage`);
    else if (quote.baggageRefundCents === 0)
      parts.push(
        `${usd(quote.baggagePaidCents)} paid baggage is non-refundable within 24 hours of departure`,
      );
    else
      parts.push(
        `${usd(quote.baggageRefundCents)} refundable baggage (${usd(quote.baggagePaidCents - quote.baggageRefundCents)} non-refundable within 24 hours of departure)`,
      );
  }
  if (quote.upgradePaidCents > 0) {
    if (quote.upgradeRefundCents === quote.upgradePaidCents)
      parts.push(`${usd(quote.upgradeRefundCents)} refunded upgrade`);
    else if (quote.upgradeRefundCents === 0)
      parts.push(
        `${usd(quote.upgradePaidCents)} upgrade is non-refundable on passenger cancellation`,
      );
    else
      parts.push(
        `${usd(quote.upgradeRefundCents)} refunded upgrade (${usd(quote.upgradePaidCents - quote.upgradeRefundCents)} non-refundable on passenger cancellation)`,
      );
  }
  return `Cancel booking ${booking.reference}. Refund ${usd(quote.refundCents)} (${parts.join("; ")}). ${finality} ${FICTION_NOTICE}`;
}

const initialSeats = [
  "12A",
  "12C",
  "14A",
  "14C",
  "18A",
  "18C",
  "22A",
  "22C",
  "24D",
  "24F",
  "27D",
  "27F",
  "29A",
  "29C",
];

function initialInventory(flight: ScheduleFlight): FlightInventory {
  return {
    version: 1,
    economy_cents: flight.economy_cents,
    business_cents: flight.business_cents,
    economy_available: 18,
    business_available: 4,
    available_seats: [...initialSeats],
    status: flight.status,
    gate: flight.gate,
  };
}

function seedInventory(): Record<string, FlightInventory> {
  return Object.fromEntries(
    flightSchedule.map((flight) => [flight.id, initialInventory(flight)]),
  );
}
function seedBooking(seed: SeedBooking): Booking {
  const baggage_paid_cents = { ...seed.baggage_paid_cents };
  const upgrade_paid_cents = { ...seed.upgrade_paid_cents };
  const baggageTotal = Object.values(baggage_paid_cents).reduce(
    (sum, cents) => sum + cents,
    0,
  );
  const upgradeTotal = Object.values(upgrade_paid_cents).reduce(
    (sum, cents) => sum + cents,
    0,
  );
  const fare_paid_cents =
    seed.fare_paid_cents ??
    Math.max(0, seed.paid_cents - baggageTotal - upgradeTotal);
  return {
    ...seed,
    fare_paid_cents,
    baggage_paid_cents,
    upgrade_paid_cents,
    passenger: { ...seed.passenger },
    flight_ids: [...seed.flight_ids],
    seats: { ...seed.seats },
    baggage: { ...seed.baggage },
    preference: { ...seed.preference },
    ...(seed.upgrade_offer ? { upgrade_offer: { ...seed.upgrade_offer } } : {}),
    cabins: Object.fromEntries(seed.flight_ids.map((id) => [id, "Economy"])),
    version: 1,
    status: "confirmed",
  };
}
function ensureInventory(
  id: string,
  inventory: Record<string, FlightInventory>,
): FlightInventory | undefined {
  if (inventory[id]) return inventory[id];
  const flight = flightById(id);
  if (!flight) return undefined;
  return (inventory[id] = initialInventory(flight));
}

const isSeededConnection = (
  origin: string,
  destination: string,
  date: string,
) => origin === "PAU" && destination === "NTH" && date === "2027-05-18";

function directFlightsForDate(
  origin: string,
  destination: string,
  date: string,
) {
  const seeded = flightSchedule.filter(
    (flight) =>
      flight.origin === origin &&
      flight.destination === destination &&
      dateOf(flight.departure) === date,
  );
  return seeded.length > 0 || isSeededConnection(origin, destination, date)
    ? seeded
    : dynamicFlightsFor(origin, destination, date);
}

function lowestAvailableFare(stock: FlightInventory) {
  return Math.min(
    stock.economy_available > 0 ? farePriceCents(stock, "SAVER") : Infinity,
    stock.business_available > 0 ? farePriceCents(stock, "AURORA") : Infinity,
  );
}

function flightView(id: string, inventory: Record<string, FlightInventory>) {
  const flight = flightById(id),
    stock = ensureInventory(id, inventory);
  if (!flight || !stock) return undefined;
  return {
    id: flight.id,
    flight_number: flight.number,
    origin: airportByCode(flight.origin),
    destination: airportByCode(flight.destination),
    departure: flight.departure,
    arrival: flight.arrival,
    aircraft: flight.aircraft,
    status: stock.status,
    gate: stock.gate,
    inventory_version: stock.version,
    fares: [
      {
        fare: "Breeze Saver",
        fare_code: "SAVER",
        cabin: "Economy",
        price_cents: farePriceCents(stock, "SAVER"),
        seats_left: stock.economy_available,
      },
      {
        fare: "Gale Flex",
        fare_code: "FLEX",
        cabin: "Economy",
        price_cents: farePriceCents(stock, "FLEX"),
        seats_left: stock.economy_available,
      },
      {
        fare: "Aurora Business",
        fare_code: "AURORA",
        cabin: "Business",
        price_cents: farePriceCents(stock, "AURORA"),
        seats_left: stock.business_available,
      },
    ],
    currency: "USD",
    note: FICTION_NOTICE,
  };
}
function bookingView(
  booking: Booking,
  inventory: Record<string, FlightInventory>,
) {
  // The fare's cabin is where a booking starts, not where it is: an upgrade
  // changes one flight's cabin, so only each flight says its cabin.
  const { cabin, ...fare } = fareBrands[booking.fare];
  return {
    booking_reference: booking.reference,
    status: booking.status,
    version: booking.version,
    passenger: booking.passenger,
    surname: booking.surname,
    itinerary: booking.flight_ids.map((id) => ({
      ...flightView(id, inventory),
      seat: booking.seats[id] ?? null,
      checked_bags: booking.baggage[id] ?? 0,
      cabin: booking.cabins[id] ?? cabin,
    })),
    fare: {
      ...fare,
      paid_cents: booking.paid_cents,
      currency: "USD",
    },
    preference: booking.preference,
    upgrade_offer:
      booking.status === "confirmed" && booking.upgrade_offer
        ? {
            ...booking.upgrade_offer,
            currency: "USD",
            terms:
              "Upgrade applies to the named fictional segment only and is refundable only if Northwind Air cancels that segment.",
          }
        : null,
    ...(booking.cancellation ? { cancellation: booking.cancellation } : {}),
    note: FICTION_NOTICE,
  };
}

const publicGet = (
  operationId: string,
  summary: string,
  parameters: unknown[] = [],
) => ({
  get: {
    operationId,
    summary,
    description: `${summary} ${FICTION_NOTICE}`,
    "x-poppy-scopes": [],
    parameters,
    responses: { "200": { description: "Fictional Northwind Air data" } },
  },
});
const accountGet = (
  operationId: string,
  summary: string,
  scopes: string[],
  parameters: unknown[] = [],
) => ({
  get: {
    operationId,
    summary,
    description: `${summary} Read-only; ${FICTION_NOTICE}`,
    "x-poppy-scopes": scopes,
    security: [{ dpop: scopes }],
    parameters,
    responses: { "200": { description: "Fictional account data" } },
  },
});
const query = (
  name: string,
  description: string,
  schema: Record<string, unknown>,
  required = true,
) => ({
  name,
  in: "query",
  required,
  description,
  schema,
});
const bookingRef = {
  name: "booking_reference",
  in: "path",
  required: true,
  description: "Six-character fictional booking reference, for example NW7K2P.",
  schema: { type: "string", minLength: 6, maxLength: 6 },
};
const post = (
  operationId: string,
  summary: string,
  scopes: string[],
  schema: Record<string, unknown>,
  /**
   * What the terms' fields are called, for an agent to label them with
   * (Operations v3 §4). An ID is named too, for an agent that lists the
   * exact terms.
   */
  titles: Record<string, string | Record<string, string>>,
  parameters: unknown[] = [bookingRef],
) => ({
  post: {
    operationId,
    summary,
    description: `${summary} Nothing happens on the first call: Northwind returns exact Operations v3 terms for user approval. ${FICTION_NOTICE}`,
    "x-poppy-scopes": scopes,
    "x-poppy-proposal": true,
    security: [{ dpop: scopes }],
    parameters,
    requestBody: {
      required: true,
      content: { "application/json": { schema } },
    },
    responses: {
      "200": { description: "Performed once after approval" },
      "403": approvalRequiredResponse(
        "approval_required: no change was made; review the exact revision and terms",
        titles,
      ),
      "409": {
        description:
          "The booking, price or inventory changed; request fresh terms and approval",
      },
    },
  },
});

export const northwindPaths = {
  "/api/airports": publicGet(
    "list_airports",
    "List all fictional Northwind Air airports, cities and network schedule coverage.",
  ),
  "/api/flights/search": publicGet(
    "search_flights",
    "Search fictional scheduled flights between any two Northwind airports on any date within the next year.",
    [
      query("origin", "Fictional three-letter airport code.", {
        type: "string",
        enum: airports.map((airport) => airport.code),
      }),
      query("destination", "Fictional three-letter airport code.", {
        type: "string",
        enum: airports.map((airport) => airport.code),
      }),
      query("date", "Departure date in YYYY-MM-DD format.", {
        type: "string",
        format: "date",
      }),
    ],
  ),
  "/api/flights/cheapest-dates": publicGet(
    "cheapest_dates",
    "Suggest the lowest available fictional fares for bookable direct flights in a month (or the next 30 days if month is omitted).",
    [
      query("origin", "Fictional three-letter airport code.", {
        type: "string",
        enum: airports.map((airport) => airport.code),
      }),
      query("destination", "Fictional three-letter airport code.", {
        type: "string",
        enum: airports.map((airport) => airport.code),
      }),
      query(
        "month",
        "Optional month in YYYY-MM format; defaults to the next 30 days.",
        {
          type: "string",
          minLength: 7,
          maxLength: 7,
        },
        false,
      ),
    ],
  ),
  "/api/flights/status": publicGet(
    "flight_status",
    "Read the fictional status and gate for a flight number and date.",
    [
      query("flight_number", "Northwind flight number, for example NA 402.", {
        type: "string",
        maxLength: 12,
      }),
      query("date", "Departure date in YYYY-MM-DD format.", {
        type: "string",
        format: "date",
      }),
    ],
  ),
  "/api/travel-information": publicGet(
    "travel_information",
    "Read baggage, check-in or fare-condition information.",
    [
      query("topic", "Information topic.", {
        type: "string",
        enum: ["baggage", "check_in", "fares"],
      }),
    ],
  ),
  "/api/bookings/lookup": publicGet(
    "booking_lookup",
    "Look up a fictional booking using its booking reference and passenger surname.",
    [
      query("booking_reference", "Fictional six-character booking reference.", {
        type: "string",
        minLength: 6,
        maxLength: 6,
      }),
      query("surname", "Passenger surname on the fictional booking.", {
        type: "string",
        minLength: 2,
        maxLength: 80,
      }),
    ],
  ),
  "/api/account/bookings": {
    ...accountGet(
      "upcoming_trips",
      "Read the signed-in customer's upcoming fictional trips.",
      ["bookings:read"],
    ),
    ...post(
      "create_booking",
      "Book a fictional flight for the signed-in customer with an explicit fare, optional seat and optional extra checked bags (requires approval).",
      ["bookings:read", "bookings:change"],
      {
        type: "object",
        properties: {
          flight_id: {
            type: "string",
            maxLength: 64,
            description:
              "Flight ID returned by search_flights or cheapest_dates.",
          },
          fare: {
            type: "string",
            enum: ["SAVER", "FLEX", "AURORA"],
            description: "Fare brand (defaults to FLEX).",
          },
          seat: {
            type: "string",
            minLength: 2,
            maxLength: 3,
            description:
              "Optional standard seat, for example 14A. If omitted and no standard seat is free, the seat is left unassigned.",
          },
          checked_bags: {
            type: "integer",
            minimum: 0,
            maximum: 3,
            description:
              "Optional extra checked bags beyond the fare allowance.",
          },
        },
        required: ["flight_id"],
        additionalProperties: false,
      },
      {
        flight_number: "Flight",
        route: "Route",
        departure: "Departure",
        arrival: "Arrival",
        fare: "Fare",
        cabin: "Cabin",
        seat: "Seat",
        checked_bags: "Checked bags",
        total_cents: "Total price",
        cancellation: "Cancellation terms",
        payment: "Payment",
      },
      [],
    ),
  },
  "/api/account/bookings/{booking_reference}": accountGet(
    "booking_details",
    "Read one fictional booking, its passengers, itinerary, fare, seats, bags and offers.",
    ["bookings:read"],
    [bookingRef],
  ),
  "/api/account/loyalty": accountGet(
    "loyalty_account",
    "Read loyalty points, tier and points due to expire.",
    ["profile:read"],
  ),
  "/api/account/preferences": accountGet(
    "passenger_preferences",
    "Read saved meal and non-medical assistance preferences.",
    ["profile:read"],
  ),
  "/api/account/bookings/{booking_reference}/seat": post(
    "choose_seat",
    "Choose or change a no-fee standard seat on one booked segment.",
    ["bookings:read", "preferences:write"],
    {
      type: "object",
      properties: {
        flight_id: { type: "string", maxLength: 64 },
        seat: { type: "string", minLength: 2, maxLength: 3 },
      },
      required: ["flight_id", "seat"],
      additionalProperties: false,
    },
    { flight_id: "Flight ID", reversibility: "Changing it later" },
  ),
  "/api/account/bookings/{booking_reference}/baggage": post(
    "add_baggage",
    "Add one or two checked bags to one booked segment for an exact price.",
    ["bookings:read", "bookings:change"],
    {
      type: "object",
      properties: {
        flight_id: { type: "string", maxLength: 64 },
        additional_pieces: { type: "integer", minimum: 1, maximum: 2 },
      },
      required: ["flight_id", "additional_pieces"],
      additionalProperties: false,
    },
    {
      flight_id: "Flight ID",
      current_checked_bags: "Checked bags now",
      additional_pieces: "Bags added",
      new_checked_bags: "Checked bags after",
    },
  ),
  "/api/account/bookings/{booking_reference}/preferences": post(
    "set_travel_preferences",
    "Set a meal and a supported non-medical assistance preference.",
    ["bookings:read", "profile:read", "preferences:write"],
    {
      type: "object",
      properties: {
        meal: {
          type: "string",
          enum: ["standard", "vegetarian", "vegan", "child"],
        },
        assistance: {
          type: "string",
          enum: [
            "none",
            "wheelchair_to_gate",
            "visual_guidance",
            "hearing_support",
          ],
        },
      },
      required: ["meal", "assistance"],
      additionalProperties: false,
    },
    {
      passenger_id: "Passenger ID",
      reversibility: "Changing it later",
      from: { meal: "Meal", assistance: "Assistance at the airport" },
    },
  ),
  "/api/account/bookings/{booking_reference}/cancel": post(
    "cancel_booking",
    "Cancel the entire fictional booking with exact fee and refund terms.",
    ["bookings:read", "bookings:change"],
    { type: "object", properties: {}, additionalProperties: false },
    { finality: "After cancelling" },
  ),
  "/api/account/bookings/{booking_reference}/upgrade": post(
    "accept_upgrade",
    "Accept the booking's current fictional business-cabin upgrade offer.",
    ["bookings:read", "bookings:change"],
    {
      type: "object",
      properties: { offer_id: { type: "string", maxLength: 80 } },
      required: ["offer_id"],
      additionalProperties: false,
    },
    { offer_id: "Upgrade offer ID", flight_id: "Flight ID" },
  ),
  "/api/account/bookings/{booking_reference}/change-flight": post(
    "change_flight",
    "Move one segment to another listed flight with exact fare difference, change fee and refund or amount due.",
    ["bookings:read", "bookings:change"],
    {
      type: "object",
      properties: {
        old_flight_id: { type: "string", maxLength: 64 },
        new_flight_id: { type: "string", maxLength: 64 },
      },
      required: ["old_flight_id", "new_flight_id"],
      additionalProperties: false,
    },
    { old_flight_id: "Flight ID now", new_flight_id: "New flight ID" },
  ),
};

function mount(app: Hono, ctx: CompanyMountContext<State>) {
  const inventory = (ctx.state.inventory ??= seedInventory());
  const bookings = (ctx.state.bookings ??= {});
  const bookingsFor = (account: string) => {
    const customer = northwindPersona(account) ?? customers[0]!;
    return (bookings[account] ??= [seedBooking(customer.booking)]);
  };
  // Reserve each persona's current seat once the booking copy is created.
  for (const customer of customers)
    for (const booking of bookingsFor(customer.id))
      for (const [flightId, seat] of Object.entries(booking.seats)) {
        const available = inventory[flightId]?.available_seats;
        const index = available?.indexOf(seat) ?? -1;
        if (index >= 0) available!.splice(index, 1);
      }
  const account = (session: Session) => session.account ?? customers[0]!.id;
  const bookingOf = (session: Session, reference: string) =>
    bookingsFor(account(session)).find(
      (booking) => booking.reference === reference,
    );
  const allBookings = () =>
    customers.flatMap((customer) => bookingsFor(customer.id));

  const upcomingTrips = (accountId: string) => {
    const now = Date.now();
    return bookingsFor(accountId)
      .flatMap((booking) => {
        if (booking.status !== "confirmed") return [];
        let departure = Infinity;
        for (const id of booking.flight_ids) {
          const flight = flightById(id);
          if (
            !flight ||
            (inventory[id]?.status ?? flight.status) === "cancelled"
          )
            continue;
          const time = Date.parse(flight.departure);
          if (time > now) departure = Math.min(departure, time);
        }
        return Number.isFinite(departure) ? [{ booking, departure }] : [];
      })
      .sort((a, b) => a.departure - b.departure)
      .map(({ booking }) => booking);
  };

  mountPortal(app, ctx, {
    bookingsFor,
    inventory,
    bookingView,
  });
  const flightStatus = (number: string, date: string) => {
    const flight = resolveFlightByNumber(number, date);
    return flight ? flightView(flight.id, inventory) : undefined;
  };
  ctx.converse(
    northwindAgent({
      nextTrip: (accountId) => {
        const [trip] = upcomingTrips(accountId);
        return trip && bookingView(trip, inventory);
      },
      loyalty: (accountId) => northwindPersona(accountId)?.loyalty,
      status: flightStatus,
    }),
  );

  app.get("/api/airports", (c) =>
    c.json({
      airports,
      schedule_window:
        "Daily direct flights operate between every pair of airports for the next 12 months.",
      note: FICTION_NOTICE,
    }),
  );

  const searchFlights = (origin: string, destination: string, date: string) => {
    const connection = isSeededConnection(origin, destination, date)
      ? [
          {
            itinerary_id: "itin_pau_nth_20270518",
            segments: [
              flightView("flt_na402_20270518", inventory),
              flightView("flt_na118_20270518", inventory),
            ],
            from_cents:
              inventory.flt_na402_20270518!.economy_cents +
              inventory.flt_na118_20270518!.economy_cents,
            currency: "USD",
          },
        ]
      : [];
    const direct = directFlightsForDate(origin, destination, date).map(
      (flight) => {
        const stock = ensureInventory(flight.id, inventory)!;
        return {
          itinerary_id: `itin_${flight.id}`,
          segments: [flightView(flight.id, inventory)],
          from_cents: stock.economy_cents,
          currency: "USD",
        };
      },
    );
    return [...direct, ...connection];
  };
  app.get("/api/flights/search", (c) => {
    const origin = c.req.query("origin"),
      destination = c.req.query("destination"),
      date = c.req.query("date");
    if (!origin || !destination || !date)
      return c.json({ error: "origin_destination_and_date_required" }, 400);
    return c.json({
      itineraries: searchFlights(origin, destination, date),
      note: FICTION_NOTICE,
    });
  });
  // The website's search: the same results as the API, as a page for people.
  app.get("/flights", (c) => {
    const query = {
      origin: c.req.query("origin") ?? "",
      destination: c.req.query("destination") ?? "",
      date: (c.req.query("date") ?? "").slice(0, 10),
    };
    return c.html(
      flightsPage(
        ctx.origin,
        query,
        searchFlights(query.origin, query.destination, query.date),
      ),
      200,
      pageHeaders,
    );
  });
  app.get("/api/flights/cheapest-dates", (c) => {
    const origin = c.req.query("origin"),
      destination = c.req.query("destination"),
      month = c.req.query("month");
    if (!origin || !destination)
      return c.json({ error: "origin_and_destination_required" }, 400);
    const now = Date.now();
    const dates = datesInWindow(month)
      .flatMap((date) => {
        let best: { from_cents: number; flight_id: string } | undefined;
        for (const flight of directFlightsForDate(origin, destination, date)) {
          if (Date.parse(flight.departure) <= now) continue;
          // A quote reads existing stock or its defaults; it does not reserve inventory.
          const stock = inventory[flight.id] ?? initialInventory(flight);
          if (stock.status === "cancelled") continue;
          const price = lowestAvailableFare(stock);
          if (Number.isFinite(price) && (!best || price < best.from_cents)) {
            best = { from_cents: price, flight_id: flight.id };
          }
        }
        return best ? [{ date, ...best, currency: "USD" }] : [];
      })
      .sort(
        (a, b) => a.from_cents - b.from_cents || a.date.localeCompare(b.date),
      )
      .slice(0, 12);
    return c.json({ dates, note: FICTION_NOTICE });
  });
  app.get("/api/flights/status", (c) => {
    const number = c.req.query("flight_number"),
      date = c.req.query("date");
    const flight = number && date ? flightStatus(number, date) : undefined;
    return flight ? c.json(flight) : c.json({ error: "flight_not_found" }, 404);
  });
  app.get("/api/travel-information", (c) => {
    const topic = c.req.query("topic");
    const information = travelInformationFor(topic);
    return information
      ? c.json({ topic, ...information, note: FICTION_NOTICE })
      : c.json({ error: "unknown_topic" }, 400);
  });
  app.get("/api/bookings/lookup", (c) => {
    const reference = c.req.query("booking_reference")?.toUpperCase(),
      surname = c.req.query("surname")?.toLowerCase();
    const booking = allBookings().find(
      (candidate) =>
        candidate.reference === reference &&
        candidate.surname.toLowerCase() === surname,
    );
    if (!booking) return c.json({ error: "booking_not_found" }, 404);
    return c.json({
      booking_reference: booking.reference,
      status: booking.status,
      passenger: `${booking.passenger.name[0]}. ${booking.surname}`,
      itinerary: booking.flight_ids.map((id) => flightView(id, inventory)),
      note: `${FICTION_NOTICE} Sign in for seats, baggage, fare and loyalty details.`,
    });
  });
  app.get("/api/account/bookings", (c) =>
    c.json({
      trips: upcomingTrips(account(ctx.sessionFor(c))).map((booking) =>
        bookingView(booking, inventory),
      ),
    }),
  );
  app.get("/api/account/bookings/:booking_reference", (c) => {
    const booking = bookingOf(
      ctx.sessionFor(c),
      c.req.param("booking_reference"),
    );
    return booking
      ? c.json(bookingView(booking, inventory))
      : c.json({ error: "booking_not_found" }, 404);
  });
  app.get("/api/account/loyalty", (c) => {
    const customer = northwindPersona(account(ctx.sessionFor(c)))!;
    return c.json({ ...customer.loyalty, note: FICTION_NOTICE });
  });
  app.get("/api/account/preferences", (c) => {
    const booking = bookingsFor(account(ctx.sessionFor(c)))[0]!;
    return c.json({ preference: booking.preference, note: FICTION_NOTICE });
  });

  async function body(c: Context) {
    try {
      const value: unknown = await c.req.json();
      return object(value) ? value : undefined;
    } catch {
      return undefined;
    }
  }
  const findMutable = (c: Context) => {
    const booking = bookingOf(
      ctx.sessionFor(c),
      c.req.param("booking_reference") ?? "",
    );
    if (!booking) return { error: c.json({ error: "booking_not_found" }, 404) };
    if (booking.status !== "confirmed")
      return { error: c.json({ error: "booking_not_active" }, 409) };
    return { booking };
  };

  app.post("/api/account/bookings", async (c) => {
    const who = account(ctx.sessionFor(c));
    const customer = northwindPersona(who);
    if (!customer) return c.json({ error: "account_not_found" }, 404);
    const input = await body(c);
    const flightId = input?.flight_id;
    const fareRaw = input?.fare ?? "FLEX";
    const seatRaw = input?.seat;
    const extraBagsRaw = input?.checked_bags ?? 0;

    if (typeof flightId !== "string" || !flightId.trim()) {
      return c.json({ error: "flight_id_required" }, 400);
    }
    if (fareRaw !== "SAVER" && fareRaw !== "FLEX" && fareRaw !== "AURORA") {
      return c.json({ error: "invalid_fare" }, 400);
    }
    if (
      typeof extraBagsRaw !== "number" ||
      !Number.isInteger(extraBagsRaw) ||
      extraBagsRaw < 0 ||
      extraBagsRaw > 3
    ) {
      return c.json({ error: "invalid_checked_bags" }, 400);
    }
    const flight = resolveBookableFlight(flightId);
    const stock = flight && ensureInventory(flightId, inventory);
    if (!flight || !stock) {
      return c.json({ error: "flight_not_found" }, 404);
    }

    if (!beforeDeparture(flightId, Date.now()))
      return c.json({ error: "flight_departed" }, 409);

    const fareInfo = fareBrands[fareRaw];
    const cabin = fareInfo.cabin;
    if (stock[seatsLeft(cabin)] <= 0) {
      return c.json({ error: "cabin_sold_out" }, 409);
    }

    let chosenSeat: string | null;
    if (seatRaw !== undefined) {
      if (typeof seatRaw !== "string" || !/^[1-9][0-9]?[A-F]$/.test(seatRaw)) {
        return c.json({ error: "invalid_seat_request" }, 400);
      }
      if (!stock.available_seats.includes(seatRaw)) {
        return c.json({ error: "seat_unavailable" }, 409);
      }
      chosenSeat = seatRaw;
    } else {
      chosenSeat = stock.available_seats[0] ?? null;
    }

    const fareCents = farePriceCents(stock, fareRaw);
    const extraBaggageCents = extraBagsRaw * 4500;
    const totalCents = fareCents + extraBaggageCents;
    const totalBags = fareInfo.checked_bags + extraBagsRaw;
    const originCity = airportByCode(flight.origin)?.city ?? flight.origin;
    const destCity =
      airportByCode(flight.destination)?.city ?? flight.destination;

    const terms = {
      flight_id: flight.id,
      flight_number: flight.number,
      route: `${originCity} (${flight.origin}) -> ${destCity} (${flight.destination})`,
      departure: flight.departure,
      arrival: flight.arrival,
      fare: fareInfo.name,
      fare_code: fareRaw,
      cabin,
      seat: chosenSeat,
      checked_bags: totalBags,
      total_cents: totalCents,
      currency: "USD",
      inventory_version: stock.version,
      cancellation: fareInfo.cancellation,
      payment: "Simulated charge; fictional booking only",
    };

    return ctx.gate(c, {
      // A fresh booking after any inventory change must not replay a completed
      // booking, even if the same seat (or no assigned seat) is offered again.
      key: `book:${who}:${flight.id}:${fareRaw}:${chosenSeat}:${totalBags}:${stock.version}`,
      terms,
      summary: `Book ${flight.number} from ${originCity} to ${destCity} on ${dateOf(flight.departure)} (${fareInfo.name}, ${chosenSeat ? `seat ${chosenSeat}` : "seat left unassigned because no standard seat is free"}, ${totalBags} checked ${totalBags === 1 ? "bag" : "bags"}) for ${usd(totalCents)}. ${fareInfo.cancellation} ${FICTION_NOTICE}`,
      perform: () => {
        const list = bookingsFor(who);
        const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
        let ref = "";
        for (let attempt = 0; attempt < 20; attempt += 1) {
          let code = "NW";
          let seed =
            list.length * 131 +
            flight.id.length * 37 +
            attempt * 17 +
            stock.version;
          for (let i = 0; i < 4; i += 1) {
            seed = (seed * 1103515245 + 12345) & 0x7fffffff;
            code += alphabet[seed % alphabet.length];
          }
          if (!list.some((b) => b.reference === code)) {
            ref = code;
            break;
          }
        }
        const surname = customer.name.split(" ").slice(-1)[0] ?? customer.name;
        if (chosenSeat)
          stock.available_seats.splice(
            stock.available_seats.indexOf(chosenSeat),
            1,
          );
        stock[seatsLeft(cabin)] = Math.max(0, stock[seatsLeft(cabin)] - 1);
        stock.version += 1;

        const created: Booking = {
          reference: ref || `NW${String(1000 + list.length).slice(-4)}`,
          surname,
          passenger: { id: `psg_${who}`, name: customer.name },
          flight_ids: [flight.id],
          fare: fareRaw,
          paid_cents: totalCents,
          fare_paid_cents: fareCents,
          baggage_paid_cents: extraBaggageCents
            ? { [flight.id]: extraBaggageCents }
            : {},
          upgrade_paid_cents: {},
          seats: chosenSeat ? { [flight.id]: chosenSeat } : {},
          baggage: { [flight.id]: totalBags },
          preference: {
            passenger_id: `psg_${who}`,
            meal: "standard",
            assistance: "none",
            version: 1,
          },
          cabins: { [flight.id]: cabin },
          version: 1,
          status: "confirmed",
        };
        list.push(created);
        return {
          summary: `Booked ${flight.number} (${originCity} to ${destCity}) — reference ${created.reference} for ${usd(totalCents)}. ${FICTION_NOTICE}`,
          data: bookingView(created, inventory),
        };
      },
      stale: (approved) =>
        stock.version !== approved.inventory_version ||
        stock[seatsLeft(cabin)] < 1 ||
        farePriceCents(stock, fareRaw) + extraBaggageCents !==
          approved.total_cents ||
        (chosenSeat !== null && !stock.available_seats.includes(chosenSeat)),
    });
  });

  app.post("/api/account/bookings/:booking_reference/seat", async (c) => {
    const found = findMutable(c);
    if (found.error) return found.error;
    const booking = found.booking!,
      input = await body(c);
    const flightId = input?.flight_id,
      seat = input?.seat;
    if (
      typeof flightId !== "string" ||
      typeof seat !== "string" ||
      !booking.flight_ids.includes(flightId) ||
      !/^[1-9][0-9]?[A-F]$/.test(seat)
    )
      return c.json({ error: "invalid_seat_request" }, 400);
    if (!beforeDeparture(flightId, Date.now()))
      return c.json({ error: "flight_departed" }, 409);
    const stock = inventory[flightId]!;
    if (booking.seats[flightId] === seat)
      return c.json({ error: "seat_already_selected" }, 400);
    if (!stock.available_seats.includes(seat))
      return c.json({ error: "seat_unavailable" }, 409);
    const terms = {
      booking_reference: booking.reference,
      booking_version: booking.version,
      flight_id: flightId,
      inventory_version: stock.version,
      from_seat: booking.seats[flightId] ?? null,
      to_seat: seat,
      fee_cents: 0,
      currency: "USD",
      reversibility:
        "May be changed again while another standard seat is available.",
      payment: "No payment; fictional booking only",
    };
    return ctx.gate(c, {
      key: `seat:${booking.reference}:${booking.version}`,
      terms,
      summary: `Change seat on ${flightById(flightId)!.number} from ${terms.from_seat ?? "unassigned"} to ${seat}. No fee. ${FICTION_NOTICE}`,
      perform: () => {
        const old = booking.seats[flightId];
        if (old) stock.available_seats.push(old);
        stock.available_seats.splice(stock.available_seats.indexOf(seat), 1);
        booking.seats[flightId] = seat;
        stock.version++;
        booking.version++;
        return {
          summary: `Seat changed to ${seat} on ${flightById(flightId)!.number}. ${FICTION_NOTICE}`,
          data: bookingView(booking, inventory),
        };
      },
      stale: (approved) =>
        booking.version !== approved.booking_version ||
        stock.version !== approved.inventory_version ||
        !stock.available_seats.includes(String(approved.to_seat)),
    });
  });

  app.post("/api/account/bookings/:booking_reference/baggage", async (c) => {
    const found = findMutable(c);
    if (found.error) return found.error;
    const booking = found.booking!,
      input = await body(c);
    const flightId = input?.flight_id,
      pieces = input?.additional_pieces;
    if (
      typeof flightId !== "string" ||
      !booking.flight_ids.includes(flightId) ||
      !Number.isSafeInteger(pieces) ||
      Number(pieces) < 1 ||
      Number(pieces) > 2
    )
      return c.json({ error: "invalid_baggage_request" }, 400);
    if (!beforeDeparture(flightId, Date.now()))
      return c.json({ error: "flight_departed" }, 409);
    const price = Number(pieces) * 4500;
    const terms = {
      booking_reference: booking.reference,
      booking_version: booking.version,
      flight_id: flightId,
      current_checked_bags: booking.baggage[flightId] ?? 0,
      additional_pieces: Number(pieces),
      new_checked_bags: (booking.baggage[flightId] ?? 0) + Number(pieces),
      amount_due_cents: price,
      currency: "USD",
      refund_terms:
        "The fictional bag fee is refundable until 24 hours before departure; no real payment is taken.",
      payment: "Simulated card on file — no real charge",
    };
    return ctx.gate(c, {
      key: `baggage:${booking.reference}:${booking.version}`,
      terms,
      summary: `Add ${pieces} checked ${pieces === 1 ? "bag" : "bags"} to ${flightById(flightId)!.number} for ${usd(price)}. ${terms.refund_terms}`,
      perform: () => {
        const payments = bookingPayments(booking);
        booking.baggage[flightId] = terms.new_checked_bags;
        booking.fare_paid_cents = payments.farePaidCents;
        booking.baggage_paid_cents = {
          ...payments.baggageByFlight,
          [flightId]: (payments.baggageByFlight[flightId] ?? 0) + price,
        };
        booking.upgrade_paid_cents = { ...payments.upgradeByFlight };
        booking.paid_cents += price;
        booking.version++;
        return {
          summary: `Added ${pieces} checked ${pieces === 1 ? "bag" : "bags"} for ${usd(price)}. ${FICTION_NOTICE}`,
          data: bookingView(booking, inventory),
        };
      },
      stale: (approved) => booking.version !== approved.booking_version,
    });
  });

  app.post(
    "/api/account/bookings/:booking_reference/preferences",
    async (c) => {
      const found = findMutable(c);
      if (found.error) return found.error;
      const booking = found.booking!,
        input = await body(c);
      const meals = ["standard", "vegetarian", "vegan", "child"],
        assistance = [
          "none",
          "wheelchair_to_gate",
          "visual_guidance",
          "hearing_support",
        ];
      if (
        !meals.includes(String(input?.meal)) ||
        !assistance.includes(String(input?.assistance))
      )
        return c.json({ error: "invalid_preference" }, 400);
      const now = Date.now();
      if (
        !booking.flight_ids.some((id) =>
          beforeDeparture(id, now, CHECK_IN_CLOSES_BEFORE_DEPARTURE_MS),
        )
      )
        return c.json({ error: "check_in_closed" }, 409);
      const terms = {
        booking_reference: booking.reference,
        preference_version: booking.preference.version,
        passenger_id: booking.preference.passenger_id,
        from: {
          meal: booking.preference.meal,
          assistance: booking.preference.assistance,
        },
        to: {
          meal: String(input!.meal),
          assistance: String(input!.assistance),
        },
        fee_cents: 0,
        currency: "USD",
        reversibility:
          "These non-medical preferences may be changed again until fictional check-in closes.",
      };
      if (JSON.stringify(terms.from) === JSON.stringify(terms.to))
        return c.json({ error: "preference_unchanged" }, 400);
      return ctx.gate(c, {
        key: `preferences:${booking.reference}:${booking.preference.version}`,
        terms,
        summary: `Set ${booking.passenger.name}'s meal to ${terms.to.meal} and assistance to ${terms.to.assistance}. No fee; reversible until fictional check-in closes.`,
        perform: () => {
          booking.preference.meal = terms.to
            .meal as PassengerPreference["meal"];
          booking.preference.assistance = terms.to
            .assistance as PassengerPreference["assistance"];
          booking.preference.version++;
          booking.version++;
          return {
            summary: `Passenger preferences updated. ${FICTION_NOTICE}`,
            data: booking.preference,
          };
        },
        stale: (approved) =>
          booking.preference.version !== approved.preference_version,
      });
    },
  );

  app.post("/api/account/bookings/:booking_reference/cancel", async (c) => {
    const found = findMutable(c);
    if (found.error) return found.error;
    const booking = found.booking!,
      input = await body(c);
    if (!input || Object.keys(input).length)
      return c.json({ error: "empty_object_required" }, 400);
    // This endpoint cancels and refunds the entire booking, not a subset of legs.
    const now = Date.now();
    if (!booking.flight_ids.every((id) => beforeDeparture(id, now)))
      return c.json({ error: "flight_departed" }, 409);
    const quote = cancellationQuote(booking, inventory, now);
    const finality =
      "Cancelling removes every segment from this fictional booking and cannot be undone. A new booking would need new terms.";
    const terms = {
      booking_reference: booking.reference,
      booking_version: booking.version,
      fare: fareBrands[booking.fare].name,
      paid_cents: booking.paid_cents,
      fare_paid_cents: quote.farePaidCents,
      baggage_paid_cents: quote.baggagePaidCents,
      upgrade_paid_cents: quote.upgradePaidCents,
      cancellation_fee_cents: quote.cancellationFeeCents,
      fare_refund_cents: quote.fareRefundCents,
      baggage_refund_cents: quote.baggageRefundCents,
      upgrade_refund_cents: quote.upgradeRefundCents,
      refund_cents: quote.refundCents,
      currency: "USD",
      refund_method: "Simulated return to the card on file",
      ...(quote.baggagePaidCents > 0
        ? {
            baggage_refund_terms:
              quote.baggageRefundCents === quote.baggagePaidCents
                ? "Paid extra baggage is refunded because cancellation is at least 24 hours before departure."
                : quote.baggageRefundCents === 0
                  ? "Paid extra baggage is not refunded because cancellation is within 24 hours of departure."
                  : "Paid extra baggage is refunded only for segments at least 24 hours before departure.",
          }
        : {}),
      ...(quote.upgradePaidCents > 0
        ? {
            upgrade_refund_terms:
              quote.upgradeRefundCents > 0
                ? "The fictional upgrade is refunded because Northwind Air cancelled that segment."
                : UPGRADE_REFUND_TERMS,
          }
        : {}),
      finality,
    };
    return ctx.gate(c, {
      key: `cancel:${booking.reference}:${booking.version}`,
      terms,
      summary: cancellationSummary(booking, quote, finality),
      perform: () => {
        // Each segment's seat and its place in the cabin go back on sale.
        for (const id of booking.flight_ids) {
          const stock = inventory[id]!,
            seat = booking.seats[id];
          if (seat) stock.available_seats.push(seat);
          delete booking.seats[id];
          stock[
            seatsLeft(booking.cabins[id] ?? fareBrands[booking.fare].cabin)
          ]++;
          stock.version++;
        }
        booking.status = "cancelled";
        booking.cancellation = {
          paid_cents: booking.paid_cents,
          fare_paid_cents: quote.farePaidCents,
          baggage_paid_cents: quote.baggagePaidCents,
          upgrade_paid_cents: quote.upgradePaidCents,
          cancellation_fee_cents: quote.cancellationFeeCents,
          fare_refund_cents: quote.fareRefundCents,
          baggage_refund_cents: quote.baggageRefundCents,
          upgrade_refund_cents: quote.upgradeRefundCents,
          refund_cents: quote.refundCents,
          currency: "USD",
        };
        booking.version++;
        return {
          summary: `Booking ${booking.reference} cancelled; simulated refund ${usd(quote.refundCents)}. ${FICTION_NOTICE}`,
          data: bookingView(booking, inventory),
        };
      },
      stale: (approved) =>
        booking.version !== approved.booking_version ||
        quote.refundCents !== approved.refund_cents,
    });
  });

  app.post("/api/account/bookings/:booking_reference/upgrade", async (c) => {
    const found = findMutable(c);
    if (found.error) return found.error;
    const booking = found.booking!,
      input = await body(c),
      offer = booking.upgrade_offer;
    // An offer is for one booked segment: none is left once that flight is.
    if (
      !offer ||
      input?.offer_id !== offer.id ||
      !booking.flight_ids.includes(offer.flight_id)
    )
      return c.json({ error: "upgrade_offer_not_found" }, 404);
    if (!beforeDeparture(offer.flight_id, Date.now()))
      return c.json({ error: "flight_departed" }, 409);
    const stock = inventory[offer.flight_id]!;
    if (stock.business_available < 1)
      return c.json({ error: "upgrade_unavailable" }, 409);
    const terms = {
      booking_reference: booking.reference,
      booking_version: booking.version,
      offer_id: offer.id,
      flight_id: offer.flight_id,
      inventory_version: stock.version,
      from_cabin: booking.cabins[offer.flight_id],
      to_cabin: "Business",
      amount_due_cents: offer.price_cents,
      currency: "USD",
      refund_terms: UPGRADE_REFUND_TERMS,
      payment: "Simulated card on file — no real charge",
    };
    return ctx.gate(c, {
      key: `upgrade:${booking.reference}:${booking.version}`,
      terms,
      summary: `Upgrade ${flightById(offer.flight_id)!.number} to Business for ${usd(offer.price_cents)}. ${terms.refund_terms}`,
      perform: () => {
        const payments = bookingPayments(booking);
        stock.business_available--;
        stock.economy_available++;
        stock.version++;
        booking.cabins[offer.flight_id] = "Business";
        booking.fare_paid_cents = payments.farePaidCents;
        booking.baggage_paid_cents = { ...payments.baggageByFlight };
        booking.upgrade_paid_cents = {
          ...payments.upgradeByFlight,
          [offer.flight_id]:
            (payments.upgradeByFlight[offer.flight_id] ?? 0) +
            offer.price_cents,
        };
        booking.paid_cents += offer.price_cents;
        delete booking.upgrade_offer;
        booking.version++;
        return {
          summary: `Upgrade accepted for ${usd(offer.price_cents)}. ${FICTION_NOTICE}`,
          data: bookingView(booking, inventory),
        };
      },
      stale: (approved) =>
        booking.version !== approved.booking_version ||
        stock.version !== approved.inventory_version ||
        stock.business_available < 1 ||
        booking.upgrade_offer?.id !== approved.offer_id ||
        booking.upgrade_offer?.price_cents !== approved.amount_due_cents,
    });
  });

  app.post(
    "/api/account/bookings/:booking_reference/change-flight",
    async (c) => {
      const found = findMutable(c);
      if (found.error) return found.error;
      const booking = found.booking!,
        input = await body(c);
      const oldId = input?.old_flight_id,
        newId = input?.new_flight_id;
      if (
        typeof oldId !== "string" ||
        typeof newId !== "string" ||
        oldId === newId
      )
        return c.json({ error: "invalid_flight_change" }, 400);
      const index = booking.flight_ids.indexOf(oldId);
      if (index < 0) return c.json({ error: "invalid_flight_change" }, 400);
      const now = Date.now();
      if (!beforeDeparture(oldId, now))
        return c.json({ error: "flight_departed" }, 409);
      const oldFlight = flightById(oldId),
        newFlight = resolveBookableFlight(newId);
      const oldStock = inventory[oldId];
      if (
        !oldFlight ||
        !newFlight ||
        !beforeDeparture(newId, now) ||
        !oldStock ||
        oldFlight.origin !== newFlight.origin ||
        oldFlight.destination !== newFlight.destination
      )
        return c.json({ error: "replacement_flight_unavailable" }, 409);
      // Approval re-enters this handler. Resolve retained legs even after their
      // departures or after the booking window for those legs has closed.
      const itinerary = booking.flight_ids.map((id, legIndex) =>
        legIndex === index ? newFlight : flightById(id),
      );
      if (!hasValidConnections(itinerary))
        return c.json({ error: "invalid_itinerary_connection" }, 409);
      const newStock = ensureInventory(newId, inventory)!;
      const fare = fareBrands[booking.fare];
      // An upgrade is for its named segment only, so the passenger gives up
      // the cabin they are in and takes the fare's own cabin on the new flight.
      const oldCabin = booking.cabins[oldId] ?? fare.cabin,
        newCabin = fare.cabin;
      if (newStock[seatsLeft(newCabin)] < 1)
        return c.json({ error: "replacement_flight_unavailable" }, 409);
      // What the change does to the old flight's upgrade, or its offer of one.
      const upgrade =
        oldCabin !== newCabin
          ? `The ${oldCabin} upgrade is for ${oldFlight.number} only: it does not carry over to ${newFlight.number} and is not refunded. You travel in ${newCabin}.`
          : booking.upgrade_offer?.flight_id === oldId
            ? `The upgrade offer for ${oldFlight.number} does not carry over and is withdrawn.`
            : undefined;
      const oldPrice = farePriceCents(oldStock, booking.fare);
      const newPrice = farePriceCents(newStock, booking.fare);
      const difference = newPrice - oldPrice;
      const due = Math.max(0, difference + fare.change_fee_cents);
      const refund = Math.max(0, -difference - fare.change_fee_cents);
      // The User approves the seat they get: the first standard seat still
      // free on the new flight, or none when every one is taken.
      const oldSeat = booking.seats[oldId] ?? null,
        newSeat = newStock.available_seats[0] ?? null;
      const terms = {
        booking_reference: booking.reference,
        booking_version: booking.version,
        old_flight_id: oldId,
        new_flight_id: newId,
        old_inventory_version: oldStock.version,
        new_inventory_version: newStock.version,
        from: {
          flight_number: oldFlight.number,
          departure: oldFlight.departure,
          fare_cents: oldPrice,
          seat: oldSeat,
          cabin: oldCabin,
        },
        to: {
          flight_number: newFlight.number,
          departure: newFlight.departure,
          fare_cents: newPrice,
          seat: newSeat,
          cabin: newCabin,
        },
        change_fee_cents: fare.change_fee_cents,
        fare_difference_cents: difference,
        amount_due_cents: due,
        refund_cents: refund,
        currency: "USD",
        seat: newSeat
          ? `The current seat does not carry over; standard seat ${newSeat} is assigned on ${newFlight.number}.`
          : `The current seat does not carry over; no standard seat is free on ${newFlight.number}, so the seat is left unassigned.`,
        ...(upgrade ? { upgrade } : {}),
        payment: "Simulated card on file — no real charge or refund",
      };
      return ctx.gate(c, {
        key: `change-flight:${booking.reference}:${booking.version}`,
        terms,
        summary: `Change ${oldFlight.number} (${oldFlight.departure}) to ${newFlight.number} (${newFlight.departure}). Fare difference ${difference >= 0 ? usd(difference) + " more" : usd(-difference) + " less"}; change fee ${usd(fare.change_fee_cents)}; ${due ? `${usd(due)} due` : `${usd(refund)} refunded`}. ${terms.seat}${upgrade ? ` ${upgrade}` : ""} ${FICTION_NOTICE}`,
        perform: () => {
          booking.flight_ids[index] = newId;
          if (oldSeat) oldStock.available_seats.push(oldSeat);
          delete booking.seats[oldId];
          if (newSeat) {
            newStock.available_seats.splice(
              newStock.available_seats.indexOf(newSeat),
              1,
            );
            booking.seats[newId] = newSeat;
          }
          const payments = bookingPayments(booking);
          const baggageByFlight = { ...payments.baggageByFlight };
          if (baggageByFlight[oldId]) {
            baggageByFlight[newId] =
              (baggageByFlight[newId] ?? 0) + baggageByFlight[oldId];
            delete baggageByFlight[oldId];
          }
          booking.baggage[newId] = booking.baggage[oldId] ?? 0;
          delete booking.baggage[oldId];
          booking.cabins[newId] = newCabin;
          delete booking.cabins[oldId];
          if (booking.upgrade_offer?.flight_id === oldId)
            delete booking.upgrade_offer;
          booking.fare_paid_cents = Math.max(
            0,
            payments.farePaidCents + due - refund,
          );
          booking.baggage_paid_cents = baggageByFlight;
          booking.upgrade_paid_cents = { ...payments.upgradeByFlight };
          booking.paid_cents += due - refund;
          booking.version++;
          oldStock[seatsLeft(oldCabin)]++;
          newStock[seatsLeft(newCabin)]--;
          oldStock.version++;
          newStock.version++;
          return {
            summary: `Flight changed to ${newFlight.number}; ${due ? `${usd(due)} simulated amount due` : `${usd(refund)} simulated refund`}. ${FICTION_NOTICE}`,
            data: bookingView(booking, inventory),
          };
        },
        stale: (approved) => {
          const from = approved.from as { fare_cents?: unknown };
          const to = approved.to as { fare_cents?: unknown; seat?: unknown };
          return (
            booking.version !== approved.booking_version ||
            oldStock.version !== approved.old_inventory_version ||
            newStock.version !== approved.new_inventory_version ||
            newStock[seatsLeft(newCabin)] < 1 ||
            farePriceCents(oldStock, booking.fare) !== from.fare_cents ||
            farePriceCents(newStock, booking.fare) !== to.fare_cents ||
            // Someone else took the approved seat in the meantime.
            (typeof to.seat === "string" &&
              !newStock.available_seats.includes(to.seat))
          );
        },
      });
    },
  );
}

const scopes = [
  "flights:search",
  "bookings:read",
  "profile:read",
  "preferences:write",
  "bookings:change",
];

/** What "How it works" shows, read from this definition and the seeded booking. */
function agentGuide(origin: string): AgentGuide {
  const elena = customers[0]!;
  const { booking } = elena;
  const offer = booking.upgrade_offer;
  const flight = flightSchedule.find((f) => f.id === offer.flight_id)!;
  const airport = (code: string) => ({
    code,
    city: airports.find((a) => a.code === code)?.city ?? code,
  });
  const fare = fareBrands[booking.fare];
  const day = new Date(
    `${flight.departure.slice(0, 10)}T12:00:00Z`,
  ).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
  return {
    discovery: northwind.discovery(origin, new URL(origin).host),
    paths: northwindPaths as unknown as AgentGuide["paths"],
    excluded: (northwind.excludedTasks?.(origin) ?? []).map((task) =>
      String(task.task),
    ),
    phone: PHONE,
    example: {
      ask: `Upgrade my ${flight.number} flight to Business.`,
      booking: booking.reference,
      passenger: booking.passenger.name,
      flight: flight.number,
      from: airport(flight.origin),
      to: airport(flight.destination),
      departs: `${day} · ${flight.departure.slice(11, 16)}`,
      fromCabin: fare.name,
      toCabin: fareBrands.AURORA.name,
      cents: offer.price_cents,
      refund: UPGRADE_REFUND_TERMS,
    },
  };
}

export const northwind = {
  name: "Northwind Air",
  readScope: "bookings:read",
  writeScope: "bookings:change",
  scopes,
  selectScopes: ({ requested, body }) => {
    const changeScopes = new Set(["preferences:write", "bookings:change"]);
    return requested.filter(
      (scope) => !changeScopes.has(scope) || body.write === "yes",
    );
  },
  requiredScopes: ({ path, method }) => {
    if (method === "GET" || method === "HEAD") {
      if (
        path === "/api/account/bookings" ||
        /^\/api\/account\/bookings\/[^/]+$/.test(path)
      )
        return ["bookings:read"];
      if (
        path === "/api/account/loyalty" ||
        path === "/api/account/preferences"
      )
        return ["profile:read"];
    }
    if (method === "POST") {
      if (path === "/api/account/bookings")
        return ["bookings:read", "bookings:change"];
      if (/^\/api\/account\/bookings\/[^/]+\/seat$/.test(path))
        return ["bookings:read", "preferences:write"];
      if (/^\/api\/account\/bookings\/[^/]+\/preferences$/.test(path))
        return ["bookings:read", "profile:read", "preferences:write"];
      if (
        /^\/api\/account\/bookings\/[^/]+\/(baggage|cancel|upgrade|change-flight)$/.test(
          path,
        )
      )
        return ["bookings:read", "bookings:change"];
    }
    // Fail closed: unmatched account routes never downgrade to a weaker scope.
    return [
      "bookings:read",
      "profile:read",
      "preferences:write",
      "bookings:change",
    ];
  },
  consent: consentPage,
  consentExpired: consentExpiredPage,
  persona: northwindPersona,
  defaultAccount: "elena",
  paths: northwindPaths,
  mount,
  agent: {
    name: "Northwind's automated travel desk",
    handoff: {
      text: `Nobody can join this fictional conversation. Call ${PHONE} (${PHONE_HOURS}).`,
      data: { handoff: "unavailable", phone: PHONE, hours: PHONE_HOURS },
    },
  },
  logo,
  discovery: (origin, domain) => ({
    protocol_version: "1.0",
    organization: {
      name: "Northwind Air",
      domain,
      logo_uri: logoUri(origin),
    },
    auth: {
      issuer: origin,
      scopes: {
        "flights:search":
          "Search fictional flights and fare dates. Search also works signed out; this scope carries no personal data.",
        "bookings:read":
          "Read upcoming trips, booking details, seats, bags and fare terms.",
        "profile:read":
          "Read loyalty tier, points, expiring points and passenger preferences.",
        "preferences:write":
          "Choose a standard seat or change meal and supported non-medical assistance preferences. Reversible while available; every change needs approval.",
        "bookings:change":
          "Add paid baggage, cancel, accept an upgrade or change a flight. These can be irreversible or financially consequential; every change needs exact approval.",
        ...browserSignInScope("Northwind"),
      },
      scope_hints: {
        "flights:search": { changes: "none", personal_data: false },
        "bookings:read": { changes: "none", personal_data: true },
        "profile:read": { changes: "none", personal_data: true },
        "preferences:write": { changes: "reversible", personal_data: true },
        "bookings:change": { changes: "irreversible", personal_data: true },
        ...browserSignInHint,
      },
    },
    apis: [
      {
        type: "openapi",
        url: `${origin}/openapi.json`,
        description:
          "Fictional flight search, status, booking lookup, account trips, loyalty, preferences and approval-gated booking changes",
      },
      {
        type: "mcp",
        url: `${origin}${MCP_PATH}`,
        description:
          "The same operations as MCP tools: flight search, status, booking lookup, trips, loyalty, preferences and approval-gated booking changes",
      },
    ],
    agent: {
      protocols: [
        {
          type: "poppy",
          endpoint: `${origin}/poppy/conversations`,
          description:
            'Northwind\'s deterministic travel desk: flight status, baggage/check-in/fare information, trip summaries and loyalty. Send {"request":"help"} for its structured requests.',
        },
      ],
    },
    web: { browser_session_endpoint: `${origin}/poppy/browser-session` },
    tasks: { endpoint: `${origin}/poppy/tasks` },
    extensions: { operations: [{ version: "3" }] },
  }),
  // §9.4: how to add checked bags and accept an upgrade offer.
  skills,
  excludedTasks: (origin) => [
    {
      task: "Decide whether a passenger is eligible for a visa or transit visa",
      alternative: {
        instructions:
          "Northwind Air cannot determine visa eligibility. Check the relevant fictional destination authority outside this demo.",
        references: [{ type: "web", url: `${origin}/for-agents` }],
      },
    },
    { task: "Guarantee entry at a border or destination" },
    { task: "Make a legal-name change on a booking" },
    {
      task: "Handle assistance that requires medical or document verification",
      alternative: {
        instructions: `The protocol supports only the listed non-medical preferences. Use the fictional phone desk at ${PHONE} for verification cases.`,
        references: [{ type: "web", url: `${origin}/` }],
      },
    },
    {
      task: "Verify passports, visas, medical certificates or identity documents",
    },
  ],
  landing: homePage,
  pages: {
    "/for-agents": (origin): string =>
      forAgentsPage(origin, mcpToolRowsHtml(northwind)),
    "/how-it-works": (origin) => howItWorksPage(origin, agentGuide(origin)),
  },
  pageHeaders,
  fontSources,
} satisfies CompanyDefinition<State>;
