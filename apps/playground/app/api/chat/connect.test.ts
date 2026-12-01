/**
 * "connect with Lantern", typed in the chat: the User's own message
 * connects a Company to the conversation or removes one. The real runtime;
 * only the network, discovery and the model are replaced.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const transport = vi.hoisted(() =>
  vi.fn<(url: string, init?: RequestInit) => Promise<unknown>>(),
);
const discover = vi.hoisted(() => vi.fn());
const model = vi.hoisted(() => vi.fn());
// The selected model's choice of Company, before the turn.
/**
 * The reading of the User's message (`message-reading.ts`), scripted: by
 * default it keeps the conversation's language and reads nothing else.
 */
const read = vi.hoisted(() =>
  vi.fn(async (_provider: string, question: { prompt: string }) =>
    JSON.stringify({
      language: (JSON.parse(question.prompt) as { language_so_far: unknown })
        .language_so_far,
    }),
  ),
);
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
  READING_ASK,
  READING_INTRO,
  readingAnswer,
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
 * says it can help with there, in Iris's: kinds of task from those words.
 */
const publishes: Record<string, string> = {
  [shop]: "Products, delivery slots, your basket and orders",
  [food]: "Menu, delivery slots and your orders",
  [bank]: "Accounts, balances, transactions and transfers",
  [air]: "Flights, trips, seats and baggage",
  [power]: "Bills, usage, meter readings and outages",
};
const helps: Record<string, string> = {
  "Lantern Noodle Bar": "the menu, orders and deliveries",
  "Juniper Market": "orders, deliveries and your basket",
  "Harborline Bank": "balances, transactions and transfers",
  "Northwind Air": "flights, trips and baggage",
  "Fernwick Power & Light": "bills, usage and outages",
};

