import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dynamicFlightsFor, resolveFlight } from "./dynamic-schedule.ts";
import { setup } from "./test-harness.ts";

describe("Northwind dynamic schedule, airports & booking creation", () => {
  beforeEach(() => vi.setSystemTime(new Date("2027-05-01T12:00:00Z")));
  afterEach(() => vi.useRealTimers());

  it("lists all airports and schedule coverage at /api/airports", async () => {
    const x = await setup();
    const res = await x.call("", "GET", "/api/airports");
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      airports: Array<{ code: string; city: string }>;
      schedule_window: string;
    };
    expect(body.airports).toHaveLength(5);
    expect(body.airports.map((a) => a.code)).toContain("SMR");
    expect(body.schedule_window).toContain("12 months");
  });

  it("generates deterministic flights for any airport pair on any bookable date", async () => {
    const x = await setup();
    const flights = dynamicFlightsFor("SMR", "ALD", "2027-07-15");
    expect(flights).toHaveLength(2);
    expect(resolveFlight(flights[0]!.id)).toEqual(flights[0]);

    const res = await x.call(
      "",
      "GET",
      "/api/flights/search?origin=SMR&destination=ALD&date=2027-07-15",
    );
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      itineraries: Array<{
        segments: Array<{ id: string }>;
        from_cents: number;
      }>;
    };
    expect(body.itineraries).toHaveLength(2);
    expect(body.itineraries[0]?.segments[0]?.id).toBe(flights[0]!.id);
  });

  it.each([
    [
      "PAU",
      "CDB",
      153,
      "2027-12-31T18:48:00-04:00",
      "2027-12-31T22:48:00.000Z",
    ],
    [
      "PAU",
      "ALD",
      237,
      "2027-12-31T18:27:00-06:00",
      "2028-01-01T00:27:00.000Z",
    ],
    [
      "ALD",
      "PAU",
      237,
      "2027-12-31T23:27:00-04:00",
      "2028-01-01T03:27:00.000Z",
    ],
  ])(
    "keeps elapsed duration from %s to %s across offsets and UTC midnight",
    (origin, destination, minutes, local, utc) => {
      const flight = dynamicFlightsFor(origin, destination, "2027-12-31")[1]!;
      expect(new Date(flight.departure).toISOString()).toMatch(/^2027-12-31T/);
      expect(flight.arrival).toBe(local);
      expect(new Date(flight.arrival).toISOString()).toBe(utc);
      expect(Date.parse(flight.arrival) - Date.parse(flight.departure)).toBe(
        minutes * 60_000,
      );
    },
  );

  it("returns cheapest dates even when month is omitted", async () => {
    const x = await setup();
    const res = await x.call(
      "",
      "GET",
      "/api/flights/cheapest-dates?origin=PAU&destination=ALD",
    );
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      dates: Array<{ date: string; from_cents: number; flight_id: string }>;
    };
    expect(body.dates.length).toBeGreaterThan(0);
    expect(body.dates[0]!.from_cents).toBeGreaterThan(0);
  });

  it("creates a new booking on a dynamic flight through Operations v3 approval", async () => {
    const x = await setup();
    const token = (await x.sign("elena", true, "bookings:read bookings:change"))
      .access_token;
    const date = "2027-08-10";
    const flight = dynamicFlightsFor("PAU", "ALD", date)[0]!;
    const statusPath = `/api/flights/status?${new URLSearchParams({ flight_number: flight.number.toLowerCase(), date })}`;
    // Status does not depend on visiting search or creating a booking first.
    const status = await x.call("", "GET", statusPath);
    expect(status.statusCode).toBe(200);
    const search = await x.call(
      "",
      "GET",
      `/api/flights/search?origin=PAU&destination=ALD&date=${date}`,
    );
    expect(search.json().itineraries[0].segments[0]).toEqual(status.json());

    const proposed = await x.call(token, "POST", "/api/account/bookings", {
      flight_id: flight.id,
      fare: "FLEX",
      seat: "14A",
    });
    expect(proposed.statusCode).toBe(403);
    const pBody = proposed.json();
    expect(pBody.error).toBe("approval_required");
    expect(pBody.operation.terms.flight_id).toBe(flight.id);
    expect(pBody.operation.terms.seat).toBe("14A");

    const approved = await x.call(
      token,
      "POST",
      "/api/account/bookings",
      { flight_id: flight.id, fare: "FLEX", seat: "14A" },
      {
        operation_id: pBody.operation.operation_id,
        revision: pBody.operation.revision,
      },
    );
    expect(approved.statusCode).toBe(200);
    const created = approved.json().data;
    expect(created.booking_reference).toMatch(/^NW[A-Z0-9]{4}$/);
    expect(created.itinerary[0].id).toBe(flight.id);
    expect(created.itinerary[0].seat).toBe("14A");
    const bookedStatus = (await x.call("", "GET", statusPath)).json();
    expect(created.itinerary[0]).toMatchObject(bookedStatus);
    expect(bookedStatus.inventory_version).toBe(
      status.json().inventory_version + 1,
    );

    const trips = (
      await x.call(token, "GET", "/api/account/bookings")
    ).json() as {
      trips: Array<{ booking_reference: string }>;
    };
    expect(
      trips.trips.some(
        (b) => b.booking_reference === created.booking_reference,
      ),
    ).toBe(true);
  });

  it("resolves booked dynamic IDs after the window rolls without reopening them for sale or replacement", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2028-02-29T00:00:00Z"));
      const x = await setup();
      const sign = async () =>
        (await x.sign("elena", true, "bookings:read bookings:change"))
          .access_token;
      const token = await sign();
      const date = "2028-02-29";
      const [flight, replacement] = dynamicFlightsFor("PAU", "ALD", date);
      const payload = { flight_id: flight!.id, fare: "FLEX" };
      const bookPath = "/api/account/bookings";
      const proposed = await x.call(token, "POST", bookPath, payload);
      expect(proposed.statusCode).toBe(403);
      const { operation_id, revision } = proposed.json().operation;
      const confirmed = await x.call(token, "POST", bookPath, payload, {
        operation_id,
        revision,
      });
      expect(confirmed.statusCode).toBe(200);
      const bookingPath = `${bookPath}/${confirmed.json().data.booking_reference}`;
      const changePath = `${bookingPath}/change-flight`;
      const changeTo = (newId: string) => ({
        old_flight_id: flight!.id,
        new_flight_id: newId,
      });
      vi.setSystemTime(new Date("2028-03-01T00:01:00Z"));
      const later = await setup({ store: x.store });
      const search = await later.call(
        "",
        "GET",
        `/api/flights/search?origin=PAU&destination=ALD&date=${date}`,
      );
      expect(search.json().itineraries).toEqual([]);
      expect(resolveFlight(flight!.id)).toEqual(flight);
      const freshToken = (await later.sign("elena", true)).access_token;
      const booking = await later.call(freshToken, "GET", bookingPath);
      expect(booking.statusCode).toBe(200);
      expect(booking.json().itinerary[0]).toMatchObject({
        id: flight!.id,
        departure: flight!.departure,
        arrival: flight!.arrival,
      });
      for (const id of [
        flight!.id,
        replacement!.id,
        "flt_dyn_PAU_ALD_20280230_1",
        "flt_dyn_PAU_ALD_20300301_1",
      ]) {
        const newBooking = await later.call(freshToken, "POST", bookPath, {
          ...payload,
          flight_id: id,
        });
        expect(newBooking.statusCode).toBe(404);
        expect(newBooking.json()).toEqual({ error: "flight_not_found" });
      }
      expect(resolveFlight("flt_dyn_PAU_ALD_20280230_1")).toBeUndefined();
      const pastChange = await later.call(
        freshToken,
        "POST",
        changePath,
        changeTo("flt_dyn_PAU_ALD_20280302_1"),
      );
      expect(pastChange.statusCode).toBe(409);
      expect(pastChange.json()).toEqual({ error: "flight_departed" });

      // The departed flight is still readable, but not a replacement for an upcoming trip.
      const futurePayload = {
        ...payload,
        flight_id: "flt_dyn_PAU_ALD_20280302_1",
      };
      const offer = await later.call(
        freshToken,
        "POST",
        bookPath,
        futurePayload,
      );
      const future = await later.call(
        freshToken,
        "POST",
        bookPath,
        futurePayload,
        offer.json().operation,
      );
      expect(future.statusCode).toBe(200);
      const pastReplacement = await later.call(
        freshToken,
        "POST",
        `${bookPath}/${future.json().data.booking_reference}/change-flight`,
        { old_flight_id: futurePayload.flight_id, new_flight_id: flight!.id },
      );
      expect(pastReplacement.statusCode).toBe(409);
      expect(pastReplacement.json()).toEqual({
        error: "replacement_flight_unavailable",
      });
    } finally {
      vi.useRealTimers();
    }
  });
});
