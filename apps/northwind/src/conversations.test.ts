import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { business, inject, setup } from "./test-harness.ts";

beforeEach(() => vi.setSystemTime(new Date("2027-05-01T12:00:00Z")));
afterEach(() => vi.useRealTimers());

const BASE = "/poppy/conversations";
let sequence = 0;
const message = (data: Record<string, unknown>) => ({
  id: `req_northwind_${++sequence}`,
  message: { author: { type: "agent" }, data },
});
type Event = {
  type: string;
  scope?: string;
  message?: {
    role: string;
    text?: string;
    data?: Record<string, unknown>;
    author: { name?: string };
  };
};
type Read = { conversation_id: string; events: Event[]; cursor: string };

it("advertises and answers deterministic signed-out travel desk requests", async () => {
  const x = await setup();
  const discovery = (await inject("/.well-known/poppy.json")).json();
  expect(discovery.agent.protocols[0]).toMatchObject({
    type: "poppy",
    endpoint: "http://northwind.localhost:4400/poppy/conversations",
  });
  const started = await x.call(
    "",
    "POST",
    `${BASE}?wait=0`,
    message({
      request: "flight_status",
      flight_number: "NA 512",
      date: "2027-06-14",
    }),
  );
  expect(started.statusCode).toBe(201);
  const read = started.json() as Read;
  const reply = read.events.find(
    (event) => event.message?.role === "company",
  )!.message!;
  expect(reply.author.name).toBe("Northwind's automated travel desk");
  expect(reply.data?.flight).toMatchObject({ status: "delayed", gate: "E04" });
});

it("answers dynamic flight status with the same flight as HTTP", async () => {
  const x = await setup();
  const date = "2027-08-10";
  const query = { flight_number: "na 626", date };
  const response = await x.call(
    "",
    "POST",
    `${BASE}?wait=0`,
    message({ request: "flight_status", ...query }),
  );
  expect(response.statusCode).toBe(201);
  const read = response.json() as Read;
  const reply = read.events.find(
    (event) => event.message?.role === "company",
  )?.message;
  const http = await x.call(
    "",
    "GET",
    `/api/flights/status?${new URLSearchParams(query)}`,
  );
  expect(http.statusCode).toBe(200);
  expect(reply?.data?.flight).toMatchObject({
    id: "flt_dyn_PAU_ALD_20270810_2",
    status: "scheduled",
  });
  expect(reply?.data?.flight).toEqual(http.json());
});

it("refuses a travel information topic that is only an inherited object key", async () => {
  const x = await setup();
  for (const topic of ["constructor", "toString", "__proto__"]) {
    const read = (
      await x.call(
        "",
        "POST",
        `${BASE}?wait=0`,
        message({ request: "travel_information", topic }),
      )
    ).json() as Read;
    const reply = read.events.find(
      (event) => event.message?.role === "company",
    )?.message;
    expect(reply).toMatchObject({
      text: "Choose baggage, check_in or fares.",
      data: { error: "unknown_topic" },
    });
  }
  const known = (
    await x.call(
      "",
      "POST",
      `${BASE}?wait=0`,
      message({ request: "travel_information", topic: "check_in" }),
    )
  ).json() as Read;
  expect(
    known.events.find((event) => event.message?.role === "company")?.message,
  ).toMatchObject({ text: "Check-in", data: { topic: "check_in" } });
});

