/**
 * The User's consent to connect a Company: its full name in their own
 * words, or an address they typed, in a request the reading says names
 * it or asks to connect it. A word that only begins a Company's name
 * ("lantern", in a sentence about a festival) is no consent: at most it
 * makes an offer, which the User answers. A note, or a question about
 * the conversation, never connects one, by the routing question, a typed
 * command or the model's tool.
 *
 * The real runtime; only the network, discovery and the models are
 * replaced. The models are scripted and do what a model that reads too
 * much into the words would: the reading names the Company, the routing
 * question picks it, the model calls `connect_company`. The messages are
 * placeholders, with the Company's name as the scenario needs it.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
const transport = vi.hoisted(() =>
  vi.fn<(url: string, init?: RequestInit) => Promise<unknown>>(),
);
const discover = vi.hoisted(() => vi.fn());
const model = vi.hoisted(() => vi.fn());
/** The reading's answer, made from what it was sent. */
const reading = vi.hoisted(() => ({
  answer: (_prompt: string): string => "{}",
}));
/** The routing question's answer. */
const routed = vi.hoisted(() => ({ answer: '{"companies": []}' as string }));
vi.mock("@poppy-lab/pap-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@poppy-lab/pap-client")>()),
  protocolRequest: transport,
  discoverCompany: discover,
}));
vi.mock("@poppy-lab/llm-adapters/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@poppy-lab/llm-adapters/server")>()),
  runModel: model,
  askModel: async (
    _provider: string,
    question: { system: string; prompt: string },
  ) =>
    question.system.startsWith(READING_INTRO)
      ? reading.answer(question.prompt)
      : question.system.startsWith(ROUTING_INTRO)
        ? routed.answer
        : "{}",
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
      name.includes("visitor") ? { value: "k".repeat(43) } : undefined,
    set: vi.fn(),
  }),
}));
vi.mock("@poppy-lab/pap-agent/deployment", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@poppy-lab/pap-agent/deployment")>()),
  serving: () => true,
  publicMode: () => false,
  isAccountCompany: () => true,
  proposalsAllowed: () => true,
  allowedLocalOrigins: () => [
    "http://harbor.localhost:4300",
    "http://noodles.localhost:4200",
  ],
}));
import {
  companyId,
  connected,
  discovered,
  READING_INTRO,
  readingAnswer,
  readingSent,
  ROUTING_INTRO,
  routingAnswer,
} from "@poppy-lab/pap-agent/testing";
import { say as line } from "@poppy-lab/pap-agent/lines";
import { seedRun } from "@poppy-lab/pap-agent/runs";
import type { Run } from "@poppy-lab/pap-agent/runtime";
import { POST } from "./route";

// The lab's own Companies, where they are for a playground on localhost.
const bank = "http://harbor.localhost:4300";
const food = "http://noodles.localhost:4200";
const names: Record<string, string> = {
  [bank]: "Harborline Bank",
  [food]: "Lantern Noodle Bar",
};
const api = (origin: string) => ({
  servers: [{ url: origin }],
  paths: { "/api/items": { get: { operationId: "items" } } },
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
  id = `run_chat_consent_${String(++count).padStart(4, "0")}`;
  await seedRun("k".repeat(43), id, run);
  return run;
}
const say = async (message: string) => {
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
        message,
      }),
    }),
  );
  return { status: response.status, answer: await response.json() };
};
/** The reading's id for Lantern, in what it was sent. */
const lanternIn = (prompt: string) =>
  companyId(readingSent({ prompt }), "Lantern")!;
/** A reading that names Lantern, with these fields besides. */
const naming =
  (fields: Parameters<typeof readingAnswer>[0] = {}) =>
  (prompt: string) =>
    readingAnswer({
      language: "en",
      kind: "request",
      mentions: [lanternIn(prompt)],
      ...fields,
    });
/** Whether Lantern was discovered, or sent anything, this turn. */
const reachedLantern = () =>
  discover.mock.calls.some(([url]) => new URL(url).origin === food) ||
  transport.mock.calls.some(([url]) => new URL(url).origin === food);
const offerLine = (goOn: boolean) =>
  line("en", "offerConnect", { name: "Lantern Noodle Bar", goOn });

/** A sentence in which a word only begins Lantern Noodle Bar's name. */
const PREFIX = "Placeholder words near the lantern placeholder tonight?";
/** The same, with its full name. */
const FULL = "Placeholder words at Lantern Noodle Bar tonight?";

