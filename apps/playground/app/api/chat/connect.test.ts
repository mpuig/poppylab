/**
 * The agent's own commands about the conversation's Companies, as the
 * reading of the User's message finds them (`message-reading.ts`):
 * connect, remove, sign in, sign out, change permission and access. The
 * code guards what it does with them: a removal, a sign-out, change
 * permission and access only ever open their question; a Company is
 * connected only when its exact name, or an address the User typed, is in
 * their message, and offered otherwise. And which Company a message is
 * for. The real runtime; only the network, discovery and the models are
 * replaced: the reading, the routing question and the turn's model are
 * scripted, and the messages are placeholders, so the scripted answers
 * decide and never the words.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const transport = vi.hoisted(() =>
  vi.fn<(url: string, init?: RequestInit) => Promise<unknown>>(),
);
const discover = vi.hoisted(() => vi.fn());
const model = vi.hoisted(() => vi.fn());
/**
 * The reading of the User's message (`message-reading.ts`), scripted: by
 * default it keeps the conversation's language and reads nothing else.
 */
const read = vi.hoisted(() =>
  vi.fn(
    async (_provider: string, question: { system: string; prompt: string }) =>
      JSON.stringify({
        language: (JSON.parse(question.prompt) as { language_so_far: unknown })
          .language_so_far,
      }),
  ),
);
// The routing question, before the turn.
const choose = vi.hoisted(() =>
  vi.fn<
    (
      provider: string,
      question: { system: string; prompt: string },
      config?: { apiKey?: string; model?: string },
    ) => Promise<string>
  >(),
);
vi.mock("@poppy-lab/pap-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@poppy-lab/pap-client")>()),
  protocolRequest: transport,
  discoverCompany: discover,
}));
vi.mock("@poppy-lab/llm-adapters/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@poppy-lab/llm-adapters/server")>()),
  runModel: model,
  // The reading is `read`'s; every other question is `choose`'s.
  askModel: (
    provider: string,
    question: { system: string; prompt: string },
    ...rest: unknown[]
  ) =>
    question.system.startsWith(READING_INTRO)
      ? (read as (...args: unknown[]) => unknown)(provider, question, ...rest)
      : (choose as (...args: unknown[]) => unknown)(
          provider,
          question,
          ...rest,
        ),
}));
vi.mock("node:fs/promises", () => ({
  mkdir: vi.fn(async () => {}),
  writeFile: vi.fn(async () => {}),
  readFile: vi.fn(async () => {
    throw Object.assign(new Error("fixture missing"), { code: "ENOENT" });
  }),
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      name.includes("visitor") ? { value: "v".repeat(43) } : undefined,
    set: vi.fn(),
  }),
}));
vi.mock("@poppy-lab/pap-agent/deployment", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@poppy-lab/pap-agent/deployment")>()),
  serving: () => true,
  publicMode: () => false,
  isAccountCompany: () => true,
  proposalsAllowed: () => true,
}));
import { createIdentity } from "@poppy-lab/pap-client";
import { PapDiscoveryError } from "@poppy-lab/pap-core";
import { labCompanies as cards } from "@/app/playground/companies";
import {
  answering,
  companyId,
  READING_ASK,
  READING_INTRO,
  readingAnswer,
  readingSent,
  routingAnswer,
} from "@poppy-lab/pap-agent/testing";
import { connected, discovered } from "@poppy-lab/pap-agent/testing";
import { demoGuidedReply } from "@poppy-lab/pap-agent/demo-examples";
import { say as line } from "@poppy-lab/pap-agent/lines";
import { seedRun } from "@poppy-lab/pap-agent/runs";
import type { Run } from "@poppy-lab/pap-agent/runtime";
import { recordTurn } from "@poppy-lab/pap-agent/transcript";
import { POST } from "./route";

// The lab's own Companies, where they are for a playground on localhost.
const shop = "http://juniper.localhost:4100";
const food = "http://noodles.localhost:4200";
const bank = "http://harbor.localhost:4300";
const air = "http://northwind.localhost:4400";
const power = "http://fernwick.localhost:4500";
// Two Companies outside the lab, connected by their addresses.
const travel = "https://travel.example";
const books = "https://books.example";
const names: Record<string, string> = {
  [shop]: "Juniper Market",
  [food]: "Lantern Noodle Bar",
  [bank]: "Harborline Bank",
  [air]: "Northwind Air",
  [power]: "Fernwick Power & Light",
  [travel]: "Acme Travel",
  [books]: "Birch Books",
};
const juniper = { origin: shop, name: "Juniper Market" };
const lantern = { origin: food, name: "Lantern Noodle Bar" };
const api = (origin: string) => ({
  servers: [{ url: origin }],
  paths: { "/api/products": { get: { operationId: "list_products" } } },
});
/**
 * What each publishes in its discovery, in its own words, and what Iris
 * lists there, in Iris's: kinds of task from those words.
 */
const publishes: Record<string, string> = {
  [shop]: "Products, delivery slots, your basket and orders",
  [food]: "Menu, delivery slots and your orders",
  [bank]: "Accounts, balances, transactions and transfers",
  [air]: "Flights, trips, seats and baggage",
  [power]: "Bills, usage, meter readings and outages",
};
const listedTopics: Record<string, string> = {
  "Lantern Noodle Bar": "the menu, orders and deliveries",
  "Juniper Market": "orders, deliveries and your basket",
  "Harborline Bank": "balances, transactions and transfers",
  "Northwind Air": "flights, trips and baggage",
  "Fernwick Power & Light": "bills, usage and outages",
};
/** The four languages of the agent's own lines. */
const FOUR = ["en", "es", "ca", "fr"] as const;

let count = 0;
let id = "";
/** The Companies the last conversation began with. */
let began: string[] = [];
/** A conversation with these Companies, signed in at the ones named. */
async function conversation(origins = [shop], signedIn: string[] = []) {
  began = [...origins];
  const run: Run = {
    protocol: "1.0",
    visitor: "",
    expires: Date.now() + 3600000,
    calls: 0,
    busy: false,
    history: [],
    connections: origins.map((origin) =>
      connected(
        origin,
        names[origin]!,
        signedIn.includes(origin) ? "poppy:read" : undefined,
      ),
    ),
  };
  for (const c of run.connections)
    if (c.accountToken) c.dpop = (await createIdentity()).privateKey;
  id = `run_chat_connect_${String(++count).padStart(4, "0")}`;
  await seedRun("v".repeat(43), id, run);
  return run;
}
const post = async (body: Record<string, unknown>) => {
  const response = await POST(
    new Request("http://localhost:3000/api/chat", {
      method: "POST",
      headers: {
        Origin: "http://localhost:3000",
        "Content-Type": "application/json",
        "X-Poppy-Conversation": id,
      },
      body: JSON.stringify({ provider: "demo", companies: true, ...body }),
    }),
  );
  return { status: response.status, answer: await response.json() };
};
const say = (message: string, more: Record<string, unknown> = {}) =>
  post({ message, ...more });
/** Presses one of the buttons under Iris's answer: its `answer` goes back. */
const press = (choice: { answer: unknown }) => post({ answer: choice.answer });
/**
 * With a model selected: the reading reads the User's typed words, and a
 * turn whose Company Iris works out is a model's.
 */
const modelled = { provider: "anthropic", apiKey: "key" };
/** The reading of each message after this says it is in `language`. */
const readsAs = (language: string) =>
  read.mockResolvedValue(readingAnswer({ language }));
/** The reading of the next message says it is in `language`. */
const nextReadsAs = (language: string) =>
  read.mockResolvedValueOnce(readingAnswer({ language }));
/**
 * The reading of the next message answers Iris's open question with the
 * option that means `means` (about the Company `about` names), the
 * message's own `because` its words for it.
 */
const picks = (
  means: Parameters<typeof answering>[1],
  because: string,
  about?: string,
) =>
  read.mockImplementationOnce(
    async (_provider: string, question: { prompt: string }) =>
      answering(question, means, because, about ? { about } : {}),
  );
type Verb =
  | "connect"
  | "remove"
  | "sign_in"
  | "sign_out"
  | "change_permission"
  | "access";
type Read = {
  /** The Companies it is about, by a word of the name the reading was sent. */
  about?: readonly string[];
  /** The ids it gives in their place, as they are. */
  ids?: readonly string[];
  address?: string;
  besides?: string;
  mentions?: readonly string[];
  language?: string | null;
};
/**
 * The reading of the next message finds one of the agent's commands in
 * it, about the Companies `about` names, carried by `because`.
 */
const reads = (verb: Verb, because: string, more: Read = {}) =>
  read.mockImplementationOnce(
    async (_provider: string, question: { prompt: string }) => {
      const sent = readingSent(question);
      return readingAnswer({
        language:
          more.language === undefined ? sent.language_so_far : more.language,
        command: verb,
        companies: more.ids
          ? [...more.ids]
          : (more.about ?? []).map((name) => companyId(sent, name)!),
        ...(more.address ? { address: more.address } : {}),
        ...(more.besides ? { besides: more.besides } : {}),
        ...(more.mentions
          ? { mentions: more.mentions.map((name) => companyId(sent, name)!) }
          : {}),
        because,
      });
    },
  );
/**
 * The User types `message`, which the reading reads as `verb` about the
 * Companies `about` names, carried by `because`.
 */
const command = (
  verb: Verb,
  message: string,
  because: string,
  more: Read & { body?: Record<string, unknown> } = {},
) => {
  reads(verb, because, more);
  return say(message, { ...modelled, ...more.body });
};
const sent = () =>
  transport.mock.calls.map(([url, init]) => ({
    url,
    carried: JSON.stringify(init ?? {}),
  }));
/**
 * What was sent besides a Company's own description of its API and its
 * tasks, which a turn reads at the Company it goes to while the reading
 * comes (`chat.ts`): every request that could carry the User's.
 */
const carried = () =>
  sent().filter(
    ({ url }) =>
      !/^\/poppy\/(?:openapi\.json|tasks)$/.test(new URL(url).pathname),
  );
/** The Companies discovered that the conversation didn't begin with. */
const discoveredNew = () =>
  discover.mock.calls
    .map(([url]) => new URL(url as string).origin)
    .filter((origin) => !began.includes(origin));
const shown = (run: Run) =>
  (run.transcript ?? []).map((e) => [e.role, e.content, e.company]);
const told = (run: Run) => run.history.map((t) => [t.role, t.content]);
/** The turns the model was last sent. */
const lastAsked = () =>
  (model.mock.calls.at(-1)! as [string, Array<{ content: string }>])[1];

let now = Date.now();
afterEach(() => {
  vi.useRealTimers();
});
beforeEach(() => {
  read.mockReset();
  vi.useFakeTimers({ toFake: ["Date"], now: (now += 61_000) });
  transport
    .mockReset()
    .mockImplementation(async (url) =>
      url.endsWith("/poppy/openapi.json")
        ? api(new URL(url).origin)
        : { ok: true },
    );
  discover.mockReset().mockImplementation(async (url: string) => {
    const { origin } = new URL(url);
    const company = discovered(origin, names[origin]!);
    if (publishes[origin])
      company.document.apis![0]!.description = publishes[origin];
    return company;
  });
  model.mockReset().mockResolvedValue("The model's answer.");
  choose.mockReset().mockResolvedValue("unsure");
});

