import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { business, setup } from "./test-harness.ts";

type Quote = { date: string; from_cents: number; flight_id: string };

beforeEach(() => vi.setSystemTime(new Date("2027-05-01T12:00:00Z")));
afterEach(() => vi.useRealTimers());

async function flightQueries() {
  const x = await setup();
  const get = async (path: string) => {
    const response = await x.call("", "GET", `/api/flights/${path}`);
    expect(response.statusCode).toBe(200);
    return response.json();
  };
  return {
    get,
    quotes: async (query: string): Promise<Quote[]> =>
      (await get(`cheapest-dates?${query}`)).dates,
  };
}

it("limits cheapest-dates without a month to the next 30 dates without creating inventory", async () => {
  const { get, quotes } = await flightQueries();
  const route = "origin=PAU&destination=SMR";
  await get(`search?${route}&date=2027-05-02`);
  await get(`search?${route}&date=2027-05-31`);
  const { inventory } = business();
  inventory.flt_na274_20270603!.economy_cents = 1000;
  inventory.flt_dyn_PAU_SMR_20270502_1!.economy_cents = 2000;
  inventory.flt_dyn_PAU_SMR_20270531_1!.economy_cents = 2000;
  const before = Object.keys(inventory);
  const dates = await quotes(route);
  expect(dates).toHaveLength(12);
  expect(dates.slice(0, 2).map(({ date }) => date)).toEqual([
    "2027-05-02",
    "2027-05-31",
  ]);
  for (const quote of dates) {
    expect(quote.date >= "2027-05-02" && quote.date <= "2027-05-31").toBe(true);
  }
  expect(Object.keys(business().inventory)).toEqual(before);
});

it("uses live cabin inventory, skips departed and cancelled flights, and does not replace a sold-out seeded day", async () => {
  vi.setSystemTime(new Date("2027-06-03T13:45:00Z"));
  const { get, quotes } = await flightQueries();
  const route = "origin=PAU&destination=SMR";
  const search = await get(`search?${route}&date=2027-06-04`);
  const [early, late] = search.itineraries.map(
    (trip: { segments: { id: string }[] }) => trip.segments[0]!.id,
  ) as [string, string];
  const { inventory } = business();
  inventory.flt_na274_20270603!.economy_cents = 1000; // Departs exactly at the test clock.
  Object.assign(inventory.flt_na278_20270603!, {
    economy_available: 0,
    business_cents: 12000,
  });
  Object.assign(inventory[early]!, {
    status: "cancelled",
    economy_cents: 1000,
  });
  Object.assign(inventory[late]!, {
    economy_cents: 22000,
    business_cents: 13000,
  });
  const query = `${route}&month=2027-06`;
  const dates = await quotes(query);
  expect(dates.slice(0, 2)).toMatchObject([
    { date: "2027-06-03", from_cents: 12000, flight_id: "flt_na278_20270603" },
    { date: "2027-06-04", from_cents: 13000, flight_id: late },
  ]);
  expect(dates.every((quote) => quote.date >= "2027-06-03")).toBe(true);
  business().inventory.flt_na278_20270603!.business_available = 0;
  expect(
    (await quotes(query)).some((quote) => quote.date === "2027-06-03"),
  ).toBe(false);
});

it("keeps the seeded connection in search but does not quote it as a bookable direct flight", async () => {
  vi.setSystemTime(new Date("2027-05-18T10:00:00Z"));
  const { get, quotes } = await flightQueries();
  const route = "origin=PAU&destination=NTH";
  const search = await get(`search?${route}&date=2027-05-18`);
  expect(search.itineraries).toHaveLength(1);
  expect(search.itineraries[0].segments).toHaveLength(2);
  const { inventory } = business();
  inventory.flt_na402_20270518!.economy_cents = 1000;
  inventory.flt_na118_20270518!.economy_cents = 1000;
  const dates = await quotes(`${route}&month=2027-05`);
  expect(dates).toHaveLength(12);
  expect(dates.every((quote) => quote.date > "2027-05-18")).toBe(true);
});