beforeEach(() => {
  reading.answer = () => readingAnswer({ language: "en" });
  routed.answer = routingAnswer([bank]);
  transport.mockReset().mockImplementation(async (url) => {
    const { pathname } = new URL(url);
    if (pathname === "/poppy/openapi.json") return api(new URL(url).origin);
    if (pathname === "/poppy/tasks") return { excluded_tasks: [] };
    return { items: [] };
  });
  discover.mockReset().mockImplementation(async (url: string) => {
    const { origin } = new URL(url);
    return discovered(origin, names[origin] ?? new URL(origin).host);
  });
  model.mockReset().mockResolvedValue("The model's answer.");
});

describe("a word that only begins a Company's name", () => {
  it("is offered, never connected, when the routing question picks it and the reading names it", async () => {
    const run = await conversation([bank]);
    routed.answer = routingAnswer([food]);
    reading.answer = naming();
    const { status, answer } = await say(PREFIX);
    expect(status).toBe(200);
    expect(answer.text).toBe(offerLine(true));
    expect(answer.choices.map((c: { answer: unknown }) => c.answer)).toEqual([
      { connect: food },
    ]);
    expect(run.connections.map((c) => c.url)).toEqual([bank]);
    expect(reachedLantern()).toBe(false);
  });

  it("is offered at most, never connected, when the routing question gives no answer", async () => {
    const run = await conversation([bank]);
    routed.answer = "no answer of the asked shape";
    reading.answer = naming();
    const { answer } = await say(PREFIX);
    expect(answer.text).toBe(offerLine(true));
    expect(run.connections.map((c) => c.url)).toEqual([bank]);
    expect(reachedLantern()).toBe(false);
  });

  it("is no consent in a typed connect command either: offered", async () => {
    const run = await conversation([bank]);
    reading.answer = (prompt) =>
      readingAnswer({
        language: "en",
        kind: "request",
        command: "connect",
        companies: [lanternIn(prompt)],
        because: "lantern",
      });
    const { answer } = await say(PREFIX);
    expect(answer.text).toBe(offerLine(false));
    expect(run.connections.map((c) => c.url)).toEqual([bank]);
    expect(reachedLantern()).toBe(false);
  });

  it("is no consent for the model's connect_company either: offered", async () => {
    const run = await conversation([bank]);
    reading.answer = naming();
    model.mockImplementationOnce(
      async (_provider: string, _turns: unknown, tools: Tools) => {
        await tools.connect_company!.execute({
          action: "connect",
          company: "Lantern Noodle Bar",
        });
        return "The model's answer.";
      },
    );
    const { answer } = await say(PREFIX);
    expect(answer.choices?.map((c: { answer: unknown }) => c.answer)).toEqual([
      { connect: food },
    ]);
    expect(run.connections.map((c) => c.url)).toEqual([bank]);
    expect(reachedLantern()).toBe(false);
  });
});

describe("a Company's full name in the User's words", () => {
  it("connects it, when the routing question picks it and the reading names it", async () => {
    const run = await conversation([bank]);
    routed.answer = routingAnswer([food]);
    reading.answer = naming();
    const { answer } = await say(FULL);
    expect(run.connections.map((c) => c.url)).toEqual([bank, food]);
    expect(answer.before ?? answer.text).toContain(
      line("en", "connectedFor", { name: "Lantern Noodle Bar" }),
    );
  });

  it("connects it by a typed command, and the model's tool too", async () => {
    const run = await conversation([bank]);
    reading.answer = (prompt) =>
      readingAnswer({
        language: "en",
        kind: "request",
        command: "connect",
        companies: [lanternIn(prompt)],
        because: "Lantern Noodle Bar",
      });
    await say(FULL);
    expect(run.connections.map((c) => c.url)).toEqual([bank, food]);
  });

  it("never connects it on a note, or a question about the conversation, whatever the reading's command", async () => {
    for (const kind of ["note", "about_conversation"] as const) {
      const run = await conversation([bank]);
      routed.answer = routingAnswer("none");
      reading.answer = (prompt) =>
        readingAnswer({
          language: "en",
          kind,
          command: "connect",
          companies: [lanternIn(prompt)],
          mentions: [lanternIn(prompt)],
          because: "Lantern Noodle Bar",
        });
      discover.mockClear();
      transport.mockClear();
      await say(FULL);
      expect(
        run.connections.map((c) => c.url),
        kind,
      ).toEqual([bank]);
      expect(reachedLantern(), kind).toBe(false);
    }
  });
});
