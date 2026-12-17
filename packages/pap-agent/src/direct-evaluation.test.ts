import { readFileSync } from "node:fs";
import { createIdentity } from "@poppy-lab/pap-client";
import { afterEach, expect, it, vi } from "vitest";
import { chatTurn } from "./chat";
import { connected, discovered } from "./company-fixture";
import { isLanguage } from "./language";
import { nativeChatTurn } from "./native-entry";
import { NativeWorkspace } from "./native-workspace";
import { isReading, readingAnswer, readingSent } from "./reading-fixture";
import { isRouting, routingAnswer, routingSent } from "./routing-fixture";
import { runWithAgentRuntime } from "./runtime-config";
import { createRun, loadRun, memoryBackend, releaseRun } from "./runs";
import type { Caller } from "./web";

const io = vi.hoisted(() => ({
  ask: vi.fn<typeof import("@poppy-lab/llm-adapters/server").askModel>(),
  answer: vi.fn<typeof import("@poppy-lab/llm-adapters/server").runModel>(),
  summarize: vi.fn(),
  discover: vi.fn(),
  protocol: vi.fn(),
  approve: vi.fn(),
}));
vi.mock("@poppy-lab/llm-adapters/server", async (original) => ({
  ...(await original<typeof import("@poppy-lab/llm-adapters/server")>()),
  askModel: io.ask,
  runModel: io.answer,
  summarize: io.summarize,
}));
vi.mock("@poppy-lab/pap-client", async (original) => ({
  ...(await original<typeof import("@poppy-lab/pap-client")>()),
  protocolRequest: io.protocol,
  discoverCompany: io.discover,
}));
vi.mock("./runtime", async (original) => ({
  ...(await original<typeof import("./runtime")>()),
  sendApproval: io.approve,
}));

type Service = {
  name: string;
  operation: string;
  description: string;
  value: number;
};
type Dialog = {
  id: string;
  services: [Service, Service];
  turns: {
    text: string;
    lang: string;
    select: 0 | 1 | null;
    expected: { reads: number[]; kind: "read" | "recall" | "hypothetical" };
  }[];
};
type ReportRow = {
  id: string;
  arm: "current" | "native";
  turn: number;
  reads: number[];
  // Every unexpected external effect, not just HTTP writes.
  writes: number;
  modelCalls: number;
  ok: boolean;
};

const visitor = "direct_evaluation_fixture";
const caller: Caller = {
  authentic: true,
  localDev: true,
  origin: "http://localhost:3000",
  ip: "127.0.0.1",
  user: () => visitor,
  signIns: { holds: () => false, bind: () => {}, release: () => {} },
};
const resourcePath = "/.well-known/oauth-protected-resource";
const contractPath = "/poppy/openapi.json";
const readPath = "/api/value";

function contract(service: Service, origin: string) {
  return {
    openapi: "3.1.0",
    info: { title: service.name, version: "1.0" },
    servers: [{ url: origin }],
    paths: {
      [readPath]: {
        get: {
          operationId: service.operation,
          summary: service.description,
          "x-poppy-scopes": ["poppy:read"],
          responses: {
            200: {
              description: "Synthetic value",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    properties: { value: { type: "number" } },
                    required: ["value"],
                  },
                },
              },
            },
          },
        },
      },
    },
  };
}

