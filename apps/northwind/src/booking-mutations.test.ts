import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { dynamicFlightsFor } from "./dynamic-schedule.ts";
import { business, setup } from "./test-harness.ts";

const bookingsPath = "/api/account/bookings";

afterEach(() => vi.useRealTimers());
beforeEach(() => vi.setSystemTime(new Date("2027-05-01T12:00:00Z")));

async function signedClient() {
  const x = await setup();
  const token = (await x.sign("elena", true)).access_token;
  return {
    get: (path: string) => x.call(token, "GET", path),
    post: (
      path: string,
      body: Record<string, unknown>,
      approval?: { operation_id: string; revision: string },
    ) => x.call(token, "POST", path, body, approval),
  };
}

it("prices Aurora bookings and changes in Business, and requotes stale fare prices", async () => {
  const x = await signedClient();
  const [oldFlight, newFlight] = dynamicFlightsFor("PAU", "ALD", "2027-08-10");
  const book = { flight_id: oldFlight!.id, fare: "AURORA" };
  const offer = (await x.post(bookingsPath, book)).json().operation;
  expect(offer.terms.total_cents).toBe(oldFlight!.business_cents);
  const booked = await x.post(bookingsPath, book, offer);
  expect(booked.statusCode).toBe(200);

  const path = `${bookingsPath}/${booked.json().data.booking_reference}/change-flight`;
  const change = { old_flight_id: oldFlight!.id, new_flight_id: newFlight!.id };
  const proposed = (await x.post(path, change)).json().operation;
  expect(proposed.terms).toMatchObject({
    from: { fare_cents: oldFlight!.business_cents, cabin: "Business" },
    to: { fare_cents: newFlight!.business_cents, cabin: "Business" },
    amount_due_cents: newFlight!.business_cents - oldFlight!.business_cents,
  });
  // Price changes without a version bump must also invalidate the old terms.
  const repriced = (business().inventory[newFlight!.id]!.business_cents += 700);
  const stale = await x.post(path, change, proposed);
  expect(stale.statusCode).toBe(403);
  expect(stale.json().operation.terms.to.fare_cents).toBe(repriced);
  const changed = await x.post(path, change, stale.json().operation);
  expect(changed.statusCode).toBe(200);
  expect(changed.json().data.fare.paid_cents).toBe(repriced);
});

it("keeps cabin capacity when standard seats run out, without duplicate assignments or implicit replays", async () => {
  const x = await signedClient();
  const flight = dynamicFlightsFor("PAU", "ALD", "2027-08-10")[0]!;
  const seats = new Set<string>();
  const refs = new Set<string>();
  let lastRef = "";
  for (let i = 0; i < 22; i++) {
    const body = { flight_id: flight.id, fare: i < 18 ? "FLEX" : "AURORA" };
    const proposal = await x.post(bookingsPath, body);
    expect(proposal.statusCode).toBe(403);
    const op = proposal.json().operation;
    const result = await x.post(bookingsPath, body, op);
    expect(result.statusCode).toBe(200);
    const { data } = result.json();
    lastRef = data.booking_reference;
    refs.add(lastRef);
    expect(data.itinerary[0].seat).toBe(op.terms.seat);
    if (i < 14) {
      expect(op.terms.seat).toEqual(expect.any(String));
      seats.add(op.terms.seat);
    } else {
      expect(op.terms.seat).toBeNull();
      expect(op.summary).toContain("seat left unassigned");
    }
    if (i === 14)
      expect((await x.post(bookingsPath, body, op)).json()).toEqual(
        result.json(),
      );
  }
  expect(seats.size).toBe(14);
  expect(refs.size).toBe(22);
  const stock = () => business().inventory[flight.id]!;
  expect(stock()).toMatchObject({
    economy_available: 0,
    business_available: 0,
    available_seats: [],
  });
  for (const fare of ["FLEX", "AURORA"]) {
    const full = await x.post(bookingsPath, { flight_id: flight.id, fare });
    expect(full.statusCode).toBe(409);
    expect(full.json().error).toBe("cabin_sold_out");
  }
  const cancel = async (ref: string) => {
    const path = `${bookingsPath}/${ref}/cancel`;
    const proposal = await x.post(path, {});
    expect((await x.post(path, {}, proposal.json().operation)).statusCode).toBe(
      200,
    );
  };
  await cancel(lastRef);
  const requestedSeat = await x.post(bookingsPath, {
    flight_id: flight.id,
    fare: "AURORA",
    seat: "14A",
  });
  expect(requestedSeat.statusCode).toBe(409);
  expect(requestedSeat.json().error).toBe("seat_unavailable");
  expect(stock()).toMatchObject({ business_available: 1, available_seats: [] });
  await cancel([...refs][0]!);
  expect(stock()).toMatchObject({
    economy_available: 1,
    available_seats: ["12A"],
  });
  const status = await x.get(
    `/api/flights/status?${new URLSearchParams({ flight_number: flight.number, date: "2027-08-10" })}`,
  );
  expect(status.statusCode).toBe(200);
  expect(status.json().fares).toMatchObject([
    { fare_code: "SAVER", seats_left: 1 },
    { fare_code: "FLEX", seats_left: 1 },
    { fare_code: "AURORA", seats_left: 1 },
  ]);
  const again = await x.post(bookingsPath, {
    flight_id: flight.id,
    fare: "FLEX",
  });
  expect(again.statusCode).toBe(403);
  expect(again.json().operation.terms.seat).toBe("12A");
});

