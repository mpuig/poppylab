import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { dynamicFlightsFor } from "./dynamic-schedule.ts";
import { business, setup } from "./test-harness.ts";

vi.mock("./data.ts", async (importOriginal) => {
  const data = await importOriginal<typeof import("./data.ts")>();
  const first = data.flightSchedule[0];
  return {
    ...data,
    flightSchedule: [
      ...data.flightSchedule,
      // Both arrive at 11:25 local, but only one leaves 45 minutes to
      // connect to NA 118 at 13:10-04:00 when the offsets are applied.
      {
        ...first,
        id: "flt_test_exact_connection",
        arrival: "2027-05-18T11:25:00-05:00",
      },
      {
        ...first,
        id: "flt_test_short_connection",
        arrival: "2027-05-18T11:25:01-05:00",
      },
    ],
  };
});

const tripPath = "/api/account/bookings/NW7K2P";
const firstLeg = "flt_na402_20270518";
const lastLeg = "flt_na118_20270518";

beforeEach(() => vi.setSystemTime(new Date("2027-05-01T12:00:00Z")));
afterEach(() => vi.useRealTimers());

async function signedTrip() {
  const x = await setup();
  const token = (await x.sign("elena", true)).access_token;
  const get = () => x.call(token, "GET", tripPath);
  expect((await get()).statusCode).toBe(200);
  return {
    get,
    change: (
      oldId: string,
      newId: string,
      approval?: { operation_id: string; revision: string },
    ) =>
      x.call(
        token,
        "POST",
        `${tripPath}/change-flight`,
        { old_flight_id: oldId, new_flight_id: newId },
        approval,
      ),
  };
}

it.each([
  ["first", firstLeg, "PAU", "CDB", "2027-05-19"],
  ["last", lastLeg, "CDB", "NTH", "2027-05-18"],
])(
  "rejects an overlapping or out-of-order %s leg before proposing",
  async (_, oldId, origin, destination, date) => {
    const trip = await signedTrip();
    const [replacement] = dynamicFlightsFor(origin, destination, date);
    const before = structuredClone(business());
    const rejected = await trip.change(oldId, replacement!.id);
    expect(rejected.statusCode).toBe(409);
    expect(rejected.json()).toEqual({ error: "invalid_itinerary_connection" });
    expect(business()).toEqual(before);
  },
);

it("rejects a disconnected pair even if neither leg is being replaced", async () => {
  const trip = await signedTrip();
  const [replacement] = dynamicFlightsFor("PAU", "CDB", "2027-05-18");
  const [disconnected] = dynamicFlightsFor("CDB", "NTH", "2027-05-19");
  business().bookings.elena![0]!.flight_ids.push(disconnected!.id);
  const before = structuredClone(business());
  const rejected = await trip.change(firstLeg, replacement!.id);
  expect(rejected.statusCode).toBe(409);
  expect(rejected.json()).toEqual({ error: "invalid_itinerary_connection" });
  expect(business()).toEqual(before);
});

it("accepts exactly 45 elapsed minutes but rejects one second less", async () => {
  const trip = await signedTrip();
  const before = structuredClone(business());
  const short = await trip.change(firstLeg, "flt_test_short_connection");
  expect(short.statusCode).toBe(409);
  expect(short.json()).toEqual({ error: "invalid_itinerary_connection" });
  expect(business()).toEqual(before);

  const exact = "flt_test_exact_connection";
  const proposal = await trip.change(firstLeg, exact);
  expect(proposal.statusCode).toBe(403);
  expect(proposal.json().error).toBe("approval_required");
  const approved = await trip.change(
    firstLeg,
    exact,
    proposal.json().operation,
  );
  expect(approved.statusCode).toBe(200);
  expect(approved.json().data.itinerary).toMatchObject([
    { id: exact },
    { id: lastLeg },
  ]);
});

it("rechecks connections on approval even when the booking version is unchanged", async () => {
  const trip = await signedTrip();
  const [replacement] = dynamicFlightsFor("PAU", "CDB", "2027-05-18");
  const proposal = await trip.change(firstLeg, replacement!.id);
  expect(proposal.statusCode).toBe(403);
  const [overlap] = dynamicFlightsFor("CDB", "NTH", "2027-05-18");
  business().bookings.elena![0]!.flight_ids[1] = overlap!.id;
  const before = structuredClone(business());

  const rejected = await trip.change(
    firstLeg,
    replacement!.id,
    proposal.json().operation,
  );
  expect(rejected.statusCode).toBe(409);
  expect(rejected.json()).toEqual({ error: "invalid_itinerary_connection" });
  expect(business()).toEqual(before);
});

it("approves a valid replacement for the last leg after the first leg has landed", async () => {
  vi.setSystemTime(new Date("2027-05-18T15:06:00Z"));
  const trip = await signedTrip();
  const [, replacement] = dynamicFlightsFor("CDB", "NTH", "2027-05-18");
  const proposal = await trip.change(lastLeg, replacement!.id);
  expect(proposal.statusCode).toBe(403);
  const approved = await trip.change(
    lastLeg,
    replacement!.id,
    proposal.json().operation,
  );
  expect(approved.statusCode).toBe(200);
  expect((await trip.get()).json().itinerary).toMatchObject([
    { id: firstLeg },
    { id: replacement!.id },
  ]);
});