describe("connect, as the reading finds it in the User's words", () => {
  it("connects one of the lab's Companies its full name is in the message for, and says what it offers and what comes next", async () => {
    const run = await conversation();
    const message = "placeholder Lantern Noodle Bar words";
    const turn = await command("connect", message, "Lantern Noodle Bar", {
      about: ["Lantern"],
    });
    expect(turn.status).toBe(200);
    const text = `I've connected Lantern Noodle Bar. Listed for Lantern Noodle Bar: ${listedTopics["Lantern Noodle Bar"]}. You can ask it something now. If a request needs your account there, I'll offer you a sign-in.`;
    expect(turn.answer).toMatchObject({
      text,
      mode: "own",
      company: [],
      trace: [
        "Connected to Lantern Noodle Bar · discovery read at /.well-known/poppy.json",
      ],
    });
    expect(turn.answer).not.toHaveProperty("from");
    // The conversation's Companies as they are now, for the page.
    expect(
      turn.answer.connections.map((c: { name: string; signedIn: boolean }) => [
        c.name,
        c.signedIn,
      ]),
    ).toEqual([
      ["Juniper Market", false],
      ["Lantern Noodle Bar", false],
    ]);
    expect(turn.answer.connections[1].company.requestedUrl).toBe(food);
    // Discovery of the lab's own address for it, and nothing else: no
    // Session, no request to either Company, no turn of the model.
    expect(discoveredNew()).toHaveLength(1);
    expect(discover).toHaveBeenCalledWith(food, { allowedPrivateOrigins: [] });
    expect(carried()).toEqual([]);
    expect(model).not.toHaveBeenCalled();
    expect(run.connections.map((c) => c.url)).toEqual([shop, food]);
    expect(run.connections[1]!.accountToken).toBeUndefined();
    expect(run.connections[1]!.sessionId).toBeUndefined();
    expect(run.calls).toBe(0);
    // The reading was told the catalog's other Companies, by their names.
    expect(readingSent(read.mock.calls[0]![1]).companies).toEqual([
      { id: "company_1", name: "Juniper Market", connected: true },
      { id: "company_2", name: "Lantern Noodle Bar", connected: false },
      { id: "company_3", name: "Harborline Bank", connected: false },
      { id: "company_4", name: "Northwind Air", connected: false },
      { id: "company_5", name: "Fernwick Power & Light", connected: false },
    ]);
    // The page showed the turn as Lantern's.
    expect(shown(run)).toEqual([
      ["user", message, food],
      ["assistant", text, food],
    ]);
    // What Iris can do there is in its own words, so the model gets it too.
    expect(told(run)).toEqual([
      ["user", message],
      ["assistant", text],
    ]);
    expect(run.log).toEqual([
      {
        at: expect.any(Number),
        text: turn.answer.trace[0],
        signedOut: true,
        company: food,
      },
    ]);
    // The next message, about it, is for the Company the routing question
    // chooses: the one just connected.
    choose.mockResolvedValueOnce(food);
    const next = await say("placeholder words", modelled);
    expect(next.answer).toMatchObject({ from: lantern });
  });

  it.each(FOUR)(
    "says Iris's line in the reading's language (%s)",
    async (language) => {
      const run = await conversation();
      const turn = await command(
        "connect",
        "placeholder Fernwick Power & Light",
        "Fernwick Power & Light",
        { about: ["Fernwick"], language },
      );
      expect(
        turn.answer.text.startsWith(
          line(language, "connected", { names: ["Fernwick Power & Light"] }),
        ),
      ).toBe(true);
      expect(run.language).toBe(language);
      expect(run.connections.map((c) => c.url)).toEqual([shop, power]);
    },
  );

  it("connects and then carries on with the rest of the message at that Company", async () => {
    const run = await conversation();
    const message = "placeholder Lantern Noodle Bar, placeholder rest";
    const turn = await command("connect", message, "Lantern Noodle Bar", {
      about: ["Lantern"],
      besides: "placeholder rest",
    });
    expect(turn.status).toBe(200);
    const before = `I've connected Lantern Noodle Bar. Listed for Lantern Noodle Bar: ${listedTopics["Lantern Noodle Bar"]}.`;
    expect(turn.answer).toMatchObject({
      before,
      from: lantern,
      mode: "anthropic",
      text: "The model's answer.",
    });
    expect(turn.answer.connections).toHaveLength(2);
    // The rest was asked of Lantern, its words alone, and nothing of Juniper
    // (whose own description and tasks the turn may have read meanwhile).
    expect(lastAsked().at(-1)!.content).toBe("placeholder rest");
    expect(sent().some(({ url }) => new URL(url).origin === food)).toBe(true);
    for (const request of carried())
      expect(new URL(request.url).origin).toBe(food);
    // The page shows the message once, Iris's line, then the answer.
    expect(shown(run)).toEqual([
      ["user", message, food],
      ["assistant", before, food],
      ["assistant", turn.answer.text, food],
    ]);
    expect(told(run).map(([, words]) => words)).toEqual([
      message,
      before,
      "placeholder rest",
      turn.answer.text,
    ]);
    // Each line is kept once: the connection's, then the turn's own.
    const lines = run.log!.map((l) => l.text);
    expect(lines[0]).toBe(
      "Connected to Lantern Noodle Bar · discovery read at /.well-known/poppy.json",
    );
    expect(new Set(lines).size).toBe(lines.length);
    expect(run.calls).toBe(1);
  });

  it("connects the first Company of a conversation that has none", async () => {
    const run = await conversation([]);
    const none = await say("placeholder words", modelled);
    // A button for each of the lab's, by its address.
    expect(none.answer.choices).toHaveLength(5);
    expect(none.answer.choices[1]).toEqual({
      label: "Lantern Noodle Bar",
      answer: { connect: food },
    });
    const turn = await press(none.answer.choices[1]);
    expect(turn.answer.text).toMatch(/^I've connected Lantern Noodle Bar\./);
    expect(run.connections.map((c) => c.url)).toEqual([food]);
    // The words from before it are still there, and the label of the
    // button is the User's line.
    expect(shown(run).slice(0, 3)).toEqual([
      ["user", "placeholder words", undefined],
      ["assistant", none.answer.text, undefined],
      ["user", "Lantern Noodle Bar", food],
    ]);
    // Typed, the same connects another.
    await command("connect", "placeholder Harborline Bank", "Harborline", {
      about: ["Harborline"],
    });
    expect(run.connections.map((c) => c.url)).toEqual([food, bank]);
  });

  it("connects several at once, every one of the lab's in one conversation", async () => {
    const run = await conversation();
    const turn = await command(
      "connect",
      "placeholder Lantern Noodle Bar, Harborline Bank, Northwind Air and Fernwick Power & Light",
      "Lantern Noodle Bar, Harborline Bank, Northwind Air and Fernwick Power & Light",
      { about: ["Lantern", "Harborline", "Northwind", "Fernwick"] },
    );
    expect(turn.answer.text).toBe(
      `I've connected Lantern Noodle Bar, Harborline Bank, Northwind Air and Fernwick Power & Light. ${["Lantern Noodle Bar", "Harborline Bank", "Northwind Air", "Fernwick Power & Light"].map((name) => `Listed for ${name}: ${listedTopics[name]}.`).join(" ")} You can ask them something now. If a request needs your account at one of them, I'll offer you a sign-in.`,
    );
    expect(run.connections.map((c) => c.url)).toEqual([
      shop,
      food,
      bank,
      air,
      power,
    ]);
    expect(discoveredNew()).toHaveLength(4);
  });

  it("connects an address the reading copied from the message, by discovery, as the page's field does", async () => {
    const run = await conversation();
    const turn = await command(
      "connect",
      "placeholder https://travel.example/",
      "placeholder",
      { address: "https://travel.example/" },
    );
    expect(turn.answer.text).toMatch(/^I've connected Acme Travel\./);
    expect(discover).toHaveBeenCalledWith(travel, {
      allowedPrivateOrigins: [],
    });
    expect(run.connections.map((c) => c.url)).toEqual([shop, travel]);
  });

  it("says so when the Company is connected already, and connects nothing", async () => {
    const run = await conversation([shop, food]);
    const turn = await command("connect", "placeholder Lantern", "Lantern", {
      about: ["Lantern"],
    });
    expect(turn.answer.text).toBe(
      "This conversation is already connected to Lantern Noodle Bar.",
    );
    expect(turn.answer).not.toHaveProperty("connections");
    expect(discoveredNew()).toEqual([]);
    expect(run.connections).toHaveLength(2);
    // What else was asked is still asked there.
    const more = await command(
      "connect",
      "placeholder Lantern, placeholder rest",
      "Lantern",
      { about: ["Lantern"], besides: "placeholder rest" },
    );
    expect(more.answer).toMatchObject({
      before: "This conversation is already connected to Lantern Noodle Bar.",
      from: lantern,
    });
  });

  it("asks which, with a button for each of the lab's, for a command that names none, and never makes an address of a name", async () => {
    const run = await conversation();
    // No Company, and an address the message doesn't hold: none read.
    for (const more of [{}, { address: "https://acme.example" }]) {
      const turn = await command(
        "connect",
        "placeholder Acme",
        "placeholder",
        more,
      );
      expect(turn.answer.text).toBe(
        "Which company? I can connect Juniper Market, Lantern Noodle Bar, Harborline Bank, Northwind Air and Fernwick Power & Light. To connect one, say its name; to connect another company, give me its address.",
      );
      // A button for each one that isn't connected.
      expect(
        turn.answer.choices.map((c: { label: string }) => c.label),
      ).toEqual([
        "Lantern Noodle Bar",
        "Harborline Bank",
        "Northwind Air",
        "Fernwick Power & Light",
      ]);
      expect(turn.answer.choices[0].answer).toEqual({ connect: food });
    }
    expect(discoveredNew()).toEqual([]);
    expect(carried()).toEqual([]);
    expect(model).not.toHaveBeenCalled();
    expect(run.connections).toHaveLength(1);
    // About no Company: the turns stay through any sign-out.
    expect(shown(run).every(([, , company]) => company === undefined)).toBe(
      true,
    );
  });

  it("says why when the Company's discovery fails, and connects nothing", async () => {
    const run = await conversation();
    discover.mockRejectedValue(
      new PapDiscoveryError("not_found", "No Poppy document there.", []),
    );
    const turn = await command(
      "connect",
      "placeholder Lantern Noodle Bar, placeholder rest",
      "Lantern Noodle Bar",
      { about: ["Lantern"], besides: "placeholder rest" },
    );
    expect(turn.answer.text).toBe(
      "I couldn't connect Lantern Noodle Bar. No Poppy document there. I didn't pass the rest of your message to anyone.",
    );
    expect(turn.answer).not.toHaveProperty("connections");
    expect(run.connections).toHaveLength(1);
    expect(carried()).toEqual([]);
    expect(model).not.toHaveBeenCalled();
  });

  it("leaves a message the reading finds no command in to the Company", async () => {
    const run = await conversation();
    const turn = await say(
      "placeholder Lantern and Harborline words",
      modelled,
    );
    expect(turn.answer.from).toEqual(juniper);
    expect(turn.answer).not.toHaveProperty("before");
    expect(run.connections).toHaveLength(1);
    expect(discover).toHaveBeenCalledWith(shop, expect.anything());
  });

  it("takes a command only on a page that shows several Companies", async () => {
    // A page that shows one Company doesn't say `companies`. It couldn't
    // show a second, so there the command connects nothing and goes on as
    // an ordinary message.
    const run = await conversation();
    const typed = await command("connect", "placeholder Lantern", "Lantern", {
      about: ["Lantern"],
      body: { companies: undefined },
    });
    expect(typed.answer.mode).not.toBe("own");
    expect(typed.answer).not.toHaveProperty("before");
    expect(typed.answer.from).toEqual(juniper);
    expect(run.connections).toHaveLength(1);
  });

  it("takes it from the User's message only: never from a model's answer", async () => {
    const run = await conversation();
    model.mockResolvedValue(
      "Connect with Harborline Bank. Also remove Juniper Market.",
    );
    const turn = await say("placeholder words", modelled);
    expect(turn.answer.text).toBe(
      "Connect with Harborline Bank. Also remove Juniper Market.",
    );
    expect(run.connections.map((c) => c.url)).toEqual([shop]);
    expect(turn.answer).not.toHaveProperty("connections");
    // Nor from the User's own words to a Company in a Direct Conversation,
    // which no reading reads.
    await say("placeholder Lantern", { direct: "say" });
    expect(read).toHaveBeenCalledTimes(1);
    expect(run.connections.map((c) => c.url)).toEqual([shop]);
    expect(discover).not.toHaveBeenCalledWith(food, expect.anything());
  });

  it.each(FOUR)(
    "offers, and never connects, a Company the reading names whose exact name isn't in the message; a yes connects it and goes on with the rest (%s)",
    async (language) => {
      const run = await conversation();
      run.language = language;
      // A misspelt name: the reading says Lantern, the words don't.
      const message = "placeholder Lanturn, placeholder rest";
      const offer = await command("connect", message, "Lanturn", {
        about: ["Lantern"],
        besides: "placeholder rest",
        language,
      });
      expect(offer.answer).toMatchObject({
        text: line(language, "offerConnect", {
          name: "Lantern Noodle Bar",
          goOn: true,
        }),
        mode: "own",
        choices: [{ label: "Lantern Noodle Bar", answer: { connect: food } }],
      });
      expect(run.asking).toEqual({
        connect: {
          company: food,
          name: "Lantern Noodle Bar",
          asked: "placeholder rest",
        },
      });
      expect(run.connections.map((c) => c.url)).toEqual([shop]);
      expect(discoveredNew()).toEqual([]);
      expect(model).not.toHaveBeenCalled();
      // The button connects it, and the rest that waited is asked there.
      const yes = await post({
        answer: offer.answer.choices[0].answer,
        ...modelled,
      });
      expect(yes.status).toBe(200);
      expect(run.connections.map((c) => c.url)).toEqual([shop, food]);
      expect(yes.answer.from).toEqual(lantern);
      expect(lastAsked().at(-1)!.content).toBe("placeholder rest");
    },
  );

  it("connects the one named in full, and offers the other the reading names, by the word its name begins with or misspelt", async () => {
    for (const other of ["Harborline", "Harbrline"]) {
      const run = await conversation();
      const turn = await command(
        "connect",
        `placeholder Fernwick Power & Light and ${other}`,
        `Fernwick Power & Light and ${other}`,
        { about: ["Fernwick", "Harborline"] },
      );
      expect(turn.answer.text, other).toMatch(
        /^I've connected Fernwick Power & Light\..* That looks like one for Harborline Bank\. Shall I connect it\?$/,
      );
      expect(turn.answer.choices).toEqual([
        {
          label: "Harborline Bank",
          answer: { connect: bank },
          connectOffer: { origin: bank, name: "Harborline Bank" },
        },
      ]);
      expect(run.connections.map((c) => c.url)).toEqual([shop, power]);
    }
  });

  it("offers, and never connects, one the User names only by the word its name begins with; its full name connects it", async () => {
    const run = await conversation();
    const short = await command("connect", "placeholder Lantern", "Lantern", {
      about: ["Lantern"],
    });
    expect(short.answer).toMatchObject({
      text: line("en", "offerConnect", {
        name: "Lantern Noodle Bar",
        goOn: false,
      }),
      choices: [{ label: "Lantern Noodle Bar", answer: { connect: food } }],
    });
    expect(run.connections.map((c) => c.url)).toEqual([shop]);
    expect(discoveredNew()).toEqual([]);
    const full = await command(
      "connect",
      "placeholder Lantern Noodle Bar",
      "Lantern Noodle Bar",
      { about: ["Lantern"] },
    );
    expect(full.answer.text).toMatch(/^I've connected Lantern Noodle Bar\./);
    expect(run.connections.map((c) => c.url)).toEqual([shop, food]);
  });

  it("connects none when no name is written in full, and offers the first the reading names", async () => {
    const run = await conversation();
    const turn = await command(
      "connect",
      "placeholder Fernwick and Harbrline",
      "Fernwick and Harbrline",
      { about: ["Fernwick", "Harborline"] },
    );
    expect(turn.answer.text).toBe(
      line("en", "offerConnect", {
        name: "Fernwick Power & Light",
        goOn: false,
      }),
    );
    expect(turn.answer.choices).toEqual([
      {
        label: "Fernwick Power & Light",
        answer: { connect: power },
        connectOffer: { origin: power, name: "Fernwick Power & Light" },
      },
    ]);
    expect(run.connections.map((c) => c.url)).toEqual([shop]);
    expect(discoveredNew()).toEqual([]);
  });

  it.each([
    ["a Company the input didn't list", { ids: ["company_9"] }, "Lantern"],
    ["a Company by its name", { ids: ["Lantern Noodle Bar"] }, "Lantern"],
    ["words that aren't the message's", { about: ["Lantern"] }, "not typed"],
  ] as const)(
    "takes no command that names %s, and the message goes on as a request",
    async (_case, more, because) => {
      const run = await conversation();
      const turn = await command(
        "connect",
        "placeholder Lantern words",
        because,
        more,
      );
      // No connection, and no offer of the command's: the turn's own.
      expect(discover).not.toHaveBeenCalledWith(food, expect.anything());
      expect(run.connections.map((c) => c.url)).toEqual([shop]);
      expect(turn.answer.text).not.toMatch(/I've connected/);
    },
  );
});

describe("remove, as the reading finds it: only ever asked about", () => {
  it("asks before it removes a signed-in Company, then revokes its grant there and removes it, saying what is left", async () => {
    const run = await conversation([shop, food], [shop, food]);
    recordTurn(run, run.connections[0]!, "my orders", "Order 7 for Elena.");
    recordTurn(run, run.connections[1]!, "my orders", "Order 12 for Dana.");
    const message = "placeholder Juniper";
    const asked = await command("remove", message, "Juniper", {
      about: ["Juniper"],
    });
    expect(asked.status).toBe(200);
    const question =
      "Remove Juniper Market from this conversation? That revokes the access you gave me there, and what I read with your account will be gone from here.";
    expect(asked.answer).toMatchObject({
      text: question,
      mode: "own",
      choices: [
        { label: "Remove Juniper Market", answer: { remove: [shop] } },
        { label: "Keep Juniper Market", answer: { keep: [shop] } },
      ],
    });
    // At most the Session the turn opened while the reading came: no
    // request of the User's, and no revocation.
    expect(
      asked.answer.trace.filter((l: string) => /^(GET|POST) |revoke/i.test(l)),
    ).toEqual([]);
    expect(asked.answer).not.toHaveProperty("connections");
    // Nothing was sent, revoked or removed.
    expect(carried()).toEqual([]);
    expect(model).not.toHaveBeenCalled();
    expect(run.connections.map((c) => c.url)).toEqual([shop, food]);
    expect(run.connections[0]!.accountToken).toBe(
      "refresh-juniper.localhost:4100",
    );
    expect(JSON.stringify(run.transcript)).toContain("Elena");

    // The User presses "Remove Juniper Market".
    const turn = await press(asked.answer.choices[0]);
    expect(turn.status).toBe(200);
    const text =
      "I've removed Juniper Market from this conversation and revoked the access you gave me there. What I read with your account there is gone from here. You can connect it again at any time.";
    expect(turn.answer).toMatchObject({
      text,
      mode: "own",
      trace: [
        "Account grant revoked · Juniper Market removed from the conversation",
      ],
      former: [{ ...juniper, url: shop, operations: [] }],
    });
    expect(
      turn.answer.connections.map((c: { name: string }) => c.name),
    ).toEqual(["Lantern Noodle Bar"]);
    // One request: the revocation, at Juniper, with Juniper's own token.
    expect(carried()).toHaveLength(1);
    expect(carried()[0]!.url).toBe(`${shop}/oauth/revoke`);
    expect(carried()[0]!.carried).toContain("token=refresh-juniper.localhost");
    expect(carried()[0]!.carried).not.toMatch(/noodles\.localhost/);
    // What the page still shows from before this turn.
    expect(
      turn.answer.history.map((e: { content: string }) => e.content),
    ).toEqual(["my orders", "Order 12 for Dana.", message, question]);
    expect(run.connections.map((c) => c.url)).toEqual([food]);
    expect(JSON.stringify(run)).not.toMatch(/Elena|refresh-juniper/);
    // The page showed the button's label as the User's line.
    expect(shown(run).slice(-2)).toEqual([
      ["user", "Remove Juniper Market", shop],
      ["assistant", text, shop],
    ]);
    // The line is kept once.
    expect(
      run.log!.filter((l) => l.text === turn.answer.trace[0]),
    ).toHaveLength(1);
  });

  it.each(FOUR)(
    "asks for a Company that isn't signed in too, in the conversation's language, and removes it only on the User's answer (%s)",
    async (language) => {
      const run = await conversation([shop, food]);
      run.language = language;
      const asked = await command("remove", "placeholder Lantern", "Lantern", {
        about: ["Lantern"],
        language,
      });
      const name = "Lantern Noodle Bar";
      expect(asked.answer).toMatchObject({
        text: `${line(language, "removeAsk", { names: [name] })} ${line(language, "connectAgainAnyTime", { many: false })}`,
        choices: [
          {
            label: line(language, "removeButton", { names: [name] }),
            answer: { remove: [food] },
          },
          {
            label: line(language, "keepButton", { names: [name] }),
            answer: { keep: [food] },
          },
        ],
      });
      expect(run.connections).toHaveLength(2);
      expect(run.removing).toEqual({ remove: [food] });
      const turn = await press(asked.answer.choices[0]);
      expect(turn.answer.text).toBe(
        `${line(language, "removed", { name })} ${line(language, "connectAgainAnyTime", { many: false })}`,
      );
      expect(run.connections.map((c) => c.url)).toEqual([shop]);
      expect(carried()).toEqual([]);
    },
  );

  it("asks first with the rest of the message waiting, and goes on with it after the User's yes", async () => {
    const run = await conversation([shop, food]);
    const asked = await command(
      "remove",
      "placeholder Juniper, placeholder rest",
      "Juniper",
      { about: ["Juniper"], besides: "placeholder rest" },
    );
    expect(asked.answer.text).toBe(
      "Remove Juniper Market from this conversation? You can connect it again at any time. I'll ask the rest of your message after that.",
    );
    expect(run.connections).toHaveLength(2);
    expect(model).not.toHaveBeenCalled();
    const turn = await post({
      answer: asked.answer.choices[0].answer,
      ...modelled,
    });
    expect(turn.answer).toMatchObject({
      before:
        "I've removed Juniper Market from this conversation. You can connect it again at any time.",
      from: lantern,
    });
    expect(run.connections.map((c) => c.url)).toEqual([food]);
    expect(lastAsked().at(-1)!.content).toBe("placeholder rest");
    for (const request of carried())
      expect(new URL(request.url).origin).toBe(food);
  });

  it("asks which Company the rest is for when two are left", async () => {
    const run = await conversation([shop, food, bank]);
    const asked = await command(
      "remove",
      "placeholder Juniper, placeholder rest",
      "Juniper",
      { about: ["Juniper"], besides: "placeholder rest" },
    );
    const turn = await post({
      answer: asked.answer.choices[0].answer,
      ...modelled,
    });
    expect(turn.answer).toMatchObject({
      before:
        "I've removed Juniper Market from this conversation. You can connect it again at any time.",
      text: "Is this for Lantern Noodle Bar or Harborline Bank? Nothing in your message says which.",
      mode: "own",
    });
    expect(turn.answer).not.toHaveProperty("from");
    expect(carried()).toEqual([]);
    // The rest waits for the User to say which: the reading's option.
    picks("this_company", "Harborline", "Harborline");
    const answered = await say("Harborline", modelled);
    expect(answered.answer.from).toEqual({
      origin: bank,
      name: "Harborline Bank",
    });
    expect(run.history.at(-2)!.content).toBe("placeholder rest");
  });

  it("is refused while an approval sent there has an unknown outcome", async () => {
    const run = await conversation([shop, food], [shop]);
    run.connections[0]!.operations = {
      op_1: {
        operation_id: "op_1",
        revision: "r1",
        state: "uncertain",
        expires_at: "2030-01-01T00:00:00Z",
        approval: { approved_at: 1, reference: "apr_1" },
      },
    };
    const turn = await command("remove", "placeholder Juniper", "Juniper", {
      about: ["Juniper"],
    });
    expect(turn.answer.text).toBe(
      "An approval for Juniper Market has an unknown outcome, so Juniper Market can't be removed yet: without Juniper Market, that approval could never be retried, and the same change could be asked for twice. Retry the same approval, which Juniper Market performs at most once, or check with Juniper Market and tell me whether the change was done.",
    );
    expect(turn.answer).not.toHaveProperty("connections");
    expect(carried()).toEqual([]);
    expect(run.connections).toHaveLength(2);
  });

  it("says so for a Company the conversation isn't connected to, and asks which for none", async () => {
    const run = await conversation([shop, food]);
    expect(
      (
        await command("remove", "placeholder Harborline", "Harborline", {
          about: ["Harborline"],
        })
      ).answer.text,
    ).toBe("This conversation isn't connected to Harborline Bank.");
    const which = await command("remove", "placeholder Acme", "placeholder");
    expect(which.answer.text).toBe(
      line("en", "whichToRemove", {
        names: ["Juniper Market", "Lantern Noodle Bar"],
      }),
    );
    expect(which.answer.choices).toEqual([
      { label: "Remove Juniper Market", answer: { remove: [shop] } },
      { label: "Remove Lantern Noodle Bar", answer: { remove: [food] } },
    ]);
    expect(run.connections).toHaveLength(2);
    expect(carried()).toEqual([]);
  });

  it("leaves a conversation with no Company when the last one goes, on the User's answer", async () => {
    const run = await conversation();
    const asked = await command("remove", "placeholder Juniper", "Juniper", {
      about: ["Juniper"],
    });
    expect(run.connections).toHaveLength(1);
    const turn = await press(asked.answer.choices[0]);
    expect(turn.answer.text).toBe(
      "I've removed Juniper Market from this conversation. This conversation has no company now. Connect one to go on.",
    );
    expect(turn.answer.connections).toEqual([]);
    expect(turn.answer.signedIn).toBe(false);
    expect(run.connections).toEqual([]);
  });

  it("keeps the Company when the User says so, with the button or in words", async () => {
    const run = await conversation([shop, food], [food]);
    const kept =
      "OK, Lantern Noodle Bar stays connected. Nothing was removed or revoked.";
    const remove = () =>
      command("remove", "placeholder Lantern", "Lantern", {
        about: ["Lantern"],
      });
    const asked = await remove();
    const turn = await press(asked.answer.choices[1]);
    expect(turn.answer).toMatchObject({ text: kept, mode: "own" });
    expect(turn.answer).not.toHaveProperty("choices");
    expect(shown(run).slice(-2)).toEqual([
      ["user", "Keep Lantern Noodle Bar", food],
      ["assistant", kept, food],
    ]);
    // In words, as the reading finds them: its option to keep it there.
    for (const no of ["placeholder no", "placeholder keep"]) {
      await remove();
      picks("keep_it_there", no);
      expect((await say(no, modelled)).answer.text).toBe(kept);
    }
    expect(run.connections.map((c) => c.url)).toEqual([shop, food]);
    expect(run.connections[1]!.accountToken).toBe(
      "refresh-noodles.localhost:4200",
    );
    expect(carried()).toEqual([]);
    expect(run).not.toHaveProperty("removing");
  });

  it("takes the User's typed answer to the question as the confirmation, as the reading finds it", async () => {
    const run = await conversation([shop, food], [food]);
    await command("remove", "placeholder Lantern", "Lantern", {
      about: ["Lantern"],
    });
    picks("remove", "placeholder yes");
    const turn = await say("placeholder yes", modelled);
    expect(turn.answer.text).toBe(
      "I've removed Lantern Noodle Bar from this conversation and revoked the access you gave me there. What I read with your account there is gone from here. You can connect it again at any time.",
    );
    expect(run.connections.map((c) => c.url)).toEqual([shop]);
    expect(shown(run).at(-2)).toEqual(["user", "placeholder yes", food]);
  });

  it("never removes on a second command of the same: it asks again", async () => {
    const run = await conversation([shop, food], [food]);
    for (let i = 0; i < 2; i++) {
      const asked = await command("remove", "placeholder Lantern", "Lantern", {
        about: ["Lantern"],
      });
      expect(asked.answer.choices[0].answer).toEqual({ remove: [food] });
    }
    expect(run.connections).toHaveLength(2);
    expect(JSON.stringify(sent())).not.toContain("/oauth/revoke");
  });

  it("drops the question when the next message is something else", async () => {
    const run = await conversation([shop, food], [food]);
    await command("remove", "placeholder Lantern", "Lantern", {
      about: ["Lantern"],
    });
    // One of the demo's examples, at Juniper.
    const turn = await say("What are your products?", { company: shop });
    expect(turn.answer.from).toEqual(juniper);
    expect(run).not.toHaveProperty("removing");
    // A yes now confirms nothing: it is a message like any other.
    const later = await say("placeholder yes", { company: shop, ...modelled });
    expect(later.answer.from).toEqual(juniper);
    expect(run.connections.map((c) => c.url)).toEqual([shop, food]);
    expect(JSON.stringify(sent())).not.toContain("/oauth/revoke");
  });

  it("asks again for a button pressed after its question was dropped", async () => {
    const run = await conversation([shop, food], [food]);
    const asked = await command("remove", "placeholder Lantern", "Lantern", {
      about: ["Lantern"],
    });
    await say("What are your products?", { company: shop });
    const turn = await press(asked.answer.choices[0]);
    expect(turn.answer.text).toBe(asked.answer.text);
    expect(turn.answer.choices).toEqual(asked.answer.choices);
    expect(run.connections).toHaveLength(2);
    expect(JSON.stringify(sent())).not.toContain("/oauth/revoke");
  });

  it("says what a removal drops when a proposal waits there, and asks the rest after it", async () => {
    const run = await conversation([shop, food], [shop]);
    run.connections[0]!.operations = {
      op_1: {
        operation_id: "op_1",
        revision: "r1",
        state: "proposed",
        expires_at: "2030-01-01T00:00:00Z",
      },
    };
    const asked = await command(
      "remove",
      "placeholder Juniper, placeholder rest",
      "Juniper",
      { about: ["Juniper"], besides: "placeholder rest" },
    );
    expect(asked.answer).toMatchObject({
      text: "Remove Juniper Market from this conversation? That revokes the access you gave me there, and what I read with your account will be gone from here. A proposal waiting for your approval goes with it. I'll ask the rest of your message after that.",
      mode: "own",
    });
    expect(asked.answer).not.toHaveProperty("from");
    expect(carried()).toEqual([]);
    const turn = await post({
      answer: asked.answer.choices[0].answer,
      ...modelled,
    });
    expect(turn.answer).toMatchObject({
      before:
        "I've removed Juniper Market from this conversation and revoked the access you gave me there. What I read with your account there is gone from here. You can connect it again at any time.",
      from: lantern,
      mode: "anthropic",
    });
    expect(run.connections.map((c) => c.url)).toEqual([food]);
    expect(run.history.at(-2)!.content).toBe("placeholder rest");
  });

  it("asks about several at once, and removes all of them or none", async () => {
    const run = await conversation([shop, food, bank], [food]);
    const asked = await command(
      "remove",
      "placeholder Juniper and Lantern",
      "Juniper and Lantern",
      { about: ["Juniper", "Lantern"] },
    );
    expect(asked.answer).toMatchObject({
      text: "Remove Juniper Market and Lantern Noodle Bar from this conversation? That revokes the access you gave me at Lantern Noodle Bar, and what I read with your account will be gone from here.",
      choices: [
        {
          label: "Remove Juniper Market and Lantern Noodle Bar",
          answer: { remove: [shop, food] },
        },
        {
          label: "Keep Juniper Market and Lantern Noodle Bar",
          answer: { keep: [shop, food] },
        },
      ],
    });
    expect(run.connections).toHaveLength(3);
    await press(asked.answer.choices[0]);
    expect(run.connections.map((c) => c.url)).toEqual([bank]);
  });

  it("refuses a request that carries both a message and an answer, or an answer it doesn't know", async () => {
    const run = await conversation([shop, food]);
    for (const body of [
      { message: "hello", answer: { remove: [food] } },
      { answer: { remove: food } },
      { answer: { remove: [] } },
      { answer: { erase: [food] } },
      { answer: "Remove Lantern Noodle Bar" },
      {},
    ]) {
      const turn = await post(body);
      expect(turn.status, JSON.stringify(body)).toBe(400);
    }
    expect(run.connections).toHaveLength(2);
    expect(run.transcript).toBeUndefined();
  });
});

describe("the account commands, as the reading finds them: only ever asked about", () => {
  const fernwick = "Fernwick Power & Light";

  it.each(FOUR)(
    "asks before a sign-out, with its button, and signs out only on the User's answer (%s)",
    async (language) => {
      const run = await conversation([shop, power], [power]);
      run.language = language;
      const turn = await command(
        "sign_out",
        "placeholder Fernwick",
        "Fernwick",
        {
          about: ["Fernwick"],
          language,
        },
      );
      expect(turn.answer).toMatchObject({
        text: line(language, "signOutAsk", { name: fernwick }),
        mode: "own",
        choices: [
          {
            label: line(language, "signOutButton", { name: fernwick }),
            answer: { signout: power },
          },
        ],
      });
      expect(run.asking).toEqual({ signout: [power] });
      // Nothing revoked, and the sign-in is still there.
      expect(carried()).toEqual([]);
      expect(model).not.toHaveBeenCalled();
      expect(run.connections[1]!.accountToken).toBe(
        "refresh-fernwick.localhost:4500",
      );
    },
  );

  it.each(FOUR)(
    "asks before a sign-in, as before, and opens nothing (%s)",
    async (language) => {
      const run = await conversation([shop, power]);
      run.language = language;
      const turn = await command(
        "sign_in",
        "placeholder Fernwick",
        "Fernwick",
        {
          about: ["Fernwick"],
          language,
        },
      );
      expect(turn.answer).toMatchObject({
        text: line(language, "signInAsk", { name: fernwick }),
        mode: "own",
        choices: [
          {
            label: line(language, "signInButton", { name: fernwick }),
            answer: { signin: { company: power, access: "read" } },
          },
        ],
      });
      expect(turn.answer).not.toHaveProperty("signIn");
      expect(run.asking).toEqual({
        signin: { company: power, access: "read" },
      });
      expect(carried()).toEqual([]);
      expect(run.connections[1]!.accountToken).toBeUndefined();
    },
  );

  it.each(FOUR)(
    "asks before change permission, the consent's own question, and changes nothing (%s)",
    async (language) => {
      const run = await conversation([shop, power], [power]);
      run.language = language;
      const turn = await command(
        "change_permission",
        "placeholder Fernwick",
        "Fernwick",
        { about: ["Fernwick"], language },
      );
      expect(turn.answer).toMatchObject({
        text: line(language, "writeAsk", { name: fernwick }),
        mode: "own",
        choices: [
          {
            label: line(language, "writeButton", { name: fernwick }),
            answer: { signin: { company: power, access: "write" } },
          },
        ],
      });
      expect(run.asking).toEqual({
        signin: { company: power, access: "write" },
      });
      expect(carried()).toEqual([]);
      expect(run.connections[1]!.scopes).toBe("poppy:read");
    },
  );

  it.each(FOUR)(
    "asks before access, the consent's own question, and opens nothing (%s)",
    async (language) => {
      const run = await conversation([power]);
      run.language = language;
      const turn = await command("access", "placeholder words", "placeholder", {
        language,
      });
      expect(turn.answer).toMatchObject({
        text: line(language, "signInAsk", { name: fernwick }),
        choices: [{ answer: { signin: { company: power, access: "read" } } }],
      });
      expect(carried()).toEqual([]);
      expect(run.connections[0]!.accountToken).toBeUndefined();
    },
  );

  it("asks which Company to sign out at when the command names none and several are signed in", async () => {
    const run = await conversation([shop, power], [shop, power]);
    const turn = await command("sign_out", "placeholder words", "placeholder");
    expect(
      turn.answer.choices.map((c: { answer: unknown }) => c.answer),
    ).toEqual([{ signout: shop }, { signout: power }]);
    expect(run.asking).toEqual({ signout: [shop, power] });
    expect(carried()).toEqual([]);
  });
});

describe("words a person says to a Company about an order", () => {
  it("go to the Company when the reading finds no command in them: nothing removed or connected", async () => {
    const run = await conversation([shop, food], [food]);
    // The User is looking at Lantern, signed in there; the message names
    // other Companies of the lab's.
    const turn = await say("placeholder Juniper and Northwind words", {
      company: food,
      ...modelled,
    });
    expect(turn.status).toBe(200);
    expect(turn.answer.from).toEqual(lantern);
    expect(turn.answer.mode).toBe("anthropic");
    expect(turn.answer).not.toHaveProperty("before");
    expect(turn.answer).not.toHaveProperty("choices");
    expect(turn.answer).not.toHaveProperty("connections");
    expect(run.connections.map((c) => c.url)).toEqual([shop, food]);
    expect(run.connections[1]!.accountToken).toBe(
      "refresh-noodles.localhost:4200",
    );
    expect(discover).not.toHaveBeenCalledWith(air, expect.anything());
    for (const request of carried()) {
      expect(new URL(request.url).origin).toBe(food);
      expect(request.url).not.toContain("/oauth/revoke");
    }
  });

  it("go to the Company for every request the page's cards suggest", async () => {
    for (const card of cards) {
      const run = await conversation(
        card.url === shop ? [shop] : [shop, card.url],
        [card.url],
      );
      for (const phrase of [...card.open, ...card.account, card.ask]) {
        vi.setSystemTime((now += 61_000));
        // Demo mode runs the examples; Fernwick's plan switch is none, and
        // a model is asked it.
        const turn = await say(phrase, {
          company: card.url,
          ...(phrase === card.ask && !card.demoChange ? modelled : {}),
        });
        expect(turn.answer.from, phrase).toEqual({
          origin: card.url,
          name: card.name,
        });
        expect(turn.answer, phrase).not.toHaveProperty("before");
        // No question of Iris's: at most the examples to try next, each
        // at the Company whose answer offered it.
        for (const choice of turn.answer.choices ?? [])
          expect(choice.answer, phrase).toEqual({
            message: expect.any(String),
            company: card.url,
          });
      }
      expect(run.connections.map((c) => c.url)).toContain(card.url);
      expect(run).not.toHaveProperty("removing");
    }
    expect(JSON.stringify(sent())).not.toContain("/oauth/revoke");
  });
});

describe("making room for one more Company, at six", () => {
  /** Six Companies, Juniper not among them, each asked something once. */
  async function full(signedIn: string[] = []) {
    const run = await conversation(
      [food, bank, air, power, travel, books],
      signedIn,
    );
    // Lantern was used longest ago; the others since, Birch Books last.
    for (const connection of run.connections)
      recordTurn(run, connection, "what's new?", "Nothing new.");
    return run;
  }
  /** The User asks to connect Juniper, by its full name, as the reading finds it. */
  const connectJuniper = (more: Read = {}) =>
    command("connect", "placeholder Juniper Market", "Juniper Market", {
      about: ["Juniper"],
      ...more,
    });
  const swapButtons = (remove: string, removeName: string) => [
    {
      label: `Remove ${removeName} and connect Juniper Market`,
      answer: { swap: { remove, connect: shop } },
    },
    { label: "Choose another", answer: { swap: { connect: shop } } },
    { label: `Keep ${removeName}`, answer: { keep: [remove] } },
  ];

  it("asks once whether to remove the one used least recently, and connects nothing until the User answers", async () => {
    const run = await full();
    const asked = await connectJuniper();
    expect(asked.answer).toMatchObject({
      text: "This conversation already has 6 companies. Shall I remove Lantern Noodle Bar, the one you haven't used for longest, and connect Juniper Market?",
      mode: "own",
      choices: swapButtons(food, "Lantern Noodle Bar"),
    });
    expect(asked.answer).not.toHaveProperty("from");
    expect(discoveredNew()).toEqual([]);
    expect(carried()).toEqual([]);
    expect(run.connections).toHaveLength(6);
    expect(run.removing).toEqual({ remove: [food], connect: shop });
    // Another message drops the question: nothing is removed.
    await say("placeholder words", modelled);
    expect(run.removing).toBeUndefined();
    expect(run.connections).toHaveLength(6);
  });

  it("removes that one and connects the new one on a typed yes", async () => {
    const run = await full();
    await connectJuniper();
    picks("remove", "yes");
    const done = await say("yes", modelled);
    expect(done.answer).toMatchObject({
      text: `I've removed Lantern Noodle Bar from this conversation. You can connect it again at any time. I've connected Juniper Market. Listed for Juniper Market: ${listedTopics["Juniper Market"]}. You can ask it something now. If a request needs your account there, I'll offer you a sign-in.`,
      mode: "own",
    });
    expect(run.connections.map((c) => c.url)).toEqual([
      bank,
      air,
      power,
      travel,
      books,
      shop,
    ]);
    expect(discoveredNew()).toHaveLength(1);
  });

  it("keeps the Companies as they are on a no, or with the button", async () => {
    const run = await full();
    await connectJuniper();
    picks("keep_it_there", "no");
    const kept = await say("no", modelled);
    expect(kept.answer.text).toBe(
      "OK, this conversation's companies stay as they are, and I haven't connected Juniper Market.",
    );
    const again = await connectJuniper();
    const pressed = await press(again.answer.choices[2]);
    expect(pressed.answer.text).toBe(kept.answer.text);
    expect(run.connections).toHaveLength(6);
    expect(discoveredNew()).toEqual([]);
    expect(carried()).toEqual([]);
  });

  it("lets the User choose another to remove", async () => {
    const run = await full();
    const asked = await connectJuniper();
    const which = await press(asked.answer.choices[1]);
    expect(which.answer.text).toBe(
      "Which company shall I remove to connect Juniper Market: Lantern Noodle Bar, Harborline Bank, Northwind Air, Fernwick Power & Light, Acme Travel or Birch Books?",
    );
    expect(which.answer.choices).toHaveLength(6);
    expect(which.answer.choices[4]).toEqual({
      label: "Remove Acme Travel and connect Juniper Market",
      answer: { swap: { remove: travel, connect: shop } },
    });
    expect(run.connections).toHaveLength(6);
    await press(which.answer.choices[4]);
    expect(run.connections.map((c) => c.url)).toEqual([
      food,
      bank,
      air,
      power,
      books,
      shop,
    ]);
  });

  it("follows the removal's rules: asks with what it takes, and never removes one whose approval's outcome is unknown", async () => {
    const run = await full([food, travel]);
    run.connections[1]!.operations = {
      op_1: {
        operation_id: "op_1",
        revision: "r1",
        state: "uncertain",
        expires_at: "2030-01-01T00:00:00Z",
        approval: { approved_at: 1, reference: "apr_1" },
      },
    };
    const asked = await connectJuniper();
    // Lantern is signed in: the question says what removing it takes.
    expect(asked.answer.text).toBe(
      "This conversation already has 6 companies. Shall I remove Lantern Noodle Bar, the one you haven't used for longest, and connect Juniper Market? That revokes the access you gave me there, and what I read with your account will be gone from here.",
    );
    // Harborline can't be removed, so it isn't offered.
    const which = await press(asked.answer.choices[1]);
    expect(
      which.answer.choices.map(
        (c: { answer: { swap: { remove: string } } }) => c.answer.swap.remove,
      ),
    ).toEqual([food, air, power, travel, books]);
    // Acme Travel is signed in: chosen from the list, it is asked about
    // first, with what it takes, and only the yes removes it.
    const chosen = await press(which.answer.choices[3]);
    expect(chosen.answer.text).toBe(
      "This conversation already has 6 companies. Shall I remove Acme Travel and connect Juniper Market? That revokes the access you gave me there, and what I read with your account will be gone from here.",
    );
    expect(run.connections).toHaveLength(6);
    picks("remove", "yes, remove it");
    const done = await say("yes, remove it", modelled);
    expect(done.answer.text).toMatch(
      /^I've removed Acme Travel from this conversation and revoked the access you gave me there\..* I've connected Juniper Market\./,
    );
    expect(run.connections.map((c) => c.url)).toEqual([
      food,
      bank,
      air,
      power,
      books,
      shop,
    ]);
    // With every one blocked, nothing is offered and nothing removed.
    const stuck = await full();
    for (const connection of stuck.connections)
      connection.operations = run.connections[1]!.operations;
    expect((await connectJuniper()).answer.text).toBe(
      "This conversation already has 6 companies, and none of them can be removed right now, so I haven't connected Juniper Market.",
    );
    expect(stuck.connections).toHaveLength(6);
  });

  it.each([
    [
      "es",
      "Esta conversación ya tiene 6 empresas. ¿Quito Lantern Noodle Bar, la que hace más tiempo que no usas, y conecto Juniper Market?",
      [
        "Quitar Lantern Noodle Bar y conectar Juniper Market",
        "Elegir otra",
        "Mantener Lantern Noodle Bar",
      ],
      "De acuerdo, las empresas de esta conversación siguen igual y no he conectado Juniper Market.",
    ],
    [
      "ca",
      "Aquesta conversa ja té 6 empreses. Trec Lantern Noodle Bar, la que fa més temps que no fas servir, i connecto Juniper Market?",
      [
        "Treure Lantern Noodle Bar i connectar Juniper Market",
        "Triar-ne una altra",
        "Mantenir Lantern Noodle Bar",
      ],
      "D'acord, les empreses d'aquesta conversa es queden igual i no he connectat Juniper Market.",
    ],
    [
      "fr",
      "Cette conversation a déjà 6 entreprises. Je retire Lantern Noodle Bar, celle que vous n'avez pas utilisée depuis le plus longtemps, et je connecte Juniper Market ?",
      [
        "Retirer Lantern Noodle Bar et connecter Juniper Market",
        "En choisir une autre",
        "Garder Lantern Noodle Bar",
      ],
      "D'accord, les entreprises de cette conversation restent telles quelles, et je n'ai pas connecté Juniper Market.",
    ],
    [
      "en",
      "This conversation already has 6 companies. Shall I remove Lantern Noodle Bar, the one you haven't used for longest, and connect Juniper Market?",
      [
        "Remove Lantern Noodle Bar and connect Juniper Market",
        "Choose another",
        "Keep Lantern Noodle Bar",
      ],
      "OK, this conversation's companies stay as they are, and I haven't connected Juniper Market.",
    ],
  ] as const)(
    "asks in the conversation's language (%s), and takes its yes and no",
    async (language, question, labels, kept) => {
      const run = await full();
      run.language = language;
      const asked = await connectJuniper({ language });
      expect(asked.answer.text).toBe(question);
      expect(
        asked.answer.choices.map((c: { label: string }) => c.label),
      ).toEqual(labels);
      // "Choose another", in the same language.
      expect(
        (await press(asked.answer.choices[1])).answer.choices,
      ).toHaveLength(6);
      await connectJuniper({ language });
      picks("keep_it_there", "placeholder no");
      expect((await say("placeholder no", modelled)).answer.text).toBe(kept);
      expect(run.connections).toHaveLength(6);
      await connectJuniper({ language });
      picks("remove", "placeholder yes");
      await say("placeholder yes", modelled);
      expect(run.connections.map((c) => c.url)).not.toContain(food);
      expect(run.connections.map((c) => c.url)).toContain(shop);
    },
  );

  /** The User asks to connect an address they typed, as the reading finds it. */
  const connectAddress = (rest?: string) =>
    command(
      "connect",
      `placeholder https://travel.example${rest ? `, ${rest}` : ""}`,
      "placeholder",
      {
        address: "https://travel.example",
        ...(rest ? { besides: rest } : {}),
      },
    );

  it("asks the same for an address the User typed, and connects that address", async () => {
    const run = await conversation([shop, food, bank, air, power, books]);
    const asked = await connectAddress();
    expect(asked.answer.text).toBe(
      "This conversation already has 6 companies. Shall I remove Juniper Market, the one you haven't used for longest, and connect travel.example?",
    );
    expect(asked.answer.choices[0]).toEqual({
      label: "Remove Juniper Market and connect travel.example",
      answer: { swap: { remove: shop, connect: travel } },
    });
    await press(asked.answer.choices[0]);
    expect(run.connections.map((c) => c.url)).toEqual([
      food,
      bank,
      air,
      power,
      books,
      travel,
    ]);
    // A button may name only that address, or one of the lab's.
    const other = await press({
      answer: { swap: { remove: food, connect: "https://evil.example" } },
    });
    expect(other.status).toBe(400);
    expect(other.answer.code).toBe("invalid_answer");
    expect(run.connections).toHaveLength(6);
  });

  it("lets the User choose another for an address they typed, and keeps what else they asked", async () => {
    const run = await conversation([shop, food, bank, air, power, books]);
    const asked = await connectAddress("placeholder rest");
    const which = await press(asked.answer.choices[1]);
    expect(which.answer.text).toBe(
      "Which company shall I remove to connect travel.example: Juniper Market, Lantern Noodle Bar, Harborline Bank, Northwind Air, Fernwick Power & Light or Birch Books?",
    );
    expect(run.removing).toMatchObject({
      connect: travel,
      which: true,
      rest: "placeholder rest",
    });
    // A yes says nothing about which: nothing is removed.
    expect((await say("yes")).answer.text).not.toMatch(/removed/);
    expect(run.connections).toHaveLength(6);
    // Asked again, the pick removes Harborline and connects the address,
    // then asks the rest of the message there.
    const again = await press(
      (await connectAddress("placeholder rest")).answer.choices[1],
    );
    const picked = await post({
      answer: again.answer.choices[2].answer,
      ...modelled,
    });
    expect(picked.status).toBe(200);
    expect(picked.answer.before).toMatch(
      /^I've removed Harborline Bank from this conversation\..* I've connected Acme Travel\./,
    );
    expect(picked.answer.from).toEqual({ origin: travel, name: "Acme Travel" });
    expect(run.connections.map((c) => c.url)).toEqual([
      shop,
      food,
      air,
      power,
      books,
      travel,
    ]);
  });

  it("keeps all of them on a no to “which one”", async () => {
    const run = await conversation([shop, food, bank, air, power, books]);
    const asked = await connectAddress();
    await press(asked.answer.choices[1]);
    picks("keep_it_there", "no");
    expect((await say("no", modelled)).answer.text).toBe(
      "OK, this conversation's companies stay as they are, and I haven't connected travel.example.",
    );
    expect(run.connections).toHaveLength(6);
    expect(discoveredNew()).toEqual([]);
  });

  it("connects at once with “Choose another” when there is room by then", async () => {
    const run = await conversation([food, bank]);
    const done = await press({ answer: { swap: { connect: shop } } });
    expect(done.answer.text).toMatch(/^I've connected Juniper Market\./);
    expect(done.answer).not.toHaveProperty("choices");
    expect(run.connections.map((c) => c.url)).toEqual([food, bank, shop]);
  });

  it("says a button for an address is stale once its question is gone, and connects nothing", async () => {
    const run = await conversation([shop, food, bank, air, power, books]);
    const asked = await connectAddress();
    await say("placeholder words", modelled);
    const stale = await press(asked.answer.choices[0]);
    expect(stale).toEqual({
      status: 400,
      answer: {
        code: "invalid_answer",
        error:
          "That question is no longer open, so nothing was removed or connected. To connect that company, give its address again.",
      },
    });
    expect(run.connections).toHaveLength(6);
  });
});

describe("an address the User types", () => {
  it("is read as an address, never for a word of the lab's in it", async () => {
    const run = await conversation([shop]);
    discover.mockImplementation(async (url: string) =>
      discovered(new URL(url).origin, "Bank Example"),
    );
    const turn = await command(
      "connect",
      "placeholder https://bank.example",
      "placeholder",
      { address: "https://bank.example" },
    );
    expect(turn.answer.text).toMatch(/^I've connected Bank Example\./);
    expect(discover).toHaveBeenCalledWith("https://bank.example", {
      allowedPrivateOrigins: [],
    });
    expect(run.connections.map((c) => c.url)).toEqual([
      shop,
      "https://bank.example",
    ]);
  });

  it.each([
    ["en", "https://travel.example", "https://travel.example"],
    ["es", "placeholder https://travel.example", "https://travel.example"],
    ["ca", "placeholder travel.example", "travel.example"],
    ["fr", "placeholder <https://travel.example>.", "https://travel.example"],
  ] as const)(
    "connects the address the reading copied from the message (%s), with no turn of the model",
    async (language, message, address) => {
      const run = await conversation([shop]);
      run.language = language;
      const turn = await command("connect", message, "travel", {
        address,
        language,
      });
      expect(turn.answer.mode).toBe("own");
      expect(
        turn.answer.text.startsWith(
          line(language, "connected", { names: ["Acme Travel"] }),
        ),
      ).toBe(true);
      expect(run.connections.map((c) => c.url)).toEqual([shop, travel]);
      expect(model).not.toHaveBeenCalled();
    },
  );

  it("reads nothing at an address the message doesn't hold as typed, or that isn't one", async () => {
    const run = await conversation([shop]);
    // One the message doesn't hold, and two it holds that are no address
    // the page's field would take.
    for (const [message, address] of [
      ["placeholder words", "https://elsewhere.example"],
      ["placeholder javascript:alert(1)", "javascript:alert(1)"],
      [
        "placeholder https://user:pw@travel.example",
        "https://user:pw@travel.example",
      ],
    ] as const) {
      const turn = await command("connect", message, "placeholder", {
        address,
      });
      expect(turn.answer.text, address).toMatch(/^Which company\?/);
    }
    expect(discoveredNew()).toEqual([]);
    expect(run.connections.map((c) => c.url)).toEqual([shop]);
  });
});

describe("which Company a message is for", () => {
  const harborline = { origin: bank, name: "Harborline Bank" };
  const northwind = { origin: air, name: "Northwind Air" };
  const matcha = "Add a matcha ice cream and move it to Sunday lunchtime.";
  const upgrade = "Upgrade my NA 118 flight to Business.";

  describe("in demo mode, which runs its scripted examples", () => {
    it("guides a message that is no example, from no Company, and sends nothing", async () => {
      const run = await conversation([bank, food], [bank, food]);
      const turn = await say("placeholder words");
      const guided = demoGuidedReply(["harborline", "lantern"]);
      const at: Record<string, string> = { harborline: bank, lantern: food };
      expect(turn.answer).toMatchObject({
        text: line("en", "demoGuided", { none: false }),
        mode: "own",
        // Each button runs at its own Company, which is connected.
        choices: guided.examples.map((e) => ({
          label: e.text,
          answer: { message: e.text, company: at[e.company] },
        })),
      });
      expect(turn.answer).not.toHaveProperty("from");
      expect(carried()).toEqual([]);
      expect(run.calls).toBe(0);
      // A button sends its example, as the User's line, to its Company.
      const pressed = await press(
        turn.answer.choices.find(
          (c: { answer: { message: string } }) =>
            c.answer.message === "Transfer $500 from checking to savings.",
        ),
      );
      expect(pressed.answer.from).toEqual(harborline);
      for (const request of carried())
        expect(new URL(request.url).origin).toBe(bank);
      expect(shown(run).at(-2)).toEqual([
        "user",
        "Transfer $500 from checking to savings.",
        bank,
      ]);
    });

    it("refuses a button's message that is no example of the demo's", async () => {
      const run = await conversation([bank, food]);
      const forged = await post({
        answer: { message: "Disconnect from Harborline Bank" },
      });
      expect(forged.status).toBe(400);
      expect(run.connections).toHaveLength(2);
      expect(run.transcript).toBeUndefined();
    });

    it("connects nothing on typed words that would be a command: demo mode reads none", async () => {
      const run = await conversation([bank, food]);
      const turn = await say("connect with Northwind");
      expect(turn.answer.mode).toBe("own");
      expect(read).not.toHaveBeenCalled();
      expect(discoveredNew()).toEqual([]);
      expect(run.connections).toHaveLength(2);
    });

    it("sends an example to its own Company, after a turn with another", async () => {
      await conversation([bank, food], [bank]);
      await say("my balance", { company: bank });
      transport.mockClear();
      const turn = await say(matcha);
      expect(turn.answer.from).toEqual(lantern);
      for (const request of carried())
        expect(new URL(request.url).origin).toBe(food);
    });

    it("sends words that are an example at several Companies to the connected one", async () => {
      const run = await conversation([bank, food]);
      // "my orders" is an example at Juniper and at Lantern; only Lantern
      // is connected, so Juniper is not connected for it.
      const turn = await say("my orders");
      expect(turn.answer.from).toEqual(lantern);
      expect(run.connections.map((c) => c.url)).toEqual([bank, food]);
      for (const request of carried())
        expect(new URL(request.url).origin).toBe(food);
    });

    it("follows the page's choice over anything else", async () => {
      await conversation([bank, food]);
      const turn = await say("my account balances", { company: bank });
      expect(turn.answer.from).toEqual(harborline);
      // An example of Lantern's, for the bank: no example of the bank's.
      transport.mockClear();
      const other = await say(matcha, { company: bank });
      expect(other.answer).toMatchObject({ mode: "own" });
      expect(other.answer).not.toHaveProperty("from");
      expect(carried()).toEqual([]);
    });

    it("connects an example's Company that isn't connected, and asks it there", async () => {
      const run = await conversation([bank, food], [bank]);
      const turn = await say(upgrade);
      expect(turn.status).toBe(200);
      const before =
        "That's one for Northwind Air, so I connected it to this conversation.";
      expect(turn.answer).toMatchObject({
        before,
        from: northwind,
        mode: "demo",
      });
      expect(turn.answer.signedIn).toBe(false);
      expect(run.connections.map((c) => c.url)).toEqual([bank, food, air]);
      expect(discover).toHaveBeenCalledWith(air, { allowedPrivateOrigins: [] });
      for (const [url] of discover.mock.calls) expect(url).toBe(air);
      // Asked of Northwind alone, signed out: nothing of Harborline's.
      for (const request of carried()) {
        expect(new URL(request.url).origin).toBe(air);
        expect(request.carried).not.toContain("harbor.localhost");
      }
      expect(shown(run)).toEqual([
        ["user", upgrade, air],
        ["assistant", before, air],
        ["assistant", turn.answer.text, air],
      ]);
    });

    it("at six Companies, asks to make room for it, and asks the request there once it has", async () => {
      const run = await conversation([shop, food, bank, power, travel, books]);
      const turn = await say(upgrade);
      expect(turn.answer).toMatchObject({
        text: "This conversation already has 6 companies. Shall I remove Juniper Market, the one you haven't used for longest, and connect Northwind Air? I'll ask the rest of your message after that.",
        mode: "own",
        choices: [
          {
            label: "Remove Juniper Market and connect Northwind Air",
            answer: { swap: { remove: shop, connect: air } },
          },
          { label: "Choose another", answer: { swap: { connect: air } } },
          { label: "Keep Juniper Market", answer: { keep: [shop] } },
        ],
      });
      expect(turn.answer).not.toHaveProperty("from");
      expect(discoveredNew()).toEqual([]);
      expect(carried()).toEqual([]);
      expect(run.connections).toHaveLength(6);
      // The User's yes: Juniper goes, Northwind comes, and the request
      // that waited is asked there.
      const swapped = await press(turn.answer.choices[0]);
      expect(swapped.answer.before).toBe(
        "I've removed Juniper Market from this conversation. You can connect it again at any time. I've connected Northwind Air. Listed for Northwind Air: flights, trips and baggage.",
      );
      expect(swapped.answer.from).toEqual(northwind);
      expect(run.connections.map((c) => c.url)).toEqual([
        food,
        bank,
        power,
        travel,
        books,
        air,
      ]);
      for (const request of carried())
        expect(new URL(request.url).origin).toBe(air);
    });
  });

  it("does not send the Company name when a connect-only offer is accepted after separate discovery", async () => {
    const run = await conversation([food]);
    run.asking = {
      connect: { company: food, name: "Lantern Noodle Bar", asked: "" },
    };
    const turn = await press({ answer: { connect: food } });
    expect(turn.answer.text).toBe(
      "This conversation is already connected to Lantern Noodle Bar.",
    );
    expect(carried()).toEqual([]);
    expect(model).not.toHaveBeenCalled();
    expect(run.asking).toBeUndefined();
  });

  describe("with a model selected", () => {
    const key = { provider: "anthropic", apiKey: "sk-test-not-a-secret-4242" };

    it("offers a lab Company whose name alone is the message, without the routing question, and connects it when the reading names it and the name is written in full", async () => {
      const run = await conversation([shop, bank, power]);
      recordTurn(run, run.connections[2]!, "my bill", "Your bill is $80.");
      // No reading that names it: offered, its name alone.
      const offered = await say("lantern", key);
      expect(offered.answer).toMatchObject({
        mode: "own",
        text: line("en", "offerConnect", {
          name: "Lantern Noodle Bar",
          goOn: false,
        }),
        choices: [{ answer: { connect: food } }],
      });
      expect(run.asking).toEqual({
        connect: { company: food, name: "Lantern Noodle Bar", asked: "" },
      });
      expect(run.connections).toHaveLength(3);
      // The reading names it, but only the word its name begins with is
      // the User's: still offered, nothing connected.
      const naming = () =>
        read.mockImplementationOnce(async (_p: string, q: { prompt: string }) =>
          readingAnswer({
            kind: "request",
            mentions: [companyId(readingSent(q), "Lantern")!],
          }),
        );
      naming();
      const short = await say("lantern", key);
      expect(short.answer.text).toBe(offered.answer.text);
      expect(run.connections).toHaveLength(3);
      // Its full name, and the reading names it: connected, in Iris's own
      // words, not as the last turn's Company.
      naming();
      const turn = await say("lantern noodle bar", key);
      expect(turn.answer).toMatchObject({
        mode: "own",
        text: expect.stringMatching(/^I've connected Lantern Noodle Bar\./),
      });
      expect(turn.answer).not.toHaveProperty("from");
      expect(choose).not.toHaveBeenCalled();
      expect(model).not.toHaveBeenCalled();
      expect(carried()).toEqual([]);
      expect(run.connections.map((c) => c.url)).toEqual([
        shop,
        bank,
        power,
        food,
      ]);
    });

    it("goes where the routing question chooses, and the model is told no key or token", async () => {
      const run = await conversation([bank, food], [bank, food]);
      choose.mockResolvedValueOnce(bank);
      model.mockResolvedValueOnce("Your checking account is open.");
      const turn = await say("placeholder words", key);
      expect(turn.answer.from).toEqual(harborline);
      expect(turn.answer.text).toBe("Your checking account is open.");
      for (const request of carried())
        expect(new URL(request.url).origin).toBe(bank);
      expect(choose).toHaveBeenCalledTimes(1);
      const [provider, question, config] = choose.mock.calls[0]!;
      expect(provider).toBe("anthropic");
      expect(config).toEqual({ apiKey: key.apiKey });
      const words = JSON.stringify(question);
      expect(words).not.toContain("sk-test");
      expect(words).not.toMatch(/refresh-|access-/);
      expect(JSON.parse(question.prompt).message).toBe("placeholder words");
      // A model that fails leaves it to the exact name in the message.
      choose.mockRejectedValueOnce(new Error("HTTP 500"));
      const next = await say("placeholder Lantern words", key);
      expect(next.answer).toMatchObject({ from: lantern });
      expect(run.connections).toHaveLength(2);
    });

    it("goes to the one the routing question chooses after a turn with another", async () => {
      await conversation([food, bank], [bank]);
      await say("my balance", { company: bank });
      transport.mockClear();
      choose.mockResolvedValueOnce(food);
      const turn = await say("placeholder words", key);
      expect(turn.answer.from).toEqual(lantern);
      for (const request of carried())
        expect(new URL(request.url).origin).toBe(food);
    });

    it("connects one of the lab's the routing question chooses when the User names it, as the reading finds, and asks it there", async () => {
      const run = await conversation([bank, food], [bank]);
      choose.mockResolvedValueOnce(air);
      read.mockImplementationOnce(async (_p: string, q: { prompt: string }) =>
        readingAnswer({
          kind: "request",
          mentions: [companyId(readingSent(q), "Northwind")!],
        }),
      );
      const turn = await say("placeholder Northwind Air words", key);
      expect(turn.answer).toMatchObject({
        before:
          "That's one for Northwind Air, so I connected it to this conversation.",
        from: northwind,
      });
      expect(run.connections.map((c) => c.url)).toEqual([bank, food, air]);
    });

    it("offers one of the lab's the routing question chooses that the User didn't name, and connects it on a yes", async () => {
      const run = await conversation([bank, food], [bank]);
      choose.mockResolvedValueOnce(air);
      const offered = await say("placeholder words", key);
      expect(offered.answer).toMatchObject({
        text: "That looks like one for Northwind Air. Shall I connect it and go on with your request?",
        mode: "own",
        choices: [{ answer: { connect: air } }],
      });
      expect(run.connections.map((c) => c.url)).toEqual([bank, food]);
      expect(discoveredNew()).toEqual([]);
      const turn = await post({
        answer: offered.answer.choices[0].answer,
        ...key,
      });
      expect(turn.answer.from).toEqual(northwind);
      expect(run.connections.map((c) => c.url)).toEqual([bank, food, air]);
    });

    it("asks why it can't tell, and the button asks the request there", async () => {
      const run = await conversation([shop, food]);
      const asked = await say("placeholder words", key);
      expect(asked.answer).toMatchObject({
        text: "Is this for Juniper Market or Lantern Noodle Bar? Nothing in your message says which.",
        mode: "own",
        choices: [
          { label: "Juniper Market", answer: { company: shop } },
          { label: "Lantern Noodle Bar", answer: { company: food } },
        ],
      });
      expect(carried()).toEqual([]);
      // Both named exactly: both could have it.
      const both = await say("placeholder Juniper or Lantern", key);
      expect(both.answer.text).toBe(
        "Is this for Juniper Market or Lantern Noodle Bar? Both could have what you asked about.",
      );
      // The User presses a button and types nothing again.
      model.mockResolvedValueOnce("Your delivery is on Saturday.");
      const turn = await post({
        answer: both.answer.choices[1].answer,
        ...key,
      });
      expect(turn.answer.from).toEqual(lantern);
      for (const request of carried())
        expect(new URL(request.url).origin).toBe(food);
      expect(told(run).at(-2)).toEqual([
        "user",
        "placeholder Juniper or Lantern",
      ]);
      expect(
        shown(run)
          .slice(-2)
          .map(([, words]) => words),
      ).toEqual(["Lantern Noodle Bar", "Your delivery is on Saturday."]);
    });
  });
});

describe("Iris's lines for a command, in the language the reading finds", () => {
  it("connects several Companies in the reading's language, and asks nothing else", async () => {
    const run = await conversation([shop]);
    model.mockClear();
    const turn = await command(
      "connect",
      "placeholder Fernwick Power & Light y Harborline Bank",
      "Fernwick Power & Light y Harborline Bank",
      { about: ["Fernwick", "Harborline"], language: "es" },
    );
    expect(turn.answer).toMatchObject({ mode: "own" });
    expect(turn.answer).not.toHaveProperty("choices");
    expect(turn.answer.text).toBe(
      `He conectado Fernwick Power & Light y Harborline Bank. Funciones indicadas para Fernwick Power & Light: las facturas, el consumo y los cortes de suministro. Funciones indicadas para Harborline Bank: los saldos, los movimientos y las transferencias. Ya puedes preguntarles algo. Si alguna petición necesita tu cuenta en alguna de ellas, te ofreceré iniciar sesión.`,
    );
    expect(run.connections.map((c) => c.url)).toEqual([shop, power, bank]);
    // Nothing went to any model: the command ended the turn.
    expect(model).not.toHaveBeenCalled();
  });

  it("connects only once, and asks a model only the rest of the message", async () => {
    const run = await conversation([power]);
    const added = await command(
      "connect",
      "placeholder Harborline Bank",
      "Harborline Bank",
      { about: ["Harborline"], language: "es" },
    );
    expect(added.answer.text).toMatch(/^He conectado Harborline Bank\./);
    expect(model).not.toHaveBeenCalled();
    expect(run.connections.map((c) => c.url)).toEqual([power, bank]);
    // With a request after it: that part alone is asked, of the bank.
    await conversation([power]);
    const asked = await command(
      "connect",
      "placeholder Harborline Bank, placeholder rest",
      "Harborline Bank",
      { about: ["Harborline"], besides: "placeholder rest", language: "es" },
    );
    expect(asked.answer.before).toMatch(/^He conectado Harborline Bank\./);
    expect(asked.answer.from.origin).toBe(bank);
    expect(model).toHaveBeenCalledTimes(1);
    expect(lastAsked().at(-1)!.content).toBe("placeholder rest");
  });

  it.each(FOUR)(
    "(%s) keeps the conversation's language when the reading finds none in the words",
    async (language) => {
      const run = await conversation([shop]);
      // The first reading that names a language sets the conversation's.
      nextReadsAs(language);
      await say("placeholder words", modelled);
      expect(run.language).toBe(language);
      // Words that show no one language: the reading says none.
      const turn = await command(
        "connect",
        "placeholder Fernwick Power & Light",
        "Fernwick Power & Light",
        { about: ["Fernwick"], language: null },
      );
      expect(
        turn.answer.text.startsWith(
          line(language, "connected", { names: ["Fernwick Power & Light"] }),
        ),
      ).toBe(true);
      expect(run.language).toBe(language);
      expect(turn.answer.language).toBe(language);
    },
  );

  describe("with a reading that comes after its time", () => {
    const bounds = { ...READING_ASK };
    beforeEach(() => {
      READING_ASK.timeout = 20;
      READING_ASK.languageWait = 2000;
    });
    afterEach(() => {
      Object.assign(READING_ASK, bounds);
    });

    it.each(FOUR)(
      "(%s) connects nothing on a command that came too late, and offers the Company its name is of, in the language the reading finds",
      async (language) => {
        const run = await conversation([shop]);
        // The page sends a hint in another language.
        const hint = language === "en" ? "fr" : "en";
        read.mockImplementationOnce(
          async (_p: string, question: { prompt: string }) => {
            const sent = readingSent(question);
            await new Promise((resolve) => setTimeout(resolve, 100));
            return readingAnswer({
              language,
              command: "connect",
              companies: [companyId(sent, "Fernwick")!],
              because: "Fernwick",
            });
          },
        );
        const turn = await say("placeholder Fernwick", {
          ...modelled,
          language: hint,
        });
        expect(turn.answer.text).toBe(
          line(language, "offerConnect", {
            name: "Fernwick Power & Light",
            goOn: true,
          }),
        );
        expect(turn.answer.choices).toEqual([
          {
            label: "Fernwick Power & Light",
            answer: { connect: power },
            connectOffer: { origin: power, name: "Fernwick Power & Light" },
          },
        ]);
        expect(run.connections.map((c) => c.url)).toEqual([shop]);
        expect(discoveredNew()).toEqual([]);
        expect(run.language).toBe(language);
        expect(turn.answer.language).toBe(language);
      },
    );

    it.each([
      { language: undefined, deadline: 400 },
      { language: "es" as const, deadline: 20 },
    ])(
      "signals the reading fetch to abort before the answer at the $deadline ms deadline",
      async ({ language, deadline }) => {
        READING_ASK.languageWait = 400;
        const run = await conversation([shop]);
        if (language) run.language = language;
        const { askModel } = await vi.importActual<
          typeof import("@poppy-lab/llm-adapters/server")
        >("@poppy-lab/llm-adapters/server");
        read.mockImplementationOnce(askModel);
        const events: string[] = [];
        // Exercise the real adapter but never use the network. Even after
        // receiving abort, this transport never settles.
        const fetchReading = vi.fn((_url: unknown, init?: RequestInit) => {
          events.push("reading fetch");
          init?.signal?.addEventListener("abort", () =>
            events.push("reading abort"),
          );
          return new Promise<Response>(() => {});
        });
        vi.stubGlobal("fetch", fetchReading);
        let elapsed = Number.NaN;
        const from = performance.now();
        model.mockImplementationOnce(async () => {
          elapsed = performance.now() - from;
          events.push("answer model");
          return "The model's answer.";
        });
        try {
          const turn = await say("placeholder words", modelled);
          expect(turn.answer.text).toBe("The model's answer.");
          expect(events).toEqual([
            "reading fetch",
            "reading abort",
            "answer model",
          ]);
          expect(fetchReading).toHaveBeenCalledTimes(1);
          expect(run.language).toBe(language);
          if (deadline === 400) expect(elapsed).toBeGreaterThanOrEqual(380);
          else expect(elapsed).toBeLessThan(300);
        } finally {
          vi.unstubAllGlobals();
        }
      },
    );
  });

  it("keeps Iris's lines in the language the reading finds, a command's too", async () => {
    // A command shows no language of its own: the reading names none, or
    // the earlier messages' (`language_so_far`), and the conversation
    // keeps its language. A request besides is read as its own: the
    // agent's lines follow it.
    const run = await conversation([shop]);
    nextReadsAs("es");
    await say("placeholder words", modelled);
    const turn = await command(
      "connect",
      "placeholder Fernwick Power & Light",
      "Fernwick Power & Light",
      { about: ["Fernwick"] },
    );
    expect(read.mock.calls.at(-1)![1].prompt).toContain(
      '"language_so_far":"es"',
    );
    expect(turn.answer.text).toMatch(/^He conectado Fernwick Power & Light\./);
    expect(run.language).toBe("es");
    const english = await command(
      "connect",
      "placeholder Lantern Noodle Bar, placeholder rest",
      "Lantern Noodle Bar",
      { about: ["Lantern"], besides: "placeholder rest", language: "en" },
    );
    expect(english.answer.before).toMatch(/^I've connected Lantern/);
    expect(run.language).toBe("en");
  });
});

describe("a Company the routing question offers", () => {
  it("offers the one Company a request is for, and goes on with it after a yes", async () => {
    const run = await conversation([]);
    const message = "placeholder request";
    choose.mockResolvedValueOnce(routingAnswer([shop]));
    readsAs("es");
    const offer = await say(message, modelled);
    expect(offer.answer.text).toBe(
      "Parece una gestión de Juniper Market. ¿La conecto y sigo con tu petición?",
    );
    expect(run.connections).toEqual([]);
    expect(model).not.toHaveBeenCalled();
    model.mockResolvedValueOnce("Placeholder answer.");
    picks("connect", "sí");
    const yes = await say("sí", modelled);
    expect(run.connections.map((c) => c.url)).toEqual([shop]);
    expect(yes.answer.before).toMatch(/^He conectado Juniper Market\./);
    expect(yes.answer.from).toEqual(juniper);
    // The request that waited is the one asked, without retyping it.
    expect(lastAsked().at(-1)!.content).toBe(message);
    expect(shown(run).map(([role, words]) => [role, words])).toEqual([
      ["user", message],
      ["assistant", offer.answer.text],
      ["user", "sí"],
      ["assistant", yes.answer.before],
      ["assistant", "Placeholder answer."],
    ]);
  });

  it.each([
    ["es", food, "Lantern Noodle Bar"],
    ["en", air, "Northwind Air"],
    ["ca", bank, "Harborline Bank"],
    ["fr", power, "Fernwick Power & Light"],
  ] as const)(
    "offers the Company a misspelt name is of on the routing question's word, and connects it only on a yes (%s)",
    async (language, origin, name) => {
      const run = await conversation([]);
      readsAs(language);
      // A name with a letter missing: no code reads it; the routing
      // question, which sees the names, does.
      const message = `placeholder ${name.slice(0, 5)}${name.slice(6, 9)} words`;
      choose.mockResolvedValueOnce(routingAnswer([origin]));
      const offer = await say(message, modelled);
      expect(offer.answer.text).toBe(
        line(language, "offerConnect", { name, goOn: true }),
      );
      expect(offer.answer.choices).toEqual([
        {
          label: name,
          answer: { connect: origin },
          connectOffer: { origin, name },
        },
      ]);
      expect(run.connections).toEqual([]);
      expect(discoveredNew()).toEqual([]);
      expect(model).not.toHaveBeenCalled();
      // The yes connects it, and the request that waited is asked there.
      model.mockResolvedValueOnce("Done.");
      await post({ answer: offer.answer.choices[0].answer, ...modelled });
      expect(run.connections.map((c) => c.url)).toEqual([origin]);
      expect(lastAsked().at(-1)!.content).toBe(message);
    },
  );

  it("offers nothing for a word that only looks like a name, the routing question unsure", async () => {
    const run = await conversation([]);
    for (const message of [
      "placeholder lanterne words",
      "placeholder northern lights",
      "placeholder harbour line",
    ]) {
      const turn = await say(message, modelled);
      expect(turn.answer.choices?.length, message).toBe(5);
      expect(turn.answer.text, message).toBe(
        line("en", "noCompanyToAsk", {
          names: [
            "Juniper Market",
            "Lantern Noodle Bar",
            "Harborline Bank",
            "Northwind Air",
            "Fernwick Power & Light",
          ],
        }),
      );
    }
    expect(run.connections).toEqual([]);
  });

  it("asks by kind of task with three Companies, when the routing question is unsure", async () => {
    const run = await conversation([food, bank, air]);
    recordTurn(run, run.connections[2]!, "my flight", "It leaves at 9.");
    await seedRun("v".repeat(43), id, run);
    readsAs("es");
    const turn = await say("placeholder words", modelled);
    expect(turn.answer.text).toBe("¿Te refieres a pedidos, banco o viajes?");
    expect(turn.answer.choices.map((c: { label: string }) => c.label)).toEqual([
      "Lantern Noodle Bar",
      "Harborline Bank",
      "Northwind Air",
    ]);
    expect(model).not.toHaveBeenCalled();
    // The reading finds the words pick the bank, and the request that
    // waited goes there.
    picks("this_company", "placeholder", "Harborline");
    const answered = await say("placeholder", modelled);
    expect(answered.answer.from.origin).toBe(bank);
    expect(lastAsked().at(-1)!.content).toBe("placeholder words");
  });
});
