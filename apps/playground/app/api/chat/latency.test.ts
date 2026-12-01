/**
 * With one Company connected, the turn asks the routing question, which
 * can offer another of the catalog's. That Company's discovery and Session
 * start while the question is asked, so the turn doesn't wait for one
 * after the other; nothing of the User's request reaches it before the
 * question has answered, and a turn the answer takes elsewhere keeps none
 * of its lines.
 *
 * The real runtime; only the network, discovery and the models are
 * replaced. The routing question is scripted to answer only when the test
 * lets it. The messages are placeholders.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
const transport = vi.hoisted(() =>
  vi.fn<(url: string, init?: RequestInit) => Promise<unknown>>(),
);
const discover = vi.hoisted(() => vi.fn());
const model = vi.hoisted(() => vi.fn());
/** The routing question's answer, given when the test resolves it. */
const routing = vi.hoisted(() => ({
  answer: Promise.resolve('{"companies": []}'),
  asked: () => {},
}));
vi.mock("@poppy-lab/pap-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@poppy-lab/pap-client")>()),
  protocolRequest: transport,
  discoverCompany: discover,
}));
vi.mock("@poppy-lab/llm-adapters/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@poppy-lab/llm-adapters/server")>()),
  runModel: model,
  askModel: async (_provider: string, question: { system: string }) => {
    if (question.system.startsWith(READING_INTRO))
      return readingAnswer({ language: "en", kind: "request" });
    if (question.system.startsWith(ROUTING_INTRO)) {
      routing.asked();
      return routing.answer;
    }
    return "{}";
  },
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
      name.includes("visitor") ? { value: "l".repeat(43) } : undefined,
    set: vi.fn(),
  }),
}));
vi.mock("@poppy-lab/pap-agent/deployment", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@poppy-lab/pap-agent/deployment")>()),
  serving: () => true,
  publicMode: () => false,
  isAccountCompany: () => true,
  proposalsAllowed: () => true,
  allowedLocalOrigins: () => ["http://harbor.localhost:4300"],
}));
import {
  connected,
  discovered,
  READING_INTRO,
  readingAnswer,
  ROUTING_INTRO,
  routingAnswer,
} from "@poppy-lab/pap-agent/testing";
import { seedRun } from "@poppy-lab/pap-agent/runs";
import type { Run } from "@poppy-lab/pap-agent/runtime";
import { POST } from "./route";

const bank = "http://harbor.localhost:4300";
const air = "http://northwind.localhost:4400";
const MESSAGE = "placeholder words of a request";
const api = {
  servers: [{ url: bank }],
  paths: { "/api/items": { get: { operationId: "items" } } },
};

let count = 0;
let id = "";
async function conversation() {
  const run: Run = {
    protocol: "1.0",
    visitor: "",
    expires: Date.now() + 3600000,
    calls: 0,
    busy: false,
    history: [],
    connections: [connected(bank, "Harborline Bank")],
  };
  id = `run_chat_latency_${String(++count).padStart(4, "0")}`;
  await seedRun("l".repeat(43), id, run);
  return run;
}
const say = () =>
  POST(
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
        message: MESSAGE,
      }),
    }),
  ).then(async (response) => response.json());
/** Every request to the bank so far that holds the User's words. */
const carried = () =>
  transport.mock.calls.filter(([, init]) =>
    JSON.stringify(init ?? {}).includes("placeholder words"),
  );
/** Lets the routing question answer `text`, once the test says. */
function holdRouting() {
  let release: (text: string) => void = () => {};
  let asked: () => void = () => {};
  const askedYet = new Promise<void>((resolve) => (asked = resolve));
  routing.answer = new Promise<string>((resolve) => (release = resolve));
  routing.asked = asked;
  return { askedYet, release };
}
const until = async (done: () => boolean) => {
  for (let i = 0; i < 200 && !done(); i++)
    await new Promise((resolve) => setTimeout(resolve, 5));
};

beforeEach(() => {
  transport.mockReset().mockImplementation(async (url) => {
    const { pathname } = new URL(url);
    if (pathname === "/poppy/openapi.json") return api;
    if (pathname === "/poppy/tasks") return { excluded_tasks: [] };
    return { items: [] };
  });
  discover
    .mockReset()
    .mockImplementation(async (url: string) =>
      discovered(new URL(url).origin, "Harborline Bank"),
    );
  model.mockReset().mockResolvedValue("The model's answer.");
});

describe("a turn with one Company connected", () => {
  it("starts that Company's discovery before the routing question answers, and sends it nothing of the request until then", async () => {
    await conversation();
    const { askedYet, release } = holdRouting();
    const turn = say();
    await askedYet;
    await until(() => discover.mock.calls.length > 0);
    // Discovery started while the routing question waits.
    expect(discover.mock.calls.map(([url]) => new URL(url).origin)).toEqual([
      bank,
    ]);
    expect(model).not.toHaveBeenCalled();
    expect(carried()).toEqual([]);
    release(routingAnswer([bank]));
    const answer = await turn;
    expect(answer.text).toBe("The model's answer.");
    // Discovered once, for the turn, and its lines are the turn's.
    expect(discover).toHaveBeenCalledTimes(1);
    expect(
      answer.trace.some((line: string) => line.startsWith("Poppy 1.0 Session")),
    ).toBe(true);
  });

  it("keeps none of that discovery's lines when the routing question takes the turn to an offer", async () => {
    await conversation();
    const { askedYet, release } = holdRouting();
    const turn = say();
    await askedYet;
    release(routingAnswer([air]));
    const answer = await turn;
    // An offer of the catalog's airline: never a turn at the bank.
    expect(answer.mode).toBe("own");
    expect(answer.choices).toEqual([
      expect.objectContaining({ answer: { connect: air } }),
    ]);
    expect(model).not.toHaveBeenCalled();
    expect(carried()).toEqual([]);
    expect(
      answer.trace.some((line: string) => line.startsWith("Poppy 1.0 Session")),
    ).toBe(false);
  });
});
