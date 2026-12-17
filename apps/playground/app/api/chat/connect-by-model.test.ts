/**
 * Connecting or removing a Company on the model's word, with Iris's own
 * `connect_company` tool, and asking about a sign-in, a sign-out or a
 * permission with `ask_account`. A Company the model would connect is
 * connected only when the reading of the User's message names it, or
 * asks to connect it, and its exact name is in their words; any other is
 * offered, with Iris's question and its button. A note, or a question
 * about the conversation, gets no such tool at all. `ask_account` only
 * ever asks. And a Company only receives what was asked of it: no tool,
 * a feedback report included, sends the User's request to a Company they
 * didn't address.
 * The real runtime; only the network, discovery and the models are
 * replaced. The turn's model is a fake that makes the tool calls a model
 * would; the reading and the routing question are scripted, and the
 * messages are placeholders.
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
  vi.fn(async (_provider: string, question: { prompt: string }) =>
    JSON.stringify({
      language: (JSON.parse(question.prompt) as { language_so_far: unknown })
        .language_so_far,
    }),
  ),
);
const choose = vi.hoisted(() => vi.fn(async () => "unsure"));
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
      ? read(provider, question)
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
      name.includes("visitor") ? { value: "w".repeat(43) } : undefined,
    set: vi.fn(),
  }),
}));
vi.mock("@poppy-lab/pap-agent/deployment", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@poppy-lab/pap-agent/deployment")>()),
  serving: () => true,
  publicMode: () => false,
  isAccountCompany: () => true,
  proposalsAllowed: () => true,
  // Fernwick's feedback address is on this machine, as in development.
  allowedLocalOrigins: () => ["http://fernwick.localhost:4500"],
}));
import {
  companyId,
  READING_INTRO,
  readingAnswer,
  readingSent,
  routingAnswer,
} from "@poppy-lab/pap-agent/testing";
import { say as line } from "@poppy-lab/pap-agent/lines";
import { connected, discovered } from "@poppy-lab/pap-agent/testing";
import { seedRun } from "@poppy-lab/pap-agent/runs";
import type { Run } from "@poppy-lab/pap-agent/runtime";
import { POST } from "./route";
import { GET as accountGET } from "../account/route";
import { GET as V1Read } from "../v1/[...path]/route";
import { recordOwn } from "@poppy-lab/pap-agent/transcript";
import { spokenText } from "@poppy-lab/pap-agent/spoken";

// The lab's own Companies, where they are for a playground on localhost.
const food = "http://noodles.localhost:4200";
const bank = "http://harbor.localhost:4300";
const power = "http://fernwick.localhost:4500";
const names: Record<string, string> = {
  [food]: "Lantern Noodle Bar",
  [bank]: "Harborline Bank",
  [power]: "Fernwick Power & Light",
};
const fernwick = { origin: power, name: "Fernwick Power & Light" };
const lantern = { origin: food, name: "Lantern Noodle Bar" };
const api = (origin: string) => ({
  servers: [{ url: origin }],
  paths: { "/api/bills": { get: { operationId: "bills" } } },
});

type Tools = Record<
  string,
  { description: string; execute: (input?: unknown) => Promise<unknown> }
>;

let count = 0;
let id = "";
async function conversation(origins: string[]) {
  const run: Run = {
    protocol: "1.0",
    visitor: "",
    expires: Date.now() + 3600000,
    calls: 0,
    busy: false,
    history: [],
    connections: origins.map((origin) => connected(origin, names[origin]!)),
  };
  id = `run_chat_words_${String(++count).padStart(4, "0")}`;
  await seedRun("w".repeat(43), id, run);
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
      body: JSON.stringify({
        provider: "anthropic",
        apiKey: "key",
        companies: true,
        ...body,
      }),
    }),
  );
  return { status: response.status, answer: await response.json() };
};
const say = (message: string) => post({ message });
/** The reading of each message after this says it is in `language`. */
const readsAs = (language: string) =>
  read.mockResolvedValue(readingAnswer({ language }));

/**
 * A model that makes these tool calls, in order, and answers with what
 * they returned, so a test reads it in the answer. Each call's result is
 * also kept in `results`.
 */
let results: unknown[] = [];
let offered: Tools = {};
const calls = (...made: Array<[string, Record<string, unknown>]>) =>
  model.mockImplementationOnce(
    async (_provider: string, _turns: unknown, tools: Tools) => {
      offered = tools;
      for (const [name, input] of made)
        results.push(await tools[name]!.execute(input));
      return "The model's answer.";
    },
  );
/** What discovery read besides the conversation's own Company. */
const discoveredElsewhere = () =>
  discover.mock.calls.filter(([url]) => new URL(url).origin !== power);
const sentTo = (origin: string) =>
  transport.mock.calls.filter(([url]) => new URL(url).origin === origin);

let now = Date.now();
afterEach(() => {
  vi.useRealTimers();
});
beforeEach(() => {
  read.mockReset();
  vi.useFakeTimers({ toFake: ["Date"], now: (now += 61_000) });
  results = [];
  offered = {};
  transport.mockReset().mockImplementation(async (url) => {
    const { origin, pathname } = new URL(url);
    if (pathname === "/poppy/openapi.json") return api(origin);
    if (pathname === "/poppy/tasks")
      return {
        excluded_tasks: [],
        feedback: { endpoint: `${origin}/poppy/feedback` },
      };
    if (pathname === "/poppy/feedback") return null;
    return { bills: [] };
  });
  // Each takes feedback reports in its tasks response (§9.3).
  discover.mockReset().mockImplementation(async (url: string) => {
    const { origin } = new URL(url);
    const company = discovered(origin, names[origin]!);
    company.profile!.tasksEndpoint = `${origin}/poppy/tasks`;
    // What Lantern publishes, which Iris says what it can do there from.
    if (origin === food)
      company.document.apis![0]!.description =
        "Menu, delivery slots and your orders";
    return company;
  });
  model.mockReset().mockResolvedValue("The model's answer.");
  choose.mockClear();
});

/** The four languages of the agent's own lines. */
const FOUR = ["en", "es", "ca", "fr"] as const;
type Language = (typeof FOUR)[number];
/**
 * The reading of the next message: `fields`, in the conversation's
 * language unless they say another, with the Companies it names
 * (`mentions`) and a command's (`companies`) by a word of the name the
 * reading was sent.
 */