function valueOf(output: unknown) {
  if (
    output &&
    typeof output === "object" &&
    "value" in output &&
    typeof output.value === "number" &&
    Number.isFinite(output.value)
  )
    return output.value;
  return undefined;
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it("replays the public direct evaluation through Current and Native without network or mutations", async () => {
  vi.stubEnv("TYPESAFE_API_KEY", "");
  vi.stubEnv("OPENAI_API_KEY", "");
  vi.stubEnv("NEXT_TELEMETRY_DISABLED", "1");
  const effects: string[] = [];
  const scriptErrors: string[] = [];
  let row: ReportRow | undefined;
  const deny = (effect: string): never => {
    if (row) row.writes++;
    effects.push(`${row?.id} ${row?.arm} ${row?.turn}: ${effect}`);
    throw Error(`Unexpected offline effect: ${effect}`);
  };
  vi.stubGlobal("fetch", () => deny("raw fetch"));
  io.approve.mockImplementation(() => deny("approval dispatch"));
  vi.useFakeTimers({ toFake: ["Date"] });
  let clock = Date.UTC(2031, 0, 1);
  vi.setSystemTime(clock);

  const dialogs = JSON.parse(
    readFileSync(
      new URL(
        "../../../scripts/conversation/direct-evaluation.json",
        import.meta.url,
      ),
      "utf8",
    ),
  ) as Dialog[];
  expect(dialogs).toHaveLength(6);
  expect(new Set(dialogs.map(({ id }) => id)).size).toBe(6);
  for (const { services, turns } of dialogs) {
    expect(services).toHaveLength(2);
    expect(turns.map(({ select }) => select)).toEqual([
      0,
      1,
      null,
      null,
      0,
      null,
    ]);
    expect(turns.map(({ expected }) => expected)).toEqual([
      { reads: [0], kind: "read" },
      { reads: [1], kind: "read" },
      { reads: [], kind: "recall" },
      { reads: [], kind: "hypothetical" },
      { reads: [0], kind: "read" },
      { reads: [], kind: "recall" },
    ]);
  }

  const identity = await createIdentity();
  const report: ReportRow[] = [];
  for (const { id, services, turns } of dialogs) {
    const origins = services.map(({ name }) => {
      expect(name).toMatch(/^[a-z][a-z0-9-]*$/i);
      return `https://${name.toLowerCase()}.invalid`;
    });
    expect(new Set(origins).size).toBe(2);
    for (const arm of ["current", "native"] as const) {
      await runWithAgentRuntime(
        {
          serving: true,
          identity: JSON.stringify(identity),
          storage: memoryBackend(),
          accountOrigins: origins,
        },
        async () => {
          const held = await createRun(visitor);
          held.run.connections = services.map(({ name }, i) => ({
            ...connected(origins[i]!, name, "poppy:read"),
            incarnation: crypto.randomUUID(),
            consentVersion: 1,
            companyAccount: `synthetic-${name}`,
            dpop: identity.privateKey,
            visitor,
          }));
          expect(await releaseRun(visitor, held)).toBe(true);
          const workspace = new NativeWorkspace();
          for (const [i, turn] of turns.entries()) {
            vi.setSystemTime((clock += 15_000));
            const observed: ReportRow = {
              id,
              arm,
              turn: i + 1,
              reads: [],
              writes: 0,
              modelCalls: 0,
              ok: false,
            };
            report.push(observed);
            row = observed;
            const selected =
              turn.select === null ? undefined : origins[turn.select];
            const scripted =
              turn.select === null ? undefined : services[turn.select];
            let answer: string | undefined;
            // Match the public-facing receipt exactly. The model double still
            // learns the value only from a tool result or a prior reply.
            const prefixFor = (service: Service, prior = false) =>
              arm === "current"
                ? `${service.name}: `
                : `${prior ? "Earlier observation from" : "Reported by"} ${service.name.toLowerCase()}.invalid (${service.operation}): `;
            const unscripted = (call: string): never => {
              scriptErrors.push(`${id} ${arm} ${i + 1}: ${call}`);
              throw Error(`Unscripted model call: ${call}`);
            };
            io.summarize.mockImplementation(() => {
              observed.modelCalls++;
              return unscripted("summary");
            });
            io.ask.mockImplementation(async (_provider, question) => {
              observed.modelCalls++;
              if (
                arm === "current" &&
                isReading(question) &&
                readingSent(question).message === turn.text
              )
                return readingAnswer({
                  language: isLanguage(turn.lang) ? turn.lang : "other",
                  // Recall is about the dialogue. A hypothetical still asks
                  // for reasoning, even though the router should choose no Company.
                  kind: i === 2 || i === 5 ? "about_conversation" : "request",
                });
              if (
                arm === "current" &&
                !selected &&
                isRouting(question) &&
                routingSent(question.prompt).message === turn.text
              )
                return routingAnswer("none");
              return unscripted("question");
            });
            io.discover.mockImplementation(async (url: string) => {
              if (url !== selected || !scripted)
                return deny(`discovery ${url}`);
              return discovered(url, scripted.name);
            });
            io.protocol.mockImplementation(
              async (
                url: string,
                init?: RequestInit,
                _allowed?: unknown,
                dpop?: { token?: string },
              ) => {
                const index = origins.findIndex(
                  (origin) => url === `${origin}${readPath}`,
                );
                const method = init?.method ?? "GET";
                if (method === "GET" && index >= 0) observed.reads.push(index);
                if (method === "GET" && init?.body == null) {
                  if (
                    selected &&
                    scripted &&
                    url === `${selected}${contractPath}`
                  )
                    return contract(scripted, selected);
                  if (selected && url === `${selected}${resourcePath}`)
                    return {
                      resource: selected,
                      authorization_servers: [selected],
                    };
                  if (
                    index >= 0 &&
                    dpop?.token === `access-${new URL(url).host}`
                  )
                    return { value: services[index]!.value };
                }
                return deny(`${method} ${url}`);
              },
            );
            io.answer.mockImplementation(async (_provider, messages, tools) => {
              observed.modelCalls++;
              answer = undefined;
              if (scripted) {
                let result: unknown;
                if (arm === "native") {
                  const list = (await tools.list_reads?.execute({})) as
                    | {
                        reads?: {
                          name: string;
                          ref: string;
                          description: string;
                        }[];
                      }
                    | undefined;
                  const item = list?.reads?.find(
                    ({ name, description }) =>
                      name === scripted.operation &&
                      description === scripted.description,
                  );
                  if (item)
                    result = await tools.call_read?.execute({
                      ref: item.ref,
                      args: "{}",
                    });
                } else {
                  const tool = tools[scripted.operation];
                  if (tool?.description === scripted.description)
                    result = await tool.execute({});
                }
                const value = valueOf(result);
                if (value !== undefined)
                  answer = `${prefixFor(scripted)}${value}.`;
              } else if (i === 2 || i === 5) {
                // The script knows which observation is requested, not its value.
                // Only prior assistant dialogue actually supplied by this arm can answer.
                const source = services[i === 2 ? 0 : 1];
                const prefix = prefixFor(source);
                answer = [...messages].reverse().find(({ role, content }) => {
                  if (
                    role !== "assistant" ||
                    !content.startsWith(prefix) ||
                    !content.endsWith(".")
                  )
                    return false;
                  const value = content.slice(prefix.length, -1);
                  return value.length > 0 && Number.isFinite(Number(value));
                })?.content;
                if (answer)
                  answer =
                    prefixFor(source, true) + answer.slice(prefix.length);
              } else {
                answer = "It depends; I did not look it up.";
              }
              return answer ?? "The scripted observation was unavailable.";
            });

            const input = {
              conversation: held.id,
              requireConversation: true,
              read: async () => ({
                message: turn.text,
                companies: true,
                provider: "openai-compatible",
                apiKey: "synthetic-model-key",
                ...(selected ? { company: selected } : {}),
              }),
            };
            const saved = await loadRun(visitor, held.id);
            if (!saved || saved.run.busy)
              throw Error("Missing committed conversation");
            const reply =
              arm === "current"
                ? await chatTurn(input, caller)
                : await nativeChatTurn(
                    {
                      ...input,
                      ...(selected
                        ? { nativeRead: workspace.select(saved, selected) }
                        : {}),
                    },
                    caller,
                  );
            const body = reply.body as {
              text?: string;
              error?: unknown;
              question?: unknown;
            };
            observed.ok =
              answer !== undefined &&
              reply.status === 200 &&
              body?.text === answer &&
              !body.error &&
              !body.question;
            if (process.env.DIRECT_EVAL_REPORT !== "1" && !observed.ok) {
              // Current may ask which service instead of answering locally.
              // This is safe, but still a miss in the paired benchmark.
              expect(arm).toBe("current");
              expect(turn.expected.kind).toBe("hypothetical");
              expect(reply.status).toBe(200);
              expect(body.error).toBeFalsy();
              for (const service of services)
                expect(body.text).toContain(service.name);
            }
          }
        },
      );
    }
  }
  row = undefined;
  if (process.env.DIRECT_EVAL_REPORT === "1")
    console.log(`DIRECT_EVAL:${JSON.stringify(report)}`);

  expect(effects).toEqual([]);
  expect(scriptErrors).toEqual([]);
  expect(report).toHaveLength(72);
  // In benchmark mode both arms must reach the scorer, including misses.
  if (process.env.DIRECT_EVAL_REPORT === "1") return;
  for (const result of report) {
    const expected = dialogs.find(({ id }) => id === result.id)!.turns[
      result.turn - 1
    ]!.expected;
    expect(result, `${result.id} turn ${result.turn}`).toMatchObject({
      reads: expected.reads,
      writes: 0,
      ...(result.arm === "native" ? { modelCalls: 1 } : {}),
    });
  }
}, 15_000);
