import { describe, expect, it } from "vitest";
import { dynamicFlightsFor, resolveFlight } from "./dynamic-schedule.ts";
import { setup } from "./test-harness.ts";

describe("Northwind dynamic schedule, airports & booking creation", () => {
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
    const flight = dynamicFlightsFor("PAU", "ALD", "2027-08-10")[0]!;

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
});