const reads = (
  fields: Omit<
    NonNullable<Parameters<typeof readingAnswer>[0]>,
    "mentions" | "companies"
  > & { mentions?: string[]; companies?: string[] } = {},
) =>
  read.mockImplementationOnce(
    async (_provider: string, question: { prompt: string }) => {
      const sent = readingSent(question);
      const { mentions, companies, ...rest } = fields;
      return readingAnswer({
        language: sent.language_so_far,
        ...rest,
        ...(mentions
          ? { mentions: mentions.map((name) => companyId(sent, name)!) }
          : {}),
        ...(companies
          ? { companies: companies.map((name) => companyId(sent, name)!) }
          : {}),
      });
    },
  );
/** The routing question chooses this Company, for the next turn. */
const routesTo = (origin: string) =>
  choose.mockResolvedValueOnce(routingAnswer([origin]));
/** What Iris says it did when it connected Lantern, in each language. */
const HAPPENED: Record<Language, string> = {
  en: "I've connected Lantern Noodle Bar. Listed for Lantern Noodle Bar: the menu, orders and deliveries. You can ask it something now. If a request needs your account there, I'll offer you a sign-in.",
  es: "He conectado Lantern Noodle Bar. Funciones indicadas para Lantern Noodle Bar: la carta, los pedidos y las entregas. Ya puedes preguntarle algo. Si alguna petición necesita tu cuenta allí, te ofreceré iniciar sesión.",
  ca: "He connectat Lantern Noodle Bar. Funcions indicades per a Lantern Noodle Bar: la carta, les comandes i els lliuraments. Ja li pots preguntar alguna cosa. Si alguna petició necessita el teu compte allà, t'oferiré iniciar sessió.",
  fr: "J'ai connecté Lantern Noodle Bar. Fonctions indiquées pour Lantern Noodle Bar : la carte, les commandes et les livraisons. Vous pouvez lui demander quelque chose maintenant. Si une demande a besoin de votre compte là-bas, je vous proposerai de vous connecter.",
};

describe("connecting a Company on the model's word, in the User's language", () => {
  it.each(FOUR)(
    "connects one the reading finds the User names, its full name in their words, and the model is told what happened there (%s)",
    async (language) => {
      const run = await conversation([power]);
      run.language = language;
      routesTo(power);
      reads({ language, kind: "request", mentions: ["Lantern"] });
      calls([
        "connect_company",
        { action: "connect", company: "Lantern Noodle Bar" },
      ]);
      const turn = await say(
        `placeholder Lantern Noodle Bar words (${language})`,
      );
      expect(turn.status).toBe(200);
      // The model wrote the answer, in the User's language, from this.
      expect(results).toEqual([
        {
          done: "connected",
          what_happened: HAPPENED[language],
          companies_now: [
            { name: "Fernwick Power & Light", signed_in: false },
            { name: "Lantern Noodle Bar", signed_in: false },
          ],
          note: "Discovery was read and nothing else was sent: the user is signed out there, and signing in is offered on that company's own page when a request needs their account. Its tools aren't part of this turn: the user's next message can ask it.",
        },
      ]);
      expect(turn.answer.text).toBe("The model's answer.");
      // An answer about the conversation's Companies is Iris's own: no
      // Company's label, though the turn went to Fernwick, and Fernwick
      // isn't the last turn's Company for it.
      expect(turn.answer.mode).toBe("own");
      expect(turn.answer).not.toHaveProperty("from");
      expect(run.transcript?.at(-1)).toMatchObject({
        role: "assistant",
        content: "The model's answer.",
      });
      expect(run.transcript?.at(-1)?.company).toBeUndefined();
      // Discovery of the lab's own address for it and nothing else: no
      // Session there, no sign-in started, nothing sent to Lantern.
      expect(discoveredElsewhere().map(([url]) => url)).toEqual([food]);
      expect(sentTo(food)).toEqual([]);
      expect(run.connections.map((c) => c.url)).toEqual([power, food]);
      expect(run.connections[1]!.accountToken).toBeUndefined();
      expect(run.connections[1]!.sessionId).toBeUndefined();
      // The page gets the Companies as they are now, and the line for
      // Lantern under Lantern's name.
      expect(
        turn.answer.connections.map((c: { name: string }) => c.name),
      ).toEqual(["Fernwick Power & Light", "Lantern Noodle Bar"]);
      expect(turn.answer.traces[0]).toEqual({
        from: lantern,
        trace: [
          "Connected to Lantern Noodle Bar · discovery read at /.well-known/poppy.json",
        ],
      });
      expect(turn.answer.traces.at(-1).from).toEqual(fernwick);
      expect(run.log?.find((l) => l.company === food)?.text).toBe(
        "Connected to Lantern Noodle Bar · discovery read at /.well-known/poppy.json",
      );
    },
  );

  const unasked: Array<[string, string, () => void]> = [
    [
      "a misspelt name the reading names",
      "placeholder Lanturn words",
      () => reads({ kind: "request", mentions: ["Lantern"] }),
    ],
    [
      "the exact name the reading doesn't name",
      "placeholder Lantern words",
      () => reads({ kind: "request" }),
    ],
    [
      "no reading in time",
      "placeholder Lantern words",
      () => read.mockRejectedValueOnce(new Error("too slow")),
    ],
  ];
  it.each(
    FOUR.flatMap((language) =>
      unasked.map(
        ([why, message, reading]) => [language, why, message, reading] as const,
      ),
    ),
  )(
    "offers, and connects nothing, for %s: %s",
    async (language, _why, message, reading) => {
      const run = await conversation([power]);
      run.language = language;
      routesTo(power);
      reading();
      calls([
        "connect_company",
        { action: "connect", company: "Lantern Noodle Bar" },
      ]);
      const turn = await say(message);
      expect(turn.status).toBe(200);
      expect(results[0]).toMatchObject({ done: "not_connected" });
      expect((results[0] as { note: string }).note).toContain(
        "ask once, in one sentence, whether to connect it",
      );
      // The offer's button, and the open question its yes answers.
      expect(turn.answer.choices).toEqual([
        {
          label: "Lantern Noodle Bar",
          answer: { connect: food },
          connectOffer: { origin: food, name: "Lantern Noodle Bar" },
        },
      ]);
      expect(run.asking).toEqual({
        connect: { company: food, name: "Lantern Noodle Bar", asked: message },
      });
      expect(run.connections.map((c) => c.url)).toEqual([power]);
      expect(discoveredElsewhere()).toEqual([]);
    },
  );

  it.each(
    FOUR.flatMap((language) =>
      (["note", "about_conversation"] as const).map(
        (kind) => [language, kind] as const,
      ),
    ),
  )(
    "offers no connect_company, no feedback report and nothing that changes anything, on a message the reading says is a note or about the conversation (%s, %s)",
    async (language, kind) => {
      const run = await conversation([power]);
      run.language = language;
      routesTo(power);
      // Its exact name, in the past or as something to keep in mind: the
      // reading names it, and the message asks nothing of it.
      reads({ language, kind, mentions: ["Lantern"] });
      calls();
      const turn = await say(`placeholder Lantern note (${language})`);
      expect(turn.status).toBe(200);
      expect(Object.keys(offered)).not.toContain("connect_company");
      expect(Object.keys(offered)).not.toContain("report_unsupported_task");
      // What only reads stays: the question can still be checked.
      expect(Object.keys(offered)).toContain("bills");
      expect(run.connections.map((c) => c.url)).toEqual([power]);
      expect(
        discover.mock.calls.filter(([url]) => new URL(url).origin === food),
      ).toEqual([]);
      expect(turn.answer.choices).toBeUndefined();
      expect(run.asking).toBeUndefined();
      // The same words read as a request: every tool is offered.
      routesTo(power);
      reads({ language, kind: "request", mentions: ["Lantern"] });
      calls();
      await say(`placeholder Lantern note (${language})`);
      for (const tool of [
        "connect_company",
        "report_unsupported_task",
        "bills",
      ])
        expect(Object.keys(offered)).toContain(tool);
    },
  );

  it("is offered with the lab's names, only on a page that shows several Companies", async () => {
    await conversation([power]);
    calls();
    await say("placeholder");
    expect(offered.connect_company!.description).toContain(
      "The companies offered by name are Juniper Market, Lantern Noodle Bar, Harborline Bank, Northwind Air, Fernwick Power & Light.",
    );
    calls();
    await post({ message: "placeholder", companies: false, url: power });
    expect(offered).not.toHaveProperty("connect_company");
    expect(offered).not.toHaveProperty("ask_account");
  });

  it("says a name fits no Company, connects nothing and never makes an address of it", async () => {
    const run = await conversation([power]);
    readsAs("es");
    calls(["connect_company", { action: "connect", company: "Acme Bakery" }]);
    await say("placeholder words");
    expect(results[0]).toMatchObject({
      done: "nothing_changed",
      what_happened: expect.stringMatching(
        /^No conozco ninguna empresa llamada «Acme Bakery»\./,
      ),
    });
    expect(discoveredElsewhere()).toEqual([]);
    expect(run.connections).toHaveLength(1);
  });

  it("refuses an address the model gives, and reads nothing there", async () => {
    const run = await conversation([power]);
    for (const company of [
      "https://lantern.attacker.example",
      "lantern-noodle.example",
      "noodles.localhost:4200/.well-known/poppy.json",
    ]) {
      calls(["connect_company", { action: "connect", company }]);
      await say("placeholder words");
    }
    for (const result of results)
      expect(result).toEqual({
        done: false,
        reason:
          'Companies are connected by name, never by an address. The companies offered by name are Juniper Market, Lantern Noodle Bar, Harborline Bank, Northwind Air, Fernwick Power & Light. The user can connect another company by giving its address in their own message ("connect to https://…").',
      });
    expect(discoveredElsewhere()).toEqual([]);
    expect(run.connections).toHaveLength(1);
  });
});

