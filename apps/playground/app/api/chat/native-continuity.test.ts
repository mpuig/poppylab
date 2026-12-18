/** Offline browser adapter rehearsal. Only this test binds the local turn to
 * the Next route. Production chat is exercised on either side of it. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cookies } from "next/headers";
import { createIdentity, type ApiTool } from "@poppy-lab/pap-client";
import { chat } from "@poppy-lab/pap-agent/chat";
import { seedRun } from "@poppy-lab/pap-agent/runs";
import type { Run } from "@poppy-lab/pap-agent/runtime";
import {
  connected,
  discovered,
  NativeWorkspace,
  readingAnswer,
  isReading,
  readingSent,
} from "@poppy-lab/pap-agent/testing";
import { withAgentRuntime } from "@/lib/agent";
import { isChatReply, readAnswer } from "@/app/playground/answer-events";
import { POST } from "./route";
const io = vi.hoisted(() => ({
  model: vi.fn(),
  choose: vi.fn(),
  summarize: vi.fn(),
  network: vi.fn(),
  selected: undefined as NativeWorkspace["selection"],
  cookie: "n".repeat(43),
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      name.includes("visitor") ? { value: io.cookie } : undefined,
    set: vi.fn(),
  }),
}));
vi.mock("@/lib/server", async () => {
  const { rehearseLocalChat } = await import("@poppy-lab/pap-agent/testing");
  const bound: typeof chat = (request, cookies) =>
    rehearseLocalChat(request, cookies, io.selected);
  return {
    withAgentRuntime: (await import("@/lib/agent")).withAgentRuntime,
    chat: bound,
  };
});
vi.mock("@poppy-lab/llm-adapters/server", async (original) => ({
  ...(await original<typeof import("@poppy-lab/llm-adapters/server")>()),
  runModel: io.model,
  askModel: io.choose,
  summarize: io.summarize,
}));
vi.mock("@poppy-lab/pap-client", async (original) => ({
  ...(await original<typeof import("@poppy-lab/pap-client")>()),
  discoverCompany: io.network,
  protocolRequest: io.network,
}));
const home = "http://localhost:3000";
let id: string;
let run: Run;
let now = Date.now();
beforeEach(async () => {
  // Keep the isolate's per-minute chat capacity independent across cases.
  vi.useFakeTimers({ toFake: ["Date"], now: (now += 61_000) });
  vi.stubEnv("NODE_ENV", "development");
  vi.stubEnv("POPPY_PUBLIC", "false");
  vi.stubEnv("AGENT_PUBLIC_ORIGIN", "");
  vi.stubEnv("POPPY_IDENTITY", "");
  vi.stubGlobal("fetch", io.network);
  io.network.mockImplementation(() => {
    throw Error("Unexpected contact");
  });
  io.choose.mockImplementation(async (_provider, question) =>
    isReading(question)
      ? readingAnswer()
      : JSON.stringify({ companies: [], none: true }),
  );
  io.cookie = "n".repeat(43);
  io.selected = undefined;
  id = crypto.randomUUID();
  run = {
    protocol: "1.0",
    expires: Date.now() + 3600000,
    calls: 0,
    busy: false,
    connections: ["Aster", "Cedar"].map((name) => ({
      ...connected(`https://${name.toLowerCase()}.example`, name),
      incarnation: crypto.randomUUID(),
    })),
    history: [],
  };
  await seedRun(io.cookie, id, run);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});
function request(
  message: string,
  events = false,
  extra: Record<string, unknown> = {},
) {
  return new Request(home + "/api/chat", {
    method: "POST",
    headers: {
      origin: home,
      "content-type": "application/json",
      "x-poppy-conversation": id,
      accept: events ? "text/event-stream" : "application/json",
    },
    body: JSON.stringify({
      message,
      provider: "openai-compatible",
      model: "gpt-6-luna",
      apiKey: "fixture",
      ...extra,
    }),
  });
}
const ordinary = (message: string, extra?: Record<string, unknown>) =>
  withAgentRuntime(async () =>
    chat(request(message, false, extra), await cookies()),
  );
it.each([false, true])(
  "continues a Playground conversation across a buffered local turn (events: %s)",
  async (events) => {
    io.model.mockResolvedValueOnce("I will remember the blue notebook.");
    const first = await ordinary("Remember the blue notebook.");
    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({
      text: "I will remember the blue notebook.",
    });
    expect(first.headers.get("x-poppy-conversation")).toBe(id);
    io.choose.mockClear();
    io.model.mockResolvedValueOnce("The notebook is blue.");
    const wire = await POST(request("What color is it?", events));
    // turnEvents intentionally falls back to JSON when nothing streamed.
    expect(wire.headers.get("content-type")).toContain("application/json");
    const delta = vi.fn();
    const response = await readAnswer(wire, delta);
    expect(delta).not.toHaveBeenCalled();
    expect(response?.status).toBe(200);
    expect(response?.headers.get("x-poppy-conversation")).toBe(id);
    const reply = await response!.json();
    expect(isChatReply(reply)).toBe(true);
    expect(reply.text).toBe("The notebook is blue.");
    expect(io.choose).not.toHaveBeenCalled();
    expect(io.model).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(io.model.mock.calls[1]![1])).toContain(
      "Remember the blue notebook.",
    );
    expect(run.history.at(-1)?.content).toBe(reply.text);
    io.model.mockResolvedValueOnce("Yes, blue.");
    expect((await ordinary("Repeat that.")).status).toBe(200);
    expect(JSON.stringify(io.model.mock.calls[2]![1])).toContain(reply.text);
    expect(run.busy).toBe(false);
    expect(io.network).not.toHaveBeenCalled();
  },
);
it("delivers an inert suggestion without streaming or persisting model claims", async () => {
  io.model.mockImplementationOnce(
    async (_p, _m, tools: Record<string, ApiTool>) => {
      const { services } = (await tools.list_services!.execute({})) as {
        services: { ref: string; name: string }[];
      };
      await tools.suggest_company!.execute({
        ref: services.find((s) => s.name === "Cedar")!.ref,
      });
      return "FORGED selection and execution";
    },
  );
  const delta = vi.fn();
  const reply = await readAnswer(
    await POST(request("Which service should I ask?", true)),
    delta,
  );
  const body = await reply!.json();
  expect(isChatReply(body)).toBe(true);
  expect(body).toMatchObject({
    suggestedCompany: { origin: "https://cedar.example" },
  });
  expect(JSON.stringify([body, run.history, run.transcript])).not.toContain(
    "FORGED",
  );
  expect(delta).not.toHaveBeenCalled();
  expect(io.network).not.toHaveBeenCalled();
  expect(io.choose).not.toHaveBeenCalled();
});

it("does not use the local path for public deployments or an outstanding decision", async () => {
  run.asking = {
    approve: [
      { company: "https://cedar.example", proposal: "pending", revision: "r1" },
    ],
  };
  const prior = structuredClone(run.asking);
  expect((await POST(request("Yes"))).status).toBe(400);
  expect(run.asking).toEqual(prior);
  delete run.asking;
  vi.stubEnv("POPPY_PUBLIC", "true");
  expect((await POST(request("Hello"))).status).not.toBe(200);
  expect(io.model).not.toHaveBeenCalled();
  expect(io.choose).not.toHaveBeenCalled();
  expect(io.network).not.toHaveBeenCalled();
});

it("uses one selected workspace for dialogue, calculation, recall, refresh and an explicit switch", async () => {
  const aster = "https://aster.example",
    cedar = "https://cedar.example";
  const key = await createIdentity();
  vi.stubEnv("POPPY_IDENTITY", JSON.stringify(key));
  vi.stubEnv("PAP_ACCOUNT_ORIGINS", `${aster} ${cedar}`);
  const names = new Map([
    [aster, "Aster"],
    [cedar, "Cedar"],
  ]);
  run.connections = Array.from(names, ([origin, name]) => ({
    ...connected(origin, name, "poppy:read"),
    visitor: run.visitor!,
    incarnation: crypto.randomUUID(),
    companyAccount: crypto.randomUUID(),
    consentVersion: 1,
    dpop: key.privateKey,
  }));
  const workspace = new NativeWorkspace();
  const select = (origin: string) =>
    (io.selected = workspace.select({ id, run }, origin));
  const first = select(cedar);
  const reads: string[] = [];
  let balance = 319;
  io.network.mockImplementation(
    async (
      url: string,
      init?: RequestInit,
      _allowed?: unknown,
      dpop?: { token?: string },
    ) => {
      const { origin, pathname, host } = new URL(url);
      if (origin !== io.selected?.company || (init?.method ?? "GET") !== "GET")
        throw Error("Unexpected destination");
      if (url === origin) return discovered(origin, names.get(origin)!);
      if (pathname === "/.well-known/oauth-protected-resource")
        return { resource: origin, authorization_servers: [origin] };
      if (pathname === "/poppy/openapi.json")
        return {
          servers: [{ url: origin }],
          paths: {
            "/api/balance": {
              get: {
                operationId: "read_balance",
                "x-poppy-scopes": ["poppy:read"],
              },
            },
          },
        };
      if (pathname !== "/api/balance") throw Error("Unexpected path");
      const headers = new Headers(init?.headers);
      expect(headers.get("Authorization")).toBe(`DPoP access-${host}`);
      expect(headers.get("DPoP")).toBeTruthy();
      expect(dpop?.token).toBe(`access-${host}`);
      reads.push(origin);
      return { balance: origin === cedar ? balance : 742, currency: "EUR" };
    },
  );
  const turn = async (
    message: string,
    answer: string,
    act?: (tools: Record<string, ApiTool>) => Promise<void>,
  ) => {
    const contacts = io.network.mock.calls.length;
    io.model.mockImplementationOnce(
      async (_p, messages, tools: Record<string, ApiTool>) => {
        expect(Object.keys(tools).sort()).toEqual([
          "calculate",
          "call_read",
          "list_reads",
          "suggest_company",
        ]);
        expect(JSON.stringify(messages)).not.toMatch(/access-|refresh-/);
        await act?.(tools);
        return answer;
      },
    );
    const delta = vi.fn();
    const response = await readAnswer(
      await POST(request(message, true)),
      delta,
    );
    expect(delta).not.toHaveBeenCalled();
    expect(response?.status).toBe(200);
    expect(response?.headers.get("x-poppy-conversation")).toBe(id);
    const reply = await response!.json();
    expect(isChatReply(reply)).toBe(true);
    if (!act) expect(io.network.mock.calls).toHaveLength(contacts);
    return reply;
  };
  const fresh = async (t: Record<string, ApiTool>) => {
    const { reads } = (await t.list_reads!.execute({})) as {
      reads: { name: string; ref: string }[];
    };
    const ref = reads.find((r) => r.name === "read_balance")!.ref;
    await t.call_read!.execute({ ref, args: "{}" });
  };
  expect((await turn("Hello", "Hello.")).text).toBe("Hello.");
  expect((await turn("Check my balance.", "319 EUR.", fresh)).text).toContain(
    "Reported by cedar.example (read_balance): balance: 319 EUR.",
  );
  balance = 327;
  expect((await turn("What did you see earlier?", "319 EUR.")).text).toContain(
    "Earlier observation from cedar.example",
  );
  const count = io.network.mock.calls.length;
  expect(
    (
      await turn("What is 2 + 3?", "5.", async (t) => {
        await t.calculate!.execute({ expression: "2 + 3" });
      })
    ).text,
  ).toContain("2 + 3 = 5. Calculation only.");
  expect(io.network.mock.calls).toHaveLength(count);
  expect((await turn("Check again.", "327 EUR.", fresh)).text).toContain(
    "327 EUR",
  );
  const beforeSwitch = io.network.mock.calls.length;
  const suggestion = await turn(
    "What about Aster?",
    "Please select Aster.",
    async (t) => {
      expect(await t.suggest_company!.execute({ ref: "c1" })).toMatchObject({
        switched: false,
      });
    },
  );
  expect(suggestion.suggestedCompany?.origin).toBe(aster);
  expect(io.selected).toBe(first);
  expect(io.network.mock.calls).toHaveLength(beforeSwitch);
  select(aster);
  expect((await turn("Check my balance.", "742 EUR.", fresh)).text).toContain(
    "Reported by aster.example (read_balance): balance: 742 EUR.",
  );
  expect(reads).toEqual([cedar, cedar, aster]);
  const last = io.network.mock.calls.length;
  io.selected = first;
  expect((await POST(request("Read again."))).status).toBe(400);
  expect(io.network.mock.calls).toHaveLength(last);
  expect(io.model).toHaveBeenCalledTimes(7);
  expect(io.choose).not.toHaveBeenCalled();
  expect(run.busy).toBe(false);
});

it("compares Current and Native for a selected Company lookup and recall (offline, scripted models)", async () => {
  const cedar = "https://cedar.example";
  const schemaUrl = `${cedar}/poppy/openapi.json`;
  const resourceUrl = `${cedar}/.well-known/oauth-protected-resource`;
  const balanceUrl = `${cedar}/api/balance`;
  const lookup = "Check my balance now.";
  const recall = "Without checking again, what balance did you report earlier?";
  const key = await createIdentity();
  vi.stubEnv("POPPY_IDENTITY", JSON.stringify(key));
  vi.stubEnv("PAP_ACCOUNT_ORIGINS", cedar);
  const fetchOutsideFixture = vi.fn(() => {
    throw Error("Unexpected fetch outside the Company fixture");
  });
  vi.stubGlobal("fetch", fetchOutsideFixture);
  const seed = structuredClone(run);
  seed.connections[1] = {
    ...connected(cedar, "Cedar", "poppy:read"),
    visitor: run.visitor!,
    incarnation: crypto.randomUUID(),
    companyAccount: crypto.randomUUID(),
    consentVersion: 1,
    dpop: key.privateKey,
  };
  io.network.mockImplementation(async (url: string, init?: RequestInit) => {
    expect(init?.method ?? "GET").toBe("GET");
    if (url === cedar) return discovered(cedar, "Cedar");
    if (url === resourceUrl)
      return { resource: cedar, authorization_servers: [cedar] };
    if (url === schemaUrl)
      return {
        servers: [{ url: cedar }],
        paths: {
          "/api/balance": {
            get: {
              operationId: "read_balance",
              "x-poppy-scopes": ["poppy:read"],
            },
          },
        },
      };
    expect(url).toBe(balanceUrl);
    const headers = new Headers(init?.headers);
    expect(headers.get("Authorization")).toBe("DPoP access-cedar.example");
    expect(headers.get("DPoP")).toBeTruthy();
    return { balance: 319, currency: "EUR" };
  });
  io.choose.mockImplementation(async (_provider, question) => {
    expect(isReading(question)).toBe(true); // Explicit choice needs no routing.
    return readingAnswer({
      kind:
        readingSent(question).message === recall
          ? "about_conversation"
          : "request",
    });
  });

  // These scripts verify tool dispatch, retained context and the rendered reply.
  // They do not measure live model accuracy, provider requests or latency.
  const compare = async (arm: "Current" | "Native") => {
    id = crypto.randomUUID();
    run = structuredClone(seed);
    await seedRun(io.cookie, id, run);
    const native = arm === "Native";
    if (native) io.selected = new NativeWorkspace().select({ id, run }, cedar);
    const turn = async (message: string, expectedContacts: string[]) => {
      io.choose.mockClear();
      io.model.mockClear();
      io.network.mockClear();
      const target = { company: cedar };
      const response = native
        ? await POST(request(message, false, target))
        : await ordinary(message, target);
      expect(response.status).toBe(200);
      expect(response.headers.get("x-poppy-conversation")).toBe(id);
      const reply = await response.json();
      expect(isChatReply(reply)).toBe(true);
      expect(reply.text).toContain("319 EUR");
      expect(io.choose).toHaveBeenCalledTimes(native ? 0 : 1);
      expect(io.model).toHaveBeenCalledTimes(1);
      // Only expected Cedar GETs: no writes, extra reads or contacts at Aster.
      expect(
        io.network.mock.calls
          .map(([url, init]) => `${init?.method ?? "GET"} ${url}`)
          .sort(),
      ).toEqual(expectedContacts.map((url) => `GET ${url}`).sort());
      return reply.text;
    };
    io.model.mockImplementationOnce(
      async (_provider, _messages, tools: Record<string, ApiTool>) => {
        let result: unknown;
        if (native) {
          const { reads } = (await tools.list_reads!.execute({})) as {
            reads: { ref: string; name: string }[];
          };
          const ref = reads.find(({ name }) => name === "read_balance")!.ref;
          result = await tools.call_read!.execute({ ref, args: "{}" });
        } else {
          result = await tools.read_balance!.execute({});
        }
        expect(result).toEqual({ balance: 319, currency: "EUR" });
        const { balance, currency } = result as {
          balance: number;
          currency: string;
        };
        return `Cedar's balance is ${balance} ${currency}.`;
      },
    );
    const answer = await turn(lookup, [
      cedar,
      resourceUrl,
      schemaUrl,
      balanceUrl,
    ]);
    io.model.mockImplementationOnce(async (_provider, messages) => {
      expect(messages).toContainEqual({ role: "assistant", content: answer });
      return "The balance reported earlier was 319 EUR.";
    });
    const recalled = await turn(recall, native ? [] : [cedar, schemaUrl]);
    if (native) {
      expect(answer).toContain("Reported by cedar.example (read_balance)");
      expect(recalled).toContain(
        "Earlier observation from cedar.example (read_balance)",
      );
    }
    expect(run.busy).toBe(false);
  };
  await compare("Current");
  await compare("Native");
  expect(io.summarize).not.toHaveBeenCalled();
  expect(fetchOutsideFixture).not.toHaveBeenCalled();
});

it("rejects a different visitor and targeted work without fallback or side effects", async () => {
  const before = structuredClone(run);
  const rejected = await POST(
    request("Check my account.", false, {
      company: "https://unselected.example",
    }),
  );
  expect(rejected.status).toBe(400);
  io.cookie = "m".repeat(43);
  expect((await POST(request("What did I say?"))).status).not.toBe(200);
  expect(io.model).not.toHaveBeenCalled();
  expect(io.choose).not.toHaveBeenCalled();
  expect(io.network).not.toHaveBeenCalled();
  expect(run.history).toEqual(before.history);
  expect(run.busy).toBe(false);
});
