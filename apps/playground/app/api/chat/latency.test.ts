import { beforeEach, describe, expect, it, vi } from "vitest";
const transport = vi.hoisted(() =>
  vi.fn<(url: string, init?: RequestInit) => Promise<unknown>>(),
);
const discover = vi.hoisted(() => vi.fn());
const model = vi.hoisted(() => vi.fn());
/** Gates for the two model questions; discovery and transport stay observable. */
const reading = vi.hoisted(() => ({
  answer: Promise.resolve("{}"),
  asked: () => {},
}));
const routing = vi.hoisted(() => ({
  answer: Promise.resolve("{}"),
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
    if (question.system.startsWith(READING_INTRO)) {
      reading.asked();
      return reading.answer;
    }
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
async function conversation({ several = false } = {}) {
  const run: Run = {
    protocol: "1.0",
    visitor: "",
    expires: Date.now() + 3600000,
    calls: 0,
    busy: false,
    history: [],
    connections: [
      connected(bank, "Harborline Bank"),
      ...(several ? [connected(air, "Northwind Air")] : []),
    ],
  };
  id = `run_chat_latency_${String(++count).padStart(4, "0")}`;
  await seedRun("l".repeat(43), id, run);
  return run;
}
const say = (message = MESSAGE) =>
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
        message,
      }),
    }),
  ).then(async (response) => response.json());
/** Every request to the bank so far that holds the User's words. */
const carried = () =>
  transport.mock.calls.filter(([, init]) =>
    JSON.stringify(init ?? {}).includes("placeholder words"),
  );
/** Lets one model question answer only when the test releases it. */
function hold(question: typeof routing) {
  let release!: (text: string) => void;
  const asked = new Promise<void>((resolve) => (question.asked = resolve));
  question.answer = new Promise<string>((resolve) => (release = resolve));
  return { asked, release };
}
const requestReading = readingAnswer({ language: "en", kind: "request" });

beforeEach(() => {
  reading.answer = Promise.resolve(requestReading);
  reading.asked = () => {};
  routing.answer = Promise.resolve(routingAnswer([bank]));
  routing.asked = () => {};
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

it("skips fallback routing when a multi-Company connection status reading is ready", async () => {
  await conversation({ several: true });
  reading.answer = Promise.resolve(
    readingAnswer({ language: "en", kind: "connection_status" }),
  );
  const fallback = vi.fn();
  routing.asked = fallback;
  vi.stubEnv("TYPESAFE_API_KEY", "offline-fixture");
  const jev = vi.fn(async () => {
    // Let the already-resolved reading finish parsing before Jev fails.
    await new Promise<void>((resolve) => setImmediate(resolve));
    return new Response(null, { status: 503 });
  });
  vi.stubGlobal("fetch", jev);
  try {
    const answer = await say("Where am I signed in right now?");
    expect(answer).toMatchObject({ mode: "own", text: "The model's answer." });
    expect(answer).not.toHaveProperty("from");
    expect(discover).not.toHaveBeenCalled();
    expect(transport).not.toHaveBeenCalled();
    expect(jev).toHaveBeenCalledOnce();
    expect(fallback).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});

describe("a turn with one Company connected", () => {
  it.each(["reading", "routing"] as const)(
    "overlaps reading and routing and sets up only the selected Company when %s answers first",
    async (first) => {
      await conversation();
      const route = hold(routing);
      const read = hold(reading);
      const release = {
        reading: () => read.release(requestReading),
        routing: () => route.release(routingAnswer([bank])),
      };
      const turn = say();
      await Promise.all([read.asked, route.asked]);
      release[first]();
      // Drain continuations from the first answer while the other is held.
      await new Promise<void>((resolve) => setImmediate(resolve));
      const whileHeld = [discover, transport, model].map(
        (mock) => mock.mock.calls.length,
      );
      release[first === "reading" ? "routing" : "reading"]();
      const answer = await turn;
      expect(whileHeld).toEqual([0, 0, 0]);
      expect(answer.text).toBe("The model's answer.");
      expect(discover.mock.calls.map(([url]) => new URL(url).origin)).toEqual([
        bank,
      ]);
      expect(carried()).toEqual([]);
      const trace: string[] = answer.trace;
      const index = trace.findIndex((line) =>
        line.startsWith("Poppy 1.0 Session signed out"),
      );
      expect(index).toBeGreaterThanOrEqual(0);
      expect(answer.traceEvents).toContainEqual({
        index,
        text: trace[index],
        event: { kind: "session", signedIn: false },
      });
    },
  );

  it("does not contact either Company when the route is an alternate offer", async () => {
    await conversation();
    routing.answer = Promise.resolve(routingAnswer([air]));
    const answer = await say();
    expect(answer.mode).toBe("own");
    expect(answer.choices).toEqual([
      expect.objectContaining({ answer: { connect: air } }),
    ]);
    expect(model).not.toHaveBeenCalled();
    expect(discover).not.toHaveBeenCalled();
    expect(transport).not.toHaveBeenCalled();
    expect(answer.trace).toEqual([]);
    expect(answer.traceEvents).toBeUndefined();
  });

  it.each([
    ["Am I signed in here?", { kind: "connection_status" }],
    ["Thanks", { only_acknowledges: "thanks" }],
  ] as const)(
    "answers %s locally even when routing selects the Company",
    async (message, fields) => {
      await conversation();
      reading.answer = Promise.resolve(
        readingAnswer({ language: "en", ...fields }),
      );
      const answer = await say(message);
      expect(answer.mode).toBe("own");
      expect(answer).not.toHaveProperty("from");
      expect(discover).not.toHaveBeenCalled();
      expect(transport).not.toHaveBeenCalled();
      expect(answer.traceEvents).toBeUndefined();
    },
  );
});