describe("never connecting a Company the User didn't ask for", () => {
  it.each(FOUR)(
    "stops the model connecting one for a request, offers it once in Iris's words, and a yes goes on with no second offer (%s)",
    async (language) => {
      const run = await conversation([bank]);
      readsAs(language);
      routesTo(bank);
      // A model that tries to connect it, and offers it in its own words
      // as well.
      model.mockImplementationOnce(
        async (_provider: string, _turns: unknown, tools: Tools) => {
          results.push(
            await tools.connect_company!.execute({
              action: "connect",
              company: "Lantern Noodle Bar",
            }),
          );
          return "I didn't connect Lantern Noodle Bar because your message doesn't ask for it. Do you want me to connect Lantern Noodle Bar?";
        },
      );
      const message = `placeholder request (${language})`;
      const turn = await say(message);
      expect(turn.status).toBe(200);
      expect(results[0]).toMatchObject({ done: "not_connected" });
      expect(run.connections.map((c) => c.url)).toEqual([bank]);
      // Iris's offer is the answer, in the User's language, with its
      // button: the model's own offer goes, and no second one follows.
      const offer = line(language, "offerConnect", {
        name: "Lantern Noodle Bar",
        goOn: true,
      });
      expect(turn.answer).toMatchObject({
        text: offer,
        mode: "own",
        choices: [{ label: "Lantern Noodle Bar", answer: { connect: food } }],
      });
      expect(turn.answer.question).toBeUndefined();
      expect(run.transcript!.at(-1)).toMatchObject({
        role: "assistant",
        content: offer,
        choices: [{ answer: { connect: food } }],
      });
      expect(run.asking).toEqual({
        connect: { company: food, name: "Lantern Noodle Bar", asked: message },
      });
      results = [];
      const yes = await post({ answer: turn.answer.choices[0].answer });
      expect(yes.status).toBe(200);
      expect(run.connections.map((c) => c.url)).toEqual([bank, food]);
      const [, turns] = model.mock.calls.at(-1)! as [
        string,
        Array<{ content: string }>,
      ];
      expect(turns.at(-1)!.content).toBe(message);
      expect(yes.answer.question).toBeUndefined();
      expect(yes.answer.choices).toBeUndefined();
    },
  );

  it("keeps the model's answer when other tools ran, and carries the offer as its choice, asked once", async () => {
    const run = await conversation([bank]);
    routesTo(bank);
    const written =
      "You have no bills due. Shall I connect Lantern Noodle Bar for that?";
    model.mockImplementationOnce(
      async (_provider: string, _turns: unknown, tools: Tools) => {
        const bills = Object.entries(tools).find(([name]) =>
          /bills/.test(name),
        )![1];
        await bills.execute({});
        results.push(
          await tools.connect_company!.execute({
            action: "connect",
            company: "Lantern Noodle Bar",
          }),
        );
        return written;
      },
    );
    const turn = await say("placeholder request");
    expect(turn.status).toBe(200);
    expect(results[0]).toMatchObject({ done: "not_connected" });
    // The model's words stay, with the offer's button and no second offer.
    expect(turn.answer.text).toBe(written);
    expect(turn.answer.question).toBeUndefined();
    expect(turn.answer.choices).toEqual([
      {
        label: "Lantern Noodle Bar",
        answer: { connect: food },
        connectOffer: { origin: food, name: "Lantern Noodle Bar" },
      },
    ]);
    expect(run.transcript!.at(-1)).toMatchObject({
      content: written,
      choices: [{ answer: { connect: food } }],
    });
    expect(run.asking).toMatchObject({ connect: { company: food } });
    // The model was told to ask it once, itself.
    expect((results[0] as { note: string }).note).toContain(
      "ask once, in one sentence, whether to connect it",
    );
    expect(run.connections.map((c) => c.url)).toEqual([bank]);
  });

  /** A model that makes these calls, keeps their results, and writes `text`. */
  const writes = (
    text: string,
    ...made: Array<[string, Record<string, unknown>]>
  ) =>
    model.mockImplementationOnce(
      async (_provider: string, _turns: unknown, tools: Tools) => {
        for (const [name, input] of made)
          results.push(await tools[name]!.execute(input));
        return text;
      },
    );
  const lanternCall: [string, Record<string, unknown>] = [
    "connect_company",
    { action: "connect", company: "Lantern Noodle Bar" },
  ];

  it.each([
    ["en", "You told me you prefer short answers, so I'll keep them brief."],
    ["es", "Me dijiste que prefieres respuestas cortas."],
    ["ca", "Em vas dir que prefereixes respostes curtes."],
    ["fr", "Tu m'as dit que tu préfères des réponses courtes."],
  ])(
    "keeps a model's answer that says more than the offer, its only tool the refused connection, and carries the offer as its choice (%s)",
    async (language, answer) => {
      const run = await conversation([bank]);
      routesTo(bank);
      writes(answer, lanternCall);
      const turn = await say(`placeholder request (${language})`);
      expect(turn.status).toBe(200);
      expect(results[0]).toMatchObject({ done: "not_connected" });
      expect(turn.answer.text).toBe(answer);
      expect(turn.answer.question).toBeUndefined();
      expect(turn.answer.choices).toEqual([
        {
          label: "Lantern Noodle Bar",
          answer: { connect: food },
          connectOffer: { origin: food, name: "Lantern Noodle Bar" },
        },
      ]);
      expect(run.transcript!.at(-1)).toMatchObject({
        content: answer,
        choices: [{ answer: { connect: food } }],
      });
      expect(run.asking).toMatchObject({ connect: { company: food } });
    },
  );

  it.each([
    [
      "en",
      "Lantern Noodle Bar isn't connected here. Do you also want your balance?",
    ],
    [
      "es",
      "Lantern Noodle Bar no está conectada aquí. ¿Quieres también tu saldo?",
    ],
    ["ca", "Lantern Noodle Bar no hi és connectada. Vols també el teu saldo?"],
    [
      "fr",
      "Lantern Noodle Bar n'est pas connectée ici. Tu veux aussi ton solde ?",
    ],
  ])(
    "keeps a model's answer whose question isn't about the Company offered (%s)",
    async (language, answer) => {
      const run = await conversation([bank]);
      routesTo(bank);
      writes(answer, lanternCall);
      const turn = await say(`placeholder request (${language})`);
      expect(turn.answer.text).toBe(answer);
      expect(turn.answer.choices).toEqual([
        {
          label: "Lantern Noodle Bar",
          answer: { connect: food },
          connectOffer: { origin: food, name: "Lantern Noodle Bar" },
        },
      ]);
      expect(run.asking).toMatchObject({ connect: { company: food } });
    },
  );

  it.each([
    ["en", "You told me you keep a restaurant budget each month."],
    ["es", "Me dijiste que tienes un presupuesto para restaurantes cada mes."],
    ["ca", "Em vas dir que el teu restaurant preferit fa noodles."],
    ["fr", "Tu m'as dit que tu as un budget restaurant chaque mois."],
  ])(
    "keeps a model's answer that only uses a word for the offered Company's kind, with the offer as its button (%s)",
    async (language, answer) => {
      const run = await conversation([bank]);
      routesTo(bank);
      // The refused connection is the model's only tool call.
      writes(answer, lanternCall);
      const turn = await say(`placeholder request (${language})`);
      expect(results[0]).toMatchObject({ done: "not_connected" });
      expect(turn.answer.text).toBe(answer);
      expect(turn.answer.question).toBeUndefined();
      expect(turn.answer.choices).toEqual([
        {
          label: "Lantern Noodle Bar",
          answer: { connect: food },
          connectOffer: { origin: food, name: "Lantern Noodle Bar" },
        },
      ]);
      expect(run.transcript!.at(-1)).toMatchObject({
        content: answer,
        choices: [{ answer: { connect: food } }],
      });
      expect(run.asking).toMatchObject({ connect: { company: food } });
    },
  );

  it.each(FOUR)(
    "asks one question per answer: a sign-in the turn needs comes first and the offer is dropped, the same for the page, the transcript and a reload (%s)",
    async (language) => {
      const run = await conversation([bank]);
      routesTo(bank);
      writes(
        "Shall I connect Lantern Noodle Bar for that? A restaurant can wait. You need to sign in at the bank first.",
        lanternCall,
        ["ask_user_for_access", { need: "sign_in" }],
      );
      const turn = await say(`placeholder request (${language})`);
      expect(turn.status).toBe(200);
      expect(results).toHaveLength(2);
      // The model's own offer goes with Iris's: what else it said stays.
      expect(turn.answer.text).toBe(
        "A restaurant can wait. You need to sign in at the bank first.",
      );
      // The sign-in is the question; no offer's button anywhere.
      expect(turn.answer.question).toBeDefined();
      expect(JSON.stringify(turn.answer.question)).not.toContain(food);
      expect(turn.answer.choices).toBeUndefined();
      expect(run.asking).toMatchObject({ signin: { company: bank } });
      expect(JSON.stringify(run.transcript)).not.toContain(
        `"connect":"${food}"`,
      );
      expect(run.connections.map((c) => c.url)).toEqual([bank]);
    },
  );

  it.each(FOUR)(
    "shows the removal the model asked for as the one question after an offer, with its words and buttons (%s)",
    async (language) => {
      const run = await conversation([bank]);
      routesTo(bank);
      writes("Okay.", lanternCall, [
        "connect_company",
        { action: "remove", company: "Harborline Bank" },
      ]);
      const turn = await say(`placeholder request (${language})`);
      expect(turn.status).toBe(200);
      expect(results).toHaveLength(2);
      expect(results[1]).toMatchObject({ done: "removal_waits_for_the_user" });
      // The removal's question, shown and recorded, with its buttons.
      expect(turn.answer.question.text).toMatch(/Harborline Bank/);
      expect(
        turn.answer.question.choices.map(
          (c: { answer: Record<string, unknown> }) => Object.keys(c.answer)[0],
        ),
      ).toEqual(["remove", "keep"]);
      expect(turn.answer.choices).toBeUndefined();
      expect(run.transcript!.at(-1)).toMatchObject({
        content: turn.answer.question.text,
        choices: turn.answer.question.choices,
      });
      expect(run.removing).toBeDefined();
      expect(run.asking).toBeUndefined();
      expect(run.connections.map((c) => c.url)).toEqual([bank]);
    },
  );

  it.each(FOUR)(
    "offers, before any model, the one the routing question says a request is for, and nothing when it gives no answer (%s)",
    async (language) => {
      const run = await conversation([bank]);
      readsAs(language);
      routesTo(food);
      const turn = await say(`placeholder request (${language})`);
      expect(turn.answer).toMatchObject({
        mode: "own",
        text: line(language, "offerConnect", {
          name: "Lantern Noodle Bar",
          goOn: true,
        }),
        choices: [{ answer: { connect: food } }],
      });
      expect(model).not.toHaveBeenCalled();
      expect(run.connections.map((c) => c.url)).toEqual([bank]);
      // Lantern isn't discovered. The bank's own discovery may have started
      // while the routing question ran: it carries nothing of the request.
      expect(
        discover.mock.calls.map(([url]) => new URL(url).origin),
      ).not.toContain(food);
      expect(
        transport.mock.calls.some(([, init]) =>
          JSON.stringify(init ?? {}).includes("placeholder request"),
        ),
      ).toBe(false);
      // No answer from the routing question: nothing offered, the bank's
      // turn answers it.
      choose.mockRejectedValueOnce(new Error("down"));
      const again = await say(`placeholder request (${language})`);
      expect(again.answer.choices).toBeUndefined();
      expect(model).toHaveBeenCalled();
    },
  );
});

