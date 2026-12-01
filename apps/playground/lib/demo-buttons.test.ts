/**
 * End to end, in process: demo mode is buttons only. Every guided example
 * of every lab Company, pressed as its button at the real Companies, runs
 * its scripted plan, in each of the four languages of the agent's own
 * lines; the follow-ups its answers offer are buttons that run their own
 * plans; and anything typed that is no example gets Iris's guided reply,
 * on the page's route and on `/api/v1`, and sends nothing to any Company.
 * As in `two-companies.test.ts`, only the network is replaced.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
type App = {
  request: (url: string, init?: RequestInit) => Response | Promise<Response>;
};
const net = vi.hoisted(() => {
  vi.stubEnv("NODE_ENV", "development");
  vi.stubEnv("PAP_ALLOW_PRIVATE_NETWORK", "true");
  return {
    apps: {} as Record<string, App>,
    cookies: new Map<string, string>(),
    seen: [] as Array<{ origin: string; url: string; method: string }>,
  };
});
vi.mock("node:dns/promises", () => ({
  lookup: async () => [{ address: "127.0.0.1", family: 4 }],
}));
// The undici that pap-client's pinned fetch imports (it isn't the
// playground's own dependency).
const undici = await vi.hoisted(async () => {
  const { createRequire } = await import("node:module");
  const { fileURLToPath } = await import("node:url");
  return createRequire(
    fileURLToPath(new URL("../../../packages/pap-client/", import.meta.url)),
  ).resolve("undici");
});
vi.mock(undici, () => ({
  Agent: class {
    destroy() {}
  },
  fetch: async (
    url: URL | string,
    init: RequestInit & { dispatcher?: unknown },
  ) => {
    const { dispatcher, ...rest } = init;
    void dispatcher;
    const origin = new URL(String(url)).origin;
    net.seen.push({
      origin,
      url: String(url),
      method: String(rest.method ?? "GET"),
    });
    return net.apps[origin]!.request(String(url), rest);
  },
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      net.cookies.has(name) ? { value: net.cookies.get(name)! } : undefined,
    set: (name: string, value: string, options?: { maxAge?: number }) => {
      if (value && options?.maxAge !== 0) net.cookies.set(name, value);
      else net.cookies.delete(name);
    },
    delete: (name: string) => net.cookies.delete(name),
  }),
}));
import { createIdentity } from "@poppy-lab/pap-client";
import {
  DEMO_EXAMPLES,
  demoExampleAt,
  demoGuidedReply,
} from "@poppy-lab/pap-agent/demo-examples";
import type { Language } from "@poppy-lab/pap-agent/language";
import { say } from "@poppy-lab/pap-agent/lines";
import { loadRun, storage, visitorOf } from "@poppy-lab/pap-agent/runs";
import * as fernwick from "../../fernwick/src/test-harness";
import * as harborline from "../../harborline/src/test-harness";
import * as lantern from "../../lantern/src/test-harness";
import * as northwind from "../../northwind/src/test-harness";
import { juniperApp } from "../../juniper/src/test-app";
import { POST as discover } from "../app/api/discover/route";
import { POST as act } from "../app/api/account/route";
import { GET as callback } from "../app/api/account/callback/route";
import { POST as chat } from "../app/api/chat/route";
import { POST as v1 } from "../app/api/v1/[...path]/route";

const agent = "http://localhost:3000";
const origins: Record<string, string> = {
  juniper: "http://juniper.localhost:4100",
  lantern: lantern.origin,
  harborline: harborline.origin,
  northwind: northwind.origin,
  fernwick: fernwick.origin,
};
const LANGUAGES: Language[] = ["en", "es", "ca", "fr"];
let conversation = "";

const JUNIPER_NEXT = [
  "juniper.my-basket",
  "juniper.apples-to-2",
  "juniper.checkout-saturday",
  "juniper.my-orders",
  "juniper.my-deliveries",
];
/**
 * What each example sends to its Company, signed in as Elena with every
 * permission: the plan's reads, then the change it asks for. Asked by its
 * button, nothing else goes, whatever the conversation's language.
 */
