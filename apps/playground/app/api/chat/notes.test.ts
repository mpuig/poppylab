/**
 * A note for Iris, or a question about the conversation, asks nothing of
 * a Company. When the reading of the User's message says it is one, the
 * model is offered no tool that reports to a Company, connects one or
 * changes anything there: no feedback report (§9.3), no
 * `connect_company`, no proposal, nothing sent to the Company's agent.
 * The tools that only read stay, so a question can still be checked. A
 * request still gets them all.
 *
 * The real runtime; only the network, discovery and the models are
 * replaced. The models are scripted: the reading, the routing question
 * and the turn's model, which tries every tool it is offered that would
 * report or change something. The messages are placeholders.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
const transport = vi.hoisted(() =>
  vi.fn<(url: string, init?: RequestInit) => Promise<unknown>>(),
);
const discover = vi.hoisted(() => vi.fn());
const model = vi.hoisted(() => vi.fn());
/** The reading's answer for the next message: none read, unless a test says. */
const reading = vi.hoisted(() => ({ answer: "{}" }));
/** The routing question's answer: the origins a test sets. */
const routed = vi.hoisted(() => ({ answer: '{"companies": []}' }));
vi.mock("@poppy-lab/pap-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@poppy-lab/pap-client")>()),
  protocolRequest: transport,
  discoverCompany: discover,
}));
vi.mock("@poppy-lab/llm-adapters/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@poppy-lab/llm-adapters/server")>()),
  runModel: model,
  askModel: async (_provider: string, question: { system: string }) =>
    question.system.startsWith(READING_INTRO)
      ? reading.answer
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
      name.includes("visitor") ? { value: "n".repeat(43) } : undefined,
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
    "http://fernwick.localhost:4500",
  ],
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

// The lab's own Companies, where they are for a playground on localhost.
const bank = "http://harbor.localhost:4300";
const power = "http://fernwick.localhost:4500";
const names: Record<string, string> = {
  [bank]: "Harborline Bank",
  [power]: "Fernwick Power & Light",
};
/** A read, and a change the Company proposes for the User to approve. */
const api = (origin: string) => ({
  servers: [{ url: origin }],
  paths: {
    "/api/budgets": {
      get: { operationId: "list_budgets", summary: "Your budgets." },
      post: {
        operationId: "create_budget",
        summary: "Propose a new budget.",
        "x-poppy-proposal": true,
        requestBody: {
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: { cents: { type: "integer" } },
                required: ["cents"],
              },
            },
          },
        },
        responses: { "403": { description: "Approval required" } },
      },
    },
  },
});

type Tools = Record<
  string,
  { description: string; execute: (input?: unknown) => Promise<unknown> }
>;
/** The tools offered to each turn of the model, by name. */
let offered: string[][] = [];
/** The tools that report to a Company, connect one or change something. */
const ACTING = ["report_unsupported_task", "create_budget", "connect_company"];
/**
 * A model that tries each acting tool it is offered, then reads the
 * budgets, and answers.
 */
const tries = () =>
  model.mockImplementation(
    async (_provider: string, _turns: unknown, tools: Tools) => {
      offered.push(Object.keys(tools));
      for (const name of ACTING)
        await tools[name]
          ?.execute(
            name === "create_budget"
              ? { cents: 30000 }
              : name === "connect_company"
                ? { action: "connect", company: "Lantern Noodle Bar" }
                : {
                    task: "A placeholder task",
                    description: "A placeholder task.",
                  },
          )
          .catch(() => undefined);
      await tools.list_budgets?.execute({});
      return "The model's answer.";
    },
  );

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
  id = `run_chat_notes_${String(++count).padStart(4, "0")}`;
  await seedRun("n".repeat(43), id, run);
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
/** What the turn sent to a Company, by path and method. */
const sent = () =>
  transport.mock.calls.map(
    ([url, init]) => `${init?.method ?? "GET"} ${new URL(url).pathname}`,
  );

beforeEach(() => {
  offered = [];
  reading.answer = readingAnswer();
  routed.answer = routingAnswer([bank]);
  transport.mockReset().mockImplementation(async (url) => {
    const { origin, pathname } = new URL(url);
    if (pathname === "/poppy/openapi.json") return api(origin);
    if (pathname === "/poppy/tasks")
      return {
        excluded_tasks: [],
        feedback: { endpoint: `${origin}/poppy/feedback` },
      };
    if (pathname === "/poppy/feedback") return null;
    if (pathname === "/api/budgets") return { budgets: [] };
    return { ok: true };
  });
  discover.mockReset().mockImplementation(async (url: string) => {
    const { origin } = new URL(url);
    const company = discovered(origin, names[origin] ?? new URL(origin).host);
    company.profile!.tasksEndpoint = `${origin}/poppy/tasks`;
    return company;
  });
  model.mockReset();
  tries();
});

describe("a note, or a question about the conversation", () => {
  it.each(["note", "about_conversation"] as const)(
    "is offered no tool that reports to a Company, connects one or changes anything there, only those that read (%s)",
    async (kind) => {
      const run = await conversation([bank]);
      reading.answer = readingAnswer({ kind, language: "en" });
      const { status, answer } = await say("placeholder words of a note");
      expect(status).toBe(200);
      expect(answer.text).toBe("The model's answer.");
      expect(offered).toHaveLength(1);
      for (const name of ACTING) expect(offered[0]).not.toContain(name);
      // The Company's agent is not written to either.
      expect(offered[0]).not.toContain("company_agent_send");
      // The read stays, and was made.
      expect(offered[0]).toContain("list_budgets");
      expect(sent()).toContain("GET /api/budgets");
      // Nothing reported, proposed or connected.
      expect(sent()).not.toContain("POST /poppy/feedback");
      expect(sent()).not.toContain("POST /api/budgets");
      expect(run.connections.map((c) => c.url)).toEqual([bank]);
      expect(Object.keys(run.connections[0]!.operations ?? {})).toEqual([]);
    },
  );

  it("is offered only the tools that read at each Company of a turn with several", async () => {
    await conversation([power, bank]);
    reading.answer = readingAnswer({ kind: "note" });
    routed.answer = routingAnswer([power, bank]);
    await say("placeholder words of a note");
    expect(offered).toHaveLength(1);
    const names = offered[0]!;
    expect(names.some((n) => n.endsWith("list_budgets"))).toBe(true);
    for (const name of ["report_unsupported_task", "create_budget"])
      expect(names.some((n) => n.endsWith(name))).toBe(false);
    expect(names).not.toContain("connect_company");
    expect(sent()).not.toContain("POST /poppy/feedback");
    expect(sent()).not.toContain("POST /api/budgets");
  });
});

describe("a request", () => {
  it.each([
    ["the reading says so", () => readingAnswer({ kind: "request" })],
    ["the reading says nothing of it", () => readingAnswer()],
    ["there is no reading in time", () => "not an answer"],
  ])("is offered every tool, when %s", async (_case, answer) => {
    await conversation([bank]);
    reading.answer = answer();
    await say("placeholder words of a request");
    expect(offered).toHaveLength(1);
    for (const name of [...ACTING, "list_budgets", "ask_account"])
      expect(offered[0]).toContain(name);
    // The model's report went to the Company that was asked.
    expect(sent()).toContain("POST /poppy/feedback");
  });
});