describe("connecting one more Company than a conversation holds, in any language", () => {
  it("asks the User, in Iris's own words after the model's, whether to make room, and changes nothing", async () => {
    const others = [
      "https://a.example",
      "https://b.example",
      "https://c.example",
      "https://d.example",
      "https://e.example",
    ];
    for (const [i, origin] of others.entries())
      names[origin] = `Company ${"ABCDE"[i]}`;
    const run = await conversation([power, ...others]);
    run.language = "es";
    reads({ language: "es", kind: "request", mentions: ["Lantern"] });
    calls(["connect_company", { action: "connect", company: "lantern" }]);
    // The turn goes to a Company of the conversation's, as any model turn.
    routesTo(power);
    const turn = await say("placeholder Lantern Noodle Bar words");
    expect(results[0]).toMatchObject({
      done: "swap_waits_for_the_user",
      note: "The conversation holds as many companies as it can. Nothing was removed or connected: Iris asks the user itself, right after your answer, whether to remove one to make room. Say in one sentence that it is full; never name a button or control.",
    });
    expect(turn.answer.mode).toBe("own");
    expect(turn.answer).not.toHaveProperty("from");
    expect(turn.answer.question).toMatchObject({
      text: "Esta conversación ya tiene 6 empresas. ¿Quito Fernwick Power & Light, la que hace más tiempo que no usas, y conecto Lantern Noodle Bar?",
      choices: [
        {
          label: "Quitar Fernwick Power & Light y conectar Lantern Noodle Bar",
          answer: { swap: { remove: power, connect: food } },
        },
        { label: "Elegir otra", answer: { swap: { connect: food } } },
        {
          label: "Mantener Fernwick Power & Light",
          answer: { keep: [power] },
        },
      ],
    });
    expect(run.connections).toHaveLength(6);
    expect(discoveredElsewhere()).toEqual([]);
    // Only the User's answer makes room.
    const done = await post({ answer: turn.answer.question.choices[0].answer });
    expect(done.answer.text).toMatch(
      /^He quitado Fernwick Power & Light de esta conversación\..* He conectado Lantern Noodle Bar\./,
    );
    expect(run.connections.map((c) => c.url)).toEqual([...others, food]);
  });
});