it("uses authorization events for booking and loyalty scopes", async () => {
  const x = await setup();
  const started = (
    await x.call(
      "",
      "POST",
      `${BASE}?wait=0`,
      message({ request: "trip_summary" }),
    )
  ).json() as Read;
  expect(started.events.at(-1)).toMatchObject({
    type: "authorization",
    scope: "bookings:read",
  });
  expect(started.events.at(-2)!.message).toMatchObject({
    text: "That needs your fictional Northwind account. Sign in with the listed read permission, then send the request again.",
    data: { error: "sign_in_required", scopes: ["bookings:read"] },
  });
  // Signed in without the scope: what is missing, not a sign-in.
  const bookings = await x.sign("robin", false, "bookings:read");
  const loyalty = (
    await x.call(
      bookings.access_token,
      "POST",
      `${BASE}?wait=0`,
      message({ request: "loyalty_summary" }),
    )
  ).json() as Read;
  expect(loyalty.events.at(-2)!.message).toMatchObject({
    text: "You're signed in, but you haven't allowed this agent to see your loyalty points and preferences. Allow it from your agent, then send the request again.",
    data: { error: "insufficient_scope", scopes: ["profile:read"] },
  });
  expect(loyalty.events.at(-1)).toMatchObject({
    type: "authorization",
    scope: "profile:read",
  });
  const read = await x.sign("robin", false);
  const continued = (
    await x.call(
      read.access_token,
      "POST",
      `${BASE}/${started.conversation_id}/messages?wait=0&cursor=${started.cursor}`,
      message({ request: "trip_summary" }),
    )
  ).json() as Read;
  const reply = continued.events.find(
    (event) => event.message?.role === "company",
  )!.message!;
  expect(reply.data?.booking).toMatchObject({ booking_reference: "NW4D8R" });
  expect(JSON.stringify(reply.data)).toContain("no real ticket is sold");
});

it("answers trip_summary with the earliest remaining departure and handles no upcoming trips", async () => {
  vi.setSystemTime(new Date("2027-05-18T14:00:00Z"));
  const x = await setup();
  const { access_token: token } = await x.sign("elena", false);
  const list = "/api/account/bookings";
  await x.call(token, "GET", list);
  const bookings = business().bookings.elena!;
  const original = bookings[0]!;
  bookings.push(
    { ...original, reference: "NWC111", flight_ids: ["flt_na402_20270518"] },
    {
      ...original,
      reference: "NWC222",
      status: "cancelled",
      flight_ids: ["flt_dyn_ALD_PAU_20270518_1"],
    },
    {
      ...original,
      reference: "NWC333",
      flight_ids: ["flt_dyn_ALD_PAU_20270518_1"],
    },
  );
  const trips = await x.call(token, "GET", list);
  expect(trips.statusCode).toBe(200);
  expect(
    trips
      .json()
      .trips.map(
        (trip: { booking_reference: string }) => trip.booking_reference,
      ),
  ).toEqual(["NWC333", "NW7K2P"]);
  const ask = async (access: string) => {
    const response = await x.call(
      access,
      "POST",
      `${BASE}?wait=0`,
      message({ request: "trip_summary" }),
    );
    expect(response.statusCode).toBe(201);
    return (response.json() as Read).events.find(
      (event) => event.message?.role === "company",
    )?.message;
  };
  expect((await ask(token))?.data?.booking).toEqual(trips.json().trips[0]);
  const historical = await x.call(token, "GET", `${list}/NWC111`);
  expect(historical.statusCode).toBe(200);
  expect(historical.json().itinerary[0].id).toBe("flt_na402_20270518");

  vi.setSystemTime(new Date("2027-05-18T17:10:00Z"));
  const { access_token: laterToken } = await x.sign("elena", false);
  expect((await x.call(laterToken, "GET", list)).json()).toEqual({ trips: [] });
  expect(await ask(laterToken)).toMatchObject({
    text: "You have no upcoming fictional trips.",
    data: { booking: null },
  });
});

it("hands off to a fictional phone desk and closes", async () => {
  const x = await setup();
  const started = (
    await x.call("", "POST", BASE, message({ request: "help" }))
  ).json() as { conversation_id: string };
  const handoff = await x.call(
    "",
    "POST",
    `${BASE}/${started.conversation_id}/handoff?wait=0`,
    { id: `req_northwind_${++sequence}` },
  );
  expect(handoff.statusCode).toBe(202);
  expect(handoff.body).toContain("+1 555-0168");
  const closed = await x.call(
    "",
    "POST",
    `${BASE}/${started.conversation_id}/close`,
    { id: `req_northwind_${++sequence}` },
  );
  expect(closed.statusCode).toBe(202);
});