const SENT: Record<string, string[]> = {
  "juniper.products": ["GET /api/products"],
  "juniper.delivery-days": ["GET /api/delivery"],
  "juniper.my-deliveries": ["GET /api/account/deliveries"],
  "juniper.my-orders": ["GET /api/account/orders"],
  "juniper.move-delivery": ["POST /api/account/delivery-change"],
  "juniper.show-orders": ["GET /api/account/orders"],
  "juniper.show-deliveries": ["GET /api/account/deliveries"],
  "juniper.my-basket": ["GET /api/account/basket"],
  "juniper.apples-to-2": ["POST /api/account/basket-change"],
  "juniper.checkout-saturday": ["POST /api/account/checkout"],
  "lantern.menu": ["GET /api/menu"],
  "lantern.slots": ["GET /api/delivery-slots"],
  "lantern.my-orders": ["GET /api/account/orders"],
  "lantern.matcha-and-sunday": [
    "GET /api/menu",
    "GET /api/account/orders",
    "GET /api/delivery-slots",
    "POST /api/account/orders/ord_LNB1001/changes",
  ],
  "lantern.show-orders": ["GET /api/account/orders"],
  "lantern.add-matcha": [
    "GET /api/menu",
    "GET /api/account/orders",
    "POST /api/account/orders/ord_LNB1001/changes",
  ],
  "lantern.add-pork-gyoza": [
    "GET /api/menu",
    "GET /api/account/orders",
    "POST /api/account/orders/ord_LNB1001/changes",
  ],
  "lantern.move-to-sunday": [
    "GET /api/menu",
    "GET /api/account/orders",
    "GET /api/delivery-slots",
    "POST /api/account/orders/ord_LNB1001/changes",
  ],
  "lantern.remove-pork-gyoza": ["GET /api/menu", "GET /api/account/orders"],
  // Iris's own list, from the tasks it read when it connected.
  "lantern.excluded-tasks": [],
  "lantern.feedback": ["POST /poppy/feedback"],
  "lantern.customer-service": ["POST /poppy/conversations"],
  "lantern.never-arrived": [
    "POST /poppy/conversations/{conversation}/messages",
    "POST /poppy/conversations/{conversation}/messages",
  ],
  "lantern.talk-to-someone": [
    "POST /poppy/conversations/{conversation}/handoff",
  ],
  "harborline.balances": ["GET /api/account/accounts"],
  "harborline.transactions": ["GET /api/account/transactions"],
  ...Object.fromEntries(
    ["500", "1000", "25"].map((amount) => [
      `harborline.transfer-${amount}`,
      ["GET /api/account/accounts", "POST /api/account/transfers"],
    ]),
  ),
  ...Object.fromEntries(
    ["125", "4500", "900", "4000", "5000", "6000"].map((amount) => [
      `harborline.beacon-${amount}`,
      [
        "GET /api/account/accounts",
        "GET /api/account/recipients",
        "POST /api/account/payments",
      ],
    ]),
  ),
  "harborline.old-landlord": [
    "GET /api/account/accounts",
    "GET /api/account/recipients",
  ],
  // Over the bank's own limit for one request: nothing is read or sent.
  "harborline.transfer-3000": [],
  "northwind.trips": ["GET /api/account/bookings"],
  "northwind.upgrade": [
    "GET /api/account/bookings",
    "POST /api/account/bookings/NW7K2P/upgrade",
  ],
  "northwind.upgrade-available": ["GET /api/account/bookings"],
  "northwind.upgrade-na118": [
    "GET /api/account/bookings",
    "POST /api/account/bookings/NW7K2P/upgrade",
  ],
  "northwind.add-bag": ["GET /api/account/bookings"],
  "northwind.bag-na402": [
    "GET /api/account/bookings",
    "POST /api/account/bookings/NW7K2P/baggage",
  ],
  "northwind.bag-na118": [
    "GET /api/account/bookings",
    "POST /api/account/bookings/NW7K2P/baggage",
  ],
  "northwind.three-bags": ["GET /api/account/bookings"],
  "northwind.bag-18-may": ["GET /api/account/bookings"],
  "northwind.upgrade-na999": ["GET /api/account/bookings"],
  "fernwick.ev-usage": ["GET /api/account/account"],
  "fernwick.bills": ["GET /api/account/bills"],
};
/** The examples a demo answer offers next, as buttons, by their IDs. */
const NEXT: Record<string, string[]> = {
  ...Object.fromEntries(
    [
      "products",
      "delivery-days",
      "my-deliveries",
      "my-orders",
      "move-delivery",
      "show-orders",
      "show-deliveries",
      "my-basket",
      "apples-to-2",
      "checkout-saturday",
    ].map((id) => [
      `juniper.${id}`,
      JUNIPER_NEXT.filter((next) => next !== `juniper.${id}`),
    ]),
  ),
  "harborline.old-landlord": ["harborline.beacon-900"],
  "harborline.transfer-3000": [
    "harborline.transfer-500",
    "harborline.transfer-1000",
  ],
  "northwind.add-bag": ["northwind.bag-na402", "northwind.bag-na118"],
  "northwind.bag-18-may": ["northwind.bag-na402", "northwind.bag-na118"],
};
const textOf = (id: string) => DEMO_EXAMPLES.find((e) => e.id === id)!.text;
/** The buttons for these examples, each run at the Company that offered it. */
const buttons = (ids: string[], company: string) =>
  ids.map((id) => ({
    label: textOf(id),
    answer: { message: textOf(id), company },
  }));