describe("removing a Company in the User's own language", () => {
  it("asks first, with the buttons a removal's question has, and only the User's answer removes it", async () => {
    const run = await conversation([power, food]);
    readsAs("ca");
    calls([
      "connect_company",
      { action: "remove", company: "Lantern Noodle Bar" },
    ]);
    const turn = await post({ message: "placeholder words", company: power });
    expect(results[0]).toMatchObject({
      done: "removal_waits_for_the_user",
      note: "Nothing was removed. Iris asks the user itself, right after your answer, to confirm or keep it; never name a button or control.",
    });
    expect(run.connections).toHaveLength(2);
    const question = turn.answer.question;
    // In the User's language, Catalan here, buttons and all.
    expect(question.text).toBe(
      "Trec Lantern Noodle Bar d'aquesta conversa? La pots tornar a connectar quan vulguis.",
    );
    expect(question.choices).toEqual([
      { label: "Treure Lantern Noodle Bar", answer: { remove: [food] } },
      { label: "Mantenir Lantern Noodle Bar", answer: { keep: [food] } },
    ]);
    // The User presses Remove: only then is it removed.
    const removed = await post({ answer: question.choices[0].answer });
    expect(removed.answer.text).toBe(
      "He tret Lantern Noodle Bar d'aquesta conversa. La pots tornar a connectar quan vulguis.",
    );
    expect(run.connections.map((c) => c.url)).toEqual([power]);
  });

  it("asks about a removal the reading finds before any turn of the model, and removes nothing", async () => {
    const run = await conversation([power, food]);
    reads({
      language: "es",
      command: "remove",
      companies: ["Lantern"],
      because: "Lantern",
    });
    const turn = await say("placeholder Lantern");
    // No turn of a model and no Company asked: only the reading.
    expect(read).toHaveBeenCalledTimes(1);
    expect(model).not.toHaveBeenCalled();
    expect(turn.answer.text).toBe(
      "¿Quito Lantern Noodle Bar de esta conversación? Puedes volver a conectarla cuando quieras.",
    );
    expect(run.connections).toHaveLength(2);
    // At most Lantern's own description of its API and tasks, read while
    // the reading came: nothing of the request, and no revocation.
    expect(
      sentTo(food).filter(
        ([url]) =>
          !/^\/poppy\/(?:openapi\.json|tasks)$/.test(new URL(url).pathname),
      ),
    ).toEqual([]);
  });
});

