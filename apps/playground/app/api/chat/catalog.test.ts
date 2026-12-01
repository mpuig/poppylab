/**
 * The Companies a deployment offers are its configuration (`companies`):
 * the playground passes the lab's five; an app may pass its own, or none.
 * The real chat route, with the playground's configuration but for its
 * catalog; only the network, discovery and the model are replaced.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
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
const choose = vi.hoisted(() => vi.fn<() => Promise<string>>());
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
import {
  companyId,
  READING_INTRO,
  readingAnswer,
  readingSent,
} from "@poppy-lab/pap-agent/testing";
import {
  configureAgentRuntime,
  type CompanyCatalogEntry,
} from "@poppy-lab/pap-agent/deployment";
import { connected, discovered } from "@poppy-lab/pap-agent/testing";
import { say as line } from "@poppy-lab/pap-agent/lines";
import { seedRun } from "@poppy-lab/pap-agent/runs";
import type { Run } from "@poppy-lab/pap-agent/runtime";
import { buildPlaygroundRuntimeConfig } from "@/lib/agent";
import { POST } from "./route";

/** Two Companies of an app's own, made up for the test. */
const vet = "https://pawpaw.example";
const paper = "https://quill.example";
const APP_CATALOG: CompanyCatalogEntry[] = [
  {
    url: vet,
    name: "Pawpaw Vet Clinic",
    words: ["vet", "veterinario"],
    topics: ["appointment", "vaccine", "pet"],
    area: { en: "pet care", es: "mascotas" },
  },
  {
    url: paper,
    name: "Quill Stationers",
    words: ["stationer", "papelería"],
    topics: ["notebook", "pen", "paper"],
    area: { en: "stationery", es: "papelería" },
  },
];
// Two Companies the User connected by their addresses.
const travel = "https://travel.example";
const books = "https://books.example";
const food = "http://noodles.localhost:4200";
const names: Record<string, string> = {
  [vet]: "Pawpaw Vet Clinic",
  [paper]: "Quill Stationers",
  [travel]: "Acme Travel",
  [books]: "Birch Books",
  [food]: "Lantern Noodle Bar",
};

/** The playground's configuration, with this catalog instead of the lab's. */
const offering = (companies: CompanyCatalogEntry[] | undefined) => {
  configureAgentRuntime(() => ({
    ...buildPlaygroundRuntimeConfig(),
    companies,
  }));
};
// Back to the playground's own for the files after this one.
afterAll(() => configureAgentRuntime(buildPlaygroundRuntimeConfig));