it("refuses whole-trip cancellation and past-leg mutations on approval, without blocking future legs", async () => {
  vi.setSystemTime(new Date("2027-05-18T12:19:00Z"));
  const x = await signedClient();
  const trip = `${bookingsPath}/NW7K2P`;
  const pastId = "flt_na402_20270518";
  const futureId = "flt_na118_20270518";
  const replacement = dynamicFlightsFor("PAU", "CDB", "2027-05-18")[0]!;
  const attempts = [
    ["cancel", {}],
    ["seat", { flight_id: pastId, seat: "14A" }],
    ["baggage", { flight_id: pastId, additional_pieces: 1 }],
    ["change-flight", { old_flight_id: pastId, new_flight_id: replacement.id }],
  ] as const;
  const approvals = [];
  for (const [action, body] of attempts) {
    const res = await x.post(`${trip}/${action}`, body);
    expect(res.statusCode).toBe(403);
    approvals.push(res.json().operation);
  }
  const original = structuredClone(business());
  vi.setSystemTime(new Date("2027-05-18T12:20:00Z"));
  for (const [index, [action, body]] of attempts.entries()) {
    const res = await x.post(`${trip}/${action}`, body, approvals[index]);
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe("flight_departed");
  }
  expect(business()).toEqual(original);
  const read = await x.get(trip);
  expect(read.statusCode).toBe(200);
  expect(read.json().itinerary.map((leg: { id: string }) => leg.id)).toEqual([
    pastId,
    futureId,
  ]);
  const seat = { flight_id: futureId, seat: "14A" };
  const offered = await x.post(`${trip}/seat`, seat);
  expect(offered.statusCode).toBe(403);
  expect(
    (await x.post(`${trip}/seat`, seat, offered.json().operation)).statusCode,
  ).toBe(200);
});

it("honors check-in closure for preferences on the remaining leg", async () => {
  // Elena's remaining segment departs at 17:10Z; online check-in closes at 15:55Z.
  vi.setSystemTime(new Date("2027-05-18T15:54:00Z"));
  const x = await signedClient();
  const trip = `${bookingsPath}/NW7K2P`;
  const preferences = { meal: "vegan", assistance: "none" };
  const pref = await x.post(`${trip}/preferences`, preferences);
  expect(pref.statusCode).toBe(403);
  vi.setSystemTime(new Date("2027-05-18T15:55:00Z"));
  const closed = await x.post(
    `${trip}/preferences`,
    preferences,
    pref.json().operation,
  );
  expect(closed.statusCode).toBe(409);
  expect(closed.json().error).toBe("check_in_closed");
});

it("refuses pending upgrades, new bookings, Aurora cancellation and replacement at departure", async () => {
  vi.setSystemTime(new Date("2027-05-18T17:09:00Z"));
  const x = await signedClient();
  const trip = `${bookingsPath}/NW7K2P`;
  const upgrade = { offer_id: "upg_elena_1" };
  const offered = await x.post(`${trip}/upgrade`, upgrade);
  expect(offered.statusCode).toBe(403);
  const book = { flight_id: "flt_na118_20270518", fare: "AURORA" };
  const quote = (await x.post(bookingsPath, book)).json().operation;
  const booked = await x.post(bookingsPath, book, quote);
  expect(booked.statusCode).toBe(200);
  const cancel = `${bookingsPath}/${booked.json().data.booking_reference}/cancel`;
  const cancellation = await x.post(cancel, {});
  expect(cancellation.statusCode).toBe(403);
  expect(cancellation.json().operation.terms.refund_cents).toBe(
    quote.terms.total_cents,
  );
  const pendingBooking = await x.post(bookingsPath, book);
  expect(pendingBooking.statusCode).toBe(403);

  const future = dynamicFlightsFor("CDB", "NTH", "2027-05-19")[0]!;
  const later = { ...book, flight_id: future.id };
  const futureQuote = (await x.post(bookingsPath, later)).json().operation;
  const futureBooking = await x.post(bookingsPath, later, futureQuote);
  expect(futureBooking.statusCode).toBe(200);
  const changePath = `${bookingsPath}/${futureBooking.json().data.booking_reference}/change-flight`;
  const change = { old_flight_id: future.id, new_flight_id: book.flight_id };
  const pendingChange = await x.post(changePath, change);
  expect(pendingChange.statusCode).toBe(403);

  vi.setSystemTime(new Date("2027-05-18T17:10:00Z"));
  for (const [path, body, op] of [
    [`${trip}/upgrade`, upgrade, offered.json().operation],
    [cancel, {}, cancellation.json().operation],
    [bookingsPath, book, pendingBooking.json().operation],
  ] as const) {
    const expired = await x.post(path, body, op);
    expect(expired.statusCode).toBe(409);
    expect(expired.json().error).toBe("flight_departed");
  }
  const changeExpired = await x.post(
    changePath,
    change,
    pendingChange.json().operation,
  );
  expect(changeExpired.statusCode).toBe(409);
  expect(changeExpired.json().error).toBe("replacement_flight_unavailable");
});