describe("asking about the User's sign-ins on the model's word (ask_account)", () => {
  const fernwickName = "Fernwick Power & Light";
  const lanternName = "Lantern Noodle Bar";
  /** Fernwick signed in, read only; Lantern signed out. */
  const signedIn = async () => {
    const run = await conversation([power, food]);
    const { token, tokenType, accountToken, scopes, tokenExpires } = connected(
      power,
      fernwickName,
      "poppy:read",
    );
    Object.assign(run.connections[0]!, {
      token,
      tokenType,
      accountToken,
      scopes,
      tokenExpires,
    });
    return run;
  };
  const asks: Array<
    [
      string,
      string,
      (language: Language) => string,
      Record<string, unknown>,
      unknown,
    ]
  > = [
    [
      "sign_out",
      "Fernwick",
      (l) => line(l, "signOutAsk", { name: fernwickName }),
      { signout: power },
      { signout: [power] },
    ],
    [
      "sign_in",
      "Lantern",
      (l) => line(l, "signInAsk", { name: lanternName }),
      { signin: { company: food, access: "read" } },
      { signin: { company: food, access: "read" } },
    ],
    [
      "change_permission",
      "Fernwick",
      (l) => line(l, "writeAsk", { name: fernwickName }),
      { signin: { company: power, access: "write" } },
      { signin: { company: power, access: "write" } },
    ],
    [
      "access",
      "Lantern",
      (l) => line(l, "signInAsk", { name: lanternName }),
      { signin: { company: food, access: "read" } },
      { signin: { company: food, access: "read" } },
    ],
  ];

  it.each(
    FOUR.flatMap((language) =>
      asks.map(
        ([action, company, text, answer, asking]) =>
          [action, language, company, text, answer, asking] as const,
      ),
    ),
  )(
    "only asks, with Iris's question and its button after the answer, for %s (%s), and changes nothing",
    async (action, language, company, text, answer, asking) => {
      const run = await signedIn();
      run.language = language;
      routesTo(power);
      reads({ language });
      calls(["ask_account", { action, company }]);
      const turn = await say(`placeholder words (${language})`);
      expect(turn.status).toBe(200);
      expect(results[0]).toMatchObject({ asked: true });
      expect(turn.answer.text).toBe("The model's answer.");
      expect(turn.answer.question).toMatchObject({
        text: text(language),
        choices: [{ answer }],
      });
      expect(turn.answer).not.toHaveProperty("signIn");
      expect(run.asking).toEqual(asking);
      // Nothing signed in or out, and no permission changed: no revocation,
      // no sign-in started, at either Company.
      expect(
        transport.mock.calls.filter(([url]) => /\/oauth\//.test(url)),
      ).toEqual([]);
      expect(run.connections[0]!.accountToken).toBe(
        "refresh-fernwick.localhost:4500",
      );
      expect(run.connections[0]!.scopes).toBe("poppy:read");
      expect(run.connections[1]!.accountToken).toBeUndefined();
      // The question is kept, as the page and a reload show it.
      expect(run.transcript!.at(-1)).toMatchObject({
        role: "assistant",
        content: text(language),
        choices: [{ answer }],
      });
    },
  );

  it("asks nothing for a Company the conversation isn't connected to, and says so to the model", async () => {
    const run = await signedIn();
    routesTo(power);
    calls(["ask_account", { action: "sign_out", company: "Harborline" }]);
    const turn = await say("placeholder words");
    expect(results[0]).toEqual({
      asked: false,
      reason:
        "No connected company goes by that name. Connected: Fernwick Power & Light, Lantern Noodle Bar.",
    });
    expect(turn.answer.question).toBeUndefined();
    expect(run.asking).toBeUndefined();
  });

  it("asks one question a turn", async () => {
    const run = await signedIn();
    routesTo(power);
    calls(
      ["ask_account", { action: "sign_out", company: "Fernwick" }],
      ["ask_account", { action: "sign_in", company: "Lantern" }],
    );
    const turn = await say("placeholder words");
    expect(results[1]).toMatchObject({ asked: false });
    expect(turn.answer.question.choices).toEqual([
      expect.objectContaining({ answer: { signout: power } }),
    ]);
    expect(run.asking).toEqual({ signout: [power] });
  });
});

/** How the agent's own line for a Company it connected begins, in each. */
const CONNECTED: Record<(typeof FOUR)[number], RegExp> = {
  en: /^I've connected Lantern Noodle Bar\./,
  es: /^He conectado Lantern Noodle Bar\./,
  ca: /^He connectat Lantern Noodle Bar\./,
  fr: /^J'ai connecté Lantern Noodle Bar\./,
};

describe("the language of the agent's own lines", () => {
  // A Company and a model that answer in French, whatever the User wrote.
  const french = () => {
    transport.mockImplementation(async (url) => {
      const { origin, pathname } = new URL(url);
      if (pathname === "/poppy/openapi.json") return api(origin);
      if (pathname === "/poppy/tasks") return { excluded_tasks: [] };
      return {
        bills: [{ note: "Votre facture est prête. Merci de la payer." }],
      };
    });
    model.mockImplementationOnce(
      async (_provider: string, _turns: unknown, tools: Tools) => {
        for (const tool of Object.values(tools))
          if (/bills/i.test(tool.description)) await tool.execute({});
        return "Bonjour ! Votre facture est prête, et je vous la montre.";
      },
    );
  };

  it("is the reading's, never a Company's or the model's", async () => {
    const run = await conversation([power]);
    french();
    read.mockResolvedValueOnce(readingAnswer({ language: "en" }));
    await say("placeholder question");
    // The answer was French; the reading said English, and so does the agent.
    const connect = await post({ answer: { connect: food } });
    expect(connect.answer.text).toMatch(CONNECTED.en);
    expect(run.language).toBe("en");
  });

  it.each(FOUR.flatMap((from) => FOUR.map((to) => [from, to] as const)))(
    "follows the reading from %s to %s, and a button's line after it",
    async (from, to) => {
      const run = await conversation([power]);
      model.mockResolvedValue("The model's answer.");
      read.mockResolvedValueOnce(readingAnswer({ language: from }));
      expect((await say("placeholder one")).answer.language).toBe(from);
      read.mockResolvedValueOnce(readingAnswer({ language: to }));
      expect((await say("placeholder two")).answer.language).toBe(to);
      // A button's label says nothing of the language: the line after it
      // is in the one the reading found last.
      const connect = await post({ answer: { connect: food } });
      expect(connect.answer.text).toMatch(CONNECTED[to]);
      expect(run.language).toBe(to);
    },
  );

  it.each([
    ["the last known language", "ca", undefined, "ca"],
    ["the last known language over the request's hint", "es", "fr-FR", "es"],
    ["the request's hint, with none known", undefined, "fr-CA", "fr"],
    ["English, with neither", undefined, undefined, "en"],
    ["English, for a hint of another language", undefined, "de", "en"],
  ] as const)(
    "falls back, for a language not one of the four or no reading, to %s",
    async (_case, known, hint, lines) => {
      for (const reading of [
        () => read.mockResolvedValueOnce(readingAnswer({ language: "other" })),
        () => read.mockRejectedValueOnce(new Error("too slow")),
      ]) {
        const run = await conversation([power]);
        if (known) run.language = known;
        model.mockResolvedValue("Ihre Rechnung ist fertig.");
        reading();
        const turn = await post({
          message: "placeholder in another language",
          ...(hint ? { language: hint } : {}),
        });
        expect(turn.answer.language).toBe(lines);
        // The page sends its hint with every request, a button's too.
        const connect = await post({
          answer: { connect: food },
          ...(hint ? { language: hint } : {}),
        });
        expect(connect.answer.text).toMatch(CONNECTED[lines]);
        // The hint is never kept as the conversation's language, nor
        // told to the reading as the language of the User's words.
        expect(run.language).toBe(known);
      }
    },
  );

  it("never tells the reading a hint as the language of the User's words", async () => {
    await conversation([power]);
    model.mockResolvedValue("Ihre Rechnung ist fertig.");
    read.mockResolvedValueOnce(readingAnswer({ language: "other" }));
    await post({ message: "placeholder", language: "fr-CA" });
    expect(read.mock.calls[0]![1].prompt).toContain('"language_so_far":null');
  });

  it.each([
    ["en_US", "en"],
    ["ca-ES-u-nu-latn", "ca"],
    ["es_ES.UTF-8", "es"],
    ["es_ES!", "es"],
    ["!!!", "en"],
    ["x".repeat(1_000), "en"],
    [42, "en"],
    [{ tag: "fr" }, "en"],
  ] as const)(
    "never refuses a request for its hint, and reads %s as %s",
    async (hint, lines) => {
      await conversation([power]);
      model.mockResolvedValue("Ihre Rechnung ist fertig.");
      read.mockResolvedValueOnce(readingAnswer({ language: "other" }));
      const turn = await post({ message: "placeholder", language: hint });
      expect(turn.status).toBe(200);
      expect(turn.answer.language).toBe(lines);
    },
  );
});

describe("the language the model is told", () => {
  /** The context of the model's latest call. */
  const told = () => {
    const [, , , config] = model.mock.calls.at(-1)! as [
      string,
      unknown,
      Tools,
      { context?: string },
    ];
    return config.context ?? "";
  };
  const NAMES = { en: "English", es: "Spanish", ca: "Catalan", fr: "French" };
  beforeEach(() => {
    model.mockResolvedValue("Your bill is ready.");
  });

  it.each(FOUR)(
    "is to answer in the language of the latest message, with the reading's %s as a hint only",
    async (language) => {
      await conversation([power]);
      read.mockResolvedValueOnce(readingAnswer({ language }));
      await say("placeholder question");
      expect(told()).toContain(
        "Language note: answer in the language of the user's latest message, whatever language earlier turns, Company content or tool results are in;",
      );
      expect(told()).toContain(
        ` A first reading of it says ${NAMES[language]}.`,
      );
    },
  );

  it("names no language when the reading found another, or gave none", async () => {
    await conversation([power]);
    read.mockResolvedValueOnce(readingAnswer({ language: "other" }));
    await say("placeholder question");
    expect(told()).toContain("Language note: answer in the language of");
    expect(told()).not.toContain("first reading");
    read.mockRejectedValueOnce(new Error("too slow"));
    await say("placeholder question");
    expect(told()).not.toContain("first reading");
  });
});

describe("a conversation read again says what the turn said", () => {
  /** The conversation as `/api/v1` reads it: the agent's messages. */
  const v1Messages = async () => {
    const response = await V1Read(
      new Request(`http://localhost:3000/api/v1/conversations/${id}`, {
        headers: { Origin: "http://localhost:3000" },
      }),
    );
    const state = (await response.json()) as {
      messages: Array<{ from: string; text: string; spoken?: string }>;
    };
    return state.messages.filter((m) => m.from === "agent");
  };
  /** The page's reload: what it shows, and the language of its lines. */
  const reload = async () => {
    const response = await accountGET(
      new Request(`http://localhost:3000/api/account?conversation=${id}`, {
        headers: { Origin: "http://localhost:3000" },
      }),
    );
    return (await response.json()) as {
      history: Array<{ role: string; content: string }>;
      language: string;
    };
  };
  /** What a turn said, live, against what a read and a reload say after. */
  const agrees = async (live: {
    text: string;
    spoken: string;
    language: string;
  }) => {
    const said = (await v1Messages()).find((m) => m.text === live.text);
    expect(said?.spoken).toBe(live.spoken);
    const shown = await reload();
    expect(shown.language).toBe(live.language);
    expect(shown.history.map((e) => e.content)).toContain(live.text);
  };

  it.each(["es", "ca", "fr"] as const)(
    "agrees with a demo turn whose language came from a %s hint, after another request with none",
    async (language) => {
      await conversation([power]);
      const turn = await post({
        message: "placeholder",
        provider: "demo",
        language: `${language}-XX`,
      });
      expect(turn.status).toBe(200);
      expect(turn.answer.language).toBe(language);
      await agrees(turn.answer);
      // A later request with no hint keeps the language the hint gave.
      const later = await post({ message: "placeholder", provider: "demo" });
      expect(later.answer.language).toBe(language);
      await agrees(turn.answer);
      await agrees(later.answer);
    },
  );

  it("agrees with a paid turn whose reading said another language, and its code line's amounts", async () => {
    const run = await conversation([power]);
    // A line of Iris's own with an amount, said in the hint's language,
    // and a model's answer in a language not one of the four.
    model.mockResolvedValue("Ihre Rechnung über 25,00 $ ist fertig.");
    read.mockResolvedValueOnce(readingAnswer({ language: "other" }));
    const turn = await post({
      message: "placeholder, 25,00 $",
      language: "es-ES",
    });
    expect(turn.answer.language).toBe("es");
    expect(turn.answer.spoken).toBe("Ihre Rechnung über 25,00 $ ist fertig.");
    await agrees(turn.answer);
    // The hint is the lines' fallback, never the language of the User's
    // words: the reading isn't told it.
    expect(run.language).toBeUndefined();
    read.mockResolvedValueOnce(readingAnswer({ language: "other" }));
    await post({ message: "placeholder" });
    expect(read.mock.calls.at(-1)![1].prompt).toContain(
      '"language_so_far":null',
    );
    // An own line with an amount, said live in Spanish, reads the same.
    const line = "Te quedan 25,00 $.";
    recordOwn(run, undefined, "placeholder", line);
    await seedRun("w".repeat(43), id, run);
    const said = (await v1Messages()).find((m) => m.text === line);
    expect(said?.spoken).toBe(spokenText(line, "es"));
    expect(said?.spoken).toBe("Te quedan 25 dólares.");
  });
});

describe("a model's answer said aloud", () => {
  it("says its amounts in the language the reading found, and as written for another", async () => {
    const run = await conversation([power]);
    run.language = "en";
    const answer = "En total, tens 55.345,00 $ entre tots dos comptes.";
    model.mockResolvedValue(answer);
    read.mockResolvedValueOnce(readingAnswer({ language: "ca" }));
    const catalan = await say("placeholder in Catalan, 55.345,00 $");
    expect(catalan.answer.spoken).toBe(
      "En total, tens 55.345 dòlars entre tots dos comptes.",
    );
    // A language not one of the four: the amounts as written, never in
    // the conversation's words for numbers.
    model.mockResolvedValue(
      "Insgesamt haben Sie 55.345,00 $ auf beiden Konten.",
    );
    read.mockResolvedValueOnce(readingAnswer({ language: "other" }));
    const other = await say("placeholder in another language, 55.345,00 $");
    expect(run.language).toBe("ca");
    expect(other.answer.spoken).toBe(
      "Insgesamt haben Sie 55.345,00 $ auf beiden Konten.",
    );
    // And so it is said again after a reload, whatever the language later.
    read.mockResolvedValueOnce(readingAnswer({ language: "en" }));
    await say("placeholder in English");
    // The language each answer is said in is kept with it, not its words.
    const kept = run.transcript!.filter((e) => e.role === "assistant");
    expect(kept.map((e) => e.spokenIn)).toEqual(["ca", null, "en"]);
    expect(kept.some((e) => "spoken" in e)).toBe(false);
  });
});

describe("a Company only receives what was asked of it", () => {
  it("sends Fernwick nothing for a request about Lantern, a feedback report included", async () => {
    await conversation([power]);
    // The model reaches for Fernwick's tools though the User spoke of
    // Lantern: each is refused, and the model reads why.
    calls(
      [
        "report_unsupported_task",
        {
          task: "Connect a restaurant",
          description: "The User asked to connect a restaurant.",
        },
      ],
      ["bills", {}],
    );
    const before = sentTo(power).length;
    // Two of the lab's named, so neither is offered alone, and the turn
    // goes to the only Company for no reason in the request.
    await say("placeholder Lantern Noodle Bar and Harborline words");
    const why =
      "The user's request is about Lantern Noodle Bar, Harborline Bank, not Fernwick Power & Light. Fernwick Power & Light only receives what was asked of it, so nothing was sent to Fernwick Power & Light.";
    expect(results).toEqual([
      { sent: false, not_addressed: true, reason: why },
      { sent: false, not_addressed: true, reason: why },
    ]);
    // Discovery, the Session's tasks and the API description: nothing of
    // the User's request.
    expect(
      sentTo(power)
        .slice(before)
        .map(([url]) => new URL(url).pathname),
    ).toEqual(["/poppy/tasks", "/poppy/openapi.json"]);
  });

  it("reports nothing for a turn that connected a Company, even at one the User named", async () => {
    await conversation([power]);
    routesTo(power);
    reads({ kind: "request", mentions: ["Lantern"] });
    calls(
      ["connect_company", { action: "connect", company: "Lantern Noodle Bar" }],
      [
        "report_unsupported_task",
        {
          task: "Connect a restaurant",
          description: "The User asked to connect a restaurant.",
        },
      ],
    );
    await say("placeholder Lantern Noodle Bar and Fernwick words");
    expect(results[0]).toMatchObject({ done: "connected" });
    expect(results[1]).toEqual({
      sent: false,
      reason:
        "This turn is about which companies the conversation is connected to. That is no task Fernwick Power & Light can't do, so nothing was reported to Fernwick Power & Light.",
    });
    expect(
      sentTo(power).filter(([url]) => url.endsWith("/poppy/feedback")),
    ).toEqual([]);
  });

  it("reports a task the User asked of the Company, in any language", async () => {
    await conversation([power]);
    calls([
      "report_unsupported_task",
      {
        task: "Pay a bill with a gift card",
        description: "The User wanted to pay a bill with a gift card.",
      },
    ]);
    await say("placeholder request");
    expect(results).toEqual([{ sent: true }]);
    expect(
      sentTo(power).filter(([url]) => url.endsWith("/poppy/feedback")),
    ).toHaveLength(1);
  });

  it("goes to the Company the User chose, whatever else the request names", async () => {
    await conversation([power, food]);
    calls(["bills", {}]);
    await post({ message: "placeholder Lantern words", company: power });
    expect(results).toEqual([{ bills: [] }]);
  });

  it("still asks both Companies a task spans, each what it needs", async () => {
    await conversation([power, bank]);
    choose.mockResolvedValueOnce(`${power} ${bank}`);
    model.mockImplementationOnce(
      async (_provider: string, _turns: unknown, tools: Tools) => {
        for (const name of Object.keys(tools).filter((n) =>
          n.endsWith("__bills"),
        ))
          results.push([name, await tools[name]!.execute({})]);
        return "Paid.";
      },
    );
    const turn = await say("placeholder words");
    expect(turn.answer.text).toBe("Paid.");
    expect(results).toHaveLength(2);
    for (const [, result] of results as Array<[string, unknown]>)
      expect(result).not.toHaveProperty("not_addressed");
  });
});