let count = 0;
let id = "";
async function conversation(origins: string[] = []) {
  const run: Run = {
    protocol: "1.0",
    visitor: "",
    expires: Date.now() + 3600000,
    calls: 0,
    busy: false,
    history: [],
    connections: origins.map((origin) => connected(origin, names[origin]!)),
  };
  id = `run_chat_catalog_${String(++count).padStart(4, "0")}`;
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
const modelled = { provider: "anthropic", apiKey: "key" };
const labels = (answer: { choices?: { label: string }[] }) =>
  (answer.choices ?? []).map((c) => c.label);
/**
 * The reading of the next message finds a connect command, about the
 * Companies whose names hold `about`, carried by `because`, with the
 * address the User typed, if any.
 */
const connects = (about: string[], because: string, address?: string) =>
  read.mockImplementationOnce(async (_p: string, q: { prompt: string }) =>
    readingAnswer({
      command: "connect",
      companies: about.map((name) => companyId(readingSent(q), name)!),
      because,
      ...(address ? { address } : {}),
    }),
  );
/** The names of the Companies the last reading was sent. */
const sentNames = () =>
  readingSent(read.mock.calls.at(-1)![1]).companies.map((c) => c.name);

beforeEach(() => {
  read.mockReset();
  transport.mockReset().mockResolvedValue({ ok: true });
  discover.mockReset().mockImplementation(async (url: string) => {
    const { origin } = new URL(url);
    return discovered(origin, names[origin]!);
  });
  model.mockReset().mockResolvedValue("The model's answer.");
  choose.mockReset().mockResolvedValue("unsure");
});

describe("an app's own catalog of two Companies", () => {
  beforeEach(() => offering(APP_CATALOG));

  it("names them when asked which, and none of the lab's", async () => {
    await conversation();
    connects([], "connect words");
    const turn = await say("placeholder connect words", modelled);
    expect(turn.answer.text).toBe(
      "Which company? I can connect Pawpaw Vet Clinic and Quill Stationers. To connect one, say its name; to connect another company, give me its address.",
    );
    expect(labels(turn.answer)).toEqual([
      "Pawpaw Vet Clinic",
      "Quill Stationers",
    ]);
    expect(turn.answer.choices[0].answer).toEqual({ connect: vet });
    // The reading is told this catalog's Companies, and none of the lab's:
    // a lab Company's name names none of them.
    expect(sentNames()).toEqual(["Pawpaw Vet Clinic", "Quill Stationers"]);
    connects([], "connect words");
    expect(
      (await say("placeholder connect words Lantern", modelled)).answer.text,
    ).toMatch(
      /^Which company\? I can connect Pawpaw Vet Clinic and Quill Stationers\./,
    );
    expect(discover).not.toHaveBeenCalled();
  });

  it("connects one the User names in full, and offers one only a word for its kind, or the first word of its name, points at", async () => {
    const run = await conversation();
    // The reading names it, though the words hold no name of it, or only
    // the word its name begins with: offered.
    for (const words of [
      "placeholder connect words",
      "placeholder connect words Pawpaw",
    ]) {
      connects(["Pawpaw"], "connect words");
      const offered = await say(words, modelled);
      expect(offered.answer.text).toBe(
        "That looks like one for Pawpaw Vet Clinic. Shall I connect it?",
      );
      expect(offered.answer.choices[0].answer).toEqual({ connect: vet });
    }
    expect(discover).not.toHaveBeenCalled();
    // Its full name in the words: connected.
    connects(["Pawpaw"], "connect words");
    const turn = await say(
      "placeholder connect words Pawpaw Vet Clinic",
      modelled,
    );
    expect(turn.answer.text).toMatch(/^I've connected Pawpaw Vet Clinic\./);
    expect(discover).toHaveBeenCalledTimes(1);
    expect(discover.mock.calls[0]![0]).toBe(vet);
    expect(run.connections.map((c) => c.url)).toEqual([vet]);
  });

  it("offers the one a request is about, with nothing connected, on the routing model's word", async () => {
    await conversation();
    // The routing question says the request is for it.
    choose.mockResolvedValueOnce(vet);
    const turn = await say("When is my pet's vaccine appointment?", modelled);
    expect(turn.answer.text).toBe(
      "That looks like one for Pawpaw Vet Clinic. Shall I connect it and go on with your request?",
    );
    expect(
      turn.answer.choices.map((c: { answer: unknown }) => c.answer),
    ).toEqual([{ connect: vet }]);
    expect(discover).not.toHaveBeenCalled();
    expect(model).not.toHaveBeenCalled();
  });

  it("refuses a button for a Company it doesn't offer", async () => {
    await conversation();
    const turn = await post({ answer: { connect: food } });
    expect(turn.status).toBe(400);
    expect(turn.answer.code).toBe("invalid_answer");
    expect(discover).not.toHaveBeenCalled();
  });

  it("runs none of the lab's demo examples, and says so", async () => {
    await conversation();
    const turn = await say("What’s on the menu?");
    expect(turn.answer.text).toBe(line("en", "demoGuided", { none: true }));
    expect(turn.answer.choices ?? []).toEqual([]);
    const pressed = await post({ answer: { message: "What’s on the menu?" } });
    expect(pressed.status).toBe(400);
  });
});

describe("no catalog", () => {
  beforeEach(() => offering(undefined));

  it("says a Company is connected by its address, and guesses none", async () => {
    await conversation();
    connects([], "connect words");
    const which = await say("placeholder connect words", modelled);
    expect(which.answer.text).toBe(
      "Which company? To connect a company, give me its address.",
    );
    expect(labels(which.answer)).toEqual([]);
    // No Company is listed to the reading for a name to name.
    expect(sentNames()).toEqual([]);
    connects([], "connect words");
    const named = await say("placeholder connect words Lantern", modelled);
    expect(named.answer.text).toBe(
      "Which company? To connect a company, give me its address.",
    );
    expect(labels(named.answer)).toEqual([]);
    expect(discover).not.toHaveBeenCalled();
  });

  it("asks for a Company before a request, by its address", async () => {
    await conversation();
    const turn = await say("What's on the menu today?", modelled);
    expect(turn.answer.text).toBe(
      "This conversation has no company yet, so I haven't sent your request anywhere. Connect one first: give me its address.",
    );
    expect(labels(turn.answer)).toEqual([]);
    expect(model).not.toHaveBeenCalled();
  });

  it("connects a Company by the address the User gives", async () => {
    const run = await conversation();
    connects([], "connect words", travel);
    const turn = await say(`placeholder connect words ${travel}`, modelled);
    expect(turn.answer.text).toMatch(/^I've connected Acme Travel\./);
    expect(discover.mock.calls[0]![0]).toBe(travel);
    expect(run.connections.map((c) => c.url)).toEqual([travel]);
  });

  it("routes a request among the connected Companies only", async () => {
    await conversation([travel, books]);
    choose.mockResolvedValue(books);
    const turn = await say("Do you have the new novel in stock?", modelled);
    expect(turn.answer.from).toEqual({ origin: books, name: "Birch Books" });
    expect(choose).toHaveBeenCalledTimes(1);
  });

  it("has no demo mode to run", async () => {
    await conversation();
    const turn = await say("What’s on the menu?");
    expect(turn.answer.text).toBe(
      "Demo mode runs scripted examples, and none of them is for a company offered here. To ask anything in your own words, choose a model of your own.",
    );
    expect(turn.answer.choices ?? []).toEqual([]);
  });
});

describe("a catalog the playground can't offer", () => {
  it("fails the request, and says what is wrong", async () => {
    configureAgentRuntime(() => ({
      ...buildPlaygroundRuntimeConfig(),
      companies: [{ url: "https://pawpaw.example/clinic", name: "Pawpaw" }],
    }));
    await conversation();
    await expect(say("hello")).rejects.toThrow(
      "Invalid companies catalog: companies[0].url must be an origin",
    );
  });
});