const post = async (
  handler: (r: Request) => Promise<Response>,
  path: string,
  body: unknown,
) => {
  const response = await handler(
    new Request(`${agent}${path}`, {
      method: "POST",
      headers: {
        origin: agent,
        "Content-Type": "application/json",
        ...(conversation ? { "X-Poppy-Conversation": conversation } : {}),
      },
      body: JSON.stringify(body),
    }),
  );
  return {
    status: response.status,
    conversation: response.headers.get("X-Poppy-Conversation"),
    data: await response.json(),
  };
};
/** `/api/v1`, as a client on the same site calls it. */
const api = async (path: string, body: unknown) => {
  const response = await v1(
    new Request(`${agent}/api/v1${path}`, {
      method: "POST",
      headers: { origin: agent, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
  return {
    status: response.status,
    data: (await response.json()) as {
      messages: Array<{
        from: string;
        text: string;
        company?: unknown;
        choices?: unknown[];
      }>;
    },
  };
};
/** What the Companies were sent since `from`: API and protocol requests. */
const sentSince = (from: number) =>
  net.seen
    .slice(from)
    .filter((r) => r.method !== "GET" || r.url.includes("/api/"))
    .map((r) =>
      `${r.method} ${new URL(r.url).pathname}`.replace(
        /cnv_[\w-]+/,
        "{conversation}",
      ),
    );

/** Elena on a Company's consent page, allowing everything it offers. */
async function consent(company: string, url: string) {
  const app = net.apps[company]!;
  const page = await app.request(url);
  expect(page.status).toBe(200);
  const html = await page.text();
  const cookie = page.headers
    .getSetCookie()
    .find((c) => c.includes("pap_consent_"))!
    .split(";")[0]!;
  const boxes = [
    ...html.matchAll(
      /type="checkbox"[^>]*name="([\w-]+)"[^>]*value="([^"]*)"/g,
    ),
  ].map((m) => [m[1]!, m[2]!]);
  const allowed = await app.request(`${company}/oauth/authorize`, {
    method: "POST",
    headers: {
      cookie,
      origin: company,
      "content-type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams([
      ["nonce", cookie.split("=")[1]!],
      ["decision", "approve"],
      ["account", "elena"],
      ...boxes,
    ]).toString(),
  });
  expect(allowed.status).toBe(302);
  return allowed.headers.get("location")!;
}
async function signIn(company: string) {
  const started = await post(act, "/api/account", {
    action: "signin",
    company,
    access: "write",
  });
  expect(started.status).toBe(200);
  const back = await consent(company, started.data.url);
  expect((await callback(new Request(back))).headers.get("Location")).toBe(
    "/playground/sign-in/done",
  );
}
const visitor = () =>
  visitorOf({
    get: (name) =>
      net.cookies.has(name) ? { value: net.cookies.get(name)! } : undefined,
    set: () => undefined,
  })!;
/** The conversation as stored. */
const held = async () => (await loadRun(visitor(), conversation))!;
/** A conversation whose User wrote in `language` before. */
async function speak(language: Language) {
  const { id, run, version } = await held();
  run.language = language;
  expect(await storage().put(visitor(), `run:${id}`, run, version)).toBe(true);
}
/** A new conversation with this Company, signed in as Elena. */
async function start(key: string, language: Language = "en") {
  conversation = "";
  const found = await post(discover, "/api/discover", { url: origins[key] });
  expect(found.status).toBe(200);
  conversation = found.conversation!;
  await speak(language);
  await signIn(origins[key]!);
}
/** Each Company's own app, fresh, as a new deployment starts it. */
async function companies() {
  const keys = await createIdentity();
  vi.stubEnv("POPPY_IDENTITY", JSON.stringify(keys));
  const fetchJson = async (url: string) =>
    url.endsWith("client.json")
      ? {
          client_id: lantern.client,
          client_name: "Iris",
          jwks_uri: `${agent}/agent/jwks.json`,
          redirect_uris: [lantern.redirect],
        }
      : { keys: [keys.publicKey] };
  await lantern.setup({ fetchJson });
  await harborline.setup({ fetchJson });
  await northwind.setup({ fetchJson });
  await fernwick.setup({ fetchJson });
  net.apps[origins.juniper!] = juniperApp({ fetchJson, portal: false }).app;
  net.apps[lantern.origin] = lantern.lab.app;
  net.apps[harborline.origin] = harborline.lab.app;
  net.apps[northwind.origin] = northwind.lab.app;
  net.apps[fernwick.origin] = fernwick.lab.app;
}
/** The chat takes 20 turns a minute on one isolate: time moves on. */
const later = () => vi.setSystemTime(Date.now() + 4000);
/**
 * Text the User typed that is no example: placeholders and strings of
 * random characters, never a request in words.
 */
function typed(count: number, seed: number) {
  let state = seed;
  const next = () => (state = (state * 1103515245 + 12345) % 2147483648);
  const alphabet = "abcdefghijklmnopqrstuvwxyzäéñçß0123456789 .,!?¿¡'’-$€";
  const random = Array.from({ length: count }, () =>
    Array.from(
      { length: 3 + (next() % 40) },
      () => alphabet[next() % alphabet.length],
    )
      .join("")
      .trim(),
  ).filter((text) => text.length > 0);
  return ["⟨placeholder⟩", "<message>", "lorem ipsum 42", ...random];
}

beforeAll(async () => {
  await companies();
  net.cookies.set("poppy_visitor", "d".repeat(43));
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
});
afterAll(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("Every guided example, by its button, at the lab's real Companies", () => {
  /** What each example's question said in English, to tell the others by. */
  const english: Record<string, string> = {};
  for (const language of LANGUAGES)
    for (const key of Object.keys(origins))
      it(`runs ${key}'s examples and follow-ups, in a conversation in ${language}`, async () => {
        // Every language starts from the Companies as they are seeded.
        if (key === "juniper") await companies();
        const company = origins[key]!;
        await start(key, language);
        for (const example of DEMO_EXAMPLES.filter(
          (e) => e.company === key && !e.with,
        )) {
          later();
          const from = net.seen.length;
          const turn = await post(chat, "/api/chat", {
            answer: { message: example.text },
            company,
            provider: "demo",
          });
          const at = `${example.id} (${language})`;
          expect(sentSince(from), at).toEqual(SENT[example.id]);
          if (example.id === "harborline.beacon-6000") {
            // More than the bank pays that recipient: it refuses, and
            // nothing waits.
            expect(turn.status, at).toBe(502);
            continue;
          }
          expect(turn.status, at).toBe(200);
          expect(turn.data, at).toMatchObject({
            mode: "demo",
            from: { origin: company },
            language,
          });
          expect(turn.data.text, at).toMatch(/^Protocol demo \(no LLM\)\. /);
          const question = turn.data.question as
            { text: string; choices?: Array<{ answer: object }> } | undefined;
          // The follow-ups are buttons, each sending its own example's
          // words, while the demo's answer is the last thing said.
          expect(turn.data.choices ?? [], at).toEqual(
            question ? [] : buttons(NEXT[example.id] ?? [], company),
          );
          for (const id of NEXT[example.id] ?? [])
            expect(demoExampleAt(textOf(id), key), at).toBeDefined();
          // A change waits for the User's own approval, and the Company's
          // invitation to talk for their answer: Iris asks, in the
          // conversation's language, with the buttons that decide it.
          if (question) {
            const decides =
              example.id === "lantern.never-arrived" ? "invitation" : "approve";
            expect(
              question.choices?.some((c) => decides in c.answer),
              at,
            ).toBe(true);
            if (language === "en") english[example.id] = question.text;
            else if (english[example.id])
              expect(question.text, at).not.toBe(english[example.id]);
          }
        }
      });

  it("runs a follow-up from the button under the demo's answer, and its plan alone", async () => {
    await companies();
    await start("northwind");
    later();
    const asked = await post(chat, "/api/chat", {
      answer: { message: "Add a bag." },
      company: northwind.origin,
      provider: "demo",
    });
    expect(asked.data.text).toBe(
      "Protocol demo (no LLM). Which flight should the bag go on? Your flights are NA 402 and NA 118.",
    );
    expect(asked.data.choices).toEqual(
      buttons(["northwind.bag-na402", "northwind.bag-na118"], northwind.origin),
    );
    // The page sends the button's answer as it came, naming no Company.
    later();
    const from = net.seen.length;
    const pressed = await post(chat, "/api/chat", {
      answer: asked.data.choices[1].answer,
      provider: "demo",
    });
    expect(pressed.status).toBe(200);
    expect(pressed.data.text).toContain(
      "asked to add 1 checked bag to NA 118 in booking NW7K2P",
    );
    expect(sentSince(from)).toEqual(SENT["northwind.bag-na118"]);
    // On /api/v1, the demo's answer carries the same buttons.
    later();
    const again = await api(`/conversations/${conversation}/answers`, {
      answer: { message: "Add a bag." },
    });
    expect(again.status).toBe(200);
    expect(again.data.messages.at(-1)).toMatchObject({
      from: "agent",
      choices: buttons(
        ["northwind.bag-na402", "northwind.bag-na118"],
        northwind.origin,
      ),
    });
  });
});

describe("Anything typed in demo mode that is no example", () => {
  /**
   * The guided reply with these Companies connected, each button at its
   * own, in the conversation's language (random characters can read as
   * one of the four).
   */
  const guided = async (keys: string[]) => ({
    text: say((await held()).run.language ?? "en", "demoGuided", {
      none: false,
    }),
    choices: demoGuidedReply(keys).examples.map((e) => ({
      label: e.text,
      answer: {
        message: e.text,
        ...(keys.includes(e.company) ? { company: origins[e.company] } : {}),
      },
    })),
  });
  const waiting = async () =>
    Object.keys((await held()).run.connections[0]?.operations ?? {}).length;

  beforeAll(async () => {
    await companies();
    await start("lantern");
  });

  for (const company of [undefined, lantern.origin])
    it(`gets the guided reply and prepares nothing on the page's route, ${company ? "with the Company chosen" : "with no Company chosen"}`, async () => {
      for (const message of typed(12, company ? 3 : 7)) {
        later();
        const from = net.seen.length;
        const before = await waiting();
        const turn = await post(chat, "/api/chat", {
          message,
          ...(company ? { company } : {}),
          provider: "demo",
        });
        expect(turn.status, message).toBe(200);
        expect(turn.data, message).toMatchObject({
          mode: "own",
          ...(await guided(["lantern"])),
        });
        expect(turn.data, message).not.toHaveProperty("from");
        expect(turn.data, message).not.toHaveProperty("question");
        expect(net.seen.length, message).toBe(from);
        expect(await waiting(), message).toBe(before);
      }
    });

  for (const company of [undefined, lantern.origin])
    it(`gets the guided reply and prepares nothing on /api/v1, ${company ? "with the Company chosen" : "with no Company chosen"}`, async () => {
      for (const text of typed(12, company ? 31 : 17)) {
        later();
        const from = net.seen.length;
        const before = await waiting();
        const said = await api(`/conversations/${conversation}/messages`, {
          text,
          ...(company ? { company } : {}),
        });
        expect(said.status, text).toBe(200);
        const answer = said.data.messages.at(-1)!;
        expect(answer, text).toMatchObject({
          from: "agent",
          ...(await guided(["lantern"])),
        });
        expect(answer, text).not.toHaveProperty("company");
        expect(net.seen.length, text).toBe(from);
        expect(await waiting(), text).toBe(before);
      }
    });

  it("gets the guided reply in a conversation with no Company, and connects none", async () => {
    conversation = "";
    const from = net.seen.length;
    for (const message of typed(6, 99)) {
      later();
      const turn = await post(chat, "/api/chat", {
        message,
        provider: "demo",
        companies: true,
      });
      expect(turn.status, message).toBe(200);
      conversation = turn.conversation ?? conversation;
      expect(turn.data, message).toMatchObject({
        mode: "own",
        ...(await guided([])),
      });
    }
    expect(net.seen.length).toBe(from);
    expect((await held()).run.connections).toEqual([]);
  });
});

describe("A demo button runs at the Company whose answer offered it", () => {
  const food = lantern.origin;
  const shop = origins.juniper!;
  type Button = {
    label: string;
    answer: { message: string; company?: string };
  };

  beforeAll(async () => {
    await companies();
    await start("juniper");
    later();
    // Demo mode reads no typed words: the catalog's button connects it.
    const connect = await post(chat, "/api/chat", {
      answer: { connect: food },
      provider: "demo",
      companies: true,
    });
    expect(connect.status).toBe(200);
    expect(connect.data.text).toMatch(/^I've connected Lantern Noodle Bar\./);
  });

  it("runs a follow-up at the Company that offered it, with no question which", async () => {
    later();
    const read = await post(chat, "/api/chat", {
      answer: { message: "What are your products?" },
      company: shop,
      provider: "demo",
    });
    const next = read.data.choices as Button[];
    expect(next.length).toBeGreaterThan(0);
    expect(next.map((c) => c.answer.company)).toEqual(next.map(() => shop));
    // "my orders" is an example at Lantern too, which is connected: the
    // button still names Juniper, whose answer offered it.
    const orders = next.find((c) => c.answer.message === "my orders")!;
    later();
    const from = net.seen.length;
    // The page sends a button's answer as it came, naming no Company.
    const pressed = await post(chat, "/api/chat", {
      answer: orders.answer,
      provider: "demo",
    });
    expect(pressed.status).toBe(200);
    expect(pressed.data.mode).toBe("demo");
    expect(pressed.data.from).toMatchObject({ origin: shop });
    expect(sentSince(from)).toEqual(SENT["juniper.my-orders"]);
    expect(net.seen.slice(from).map((r) => r.origin)).not.toContain(food);
  });

  it("gives the guided reply a button of its own for each Company an example's words are at", async () => {
    later();
    const reply = await post(chat, "/api/chat", {
      message: "⟨placeholder⟩",
      provider: "demo",
    });
    const offered = reply.data.choices as Button[];
    // No two buttons send the same answer or say the same.
    const answers = offered.map((c) => JSON.stringify(c.answer));
    expect(new Set(answers).size).toBe(answers.length);
    expect(new Set(offered.map((c) => c.label)).size).toBe(offered.length);
    const orders = offered.filter((c) => c.answer.message === "my orders");
    expect(orders).toEqual([
      {
        label: "my orders (Juniper Market)",
        answer: { message: "my orders", company: shop },
      },
      {
        label: "my orders (Lantern Noodle Bar)",
        answer: { message: "my orders", company: food },
      },
    ]);
    later();
    const pressed = await post(chat, "/api/chat", {
      answer: orders[1]!.answer,
      provider: "demo",
    });
    expect(pressed.data.from).toMatchObject({ origin: food });
    // On /api/v1, as it came.
    later();
    const answered = await api(`/conversations/${conversation}/answers`, {
      answer: orders[0]!.answer,
    });
    expect(answered.status).toBe(200);
    expect(answered.data.messages.at(-1)).toMatchObject({
      from: "agent",
      company: { origin: shop },
    });
  });

  it("refuses a button whose example isn't that Company's", async () => {
    const refused = await post(chat, "/api/chat", {
      answer: { message: "What’s on the menu?", company: shop },
      provider: "demo",
    });
    expect(refused.status).toBe(400);
  });
});

describe("The guided reply speaks the conversation's language", () => {
  for (const language of ["es", "ca", "fr"] as const)
    it(`in ${language}`, async () => {
      await start("lantern", language);
      later();
      const turn = await post(chat, "/api/chat", {
        message: "⟨placeholder⟩",
        provider: "demo",
      });
      expect(turn.data.language).toBe(language);
      expect(turn.data.text).toBe(say(language, "demoGuided", { none: false }));
      expect(turn.data.text).not.toBe(say("en", "demoGuided", { none: false }));
    });
});