let count = 0;
let id = "";
/** A conversation with these Companies, signed in at the ones named. */
async function conversation(origins = [shop], signedIn: string[] = []) {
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
 * With a model selected: demo mode runs only its scripted examples, so a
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
const sent = () =>
  transport.mock.calls.map(([url, init]) => ({
    url,
    carried: JSON.stringify(init ?? {}),
  }));
const shown = (run: Run) =>
  (run.transcript ?? []).map((e) => [e.role, e.content, e.company]);
const told = (run: Run) => run.history.map((t) => [t.role, t.content]);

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

describe("“connect with <Company>”, typed in the chat", () => {
  it("connects one of the lab's Companies, and says what it offers and what comes next", async () => {
    const run = await conversation();
    const turn = await say("connect with Lantern");
    expect(turn.status).toBe(200);
    const text = `I've connected Lantern Noodle Bar. I can help you there with ${helps["Lantern Noodle Bar"]}. You can ask it something now. If a request needs your account there, I'll offer you a sign-in.`;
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
    // Session, no request to either Company.
    expect(discover).toHaveBeenCalledTimes(1);
    expect(discover).toHaveBeenCalledWith(food, { allowedPrivateOrigins: [] });
    expect(transport).not.toHaveBeenCalled();
    expect(run.connections.map((c) => c.url)).toEqual([shop, food]);
    expect(run.connections[1]!.accountToken).toBeUndefined();
    expect(run.connections[1]!.sessionId).toBeUndefined();
    expect(run.calls).toBe(0);
    // The page showed the turn as Lantern's; the model gets it without the
    // Company's own words.
    expect(shown(run)).toEqual([
      ["user", "connect with Lantern", food],
      ["assistant", text, food],
    ]);
    // What Iris can do there is in its own words, so the model gets it too.
    expect(told(run)).toEqual([
      ["user", "connect with Lantern"],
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
    // The next message, about it, is for the Company just connected.
    choose.mockResolvedValueOnce(food);
    const next = await say("What does it sell?", modelled);
    expect(next.answer).toMatchObject({ from: lantern });
  });

  it("connects and then carries on with the rest of the message at that Company", async () => {
    const run = await conversation();
    const turn = await say("Connect with Lantern and what’s on the menu?");
    expect(turn.status).toBe(200);
    const before = `I've connected Lantern Noodle Bar. I can help you there with ${helps["Lantern Noodle Bar"]}.`;
    expect(turn.answer).toMatchObject({ before, from: lantern, mode: "demo" });
    // The rest is Lantern's example, run by its plan.
    expect(turn.answer.text).toMatch(/^Protocol demo \(no LLM\)\. /);
    expect(turn.answer.connections).toHaveLength(2);
    // The rest was asked of Lantern, and nothing of Juniper.
    expect(sent().length).toBeGreaterThan(0);
    for (const request of sent())
      expect(new URL(request.url).origin).toBe(food);
    // The page shows the message once, Iris's line, then the answer.
    expect(shown(run)).toEqual([
      ["user", "Connect with Lantern and what’s on the menu?", food],
      ["assistant", before, food],
      ["assistant", turn.answer.text, food],
    ]);
    expect(told(run).map(([, words]) => words)).toEqual([
      "Connect with Lantern and what’s on the menu?",
      before,
      "what’s on the menu?",
      turn.answer.text,
    ]);
    // Each line is kept once: the connection's, then the turn's own.
    const lines = run.log!.map((line) => line.text);
    expect(lines[0]).toBe(
      "Connected to Lantern Noodle Bar · discovery read at /.well-known/poppy.json",
    );
    expect(new Set(lines).size).toBe(lines.length);
    expect(turn.answer.trace).toEqual(lines);
    expect(run.calls).toBe(1);
  });

  it("connects the first Company of a conversation that has none", async () => {
    const run = await conversation([]);
    const none = await say("What can you do?", modelled);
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
      ["user", "What can you do?", undefined],
      ["assistant", none.answer.text, undefined],
      ["user", "Lantern Noodle Bar", food],
    ]);
    // Typed, the same connects another.
    await say("Connect with Harborline Bank");
    expect(run.connections.map((c) => c.url)).toEqual([food, bank]);
  });

  it("connects several at once, every one of the lab's in one conversation", async () => {
    const run = await conversation();
    const turn = await say(
      "connect with Lantern, the bank, the airline and the utility",
    );
    expect(turn.answer.text).toBe(
      `I've connected Lantern Noodle Bar, Harborline Bank, Northwind Air and Fernwick Power & Light. ${["Lantern Noodle Bar", "Harborline Bank", "Northwind Air", "Fernwick Power & Light"].map((name) => `At ${name}, I can help you with ${helps[name]}.`).join(" ")} You can ask them something now. If a request needs your account at one of them, I'll offer you a sign-in.`,
    );
    expect(run.connections.map((c) => c.url)).toEqual([
      shop,
      food,
      bank,
      air,
      power,
    ]);
    expect(discover).toHaveBeenCalledTimes(4);
  });

  it("connects the words a person uses for a Company: the noodles bar, la banque", async () => {
    const run = await conversation();
    const turn = await say("connect to the noodles bar");
    expect(turn.answer.text).toMatch(/^I've connected Lantern Noodle Bar\./);
    await say("connect to la banque");
    expect(run.connections.map((c) => c.url)).toEqual([shop, food, bank]);
  });

  it("connects an address the User types, by discovery, as the page's field does", async () => {
    const run = await conversation();
    const turn = await say("connect to https://travel.example/");
    expect(turn.answer.text).toMatch(/^I've connected Acme Travel\./);
    expect(discover).toHaveBeenCalledWith(travel, {
      allowedPrivateOrigins: [],
    });
    expect(run.connections.map((c) => c.url)).toEqual([shop, travel]);
  });

  it("says so when the Company is connected already, and connects nothing", async () => {
    const run = await conversation([shop, food]);
    const turn = await say("also Lantern");
    expect(turn.answer.text).toBe(
      "This conversation is already connected to Lantern Noodle Bar.",
    );
    expect(turn.answer).not.toHaveProperty("connections");
    expect(discover).not.toHaveBeenCalled();
    expect(run.connections).toHaveLength(2);
    // What else was asked is still asked there.
    const more = await say("connect with Lantern and what’s on the menu?");
    expect(more.answer).toMatchObject({
      before: "This conversation is already connected to Lantern Noodle Bar.",
      from: lantern,
    });
  });

  it("says a name fits no Company, lists the lab's, and never makes an address of it", async () => {
    const run = await conversation();
    for (const [message, said] of [
      ["connect with Acme", "Acme"],
      ["connect to the pizza place", "the pizza place"],
    ]) {
      const turn = await say(message!);
      expect(turn.answer.text).toBe(
        `I don't know a company called “${said}”. I can connect Juniper Market, Lantern Noodle Bar, Harborline Bank, Northwind Air and Fernwick Power & Light. To connect one, say its name; to connect another company, give me its address.`,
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
    expect((await say("connect")).answer.text).toMatch(
      /^Which company\? I can connect /,
    );
    expect(discover).not.toHaveBeenCalled();
    expect(transport).not.toHaveBeenCalled();
    expect(run.connections).toHaveLength(1);
    // About no Company: the turns stay through any sign-out.
    expect(shown(run).every(([, , company]) => company === undefined)).toBe(
      true,
    );
  });

  it("asks which when the words fit two, and connects neither", async () => {
    const run = await conversation();
    const turn = await say("connect with Lantern or Harborline");
    expect(turn.answer).toMatchObject({
      text: "Which one do you mean: Lantern Noodle Bar or Harborline Bank?",
      choices: [
        { label: "Lantern Noodle Bar", answer: { connect: food } },
        { label: "Harborline Bank", answer: { connect: bank } },
      ],
    });
    expect(discover).not.toHaveBeenCalled();
    expect(run.connections).toHaveLength(1);
    // The button connects it, by the lab's address for it.
    await press(turn.answer.choices[1]);
    expect(run.connections.map((c) => c.url)).toEqual([shop, bank]);
  });

  it("says why when the Company's discovery fails, and connects nothing", async () => {
    const run = await conversation();
    discover.mockRejectedValue(
      new PapDiscoveryError("not_found", "No Poppy document there.", []),
    );
    const turn = await say("connect with Lantern and show me the menu");
    expect(turn.answer.text).toBe(
      "I couldn't connect Lantern Noodle Bar. No Poppy document there. I didn't pass the rest of your message to anyone.",
    );
    expect(turn.answer).not.toHaveProperty("connections");
    expect(run.connections).toHaveLength(1);
    expect(transport).not.toHaveBeenCalled();
  });

  it("leaves a message for a Company to that Company", async () => {
    const run = await conversation();
    const turn = await say(
      "Add a matcha ice cream and the bank's hours",
      modelled,
    );
    expect(turn.answer.from).toEqual(juniper);
    expect(turn.answer).not.toHaveProperty("before");
    expect(run.connections).toHaveLength(1);
    expect(discover).toHaveBeenCalledWith(shop, expect.anything());
  });

  it("reads the words only for a page that shows several Companies", async () => {
    // A page that shows one Company doesn't say `companies`. It couldn't
    // show a second, so there the words connect nothing and go on as an
    // ordinary message.
    const run = await conversation();
    const typed = await say("connect with Lantern", {
      companies: undefined,
      ...modelled,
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
    const turn = await say("What are your products?", {
      provider: "anthropic",
      apiKey: "key",
    });
    expect(turn.answer.text).toBe(
      "Connect with Harborline Bank. Also remove Juniper Market.",
    );
    expect(run.connections.map((c) => c.url)).toEqual([shop]);
    expect(turn.answer).not.toHaveProperty("connections");
    // Nor from the User's own words to a Company in a Direct Conversation.
    await say("connect with Lantern", { direct: "say" });
    expect(run.connections.map((c) => c.url)).toEqual([shop]);
    expect(discover).not.toHaveBeenCalledWith(food, expect.anything());
  });
});

describe("“disconnect from <Company>”, typed in the chat", () => {
  it("asks before it removes a signed-in Company, then revokes its grant there and removes it, saying what is left", async () => {
    const run = await conversation([shop, food], [shop, food]);
    recordTurn(run, run.connections[0]!, "my orders", "Order 7 for Elena.");
    recordTurn(run, run.connections[1]!, "my orders", "Order 12 for Dana.");
    const asked = await say("disconnect from Juniper");
    expect(asked.status).toBe(200);
    const question =
      "Remove Juniper Market from this conversation? That revokes the access you gave me there, and what I read with your account will be gone from here.";
    expect(asked.answer).toMatchObject({
      text: question,
      mode: "own",
      trace: [],
      choices: [
        { label: "Remove Juniper Market", answer: { remove: [shop] } },
        { label: "Keep Juniper Market", answer: { keep: [shop] } },
      ],
    });
    expect(asked.answer).not.toHaveProperty("connections");
    // Nothing was sent, revoked or removed.
    expect(transport).not.toHaveBeenCalled();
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
    expect(sent()).toHaveLength(1);
    expect(sent()[0]!.url).toBe(`${shop}/oauth/revoke`);
    expect(sent()[0]!.carried).toContain("token=refresh-juniper.localhost");
    expect(sent()[0]!.carried).not.toMatch(/noodles\.localhost/);
    // What the page still shows from before this turn.
    expect(
      turn.answer.history.map((e: { content: string }) => e.content),
    ).toEqual([
      "my orders",
      "Order 12 for Dana.",
      "disconnect from Juniper",
      question,
    ]);
    expect(run.connections.map((c) => c.url)).toEqual([food]);
    expect(JSON.stringify(run)).not.toMatch(/Elena|refresh-juniper/);
    // The page showed the button's label as the User's line.
    expect(shown(run).slice(-2)).toEqual([
      ["user", "Remove Juniper Market", shop],
      ["assistant", text, shop],
    ]);
    // The line is kept once.
    expect(
      run.log!.filter((line) => line.text === turn.answer.trace[0]),
    ).toHaveLength(1);
  });

  it("removes a signed-out Company without sending anything, and goes on with the rest", async () => {
    const run = await conversation([shop, food]);
    const turn = await say(
      "disconnect from Juniper and what are your products?",
      modelled,
    );
    expect(turn.answer).toMatchObject({
      before:
        "I've removed Juniper Market from this conversation. You can connect it again at any time.",
      from: lantern,
    });
    expect(turn.answer.connections).toHaveLength(1);
    expect(run.connections.map((c) => c.url)).toEqual([food]);
    for (const request of sent())
      expect(new URL(request.url).origin).toBe(food);
  });

  it("asks which Company the rest is for when two are left, and shows the message once", async () => {
    const run = await conversation([shop, food, bank]);
    const turn = await say(
      "disconnect from Juniper and what are your products?",
      modelled,
    );
    expect(turn.answer).toMatchObject({
      before:
        "I've removed Juniper Market from this conversation. You can connect it again at any time.",
      text: "Is this for Lantern Noodle Bar or Harborline Bank? Nothing in your message says which.",
      mode: "own",
    });
    expect(turn.answer).not.toHaveProperty("from");
    expect(turn.answer.connections).toHaveLength(2);
    expect(transport).not.toHaveBeenCalled();
    expect(shown(run)).toEqual([
      ["user", "disconnect from Juniper and what are your products?", shop],
      ["assistant", turn.answer.before, shop],
      ["assistant", turn.answer.text, undefined],
    ]);
    // The rest waits for the User to say which: the reading's option.
    picks("this_company", "Harborline", "Harborline");
    const answered = await say("Harborline", modelled);
    expect(answered.answer.from).toEqual({
      origin: bank,
      name: "Harborline Bank",
    });
    expect(run.history.at(-2)!.content).toBe("what are your products?");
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
    const turn = await say("remove Juniper");
    expect(turn.answer.text).toBe(
      "An approval sent to Juniper Market has an unknown outcome, so Juniper Market can't be removed yet: without Juniper Market, that approval could never be retried, and the same change could be asked for twice. Retry the same approval, which Juniper Market performs at most once, or check with Juniper Market and tell me whether the change was done.",
    );
    expect(turn.answer).not.toHaveProperty("connections");
    expect(transport).not.toHaveBeenCalled();
    expect(run.connections).toHaveLength(2);
  });

  it("says so for a Company the conversation isn't connected to", async () => {
    const run = await conversation([shop, food]);
    expect((await say("disconnect from the bank")).answer.text).toBe(
      "This conversation isn't connected to Harborline Bank.",
    );
    expect((await say("disconnect from Acme")).answer.text).toBe(
      "This conversation isn't connected to a company called “Acme”. It's connected to Juniper Market and Lantern Noodle Bar.",
    );
    expect(run.connections).toHaveLength(2);
    expect(transport).not.toHaveBeenCalled();
  });

  it("leaves a conversation with no Company when the last one goes", async () => {
    const run = await conversation();
    const turn = await say("disconnect from Juniper Market");
    expect(turn.answer.text).toBe(
      "I've removed Juniper Market from this conversation. This conversation has no company now. Connect one to go on.",
    );
    expect(turn.answer.connections).toEqual([]);
    expect(turn.answer.signedIn).toBe(false);
    expect(run.connections).toEqual([]);
  });
});

describe("words a person says to a Company about an order", () => {
  it.each([
    "remove the noodles",
    "remove noodles",
    "drop the noodles",
    "remove the takeaway",
    "remove groceries",
    "leave the restaurant",
    "remove the noodles and add an iced tea",
    "add noodles",
    "add groceries",
    "also noodles",
    "noodles too",
    "add flights",
  ])(
    "go to the Company: “%s” removes and connects nothing",
    async (message) => {
      const run = await conversation([shop, food], [food]);
      // The User is looking at Lantern, signed in there.
      const turn = await say(message, { company: food, ...modelled });
      expect(turn.status).toBe(200);
      expect(turn.answer.from).toEqual(lantern);
      expect(turn.answer.mode).toBe("anthropic");
      expect(turn.answer).not.toHaveProperty("before");
      expect(turn.answer).not.toHaveProperty("choices");
      expect(turn.answer).not.toHaveProperty("connections");
      // Lantern is still connected and signed in: nothing was revoked, and
      // no other Company was read.
      expect(run.connections.map((c) => c.url)).toEqual([shop, food]);
      expect(run.connections[1]!.accountToken).toBe(
        "refresh-noodles.localhost:4200",
      );
      expect(discover).not.toHaveBeenCalledWith(air, expect.anything());
      expect(sent().length).toBeGreaterThan(0);
      for (const request of sent()) {
        expect(new URL(request.url).origin).toBe(food);
        expect(request.url).not.toContain("/oauth/revoke");
      }
      expect(run.history.at(-2)).toMatchObject({ content: message });
    },
  );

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

describe("removing a Company on words that could also be about an order", () => {
  const question =
    "Remove Lantern Noodle Bar from this conversation? That revokes the access you gave me there, and what I read with your account will be gone from here.";
  const choices = [
    { label: "Remove Lantern Noodle Bar", answer: { remove: [food] } },
    { label: "Keep Lantern Noodle Bar", answer: { keep: [food] } },
  ];
  const removed =
    "I've removed Lantern Noodle Bar from this conversation and revoked the access you gave me there. What I read with your account there is gone from here. You can connect it again at any time.";

  it.each(["remove Lantern", "drop Lantern Noodle Bar", "leave Lantern"])(
    "asks first for “%s”, and removes nothing until the User confirms",
    async (message) => {
      const run = await conversation([shop, food], [food]);
      const asked = await say(message);
      expect(asked.answer).toMatchObject({
        text: question,
        mode: "own",
        choices,
      });
      expect(asked.answer).not.toHaveProperty("from");
      expect(asked.answer).not.toHaveProperty("connections");
      expect(transport).not.toHaveBeenCalled();
      expect(run.connections.map((c) => c.url)).toEqual([shop, food]);
      expect(run.connections[1]!.accountToken).toBe(
        "refresh-noodles.localhost:4200",
      );
      // The button removes it, by the Company's origin.
      const turn = await press(asked.answer.choices[0]);
      expect(turn.answer).toMatchObject({ text: removed, mode: "own" });
      expect(run.connections.map((c) => c.url)).toEqual([shop]);
      expect(sent().map((request) => request.url)).toEqual([
        `${food}/oauth/revoke`,
      ]);
      expect(shown(run).slice(-4)).toEqual([
        ["user", message, food],
        ["assistant", question, food],
        ["user", "Remove Lantern Noodle Bar", food],
        ["assistant", removed, food],
      ]);
    },
  );

  it("asks for a signed-out Company too, and says it can be connected again", async () => {
    const run = await conversation([shop, food]);
    const asked = await say("remove Lantern");
    expect(asked.answer).toMatchObject({
      text: "Remove Lantern Noodle Bar from this conversation? You can connect it again at any time.",
      choices,
    });
    expect(run.connections).toHaveLength(2);
    const turn = await press(asked.answer.choices[0]);
    expect(turn.answer.text).toBe(
      "I've removed Lantern Noodle Bar from this conversation. You can connect it again at any time.",
    );
    expect(run.connections.map((c) => c.url)).toEqual([shop]);
    expect(transport).not.toHaveBeenCalled();
  });

  it("keeps the Company when the User says so, with the button or in words", async () => {
    const run = await conversation([shop, food], [food]);
    const kept =
      "OK, Lantern Noodle Bar stays connected. Nothing was removed or revoked.";
    const asked = await say("remove Lantern");
    const turn = await press(asked.answer.choices[1]);
    expect(turn.answer).toMatchObject({ text: kept, mode: "own" });
    expect(turn.answer).not.toHaveProperty("choices");
    expect(shown(run).slice(-2)).toEqual([
      ["user", "Keep Lantern Noodle Bar", food],
      ["assistant", kept, food],
    ]);
    // In words, as the reading finds them: its option to keep it there.
    for (const no of ["no", "No, keep it.", "cancel"]) {
      await say("remove Lantern");
      picks("keep_it_there", no);
      expect((await say(no, modelled)).answer.text).toBe(kept);
    }
    expect(run.connections.map((c) => c.url)).toEqual([shop, food]);
    expect(run.connections[1]!.accountToken).toBe(
      "refresh-noodles.localhost:4200",
    );
    expect(transport).not.toHaveBeenCalled();
    expect(run).not.toHaveProperty("removing");
  });

  it.each(["yes", "Yes, remove it.", "remove it", "go ahead"])(
    "takes “%s”, typed, as the confirmation",
    async (yes) => {
      const run = await conversation([shop, food], [food]);
      await say("remove Lantern");
      // The reading finds the words confirm it: the removal's option.
      picks("remove", yes);
      const turn = await say(yes, modelled);
      expect(turn.answer.text).toBe(removed);
      expect(run.connections.map((c) => c.url)).toEqual([shop]);
      expect(shown(run).at(-2)).toEqual(["user", yes, food]);
    },
  );

  it("drops the question when the next message is something else", async () => {
    const run = await conversation([shop, food], [food]);
    await say("remove Lantern");
    const turn = await say("What are your products?", { company: shop });
    expect(turn.answer.from).toEqual(juniper);
    expect(run).not.toHaveProperty("removing");
    // "yes" now confirms nothing: it is a message like any other.
    const later = await say("yes", { company: shop, ...modelled });
    expect(later.answer.from).toEqual(juniper);
    expect(run.connections.map((c) => c.url)).toEqual([shop, food]);
    expect(JSON.stringify(sent())).not.toContain("/oauth/revoke");
  });

  it("asks again for a button pressed after its question was dropped", async () => {
    const run = await conversation([shop, food], [food]);
    const asked = await say("remove Lantern");
    await say("What are your products?", { company: shop });
    const turn = await press(asked.answer.choices[0]);
    expect(turn.answer).toMatchObject({ text: question, choices });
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
    const asked = await say(
      "disconnect from Juniper and what are your products?",
      modelled,
    );
    expect(asked.answer).toMatchObject({
      text: "Remove Juniper Market from this conversation? That revokes the access you gave me there, and what I read with your account will be gone from here. A proposal waiting for your approval goes with it. I'll ask the rest of your message after that.",
      mode: "own",
    });
    expect(asked.answer).not.toHaveProperty("from");
    expect(transport).not.toHaveBeenCalled();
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
    expect(run.history.at(-2)!.content).toBe("what are your products?");
  });

  it("asks about several at once, and removes all of them or none", async () => {
    const run = await conversation([shop, food, bank], [food]);
    const asked = await say("remove Juniper and Lantern");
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
    const asked = await say("connect with Juniper");
    expect(asked.answer).toMatchObject({
      text: "This conversation already has 6 companies. Shall I remove Lantern Noodle Bar, the one you haven't used for longest, and connect Juniper Market?",
      mode: "own",
      choices: swapButtons(food, "Lantern Noodle Bar"),
    });
    expect(asked.answer).not.toHaveProperty("from");
    expect(discover).not.toHaveBeenCalled();
    expect(transport).not.toHaveBeenCalled();
    expect(run.connections).toHaveLength(6);
    expect(run.removing).toEqual({ remove: [food], connect: shop });
    // Another message drops the question: nothing is removed.
    await say("never mind", modelled);
    expect(run.removing).toBeUndefined();
    expect(run.connections).toHaveLength(6);
  });

  it("removes that one and connects the new one on a typed yes", async () => {
    const run = await full();
    await say("connect with Juniper");
    picks("remove", "yes");
    const done = await say("yes", modelled);
    expect(done.answer).toMatchObject({
      text: `I've removed Lantern Noodle Bar from this conversation. You can connect it again at any time. I've connected Juniper Market. I can help you there with ${helps["Juniper Market"]}. You can ask it something now. If a request needs your account there, I'll offer you a sign-in.`,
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
    expect(discover).toHaveBeenCalledTimes(1);
  });

  it("keeps the Companies as they are on a no, or with the button", async () => {
    const run = await full();
    await say("connect with Juniper");
    picks("keep_it_there", "no");
    const kept = await say("no", modelled);
    expect(kept.answer.text).toBe(
      "OK, this conversation's companies stay as they are, and I haven't connected Juniper Market.",
    );
    const again = await say("connect with Juniper");
    const pressed = await press(again.answer.choices[2]);
    expect(pressed.answer.text).toBe(kept.answer.text);
    expect(run.connections).toHaveLength(6);
    expect(discover).not.toHaveBeenCalled();
    expect(transport).not.toHaveBeenCalled();
  });

  it("lets the User choose another to remove", async () => {
    const run = await full();
    const asked = await say("connect with Juniper");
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
    const asked = await say("connect with Juniper");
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
    expect((await say("connect with Juniper")).answer.text).toBe(
      "This conversation already has 6 companies, and none of them can be removed right now, so I haven't connected Juniper Market.",
    );
    expect(stuck.connections).toHaveLength(6);
  });

  it.each([
    [
      "es",
      "conecta con Juniper",
      "Esta conversación ya tiene 6 empresas. ¿Quito Lantern Noodle Bar, la que hace más tiempo que no usas, y conecto Juniper Market?",
      [
        "Quitar Lantern Noodle Bar y conectar Juniper Market",
        "Elegir otra",
        "Mantener Lantern Noodle Bar",
      ],
      "sí",
      "no",
      "De acuerdo, las empresas de esta conversación siguen igual y no he conectado Juniper Market.",
    ],
    [
      "ca",
      "connecta amb Juniper",
      "Aquesta conversa ja té 6 empreses. Trec Lantern Noodle Bar, la que fa més temps que no fas servir, i connecto Juniper Market?",
      [
        "Treure Lantern Noodle Bar i connectar Juniper Market",
        "Triar-ne una altra",
        "Mantenir Lantern Noodle Bar",
      ],
      "d'acord",
      "no",
      "D'acord, les empreses d'aquesta conversa es queden igual i no he connectat Juniper Market.",
    ],
    [
      "fr",
      "connecte avec Juniper",
      "Cette conversation a déjà 6 entreprises. Je retire Lantern Noodle Bar, celle que vous n'avez pas utilisée depuis le plus longtemps, et je connecte Juniper Market ?",
      [
        "Retirer Lantern Noodle Bar et connecter Juniper Market",
        "En choisir une autre",
        "Garder Lantern Noodle Bar",
      ],
      "oui",
      "non",
      "D'accord, les entreprises de cette conversation restent telles quelles, et je n'ai pas connecté Juniper Market.",
    ],
    [
      "en",
      "connect with Juniper",
      "This conversation already has 6 companies. Shall I remove Lantern Noodle Bar, the one you haven't used for longest, and connect Juniper Market?",
      [
        "Remove Lantern Noodle Bar and connect Juniper Market",
        "Choose another",
        "Keep Lantern Noodle Bar",
      ],
      "yes",
      "no",
      "OK, this conversation's companies stay as they are, and I haven't connected Juniper Market.",
    ],
  ] as const)(
    "asks in the conversation's language (%s), and takes its yes and no",
    async (language, command, question, labels, yes, no, kept) => {
      const run = await full();
      run.language = language;
      const asked = await say(command);
      expect(asked.answer.text).toBe(question);
      expect(
        asked.answer.choices.map((c: { label: string }) => c.label),
      ).toEqual(labels);
      // "Choose another", in the same language.
      expect(
        (await press(asked.answer.choices[1])).answer.choices,
      ).toHaveLength(6);
      await say(command);
      picks("keep_it_there", no);
      expect((await say(no, modelled)).answer.text).toBe(kept);
      expect(run.connections).toHaveLength(6);
      await say(command);
      picks("remove", yes);
      await say(yes, modelled);
      expect(run.connections.map((c) => c.url)).not.toContain(food);
      expect(run.connections.map((c) => c.url)).toContain(shop);
    },
  );

  it("asks the same for an address the User typed, and connects that address", async () => {
    const run = await conversation([shop, food, bank, air, power, books]);
    const asked = await say("connect to https://travel.example");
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
    const asked = await say(
      "connect to https://travel.example and what do you offer?",
    );
    const which = await press(asked.answer.choices[1]);
    expect(which.answer.text).toBe(
      "Which company shall I remove to connect travel.example: Juniper Market, Lantern Noodle Bar, Harborline Bank, Northwind Air, Fernwick Power & Light or Birch Books?",
    );
    expect(run.removing).toMatchObject({
      connect: travel,
      which: true,
      rest: "what do you offer?",
    });
    // A yes says nothing about which: nothing is removed.
    expect((await say("yes")).answer.text).not.toMatch(/removed/);
    expect(run.connections).toHaveLength(6);
    // Asked again, the pick removes Harborline and connects the address,
    // then asks the rest of the message there.
    const again = await press(
      (await say("connect to https://travel.example and what do you offer?"))
        .answer.choices[1],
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
    const asked = await say("connect to https://travel.example");
    await press(asked.answer.choices[1]);
    picks("keep_it_there", "no");
    expect((await say("no", modelled)).answer.text).toBe(
      "OK, this conversation's companies stay as they are, and I haven't connected travel.example.",
    );
    expect(run.connections).toHaveLength(6);
    expect(discover).not.toHaveBeenCalled();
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
    const asked = await say("connect to https://travel.example");
    await say("what's new?", modelled);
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
    const turn = await say("connect to https://bank.example");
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
    ["en", "https://travel.example"],
    ["es", "conecta con https://travel.example"],
    ["ca", "connecta amb travel.example"],
    ["fr", "connecte-toi à https://travel.example"],
  ])(
    "connects it alone or after the words for connecting (%s)",
    async (language, message) => {
      const run = await conversation([shop]);
      run.language = language as NonNullable<Run["language"]>;
      const turn = await say(message);
      expect(turn.answer.mode).toBe("own");
      expect(run.connections.map((c) => c.url)).toEqual([shop, travel]);
      expect(model).not.toHaveBeenCalled();
    },
  );
});

describe("which Company a message is for", () => {
  const harborline = { origin: bank, name: "Harborline Bank" };
  const northwind = { origin: air, name: "Northwind Air" };
  const matcha = "Add a matcha ice cream and move it to Sunday lunchtime.";
  const upgrade = "Upgrade my NA 118 flight to Business.";

  describe("in demo mode, which runs its scripted examples", () => {
    it("answers the User's own case by guiding, from no Company, and sends nothing", async () => {
      const run = await conversation([bank, food], [bank, food]);
      const turn = await say("what is my bank account");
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
      expect(transport).not.toHaveBeenCalled();
      expect(run.calls).toBe(0);
      // A button sends its example, as the User's line, to its Company.
      const pressed = await press(
        turn.answer.choices.find(
          (c: { answer: { message: string } }) =>
            c.answer.message === "Transfer $500 from checking to savings.",
        ),
      );
      expect(pressed.answer.from).toEqual(harborline);
      for (const request of sent())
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

    it("sends an example to its own Company, after a turn with another", async () => {
      await conversation([bank, food], [bank]);
      await say("my balance", { company: bank });
      transport.mockClear();
      const turn = await say(matcha);
      expect(turn.answer.from).toEqual(lantern);
      for (const request of sent())
        expect(new URL(request.url).origin).toBe(food);
    });

    it("sends words that are an example at several Companies to the connected one", async () => {
      const run = await conversation([bank, food]);
      // "my orders" is an example at Juniper and at Lantern; only Lantern
      // is connected, so Juniper is not connected for it.
      const turn = await say("my orders");
      expect(turn.answer.from).toEqual(lantern);
      expect(run.connections.map((c) => c.url)).toEqual([bank, food]);
      for (const request of sent())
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
      expect(transport).not.toHaveBeenCalled();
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
      for (const request of sent()) {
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
      expect(discover).not.toHaveBeenCalled();
      expect(transport).not.toHaveBeenCalled();
      expect(run.connections).toHaveLength(6);
      // The User's yes: Juniper goes, Northwind comes, and the request
      // that waited is asked there.
      const swapped = await press(turn.answer.choices[0]);
      expect(swapped.answer.before).toBe(
        "I've removed Juniper Market from this conversation. You can connect it again at any time. I've connected Northwind Air. I can help you there with flights, trips and baggage.",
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
      for (const request of sent())
        expect(new URL(request.url).origin).toBe(air);
    });
  });

  describe("with a model selected", () => {
    const key = { provider: "anthropic", apiKey: "sk-test-not-a-secret-4242" };

    it("takes a lab Company's name alone for it, and connects it in Iris's own words, not as the last turn's Company", async () => {
      // Three Companies, Fernwick's the last turn, as when the User first
      // typed "connect to the noodles bar" and then "lantern".
      const run = await conversation([shop, bank, power]);
      recordTurn(run, run.connections[2]!, "my bill", "Your bill is $80.");
      const turn = await say("lantern", key);
      expect(turn.answer).toMatchObject({
        mode: "own",
        text: expect.stringMatching(/^I've connected Lantern Noodle Bar\./),
      });
      expect(turn.answer).not.toHaveProperty("from");
      expect(choose).not.toHaveBeenCalled();
      expect(model).not.toHaveBeenCalled();
      expect(transport).not.toHaveBeenCalled();
      expect(run.connections.map((c) => c.url)).toEqual([
        shop,
        bank,
        power,
        food,
      ]);
    });

    it("goes where the model chooses, and the model is told no key or token", async () => {
      const run = await conversation([bank, food], [bank, food]);
      choose.mockResolvedValueOnce(bank);
      model.mockResolvedValueOnce("Your checking account is open.");
      const turn = await say("what is my bank account", key);
      expect(turn.answer.from).toEqual(harborline);
      expect(turn.answer.text).toBe("Your checking account is open.");
      for (const request of sent())
        expect(new URL(request.url).origin).toBe(bank);
      expect(choose).toHaveBeenCalledTimes(1);
      const [provider, question, config] = choose.mock.calls[0]!;
      expect(provider).toBe("anthropic");
      expect(config).toEqual({ apiKey: key.apiKey });
      const words = JSON.stringify(question);
      expect(words).not.toContain("sk-test");
      expect(words).not.toMatch(/refresh-|access-/);
      expect(JSON.parse(question.prompt).message).toBe(
        "what is my bank account",
      );
      // A model that fails leaves it to the names in the message.
      choose.mockRejectedValueOnce(new Error("HTTP 500"));
      const next = await say("what's on the menu at Lantern?", key);
      expect(next.answer).toMatchObject({ from: lantern });
      expect(run.connections).toHaveLength(2);
    });

    it("goes to the noodle bar for gyoza after a turn with the bank, when the model says so", async () => {
      await conversation([food, bank], [bank]);
      await say("my balance", { company: bank });
      transport.mockClear();
      choose.mockResolvedValueOnce(food);
      const turn = await say("add 2 vegetable gyoza", key);
      expect(turn.answer.from).toEqual(lantern);
      for (const request of sent())
        expect(new URL(request.url).origin).toBe(food);
    });

    it("connects one of the lab's the model chooses and the User names, and asks it there", async () => {
      const run = await conversation([bank, food], [bank]);
      choose.mockResolvedValueOnce(air);
      const turn = await say("book me a Northwind flight to Lisbon", key);
      expect(turn.answer).toMatchObject({
        before:
          "That's one for Northwind Air, so I connected it to this conversation.",
        from: northwind,
      });
      expect(run.connections.map((c) => c.url)).toEqual([bank, food, air]);
    });

    it("offers one of the lab's the model chooses that the User didn't name, and connects it on a yes", async () => {
      const run = await conversation([bank, food], [bank]);
      choose.mockResolvedValueOnce(air);
      const offered = await say("book me a flight to Lisbon", key);
      expect(offered.answer).toMatchObject({
        text: "That looks like one for Northwind Air. Shall I connect it and go on with your request?",
        mode: "own",
        choices: [{ answer: { connect: air } }],
      });
      expect(run.connections.map((c) => c.url)).toEqual([bank, food]);
      const turn = await post({
        answer: offered.answer.choices[0].answer,
        ...key,
      });
      expect(turn.answer.from).toEqual(northwind);
      expect(run.connections.map((c) => c.url)).toEqual([bank, food, air]);
    });

    it("asks why it can't tell, and the button asks the request there", async () => {
      const run = await conversation([shop, food]);
      const asked = await say("what's my latest delivery", key);
      expect(asked.answer).toMatchObject({
        text: "Is this for Juniper Market or Lantern Noodle Bar? Nothing in your message says which.",
        mode: "own",
        choices: [
          { label: "Juniper Market", answer: { company: shop } },
          { label: "Lantern Noodle Bar", answer: { company: food } },
        ],
      });
      expect(transport).not.toHaveBeenCalled();
      // Both named: both could have it.
      const both = await say("is my delivery at Juniper or Lantern?", key);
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
      for (const request of sent())
        expect(new URL(request.url).origin).toBe(food);
      expect(told(run).at(-2)).toEqual([
        "user",
        "is my delivery at Juniper or Lantern?",
      ]);
      expect(
        shown(run)
          .slice(-2)
          .map(([, words]) => words),
      ).toEqual(["Lantern Noodle Bar", "Your delivery is on Saturday."]);
    });
  });
});

describe("what the playground reports showed, typed without buttons", () => {
  it("connects several Companies named with “y” and manners, and asks nothing else", async () => {
    const run = await conversation([shop]);
    readsAs("es");
    await say("hola, ¿qué tal?", modelled);
    model.mockClear();
    const turn = await say(
      "Conecta Fernwick y Harborline, por favor",
      modelled,
    );
    expect(turn.answer).toMatchObject({ mode: "own" });
    expect(turn.answer).not.toHaveProperty("choices");
    expect(turn.answer.text).toBe(
      `He conectado Fernwick Power & Light y Harborline Bank. En Fernwick Power & Light puedo ayudarte con las facturas, el consumo y los cortes de suministro. En Harborline Bank puedo ayudarte con los saldos, los movimientos y las transferencias. Ya puedes preguntarles algo. Si alguna petición necesita tu cuenta en alguna de ellas, te ofreceré iniciar sesión.`,
    );
    expect(run.connections.map((c) => c.url)).toEqual([shop, power, bank]);
    // Nothing went to any model: the command ended the turn.
    expect(model).not.toHaveBeenCalled();
  });

  it("connects only once, and asks a model only the rest of the message", async () => {
    const run = await conversation([power]);
    readsAs("es");
    await say("hola", modelled);
    model.mockClear();
    choose.mockResolvedValue(bank);
    const added = await say("añade tambien el banco", modelled);
    expect(added.answer.text).toMatch(/^He conectado Harborline Bank\./);
    expect(added.answer.text).not.toMatch(/ya está conectada/);
    expect(model).not.toHaveBeenCalled();
    expect(run.connections.map((c) => c.url)).toEqual([power, bank]);
    // With a request after it: that part alone is asked, of the bank.
    await conversation([power]);
    await say("hola", modelled);
    model.mockClear();
    const asked = await say("añade el banco y dime mi saldo", modelled);
    expect(asked.answer.before).toMatch(/^He conectado Harborline Bank\./);
    expect(asked.answer.from.origin).toBe(bank);
    expect(model).toHaveBeenCalledTimes(1);
    const [, turns] = model.mock.calls[0]! as [string, { content: string }[]];
    expect(turns.at(-1)!.content).toBe("dime mi saldo");
  });

  it.each(["en", "es", "ca", "fr"] as const)(
    "(%s) keeps the conversation's language when the reading finds none in the words",
    async (language) => {
      const run = await conversation([shop]);
      // The first reading that names a language sets the conversation's.
      nextReadsAs(language);
      await say("placeholder words", modelled);
      expect(run.language).toBe(language);
      // Words that show no one language: the reading says none.
      read.mockResolvedValueOnce(readingAnswer({ language: null }));
      const turn = await say("connect with Fernwick", modelled);
      expect(turn.answer.text).toMatch(
        new RegExp(
          `^${line(language, "connected", { names: ["Fernwick Power & Light"] }).replace(/[.&]/g, "\\$&")}`,
        ),
      );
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

    it.each(["en", "es", "ca", "fr"] as const)(
      "(%s) says Iris's line in the language it finds, in a conversation with none yet",
      async (language) => {
        const run = await conversation([shop]);
        // The page sends a hint in another language.
        const hint = language === "en" ? "fr" : "en";
        read.mockImplementationOnce(
          () =>
            new Promise((resolve) =>
              setTimeout(() => resolve(readingAnswer({ language })), 100),
            ),
        );
        const turn = await say("connect with Fernwick", {
          ...modelled,
          language: hint,
        });
        expect(turn.answer.text).toMatch(
          new RegExp(
            `^${line(language, "connected", { names: ["Fernwick Power & Light"] }).replace(/[.&]/g, "\\$&")}`,
          ),
        );
        expect(run.language).toBe(language);
        expect(turn.answer.language).toBe(language);
      },
    );

    it("waits for a slow reading's language only while the conversation has none: later, the model is asked once the reading's own time is up", async () => {
      READING_ASK.languageWait = 400;
      /** When the turn's model is asked, from the start of the message. */
      const modelAsked = async (message: string) => {
        let at = Number.NaN;
        model.mockImplementationOnce(async () => {
          at = performance.now();
          return "The model's answer.";
        });
        // A reading that never answers.
        read.mockImplementationOnce(() => new Promise<string>(() => {}));
        const from = performance.now();
        await say(message, modelled);
        return at - from;
      };
      /** The bounds the last reading's call was given. */
      const limits = () => (read.mock.calls.at(-1) as unknown[])[3];
      const run = await conversation([shop]);
      // The conversation's first language: waited for, up to its bound,
      // and the reading's call is given that long.
      expect(await modelAsked("placeholder words")).toBeGreaterThanOrEqual(380);
      expect(limits()).toMatchObject({ timeout: 400 });
      expect(run.language).toBeUndefined();
      // Once the conversation has a language: no longer than the reading's
      // own time, and its call is bounded by that time too, a retry's
      // included.
      run.language = "es";
      expect(await modelAsked("placeholder words")).toBeLessThan(300);
      expect(limits()).toMatchObject({ timeout: 20 });
      expect(run.language).toBe("es");
    });
  });

  it("keeps Iris's lines in the language the reading finds, a command's too", async () => {
    // A command as the page spells it shows no language of its own: the
    // reading names none, or the earlier messages' (`language_so_far`),
    // and the conversation keeps its language. A request besides is read
    // as its own: the agent's lines follow it.
    const run = await conversation([shop]);
    nextReadsAs("es");
    await say("¿qué productos tenéis hoy?", modelled);
    const turn = await say("connect with Fernwick", modelled);
    expect(read.mock.calls.at(-1)![1].prompt).toContain(
      '"language_so_far":"es"',
    );
    expect(turn.answer.text).toMatch(/^He conectado Fernwick Power & Light\./);
    expect(run.language).toBe("es");
    nextReadsAs("en");
    const english = await say(
      "connect with Lantern and show me the menu please",
      modelled,
    );
    expect(english.answer.before).toMatch(/^I've connected Lantern/);
    const english2 = await conversation([shop]);
    nextReadsAs("en");
    await say("What do you have today?", modelled);
    nextReadsAs("es");
    const spanish = await say("conecta Northwind", modelled);
    expect(spanish.answer.text).toMatch(/^He conectado Northwind Air\./);
    expect(english2.language).toBe("es");
  });

  it("asks about a name typed with a typo, and a yes connects it", async () => {
    const run = await conversation([]);
    // No Company yet: the conversation starts with the lab's to choose.
    const typo = await say("Junipr", modelled);
    expect(typo.answer.text).toBe("Do you mean Juniper Market?");
    expect(typo.answer.choices).toEqual([
      { label: "Juniper Market", answer: { connect: shop } },
    ]);
    expect(run.connections).toEqual([]);
    picks("connect", "yes");
    const yes = await say("yes", modelled);
    expect(yes.answer.text).toMatch(/^I've connected Juniper Market\./);
    expect(run.connections.map((c) => c.url)).toEqual([shop]);
    expect(model).not.toHaveBeenCalled();
    // "connect with" a typo asks whether to connect it, and the button
    // answers it.
    const again = await say("connect with Harbrline", modelled);
    expect(again.answer.text).toBe("Shall I connect Harborline Bank?");
    const pressed = await press(again.answer.choices[0]);
    expect(pressed.answer.text).toMatch(/^I've connected Harborline Bank\./);
    // A no connects nothing.
    const third = await say("connect with Northwnd", modelled);
    expect(third.answer.text).toBe("Shall I connect Northwind Air?");
    picks("not_now", "no");
    const no = await say("no", modelled);
    expect(no.answer.text).toBe("I haven't connected Northwind Air.");
    expect(run.connections.map((c) => c.url)).toEqual([shop, bank]);
  });

  it("offers the one Company a request is for, and goes on with it after a yes", async () => {
    const run = await conversation([]);
    const message =
      "mañna no estare en casa, puedes mover la compra al sabado?";
    // The routing question says the request is for it.
    choose.mockResolvedValueOnce(shop);
    readsAs("es");
    const offer = await say(message, modelled);
    expect(offer.answer.text).toBe(
      "Parece una gestión de Juniper Market. ¿La conecto y sigo con tu petición?",
    );
    expect(run.connections).toEqual([]);
    expect(model).not.toHaveBeenCalled();
    model.mockResolvedValueOnce("Lo he pedido: la entrega pasa al sábado.");
    picks("connect", "sí");
    const yes = await say("sí", modelled);
    expect(run.connections.map((c) => c.url)).toEqual([shop]);
    expect(yes.answer.before).toMatch(/^He conectado Juniper Market\./);
    expect(yes.answer.from).toEqual(juniper);
    // The request that waited is the one asked, without retyping it.
    const [, turns] = model.mock.calls[0]! as [string, { content: string }[]];
    expect(turns.at(-1)!.content).toBe(message);
    expect(shown(run).map(([role, words]) => [role, words])).toEqual([
      ["user", message],
      ["assistant", offer.answer.text],
      ["user", "sí"],
      ["assistant", yes.answer.before],
      ["assistant", "Lo he pedido: la entrega pasa al sábado."],
    ]);
  });

  it.each([
    [
      "qué platos tienes hoy en lanturn, porfa?",
      "¿Te refieres a Lantern Noodle Bar? ¿La conecto y sigo con tu petición?",
      food,
      "es",
    ],
    [
      "which flights does Nortwind have to Lisbon tomorrow?",
      "Do you mean Northwind Air? Shall I connect it and go on with your request?",
      air,
      "en",
    ],
    [
      "quant tinc al compte de Harbrline?",
      "Vols dir Harborline Bank? La connecto i continuo amb la teva petició?",
      bank,
      "ca",
    ],
    [
      "combien je dois chez Fernwik ce mois-ci ?",
      "Vous voulez dire Fernwick Power & Light ? Je la connecte et je poursuis votre demande ?",
      power,
      "fr",
    ],
  ])(
    "offers the Company a sentence names with a slip, and connects it only on a yes: %j",
    async (message, offered, origin, language) => {
      const run = await conversation([]);
      readsAs(language);
      const offer = await say(message, modelled);
      expect(offer.answer.text).toBe(offered);
      expect(offer.answer.choices).toEqual([
        { label: expect.any(String), answer: { connect: origin } },
      ]);
      expect(run.connections).toEqual([]);
      expect(discover).not.toHaveBeenCalled();
      expect(model).not.toHaveBeenCalled();
      // The yes connects it, and the request that waited is asked there.
      model.mockResolvedValueOnce("Done.");
      await post({ answer: offer.answer.choices[0].answer, ...modelled });
      expect(run.connections.map((c) => c.url)).toEqual([origin]);
      const [, turns] = model.mock.calls[0]! as [string, { content: string }[]];
      expect(turns.at(-1)!.content).toBe(message);
    },
  );

  it("offers nothing for a word that only looks like a name", async () => {
    const run = await conversation([]);
    for (const message of [
      "j'ai besoin d'une lanterne pour le camping",
      "busco una linterna para la tienda",
      "the northern lights were lovely",
      "my harbour line is down",
    ]) {
      const turn = await say(message, modelled);
      expect(turn.answer.text, message).not.toMatch(
        /Do you mean|Te refieres|Vols dir|Vous voulez dire/,
      );
    }
    expect(run.connections).toEqual([]);
  });

  it("asks by kind of task for an open question with three Companies", async () => {
    const run = await conversation([food, bank, air]);
    recordTurn(run, run.connections[2]!, "my flight", "It leaves at 9.");
    await seedRun("v".repeat(43), id, run);
    choose.mockResolvedValue(air);
    readsAs("es");
    const turn = await say("qué tengo pendiente?", modelled);
    expect(turn.answer.text).toBe("¿Te refieres a pedidos, banco o viajes?");
    expect(turn.answer.choices.map((c: { label: string }) => c.label)).toEqual([
      "Lantern Noodle Bar",
      "Harborline Bank",
      "Northwind Air",
    ]);
    expect(model).not.toHaveBeenCalled();
    // The reading finds "banco" picks the bank, and the request that
    // waited goes there.
    picks("this_company", "banco", "Harborline");
    const answered = await say("banco", modelled);
    expect(answered.answer.from.origin).toBe(bank);
    const [, turns] = model.mock.calls[0]! as [string, { content: string }[]];
    expect(turns.at(-1)!.content).toBe("qué tengo pendiente?");
  });
});
