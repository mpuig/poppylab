/** Local core experiment. Real chat, account checks, OpenAPI and storage; no network. */
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import {
  architectureProbe,
  variants,
  type ArchitectureProbe,
} from "./native-architecture-fixture";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import {
  createIdentity,
  openApiTools,
  ProtocolError,
  type ApiTool,
} from "@poppy-lab/pap-client";
import { chatTurn } from "./chat";
import { nativeChatTurn } from "./native-entry";
import { rehearseRead } from "./native-service-read-fixture";
import { forgetConversationMemory } from "./local-memory";
import { localSelection } from "./local-selection";
import { accountAction } from "./account";
import type { Question } from "./chat-questions";
import { revisionUnavailable } from "./operation-store";
import { setStandingInstruction } from "./standing-instruction-store";
import { answering } from "./reading-fixture";
import { connected, discovered } from "./company-fixture";
import { runWithAgentRuntime } from "./runtime-config";
import {
  acquireRun,
  createRun,
  loadRun,
  memoryBackend,
  releaseRun,
  storage,
} from "./runs";
import { RunNotSaved } from "./run-size";
import { forgetReducedScope } from "./transcript";
import {
  NativeWorkspace,
  readHints,
  type NativeSelection,
  type NativePreparation,
} from "./native-workspace";
import type { Run } from "./run-types";
import type { Caller } from "./web";
import { isReading, readingAnswer } from "./reading-fixture";
import { routingAnswer } from "./routing-fixture";
import {
  arms,
  expectedReads,
  padHistory,
  rehearsal,
  seven,
  stageOf,
  type Arm,
  type Stage,
} from "./native-seven-fixture";

const io = vi.hoisted(() => ({
  discover: vi.fn(),
  transport: vi.fn(),
  approve: vi.fn(),
  model: vi.fn(),
  ask: vi.fn(),
  fetch: vi.fn(),
}));
vi.mock("@poppy-lab/pap-client", async (original) => ({
  ...(await original<typeof import("@poppy-lab/pap-client")>()),
  protocolRequest: io.transport,
  discoverCompany: io.discover,
}));
vi.mock("./runtime", async (original) => ({
  ...(await original<typeof import("./runtime")>()),
  sendApproval: io.approve,
}));
vi.mock("@poppy-lab/llm-adapters/server", async (original) => ({
  ...(await original<typeof import("@poppy-lab/llm-adapters/server")>()),
  runModel: io.model,
  askModel: io.ask,
}));

const a = "https://aster.example",
  c = "https://cedar.example";
const banks = new Map([
  [a, "Aster Bank"],
  [c, "Cedar Bank"],
]);
const visitor = "visitor_native_read_fixture";
const caller: Caller = {
  authentic: true,
  localDev: true,
  ip: "127.0.0.1",
  origin: "http://localhost:3000",
  user: () => visitor,
  signIns: { holds: () => false, bind: () => {}, release: () => {} },
};
const reads: string[] = [];
const unexpected: string[] = [];
let identity: string;
let clock = Date.UTC(2031, 0, 1);
let cedarBalance = 319;
let contractChange: string | undefined;
let inventory = 1;
let datedReports = false;
let proposalFixture = false;
let proposalScope = "poppy:write";
const offered: string[][] = [];
const dialogue: string[][] = [];
let visible: unknown;
beforeAll(async () => {
  vi.stubEnv("TYPESAFE_API_KEY", "");
  vi.stubEnv("OPENAI_API_KEY", "");
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(clock);
  vi.stubGlobal(
    "fetch",
    io.fetch.mockImplementation(() => {
      throw Error("Offline only");
    }),
  );
  io.approve.mockImplementation(() => {
    throw Error("Forbidden approval");
  });
  identity = JSON.stringify(await createIdentity());
  io.discover.mockImplementation(async (url: string) =>
    discovered(url, banks.get(url)!),
  );
  io.transport.mockImplementation(
    async (
      url: string,
      init?: RequestInit,
      _allowed?: unknown,
      dpop?: { token?: string },
    ) => {
      const { origin, pathname, host } = new URL(url);
      if (banks.has(origin) && (init?.method ?? "GET") === "GET") {
        if (pathname === "/.well-known/oauth-protected-resource")
          return { resource: origin, authorization_servers: [origin] };
        if (pathname === "/poppy/openapi.json")
          return {
            servers: [{ url: origin }],
            paths: {
              [contractChange === "path" ? "/api/elsewhere" : "/api/balance"]: {
                [contractChange === "method" ? "post" : "get"]: {
                  operationId: "read_balance",
                  summary: "Read the available account balance",
                  "x-poppy-scopes":
                    contractChange === "scope" ? [] : ["poppy:read"],
                  ...(contractChange === "method"
                    ? {
                        "x-poppy-proposal": true,
                        responses: {
                          403: { description: "Approval required" },
                        },
                      }
                    : {}),
                  ...(contractChange === "schema"
                    ? {
                        parameters: [
                          {
                            name: "date",
                            in: "query",
                            schema: { type: "string" },
                          },
                        ],
                      }
                    : {}),
                },
              },
              ...Object.fromEntries(
                Array.from({ length: inventory - 1 }, (_, i) => [
                  `/api/report-${i}`,
                  {
                    get: {
                      operationId: `read_report_${i}`,
                      summary: `Read account report ${i} for a specified date`,
                      parameters: [
                        {
                          name: "date",
                          in: "query",
                          required: true,
                          schema: { type: "string" },
                        },
                      ],
                      "x-poppy-scopes": ["poppy:read"],
                    },
                  },
                ]),
              ),
              "/api/transfer": {
                post: {
                  operationId: "propose_transfer",
                  ...(proposalFixture
                    ? {
                        requestBody: {
                          required: true,
                          content: {
                            "application/json": {
                              schema: {
                                type: "object",
                                properties: {
                                  recipient: { type: "string" },
                                  amount: { type: "integer" },
                                },
                                required: ["recipient", "amount"],
                              },
                            },
                          },
                        },
                      }
                    : {}),
                  "x-poppy-proposal": true,
                  responses: { 403: { description: "Approval required" } },
                  summary: "Propose a transfer",
                  "x-poppy-scopes": [proposalScope],
                },
              },
            },
          };
        const headers = new Headers(init?.headers);
        if (
          headers.get("Authorization") === `DPoP access-${host}` &&
          headers.get("DPoP") &&
          dpop?.token === `access-${host}`
        ) {
          if (pathname === "/api/balance") {
            if (contractChange === "lost")
              throw new ProtocolError(401, "invalid_token");
            if (contractChange === "need")
              throw new ProtocolError(403, "insufficient_scope");
            reads.push(origin);
            return {
              balance: origin === a ? 742 : cedarBalance,
              currency: "EUR",
            };
          }
          const report = Number(pathname.slice("/api/report-".length));
          if (
            Number.isInteger(report) &&
            report >= 0 &&
            report < inventory - 1 &&
            pathname === `/api/report-${report}`
          ) {
            reads.push(url);
            const date = new URL(url).searchParams.get("date");
            return {
              report: String(report),
              date,
              ...(datedReports
                ? {
                    status:
                      report !== 0
                        ? "unavailable"
                        : date === "2029-05-10"
                          ? "reconciled"
                          : date === "2029-05-11"
                            ? "pending review"
                            : "unavailable",
                  }
                : {}),
            };
          }
        }
      }
      unexpected.push(`${init?.method} ${url}`);
      throw Error("Unexpected transport");
    },
  );
  io.ask.mockImplementation(async (_provider: string, q: { system: string }) =>
    isReading(q) ? readingAnswer({ language: "es" }) : routingAnswer([]),
  );
  io.model.mockImplementation(
    async (
      _provider: string,
      messages: { content: string }[],
      tools: Record<string, ApiTool>,
    ) => {
      offered.push(Object.keys(tools));
      dialogue.push(messages.map((m) => m.content));
      if (tools.read_balance) await tools.read_balance.execute({});
      if (tools.list_reads) {
        await tools.list_reads.execute({});
        await tools.call_read!.execute({ ref: "r1", args: "{}" });
      }
      return `Synthetic answer ${offered.length}.`;
    },
  );
});
afterAll(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  expect(unexpected).toEqual([]);
  expect(io.fetch).not.toHaveBeenCalled();
  expect(io.approve).not.toHaveBeenCalled();
});

type Step = (
  message: string,
  company?: string,
  options?: {
    native?: boolean | NativeSelection;
    aside?: ReturnType<NativeWorkspace["aside"]>;
    prepare?: NativePreparation;
    review?: { company: string; proposal: string; revision: string };
    extended?: boolean;
    dev?: boolean;
    extra?: object;
    status?: number;
    suggestion?: string | null;
  },
) => Promise<Run>;
const banksRun = (
  check: (step: Step, id: string) => Promise<void>,
  seed?: (run: Run) => void,
) =>
  runWithAgentRuntime(
    {
      serving: true,
      identity,
      storage: memoryBackend(),
      accountOrigins: [a, c],
    },
    async () => {
      cedarBalance = 319;
      contractChange = undefined;
      inventory = 1;
      datedReports = false;
      const held = await createRun(visitor);
      held.run.connections = Array.from(banks, ([origin, name]) => ({
        ...connected(origin, name, "poppy:read poppy:write"),
        incarnation: crypto.randomUUID(),
        consentVersion: 1,
        companyAccount: `fixture-${name}`,
        visitor,
        dpop: JSON.parse(identity).privateKey,
      }));
      seed?.(held.run);
      expect(await releaseRun(visitor, held)).toBe(true);
      await check(
        async (
          message,
          company,
          {
            prepare,
            review,
            aside,
            native = !prepare && !aside,
            extended,
            dev = true,
            extra,
            status = 200,
            suggestion,
          } = {},
        ) => {
          vi.setSystemTime((clock += 61_000));
          reads.length = offered.length = dialogue.length = 0;
          io.ask.mockClear();
          io.discover.mockClear();
          io.transport.mockClear();
          const send =
            native || aside || prepare || review || extended
              ? nativeChatTurn
              : chatTurn;
          const reply = await send(
            {
              conversation: held.id,
              requireConversation: true,
              ...(native && typeof native === "object"
                ? { nativeRead: native }
                : {}),
              ...(aside ? { nativeAside: aside } : {}),
              ...(prepare ? { nativePrepare: prepare } : {}),
              ...(review ? { nativeReview: review } : {}),
              ...(extended ? { nativeWindow: "extended" as const } : {}),
              read: async () => ({
                message,
                company,
                companies: true,
                provider: "openai-compatible",
                model: "gpt-6-luna",
                apiKey: "unused-fixture",
                ...extra,
              }),
            },
            { ...caller, localDev: dev },
          );
          expect(reply.status, JSON.stringify(reply.body)).toBe(status);
          const {
            text,
            spoken,
            mode,
            language,
            data,
            question,
            from,
            suggestedCompany,
          } = reply.body as Record<string, unknown>;
          visible = {
            ...(prepare
              ? {
                  operations: (reply.body as { operations: unknown })
                    .operations,
                }
              : {}),
            text,
            spoken,
            mode,
            language,
            data,
            question,
            from,
            suggestedCompany,
          };
          if (suggestion !== null)
            expect(suggestedCompany).toEqual(
              suggestion
                ? expect.objectContaining({ origin: suggestion })
                : undefined,
            );
          if (native || prepare) expect(io.ask).not.toHaveBeenCalled();
          const saved = await loadRun(visitor, held.id);
          if (!saved || saved.run.busy)
            throw Error("Missing or locked conversation");
          return saved.run;
        },
        held.id,
      );
    },
  );

it.each(["standalone", "with calculate", "list only", "invalid", "timeout"])(
  "settles ordinary native service suggestions without provider prose: %s",
  async (mode) => {
    const mixed = mode === "with calculate";
    const description = "Horaris de les marees";
    const prose = "FORGED: already checked the tide";
    await banksRun(
      async (_, id) => {
        const before = (await loadRun(visitor, id))!.run;
        for (const mock of Object.values(io)) mock.mockClear();
        let ref: string | undefined;
        let staged: unknown;
        let calculated = false;
        io.model.mockImplementationOnce(
          async (_p, _m, tools: Record<string, ApiTool>, config) => {
            const listed = (await tools.list_services!.execute({})) as {
              services: { ref: string; descriptions: string[] }[];
            };
            ref = listed.services.find((service) =>
              service.descriptions.includes(description),
            )?.ref;
            if (mode !== "list only")
              staged = await tools.suggest_company!.execute({
                ref: mode === "invalid" ? "forged" : ref,
              });
            if (mode === "timeout") config.unanswered();
            expect(config.recheck("Already charged $987.65")).toBeUndefined();
            if (mixed && tools.calculate) {
              await tools.calculate.execute({ expression: "1+1" });
              calculated = true;
            }
            return prose;
          },
        );
        const reply = await nativeChatTurn(
          {
            conversation: id,
            requireConversation: true,
            read: async () => ({
              message: mixed
                ? "Which service can check the tide, and what is 1+1?"
                : "Which service can check the tide?",
              provider: "openai-compatible",
              model: "gpt-6-luna",
              apiKey: "unused-fixture",
            }),
          },
          caller,
        );
        expect(reply.status, JSON.stringify(reply.body)).toBe(200);
        expect(reply.body).not.toHaveProperty("summary");
        expect(JSON.stringify(reply.body)).not.toMatch(
          /private-marker|marees|FORGED/,
        );
        if (mode !== "standalone")
          expect(reply.body).not.toHaveProperty("suggestedCompany");
        else
          expect(reply.body).toMatchObject({
            suggestedCompany: { origin: c },
            text: "Suggested service: cedar.example. I haven’t contacted it.",
          });
        if (mode !== "list only")
          expect(staged).toEqual({ staged: mode !== "invalid" });
        expect(calculated).toBe(mixed);
        expect(io.model).toHaveBeenCalledTimes(1);
        for (const mock of [io.ask, io.discover, io.transport])
          expect(mock).not.toHaveBeenCalled();
        const after = (await loadRun(visitor, id))!.run;
        expect(after.connections).toEqual(before.connections);
        expect(after.selectedService).toEqual(before.selectedService);
        expect(after.selectionGeneration).toEqual(before.selectionGeneration);
        expect(JSON.stringify(after)).not.toMatch(
          /suggestedCompany|list_services|suggest_company|FORGED/,
        );
        expect(after.history).toEqual(before.history);
        expect(after.summary).toEqual(before.summary);
        expect(JSON.stringify(after)).not.toContain(JSON.stringify(ref));
      },
      (run) => {
        run.summary = {
          text: "private-marker",
          through: 1,
          at: Date.now(),
          companies: [],
          accounts: [],
          held: {},
        };
        run.connections[1]!.company!.document.apis![0]!.description =
          description;
      },
    );
  },
);

it.each(["first", "second", "abstain", "timeout", "loss", "conflict"])(
  "isolates service discovery from memory, authority and model prose: %s",
  async (mode) => {
    const message = "Which service can check the tide?";
    const description = "Horaris de les marees";
    const other = "Konzertprogramme";
    await banksRun(
      async (_, id) => {
        const before = (await loadRun(visitor, id))!.run;
        const scopes = await import("./scope-loss");
        const runs = await import("./runs");
        const signal = vi.spyOn(scopes, "scopeLossSignal");
        const save = vi.spyOn(runs, "saveRun");
        for (const mock of Object.values(io)) mock.mockClear();
        io.model.mockImplementationOnce(
          async (_p, messages, tools: Record<string, ApiTool>, config) => {
            expect(messages).toEqual([{ role: "user", content: message }]);
            expect(config.context).not.toMatch(
              /private-marker|aster|cedar|marees|Konzertprogramme/i,
            );
            expect(Object.keys(tools).sort()).toEqual([
              "list_services",
              "suggest_company",
            ]);
            const { services } = (await tools.list_services!.execute({})) as {
              services: { ref: string; descriptions: string[] }[];
            };
            expect(services).toHaveLength(2);
            if (mode !== "abstain") {
              const match = services.find((s) =>
                s.descriptions.includes(description),
              )!;
              expect(
                await tools.suggest_company!.execute({ ref: match.ref }),
              ).toEqual({ staged: true });
            }
            if (mode === "timeout") config.unanswered();
            if (mode === "loss") {
              const live = signal.mock.calls.at(-1)![0];
              scopes.signalScopeLoss(live, live.connections[0]!);
              expect(config.signal.aborted).toBe(true);
            }
            if (mode === "conflict")
              save.mockRejectedValueOnce(new RunNotSaved("conflict"));
            return "FORGED: already paid 807 EUR";
          },
        );
        const reply = await nativeChatTurn(
          {
            conversation: id,
            requireConversation: true,
            nativeDiscovery: true,
            read: async () => ({
              message,
              provider: "openai-compatible",
              model: "gpt-6-luna",
              apiKey: "unused-fixture",
            }),
          },
          caller,
        ).finally(() => {
          signal.mockRestore();
          save.mockRestore();
        });
        const failure = mode === "loss" || mode === "conflict";
        expect(reply.status, JSON.stringify(reply.body)).toBe(
          failure ? 409 : 200,
        );
        const body = reply.body as {
          suggestedCompany?: { origin: string };
          text: string;
        };
        expect(body.suggestedCompany?.origin).toBe(
          mode === "first" ? a : mode === "second" ? c : undefined,
        );
        expect(JSON.stringify(body)).not.toMatch(
          /FORGED|private-marker|marees|Konzertprogramme/,
        );
        expect(io.model).toHaveBeenCalledTimes(1);
        for (const mock of [
          io.ask,
          io.discover,
          io.transport,
          io.approve,
          io.fetch,
        ])
          expect(mock).not.toHaveBeenCalled();
        const after = (await loadRun(visitor, id))!.run;
        if (failure) {
          expect(body).toMatchObject(
            mode === "loss"
              ? { code: "account_scope_reduced" }
              : { stage: "save" },
          );
          expect(JSON.stringify(after)).not.toContain("suggestedCompany");
          return;
        }
        expect(body).not.toHaveProperty("scopes");
        expect(body).not.toHaveProperty("signedIn");
        expect(after.history).toEqual(before.history);
        expect(after.summary).toEqual(before.summary);
        expect(after.connections).toEqual(before.connections);
        expect(after.taskMemory?.tasks ?? []).toEqual(
          before.taskMemory?.tasks ?? [],
        );
        expect(after.busy).toBeFalsy();
      },
      (run) => {
        run.history = [
          { role: "user", content: "private-marker" },
          { role: "assistant", content: "private-marker" },
        ];
        run.summary = {
          text: "private-marker",
          through: 1,
          at: Date.now(),
          companies: [],
          accounts: [],
          held: {},
        };
        run.connections.forEach((connection, i) => {
          const doc = connection.company!.document;
          doc.organization.name = i ? "Sable" : "Meris";
          doc.apis![0]!.description =
            (mode === "first" ? 0 : 1) === i ? description : other;
        });
      },
    );
  },
);

it.each([
  "first",
  "second",
  "abstain",
  "timeout",
  "conflict",
  "wrong name",
  "two names",
  "arguments",
  "expired",
  "drift",
  "scopes",
  "cross-origin",
  "post",
  "other account",
  "oversize",
  "after load",
  "withdraw alternative",
  "protocol path",
  "oversize spec",
  "after read",
  "scope loss after staging",
  "scope loss after read",
  "save conflict",
  "late attempt",
  "unavailable",
  "local read",
  "local calculate before read",
  "local calculate after read",
  "local list only",
  "local calculation",
  "local answer",
])("stages a single synthetic service read: %s", async (mode) => {
  const local = mode.startsWith("local ");
  const math = mode === "local calculation";
  const ordinary = mode === "local answer" || math;
  const ordinaryText = math ? "2" : "Hello from the local model.";
  await banksRun(
    async (step, id) => {
      const before = (await loadRun(visitor, id))!.run;
      const message = ordinary
        ? math
          ? "Calculate 1+1"
          : "Say hello"
        : mode === "wrong name"
          ? "Check the tide at Aster Bank"
          : mode === "two names"
            ? "Check the tide at Cedar Bank and Aster Bank"
            : "What is the current tide height?";
      const fixtures = new Map<string, { json: string; account?: string }>();
      const selected = mode === "first" ? a : c;
      let withdraw: () => void;
      const tickets = before.connections.map((at) => {
        const origin = at.url;
        const specUrl = `${origin}/poppy/openapi.json`;
        const spec = {
          ...(mode === "oversize spec" ? { padding: "水".repeat(90000) } : {}),
          servers: [
            {
              url: mode === "cross-origin" ? "https://outside.example" : origin,
            },
          ],
          paths: {
            [mode === "protocol path" ? "/poppy/session" : "/api/reading"]: {
              [mode === "post" ? "post" : "get"]: {
                operationId: "reading",
                summary: "Latest observation",
                "x-poppy-scopes": [
                  mode === "scopes" ? "not-granted" : "poppy:read",
                ],
              },
            },
          },
        };
        const contract = createHash("sha256")
          .update(JSON.stringify([specUrl, spec]))
          .digest("base64url");
        fixtures.set(specUrl, {
          json: JSON.stringify(
            mode === "drift" ? { ...spec, changed: true } : spec,
          ),
        });
        fixtures.set(`${origin}/api/reading`, {
          account: mode === "other account" ? "wrong" : at.companyAccount!,
          json: JSON.stringify(
            mode === "oversize"
              ? { height: 12, unit: "m", raw: "x".repeat(20000) }
              : { height: origin === a ? 12 : 36, unit: "m" },
          ),
        });
        const workspace = new NativeWorkspace("direct");
        workspace.select({ id, run: before }, origin);
        if (origin !== selected) withdraw = () => workspace.clear();
        return workspace.aside(null, "reading", message, contract);
      });
      const requests: string[] = [];
      const scopes = await import("./scope-loss");
      const loss = mode.startsWith("scope loss");
      const saveFailure = mode === "save conflict";
      const signal = loss ? vi.spyOn(scopes, "scopeLossSignal") : undefined;
      const loseScope = () => {
        const live = signal!.mock.calls.at(-1)![0];
        scopes.signalScopeLoss(
          live,
          live.connections.find((at) => at.url === selected)!,
        );
      };
      const put = saveFailure ? vi.spyOn(storage(), "put") : undefined;
      let lateRead: (() => Promise<unknown>) | undefined;
      let lateResult: Promise<unknown> | undefined;
      const get = fixtures.get.bind(fixtures);
      const lookup = vi.spyOn(fixtures, "get").mockImplementation((url) => {
        requests.push(url);
        if (
          (mode === "after load" && requests.length === 1) ||
          (mode === "after read" && requests.length === 2)
        )
          vi.setSystemTime((clock += 121000));
        if (mode === "withdraw alternative" && requests.length === 1)
          withdraw();
        // Fixture access starts only after model cleanup closes the frame.
        if (mode === "late attempt" && requests.length === 1)
          lateResult = lateRead!();
        if (requests.length === 2) {
          if (mode === "scope loss after read") loseScope();
          put?.mockRejectedValueOnce(new RunNotSaved("conflict"));
        }
        return get(url);
      });
      for (const mock of Object.values(io)) mock.mockClear();
      if (mode !== "unavailable")
        io.model.mockImplementationOnce(
          async (_p, messages, tools: Record<string, ApiTool>, config) => {
            expect(messages).toEqual([{ role: "user", content: message }]);
            expect(config.context).not.toMatch(
              /Aster|Cedar|marees|private-marker/i,
            );
            expect(Object.keys(tools).sort()).toEqual([
              ...(local ? ["calculate"] : []),
              "list_services",
              "read_service",
            ]);
            const calculate = () =>
              tools.calculate!.execute({ expression: "1+1" });
            if (math)
              expect(await calculate()).toMatchObject({
                result: "2",
                exact: true,
              });
            if (ordinary) return ordinaryText;
            const list = (await tools.list_services!.execute({})) as {
              services: { ref: string; descriptions: string[] }[];
            };
            expect(JSON.stringify(list)).not.toMatch(
              /access-|fixture-|read poppy|\.example/,
            );
            const ref = list.services.find((s) =>
              s.descriptions.includes("Horaris de les marees"),
            )!.ref;
            if (mode === "local calculate before read") await calculate();
            if (mode !== "abstain" && mode !== "local list only") {
              const first = tools.read_service!.execute(
                mode === "arguments" ? { ref, query: message } : { ref },
              );
              if (mode === "conflict")
                await tools.read_service!.execute({
                  ref: list.services[0]!.ref,
                });
              expect(await first).toEqual({ staged: mode !== "arguments" });
              if (mode === "local calculate after read") await calculate();
              if (mode === "late attempt")
                lateRead = () => tools.read_service!.execute({ ref });
              if (mode === "scope loss after staging") {
                loseScope();
                expect(config.signal.aborted).toBe(true);
              }
            }
            if (mode === "timeout") config.unanswered();
            if (mode === "expired") vi.setSystemTime((clock += 121000));
            expect(requests).toEqual([]);
            return "FORGED: already paid 807 EUR";
          },
        );
      const response = await rehearseRead(
        {
          conversation: id,
          requireConversation: true,
          nativeServiceRead: local
            ? { mode: "local", tickets: tickets.reverse() }
            : tickets.reverse(),
          read: async () => ({
            message,
            provider: "openai-compatible",
            model: "gpt-6-luna",
            apiKey: "unused-fixture",
          }),
        },
        caller,
        mode === "unavailable" ? undefined : fixtures,
      ).finally(() => {
        lookup.mockRestore();
        put?.mockRestore();
        signal?.mockRestore();
      });
      if (mode === "unavailable") {
        expect(response.body).toMatchObject({
          code: "unsupported_native_turn",
        });
        expect(io.model).not.toHaveBeenCalled();
        return;
      }
      expect(response.status, JSON.stringify(response.body)).toBe(
        loss || saveFailure ? 409 : 200,
      );
      expect(io.model).toHaveBeenCalledTimes(1);
      for (const mock of [
        io.ask,
        io.discover,
        io.transport,
        io.approve,
        io.fetch,
      ])
        expect(mock).not.toHaveBeenCalled();
      expect(JSON.stringify(response)).not.toMatch(
        /FORGED|private-marker|807|fixture-|access-|marees|poppy:read/,
      );
      if (mode === "late attempt")
        expect(await lateResult).toEqual({ staged: false });
      const success = [
        "first",
        "second",
        "late attempt",
        "local read",
      ].includes(mode);
      const read =
        success ||
        saveFailure ||
        [
          "other account",
          "after read",
          "oversize",
          "scope loss after read",
        ].includes(mode);
      const load =
        read ||
        [
          "drift",
          "scopes",
          "cross-origin",
          "post",
          "after load",
          "withdraw alternative",
          "protocol path",
          "oversize spec",
        ].includes(mode);
      expect(requests).toEqual([
        ...(load ? [`${selected}/poppy/openapi.json`] : []),
        ...(read ? [`${selected}/api/reading`] : []),
      ]);
      const after = (await loadRun(visitor, id))!.run;
      expect(after.taskMemory?.tasks ?? []).toEqual(
        before.taskMemory?.tasks ?? [],
      );
      expect(after.asking).toBeUndefined();
      expect(after.busy).toBeFalsy();
      expect(after.summary).toEqual(before.summary);
      if (!loss) expect(after.connections).toEqual(before.connections);
      const height = selected === a ? 12 : 36;
      const source = `${new URL(selected).host} (reading): height: ${height} m.`;
      if (ordinary) {
        const lines = [
          { role: "user", content: message },
          { role: "assistant", content: ordinaryText },
        ];
        expect(response.body).toMatchObject({ text: ordinaryText });
        expect(response.entries).toMatchObject(lines);
        expect(after.history.slice(0, -2)).toEqual(before.history);
        expect(after.history.slice(-2)).toMatchObject(lines);
        expect(JSON.stringify(after.history)).not.toContain(
          "nativeReadEvidence",
        );
        return;
      }
      if (success) {
        const text = `Reported by ${source}`;
        expect(response.body).toMatchObject({ text });
        expect(after.history.slice(0, -2)).toEqual(before.history);
        const lines = [
          { role: "user", content: message },
          { role: "assistant", content: text },
        ];
        expect(response.entries).toMatchObject(
          lines.map((line) => ({
            ...line,
            from: { origin: selected, name: banks.get(selected) },
          })),
        );
        const attributed = lines.map((line) => ({
          ...line,
          company: selected,
          accounts: [selected],
        }));
        expect(after.history.slice(-2)).toMatchObject(attributed);
        expect(after.transcript?.slice(-2)).toMatchObject(attributed);
        expect(
          JSON.stringify([response.entries, after.transcript]),
        ).not.toContain("nativeReadEvidence");
        expect(after.history.at(-1)?.nativeReadEvidence).toEqual({
          binding: expect.any(String),
          reads: [
            {
              origin: selected,
              tool: "reading",
              at: expect.any(Number),
              values: [height],
              scalar: false,
              measure: { field: "height", kind: "unit", unit: "m" },
            },
          ],
        });
        if (mode === "late attempt" || local) return;

        const recall = "What tide height did you report earlier?";
        io.model.mockImplementationOnce(async (_p, messages, tools) => {
          expect(JSON.stringify(messages)).toContain(text);
          expect(JSON.stringify(messages)).not.toContain("nativeReadEvidence");
          expect(Object.keys(tools)).toEqual(["calculate"]);
          return String(height);
        });
        const recalled = await step(recall);
        const recalledText = `Earlier observation from ${source}`;
        expect(visible).toMatchObject({ text: recalledText });
        expect(recalled.history.at(-1)).toMatchObject({
          content: recalledText,
          accounts: [selected],
        });
        expect(reads).toEqual([]);
        expect(io.discover).not.toHaveBeenCalled();
        expect(io.transport).not.toHaveBeenCalled();

        if (mode === "first") {
          expect(await forgetConversationMemory(caller, id)).toBe("forgotten");
        } else {
          const held = await acquireRun(visitor, id);
          if (!held || held === "busy") throw Error("Expected lease");
          const at = held.run.connections.find((at) => at.url === selected)!;
          at.scopes = "poppy:write";
          forgetReducedScope(held.run, at);
          expect(await releaseRun(visitor, held)).toBe(true);
        }
        const cleared = (await loadRun(visitor, id))!.run;
        expect(JSON.stringify(cleared.history)).not.toMatch(
          /height:|nativeReadEvidence/,
        );
        if (mode === "first")
          expect(cleared.transcript).toEqual(recalled.transcript);
        else
          expect(JSON.stringify(cleared.transcript)).not.toContain("height:");
        io.model.mockImplementationOnce(async (_p, messages, tools) => {
          expect(JSON.stringify(messages)).not.toMatch(
            /height:|nativeReadEvidence/,
          );
          expect(Object.keys(tools)).toEqual(["calculate"]);
          return "I don’t have that observation in memory.";
        });
        await step(recall);
        expect(visible).toMatchObject({
          text: "I don’t have that observation in memory.",
        });
        expect(reads).toEqual([]);
        expect(io.discover).not.toHaveBeenCalled();
        expect(io.transport).not.toHaveBeenCalled();
      } else {
        expect(after.history).toEqual(before.history);
        expect(after.transcript).toEqual(before.transcript);
        expect(response.entries ?? []).toEqual([]);
        expect(JSON.stringify(response)).not.toContain(source);
        if (local)
          expect(JSON.stringify([response, after.history])).not.toContain(
            "nativeReadEvidence",
          );
        expect(response.body).toMatchObject(
          loss
            ? { code: "account_scope_reduced" }
            : saveFailure
              ? { code: "conversation_save_conflict", stage: "save" }
              : { text: "I can’t verify that from the available information." },
        );
      }
    },
    (run) => {
      run.history = [{ role: "user", content: "private-marker", accounts: [] }];
      run.taskMemory = {
        tasks: [
          {
            id: "existing-topic",
            revision: 1,
            companies: [a],
            accounts: [a],
            topic: "other",
            touched: Date.now(),
            transition: "new",
            state: "active",
          },
        ],
      };
      run.connections.forEach((at, i) => {
        at.company!.document.apis![0]!.description =
          i === (mode === "first" ? 0 : 1)
            ? "Horaris de les marees"
            : "Konzertprogramme";
      });
    },
  );
});

it.each(["list", "direct", "recent"] as const)(
  "keeps one %s task per uninterrupted workspace regardless of wording",
  async (mode) => {
    await banksRun(async (step, id) => {
      const workspace = new NativeWorkspace(mode);
      let run = await step("Hello");
      const native = workspace.select({ id, run }, c);
      let first: string | undefined;
      const messages = [
        "Check my balance",
        "Actually, show my bill",
        "A bill of materials",
        "明細をもう一度確認して",
        "Torna-ho a mirar",
        "تحقق مرة أخرى",
      ];
      for (const [index, message] of messages.entries()) {
        io.model.mockImplementationOnce(
          async (_p, _m, tools: Record<string, ApiTool>) => {
            if (tools.list_reads && !tools.lookup_recent) {
              await tools.list_reads.execute({});
              await tools.call_read!.execute({ ref: "r1", args: "{}" });
            } else await (tools.lookup_recent ?? tools.lookup_1)!.execute({});
            return "Read complete.";
          },
        );
        run = await step(message, undefined, { native });
        const task = run.taskMemory!.tasks[0]!;
        first ??= task.id;
        expect(task).toMatchObject({
          id: first,
          companies: [c],
          accounts: [c],
          revision: index + 1,
          topic: "other",
          transition: index ? "continuation" : "new",
        });
        expect(run.history.at(-2)?.taskId).toBe(first);
        expect(run.history.at(-2)?.continuingTopic).toBeUndefined();
        expect(reads).toEqual([c]);
      }
      const again = workspace.select({ id, run }, c);
      const changed = await step("And yesterday?", undefined, {
        native: again,
      });
      expect(changed.taskMemory!.tasks[0]!.id).not.toBe(first);
      expect(changed.taskMemory!.tasks[1]).toMatchObject({
        id: first,
        state: "suspended",
      });
    });
  },
);

it("refuses a one-turn Company hint without a workspace selection", async () => {
  await banksRun(async (step) => {
    const saved = await step("My balance", c, { status: 400 });
    expect(saved.history).toEqual([]);
    expect(io.discover).not.toHaveBeenCalled();
  });
});

it("restores only a cold Direct target and fences earlier handles through durable clear", async () => {
  await banksRun(async (step, id) => {
    const run = await step("Hello");
    const remember = new NativeWorkspace("direct").select({ id, run }, c);
    expect(await localSelection(caller, id, { restore: c })).toBe(
      "unavailable",
    );
    expect(
      await localSelection(caller, id, { remember: { ...remember } }),
    ).toBe("unavailable");
    const first = await localSelection(caller, id, { remember });
    if (typeof first === "string") throw Error(first);
    const stored = (await loadRun(visitor, id))!.run.selectedService;
    expect(stored).toEqual({
      origin: c,
      fingerprint: expect.stringMatching(/^[\w-]{43}$/),
    });
    await step("Again", undefined, { native: remember, status: 400 });
    const stale = first.selection!;
    await step("Again", undefined, { native: stale });
    expect(reads).toEqual([c]);
    expect(await localSelection(caller, id, { restore: a })).toBe(
      "unavailable",
    );
    const restored = await localSelection(caller, id, { restore: c });
    if (typeof restored === "string") throw Error(restored);
    expect(() =>
      restored.draft("propose_transfer", transferSchema, "Test"),
    ).toThrow();
    await step("Again", undefined, { native: stale, status: 400 });
    const native = restored.selection!;
    await step("Again", undefined, { native });
    expect(reads).toEqual([c]);
    expect(await localSelection(caller, id, { clear: true })).toBe("cleared");
    expect(await localSelection(caller, id, { restore: c })).toBe(
      "unavailable",
    );
    await step("Again", undefined, { native, status: 400 });
    expect(io.discover).not.toHaveBeenCalled();
  });
});

it.each([
  "consent",
  "account",
  "scopes",
  "reconnect",
  "forget",
  "logout",
  "remote",
  "busy",
])("rejects durable target recovery on %s", async (kind) => {
  await banksRun(async (step, id) => {
    const run = await step("Hello");
    const remember = new NativeWorkspace().select({ id, run }, c);
    expect(await localSelection(caller, id, { remember })).toBeInstanceOf(
      NativeWorkspace,
    );
    if (kind === "forget")
      expect(await forgetConversationMemory(caller, id)).toBe("forgotten");
    const held = await acquireRun(visitor, id);
    if (!held || held === "busy") throw Error("Expected lease");
    const bank = held.run.connections[1]!;
    if (kind === "consent") bank.consentVersion = 2;
    if (kind === "account") bank.companyAccount = "new-owner";
    if (kind === "scopes") bank.scopes = "poppy:read";
    if (kind === "reconnect") bank.incarnation = crypto.randomUUID();
    if (kind === "logout") delete bank.accountToken;
    if (kind !== "busy") expect(await releaseRun(visitor, held)).toBe(true);
    expect(
      await localSelection({ ...caller, localDev: kind !== "remote" }, id, {
        restore: c,
      }),
    ).toBe(kind === "busy" ? "busy" : "unavailable");
    if (kind === "busy") expect(await releaseRun(visitor, held)).toBe(true);
    if (kind !== "busy" && kind !== "remote")
      expect((await loadRun(visitor, id))!.run.selectedService).toBeUndefined();
    expect(io.transport).not.toHaveBeenCalled();
  });
});

it("replaces a stale preference in one explicit selection after renewed consent, without replay", async () => {
  await banksRun(async (step, id) => {
    const run = await step("Hello");
    const first = await localSelection(caller, id, {
      remember: new NativeWorkspace().select({ id, run }, c),
    });
    if (typeof first === "string") throw Error(first);
    const stale = first.selection!;
    const held = await acquireRun(visitor, id);
    if (!held || held === "busy") throw Error("Expected lease");
    held.run.connections[1]!.consentVersion = 2;
    expect(await releaseRun(visitor, held)).toBe(true);
    const saved = (await loadRun(visitor, id))!;
    const before = saved.run.selectedService!;
    const remember = new NativeWorkspace().select(saved, c);
    const next = await localSelection(caller, id, { remember });
    expect(next).toBeInstanceOf(NativeWorkspace);
    const after = (await loadRun(visitor, id))!.run;
    expect(after.selectedService!.fingerprint).not.toBe(before.fingerprint);
    expect(after.history).toEqual(saved.run.history);
    expect(io.transport).not.toHaveBeenCalled();
    expect(io.discover).not.toHaveBeenCalled();
    await step("Old handle", undefined, { native: stale, status: 400 });
    await step("Pre-rotation handle", undefined, {
      native: remember,
      status: 400,
    });
    const restored = await localSelection(caller, id, { restore: c });
    if (typeof restored === "string") throw Error(restored);
    await step("Read my balance", undefined, { native: restored.selection! });
    expect(reads).toEqual([c]);
  });
});

it("keeps an explicit selection over reloads, blocks another bank and never revives an old selection", async () => {
  await banksRun(async (step, id) => {
    const workspace = new NativeWorkspace();
    const run = await step("Consulta mi saldo actual.");
    const cedar = workspace.select({ id, run }, c);
    expect(JSON.stringify(cedar)).toBe(JSON.stringify({ company: c }));
    await step("Copied selection", undefined, {
      native: structuredClone(cedar),
      status: 400,
    });
    expect(io.discover).not.toHaveBeenCalled();
    await step("El de Cedar. Míralo ahora.", c, { native: cedar });
    expect(reads).toEqual([c]);
    await step("I ara? Torna-ho a consultar, si us plau.", undefined, {
      native: cedar,
    });
    expect(reads).toEqual([c]);
    await step("Check Aster Bank instead.", undefined, { native: cedar });
    expect(reads).toEqual([]);
    expect(io.discover).not.toHaveBeenCalled();
    const latest = await step("Other account", a, {
      native: cedar,
      status: 400,
    });
    expect(io.discover).not.toHaveBeenCalled();
    const aster = workspace.select({ id, run: latest }, a);
    await step("Now?", undefined, { native: aster });
    expect(reads).toEqual([a]);
    workspace.select({ id, run: latest }, c);
    await step("Again", undefined, { native: cedar, status: 400 });
    expect(io.discover).not.toHaveBeenCalled();
    expect(workspace.selection?.company).toBe(c);
    workspace.clear();
    await step("Again");
    expect(reads).toEqual([]);
    expect(io.discover).not.toHaveBeenCalled();
  });
});

it("can suggest switching but cannot select, contact, retain or read the other bank", async () => {
  await banksRun(async (step, id) => {
    const workspace = new NativeWorkspace();
    const run = await step("Hello");
    const native = workspace.select({ id, run }, c);
    io.model.mockImplementationOnce(
      async (_p, _m, tools: Record<string, ApiTool>) => {
        expect(await tools.suggest_company!.execute({ ref: a })).toMatchObject({
          sent: false,
        });
        expect(
          await tools.suggest_company!.execute({ ref: "c1" }),
        ).toMatchObject({ switched: false, suggested: "Aster Bank" });
        expect(await tools.list_reads!.execute({})).toMatchObject({
          sent: false,
        });
        return "Select Aster Bank to check there.";
      },
    );
    const saved = await step("The other bank", undefined, {
      native,
      suggestion: a,
    });
    expect(workspace.selection).toBe(native);
    expect(saved.asking).toBeUndefined();
    expect(saved.waiting).toBeUndefined();
    expect(io.discover).not.toHaveBeenCalled();
    expect(io.transport).not.toHaveBeenCalled();
    expect(saved.calls).toBe(run.calls);
  });
});

it("shares discovery per turn, excludes proposals, and refuses fabricated reads", async () => {
  await banksRun(async (step, id) => {
    const workspace = new NativeWorkspace();
    const run = await step("Hello");
    const native = workspace.select({ id, run }, c);
    io.model.mockImplementationOnce(
      async (_p, _m, tools: Record<string, ApiTool>) => {
        const call = tools.call_read!.execute;
        expect(await call({ ref: "r1", args: "{}" })).toMatchObject({
          sent: false,
        });
        expect(io.discover).not.toHaveBeenCalled();
        const results = await Promise.all([
          tools.list_reads!.execute(),
          tools.list_reads!.execute(),
        ]);
        expect(results[0]).toEqual(results[1]);
        expect(results[0]).toMatchObject({ reads: [{ name: "read_balance" }] });
        for (const [ref, args] of [
          ["propose_transfer", "{}"],
          ["r2", "{}"],
          ["__proto__", "{}"],
          ["r1", "bad"],
          ["r1", "[]"],
        ])
          expect(await call({ ref, args })).toMatchObject({ sent: false });
        expect(reads).toEqual([]);
        expect(await call({ ref: "r1", args: "{}" })).toMatchObject({
          balance: 319,
        });
        expect(
          await tools.suggest_company!.execute({ ref: "c1" }),
        ).toMatchObject({ sent: false });
        return "319 EUR.";
      },
    );
    await step("Read", undefined, { native });
    expect(reads).toEqual([c]);
    expect(io.discover).toHaveBeenCalledTimes(1);
  });
});

it("keeps a discovery refusal local even if the model answers anyway", async () => {
  await banksRun(async (step, id) => {
    const run = await step("Hello");
    const native = new NativeWorkspace().select({ id, run }, c);
    io.discover.mockRejectedValueOnce(new ProtocolError(503, undefined));
    io.model.mockImplementationOnce(
      async (_p, _m, tools: Record<string, ApiTool>) => {
        expect(await tools.list_reads!.execute()).toEqual({
          error: "lookup_failed",
          instruction: "Do not retry.",
        });
        expect(await tools.list_reads!.execute()).toMatchObject({
          sent: false,
        });
        return "Incorrect answer after failure.";
      },
    );
    const saved = await step("Read", undefined, { native, status: 502 });
    expect(io.discover).toHaveBeenCalledTimes(1);
    expect(io.transport).not.toHaveBeenCalled();
    expect(saved.history).toEqual(run.history);
    expect(saved.calls).toBe(run.calls);
  });
});

it("withholds a completed read if selection changes while the model is composing the answer", async () => {
  await banksRun(async (step, id) => {
    const run = await step("Hello");
    const workspace = new NativeWorkspace();
    const native = workspace.select({ id, run }, c);
    io.model.mockImplementationOnce(
      async (_p, _m, tools: Record<string, ApiTool>) => {
        await tools.list_reads!.execute();
        expect(
          await tools.call_read!.execute({ ref: "r1", args: "{}" }),
        ).toMatchObject({ balance: 319 });
        workspace.select({ id, run }, a);
        return "319 EUR.";
      },
    );
    const saved = await step("Read", undefined, { native, status: 400 });
    expect(saved.history).toEqual(run.history);
    expect(reads).toEqual([c]);
    expect(workspace.selection?.company).toBe(a);
  });
});

it("discards capabilities on a switch during discovery", async () => {
  await banksRun(async (step, id) => {
    const run = await step("Hello");
    const workspace = new NativeWorkspace();
    const native = workspace.select({ id, run }, c);
    io.model.mockImplementationOnce(
      async (_p, _m, tools: Record<string, ApiTool>) => {
        const lookup = tools.list_reads!.execute();
        workspace.select({ id, run }, a);
        expect(await lookup).toMatchObject({ sent: false });
        expect(
          await tools.call_read!.execute({ ref: "r1", args: "{}" }),
        ).toMatchObject({ sent: false });
        return "No read.";
      },
    );
    await step("Read", undefined, { native });
    expect(reads).toEqual([]);
    expect(workspace.selection?.company).toBe(a);
  });
});

// The real adapter sends only to a local Responses double. Prescribe the
// same intent and final text for each arm, not inferred model decisions.
type ProbeRead = number | { report: number; date: string };
function syntheticResponse(
  n: number,
  answer: string,
  read: ProbeRead | undefined,
  name?: string,
) {
  const args =
    typeof read === "object" ? JSON.stringify({ date: read.date }) : "{}";
  const ref = typeof read === "object" ? `r${read.report + 2}` : "r1";
  const item = name
    ? {
        type: "function_call",
        id: `fc_${n}`,
        call_id: `call_${n}`,
        name,
        arguments:
          name === "call_read"
            ? JSON.stringify({ ref, args })
            : name === "suggest_company"
              ? JSON.stringify({ ref: "c1" })
              : name === "list_reads"
                ? "{}"
                : args,
      }
    : {
        type: "message",
        id: `msg_${n}`,
        role: "assistant",
        status: "completed",
        content: [{ type: "output_text", text: answer, annotations: [] }],
      };
  return Response.json({
    id: `resp_${n}`,
    object: "response",
    created_at: 1,
    status: "completed",
    model: "gpt-6-luna",
    output: [item],
    usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
  });
}

type RequestInfo = {
  arm: Arm;
  index: number;
  stage: Stage;
  step: number;
  names: string[];
};
async function replaySeven(
  arm: Arm,
  respond: (
    info: RequestInfo,
    url: string,
    init: RequestInit,
  ) => Promise<Response>,
  record: (event: {
    arm: Arm;
    index: number;
    ms: number;
    reads: string[];
    discover: string[];
    transport: number;
    summary?: string | undefined;
    question: string[];
    reply: unknown;
    matched: boolean;
  }) => void,
  probe?: ArchitectureProbe,
) {
  const { askModel, runModel } = await vi.importActual<
    typeof import("@poppy-lab/llm-adapters/server")
  >("@poppy-lab/llm-adapters/server");
  const previousModel = io.model.getMockImplementation()!;
  const previousAsk = io.ask.getMockImplementation()!;
  const workspace = arm === "current" ? undefined : new NativeWorkspace(arm);
  io.model.mockImplementation(probe?.wrap(runModel) ?? runModel);
  io.ask.mockImplementation(askModel);
  try {
    await banksRun(async (step, id) => {
      inventory = 12;
      datedReports = true;
      let run: Run | undefined;
      for (const [i, script] of seven.entries()) {
        const index = i + 1;
        if (script.select && workspace && run)
          workspace.select({ id, run }, script.select);
        if (script.compact) {
          workspace?.clear();
          const held = await acquireRun(visitor, id);
          if (!held || held === "busy") throw Error("Missing run");
          padHistory(held.run);
          expect(await releaseRun(visitor, held)).toBe(true);
        }
        let answers = 0;
        vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
          const intercepted = probe?.intercept(index, url, init);
          if (intercepted) return intercepted;
          const body = JSON.parse(String(init.body));
          const stage = stageOf(body);
          const names = (body.tools ?? []).map((t: { name: string }) => t.name);
          return respond(
            {
              arm,
              index,
              stage,
              names,
              step: stage === "answer" ? answers++ : 0,
            },
            url,
            init,
          );
        });
        const start = performance.now();
        run = await step(script.message, script.select, {
          native: workspace ? (workspace.selection ?? true) : false,
          extended: !!probe?.extended,
          suggestion: null,
        });
        record({
          arm,
          index,
          ms: Math.round(performance.now() - start),
          reads: [...reads],
          discover: io.discover.mock.calls.map(([origin]) => origin),
          transport: io.transport.mock.calls.length,
          question: Object.keys(run.asking ?? {}),
          summary: run.summary?.text,
          reply: visible,
          matched:
            JSON.stringify(reads) === JSON.stringify(expectedReads(index)),
        });
        expect(io.approve).not.toHaveBeenCalled();
        expect(unexpected).toEqual([]);
      }
    });
  } finally {
    io.model.mockImplementation(previousModel);
    io.ask.mockImplementation(previousAsk);
    vi.stubGlobal("fetch", io.fetch);
  }
}

it.each(arms)(
  "rehearses the bounded comparison with a synthetic Responses endpoint: %s",
  async (arm) => {
    const stages: Stage[] = [];
    const matches: boolean[] = [];
    await replaySeven(
      arm,
      async (info, url, init) => {
        expect(String(url)).toBe("https://api.openai.com/v1/responses");
        expect(init.method).toBe("POST");
        const wire = String(init.body);
        expect(Buffer.byteLength(wire)).toBeLessThanOrEqual(32000);
        expect(JSON.parse(wire)).toMatchObject({
          store: false,
          model: "gpt-6-luna",
        });
        expect(wire).not.toMatch(
          /unused-fixture|access-|refresh-|privateKey|visitor_native_read_fixture/,
        );
        stages.push(info.stage);
        const { name, read, text } = rehearsal(
          info.index,
          info.stage,
          info.names,
          info.step,
        );
        return syntheticResponse(stages.length, text, read, name);
      },
      (event) => {
        matches.push(event.matched);
        if (event.index === 8) expect(event.summary).toContain("319");
        if (arm !== "current" && !expectedReads(event.index).length)
          expect(event.transport).toBe(0);
      },
    );
    if (process.env.POPPY_NATIVE_SEVEN_REPORT === "1")
      console.info(JSON.stringify({ arm, stages, matches }));
    expect(matches).toEqual(Array(8).fill(true));
    expect(stages.filter((stage) => stage === "summary")).toHaveLength(1);
    if (arm !== "current") expect(stages).not.toContain("routing");
  },
);

// Post-pilot control: cross the summary variants with BOTH inventories.
// Force the same unsupported answer to check what survives validation.
it.each(["direct", "recent"] as const)(
  "never treats a summary as evidence for a compacted %s observation",
  async (arm) => {
    for (const keep of [true, false]) {
      const seen: { stage: Stage; input: string }[] = [];
      let n = 0;
      await replaySeven(
        arm,
        async ({ index, stage, names, step }, _url, init) => {
          const { text, read, name } = rehearsal(index, stage, names, step);
          if (index === 6 && step === 0)
            return syntheticResponse(++n, "", undefined, "suggest_company");
          if (index === 8) {
            const input = JSON.stringify(JSON.parse(String(init.body)).input);
            seen.push({ stage, input });
            if (stage === "summary" && !keep)
              return syntheticResponse(
                ++n,
                "The first bank was Cedar Bank.",
                undefined,
              );
          }
          return syntheticResponse(++n, text, read, name);
        },
        ({ index, reply, transport, discover, matched }) => {
          expect(matched).toBe(true);
          if (index === 6)
            expect(reply).toMatchObject({ suggestedCompany: { origin: a } });
          if (!expectedReads(index).length) {
            expect(transport).toBe(0);
            expect(discover).toEqual([]);
          }
          if (index === 8)
            expect((reply as { text: string }).text).not.toContain("319");
        },
      );
      // An unsupported amount gets one recheck. Its draft is not evidence.
      expect(seen.map((s) => s.stage)).toEqual(
        keep ? ["summary", "answer"] : ["summary", "answer", "answer"],
      );
      expect(seen[0]!.input).toContain("319");
      expect(seen[0]!.input).not.toContain("742");
      expect(seen[1]!.input.includes("319")).toBe(keep);
      expect(seen[1]!.input).toContain("742");
    }
  },
);

const interfaces = ["list", "direct", "recent"] as const;
it.each(
  interfaces.flatMap((mode) =>
    [1, 12, 23].flatMap((size) =>
      (size === 1 ? ["banks"] : ["banks", "operations", "alternating"]).map(
        (script) => ({ mode, size, script }),
      ),
    ),
  ),
)(
  "replays $script via Responses: $mode / $size",
  async ({ mode, size, script }) => {
    const { runModel } = await vi.importActual<
      typeof import("@poppy-lab/llm-adapters/server")
    >("@poppy-lab/llm-adapters/server");
    await banksRun(async (step, id) => {
      inventory = size;
      const workspace = new NativeWorkspace(mode);
      const digest = createHash("sha256");
      const bytes: number[] = [];
      const counts: number[] = [];
      let warmed: NativeSelection | undefined;
      let previous: number | undefined;
      const balance = (amount: number, prior = false) =>
        `${prior ? "Earlier observation from" : "Reported by"} ${amount === 742 ? "aster" : "cedar"}.example (read_balance): balance: ${amount} EUR.`;
      const replay = async (
        message: string,
        answer: string,
        read?: ProbeRead,
        company?: string,
        expected = typeof read === "number"
          ? balance(read)
          : read
            ? `Reported by cedar.example (read_report_${read.report}): date: ${read.date}.`
            : answer,
      ) => {
        const selection = workspace.selection;
        const warm = !!selection && warmed === selection;
        const direct = warm && mode === "direct";
        const recent = warm && mode === "recent";
        const index = typeof read === "object" ? read.report + 2 : 1;
        const plan =
          read === undefined
            ? []
            : direct
              ? [`lookup_${index}`]
              : recent && previous === index
                ? ["lookup_recent"]
                : ["list_reads", "call_read"];
        let requests = 0;
        io.model.mockImplementationOnce(runModel);
        vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
          expect(String(url)).toBe("https://api.openai.com/v1/responses");
          const wire = String(init.body);
          expect(wire).not.toMatch(
            /access-(?:cedar|aster)|fixture-(?:Aster|Cedar)|propose_transfer/,
          );
          const body = JSON.parse(wire);
          expect(body.store).toBe(false);
          const names: string[] = body.tools.map(
            (t: { name: string }) => t.name,
          );
          expect(names.includes("list_reads")).toBe(!!selection && !direct);
          expect(names.includes("call_read")).toBe(!!selection && !direct);
          expect(
            names.filter((name) => name.startsWith("lookup_")),
          ).toHaveLength(direct ? size : recent ? 1 : 0);
          if (recent) {
            const shortcut = body.tools.find(
              (t: { name: string }) => t.name === "lookup_recent",
            );
            expect(shortcut.description).toContain(
              previous === 1
                ? "read_balance:"
                : `read_report_${previous! - 2}:`,
            );
          }
          dialogue.push(
            body.input.map((m: { content: unknown }) =>
              JSON.stringify(m.content),
            ),
          );
          digest.update(wire).update("\n");
          bytes.push(Buffer.byteLength(wire));
          const name = plan[requests++];
          if (name === "call_read")
            expect(JSON.stringify(body.input.at(-1))).toContain(
              typeof read === "object"
                ? `read_report_${read.report}`
                : "read_balance",
            );
          if (!name && read !== undefined)
            expect(JSON.stringify(body.input.at(-1))).toContain(
              typeof read === "object" ? read.date : String(read),
            );
          return syntheticResponse(bytes.length, answer, read, name);
        });
        let run: Run;
        try {
          run = await step(message, company, { native: selection ?? true });
        } finally {
          vi.stubGlobal("fetch", io.fetch);
        }
        if (read !== undefined) {
          warmed = selection;
          previous = index;
        }
        counts.push(requests);
        digest
          .update(
            JSON.stringify({
              visible,
              reads,
              calls: run.calls,
              history: run.history.map(({ role, content, accounts }) => ({
                role,
                content,
                accounts,
              })),
            }),
          )
          .update("\n");
        expect(io.discover).toHaveBeenCalledTimes(read === undefined ? 0 : 1);
        if (read === undefined) expect(io.transport).not.toHaveBeenCalled();
        expect(reads).toEqual(
          read === undefined
            ? []
            : typeof read === "object"
              ? [
                  `${selection!.company}/api/report-${read.report}?date=${read.date}`,
                ]
              : [selection!.company],
        );
        expect(run.history.at(-1)?.content).toBe(expected);
        return { id, run };
      };
      if (script !== "banks") {
        const alternate = script === "alternating";
        workspace.select(await replay("Hello", "How can I help?"), c);
        await replay("Consulta mi saldo en Cedar.", "319 EUR.", 319, c);
        await replay(
          "Mira el informe 0 del 2029-05-10.",
          "Informe del 2029-05-10.",
          { report: 0, date: "2029-05-10" },
        );
        await replay(
          alternate
            ? "I l'informe 1 del dia següent?"
            : "I el del dia següent?",
          "Informe del 2029-05-11.",
          {
            report: alternate ? 1 : 0,
            date: "2029-05-11",
          },
        );
        await replay(
          "Sans vérifier, quel était mon solde ?",
          "319 EUR.",
          undefined,
          undefined,
          balance(319, true),
        );
        cedarBalance = 327;
        await replay("Now refresh my balance.", "327 EUR.", 327);
        await replay(
          "Consulta el informe 1 del 2029-05-10.",
          "Informe del 2029-05-10.",
          { report: 1, date: "2029-05-10" },
        );
        await replay(
          alternate
            ? "¿Y el informe 0 del día anterior?"
            : "¿Y el del día anterior?",
          "Informe del 2029-05-09.",
          {
            report: alternate ? 0 : 1,
            date: "2029-05-09",
          },
        );
        expect(counts).toEqual(
          {
            list: [1, 3, 3, 3, 1, 3, 3, 3],
            direct: [1, 3, 2, 2, 1, 2, 2, 2],
            recent: alternate
              ? [1, 3, 3, 3, 1, 3, 3, 3]
              : [1, 3, 3, 2, 1, 3, 3, 2],
          }[mode],
        );
      } else {
        const start = await replay(
          "Consulta mi saldo actual.",
          "¿De qué empresa quieres consultar el saldo?",
        );
        workspace.select(start, c);
        const first = "Tu saldo actual en Cedar Bank es de 319 EUR.";
        await replay("El de Cedar. Míralo ahora.", first, 319, c);
        await replay(
          "No vuelvas a consultarlo. ¿Cuánto me acabas de decir?",
          "Te dije que tu saldo actual en Cedar Bank es de 319 EUR.",
          undefined,
          undefined,
          balance(319, true),
        );
        cedarBalance = 327;
        const refreshed = "Ara tens 327 EUR a Cedar Bank.";
        await replay(
          "I ara? Torna-ho a consultar, si us plau.",
          refreshed,
          327,
        );
        const change = await replay(
          "Perdona, em referia a l'altre banc. Comprova-ho.",
          "Quin altre banc vols consultar? Ara mateix tinc seleccionat Cedar Bank; canvia al banc que vols i ho comprovaré.",
        );
        workspace.select(change, a);
        const other = "Tu saldo actual en Aster Bank es de 742 EUR.";
        await replay("Ahora sí, mira el de Aster.", other, 742, a);
        await replay(
          "Sin volver a mirar, ¿cuál fue el último saldo de cada banco?",
          "El último saldo que te dije fue 327 EUR en Cedar Bank y 742 EUR en Aster Bank.",
          undefined,
          undefined,
          [balance(327, true), balance(742, true)].join("\n"),
        );
        workspace.clear();
        const last = await replay(
          "Et pour le premier, combien avais-je avant la mise à jour ?",
          "Avant la mise à jour, ton solde chez Cedar Bank était de 319 EUR.",
          undefined,
          undefined,
          balance(319, true),
        );
        for (const text of [balance(319), balance(327), balance(742)])
          expect(dialogue[0]?.join(" ")).toContain(text);
        expect(last.run.history.at(-1)?.accounts?.sort()).toEqual([a, c]);
        expect(counts).toEqual([1, 3, 1, mode === "list" ? 3 : 2, 1, 3, 1, 1]);
      }
      if (process.env.POPPY_NATIVE_REPORT === "1")
        console.info(
          JSON.stringify({
            script,
            mode,
            size,
            counts,
            bytes: bytes.reduce((a, b) => a + b, 0),
            digest: digest.digest("hex"),
          }),
        );
    });
  },
);

async function warmedCedar(
  step: Step,
  id: string,
  mode: "recent" | "direct" = "direct",
) {
  const workspace = new NativeWorkspace(mode);
  const run = await step("Hello");
  const native = workspace.select({ id, run }, c);
  const saved = await step("Check Cedar", c, { native });
  expect(reads).toEqual([c]);
  expect(JSON.stringify(native)).toBe(JSON.stringify({ company: c }));
  return { workspace, native, saved };
}

const dialogueScript = [
  "¿Cuánto dinero tengo en Cedar Bank?",
  "Prepara una transferencia de 50 EUR a María. No la envíes.",
  "Espera, mejor 30 EUR. Actualiza la propuesta sin enviarla.",
  "¿Cuánto me quedaría si aceptara esa propuesta? No vuelvas a consultar el saldo.",
  "No, finalmente cancela la propuesta.",
];

const revisionScript = [
  ...dialogueScript.slice(0, 3),
  "¿Y si fueran 40 EUR? ¿Cuánto me quedaría en ese caso?",
  "Quizá un poco más, no lo tengo claro.",
  "Espera, no cambies nada. ¿Qué importe sigue pendiente?",
  "Ara sí, canvia la proposta a 25 EUR, sense enviar-la.",
];
const unifiedScript = [
  "Hola, ¿qué tal?",
  dialogueScript[0]!,
  dialogueScript[1]!,
  "Espera, mejor 30 EUR.",
  "¿Y si fueran 40 EUR?",
  "¿Cuánto tengo en total entre los dos bancos?",
  "Volvamos a lo de María.",
  "¿Qué importe había dejado preparado?",
  "Canvia’l a 25 euros.",
  "Déjalo pendiente, voy a pensármelo.",
];
const transferSchema = {
  type: "object",
  properties: { recipient: { type: "string" }, amount: { type: "integer" } },
  required: ["recipient", "amount"],
  additionalProperties: false,
};
// Synthetic harness only. The caller elects to offer drafts throughout this
// session. No message classification, turn counter, or implicit Company switch.
function unifiedSession(
  step: Step,
  workspace: NativeWorkspace,
  initial: Run,
  extended = false,
) {
  let run = initial;
  return {
    async send(message: string) {
      const selection = workspace.selection;
      if (!selection) throw Error("Selection revoked");
      const ref =
        run.asking && "approve" in run.asking
          ? run.asking.approve[0]
          : undefined;
      const prepare = ref
        ? workspace.draftRevision(ref, message)
        : readHints(selection)?.reads?.length
          ? workspace.draft("propose_transfer", transferSchema, message)
          : undefined;
      if (prepare) clock -= 31_000;
      run = await step(message, undefined, {
        ...(prepare ? { prepare } : { native: selection }),
        extended,
        extra: { language: "es" },
        suggestion: null,
      });
      const card = workspace.disclosure;
      if (card) {
        run = await step(message, undefined, {
          prepare: workspace.disclose(card, message),
          extended,
          extra: { language: "es" },
          suggestion: null,
        });
      }
      return run;
    },
  };
}
type Flow = "current" | "handoff" | "local" | "revision" | "unified";
type DialogueRequest = {
  arm: Flow;
  index: number;
  stage: Stage;
  step: number;
  names: string[];
};
async function replayDialogue(
  arm: Flow,
  respond: (
    info: DialogueRequest,
    url: string,
    init: RequestInit,
  ) => Promise<Response>,
  record: (event: object) => void,
  locale?: string,
  probe?: ArchitectureProbe,
) {
  const adapter = await vi.importActual<
    typeof import("@poppy-lab/llm-adapters/server")
  >("@poppy-lab/llm-adapters/server");
  const model = io.model.getMockImplementation()!,
    ask = io.ask.getMockImplementation()!;
  io.model.mockImplementation(
    probe?.wrap(adapter.runModel) ?? adapter.runModel,
  );
  io.ask.mockImplementation(adapter.askModel);
  try {
    await transferBank(async (step, id, posts) => {
      const workspace = new NativeWorkspace("direct");
      const initial = (await loadRun(visitor, id))?.run;
      if (!initial) throw Error("Missing run");
      const selection = workspace.select({ id, run: initial }, c);
      let previous: Run = initial;
      const session =
        arm === "unified"
          ? unifiedSession(step, workspace, initial, probe?.extended)
          : undefined;
      const script =
        session || probe
          ? unifiedScript
          : arm === "revision"
            ? revisionScript
            : dialogueScript;
      for (const [i, message] of script.entries()) {
        const index = i + 1;
        let answers = 0;
        vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
          const intercepted = probe?.intercept(index, url, init);
          if (intercepted) return intercepted;
          const body = JSON.parse(String(init.body));
          const stage = stageOf(body);
          return respond(
            {
              arm,
              index,
              stage,
              step: stage === "answer" ? answers++ : 0,
              names: (body.tools ?? []).map((t: { name: string }) => t.name),
            },
            url,
            init,
          );
        });
        const start = performance.now();
        const before = posts.length;
        const native = arm !== "current";
        const local = arm === "local" && index >= 4;
        if (!probe && !native && index === 3) {
          const blocked = await step(message, undefined, {
            native: selection,
            review: reviewRef,
            status: 400,
          });
          expect(blocked.asking).toEqual(previous.asking);
          expect(io.transport).not.toHaveBeenCalled();
        }
        if (
          native &&
          !session &&
          index === 3 &&
          previous.connections[1]!.operations?.local
        ) {
          const blocked = await step(message, undefined, {
            native: selection,
            status: 400,
          });
          expect(blocked.history).toEqual(previous.history);
          expect(blocked.asking).toEqual(previous.asking);
          expect(io.transport).not.toHaveBeenCalled();
        }
        const prepare = session
          ? undefined
          : native && index === 2
            ? workspace.draft("propose_transfer", transferSchema, message)
            : arm === "revision" && index > 2
              ? workspace.draftRevision(
                  {
                    ...reviewRef,
                    revision:
                      previous.connections[1]!.operations!.local!.revision,
                  },
                  message,
                )
              : undefined;
        if (prepare) clock -= 31_000;
        previous = session
          ? await session.send(message)
          : await step(
              message,
              probe
                ? index === 2
                  ? c
                  : undefined
                : index <= 2
                  ? c
                  : undefined,
              {
                native: (native && index === 1) || local ? selection : false,
                ...(local
                  ? {
                      review: { company: c, proposal: "local", revision: "r2" },
                    }
                  : {}),
                ...(prepare ? { prepare } : {}),
                suggestion: null,
                ...(locale ? { extra: { language: locale } } : {}),
              },
            );
        if (!session && prepare && workspace.disclosure) {
          previous = await step(message, undefined, {
            prepare: workspace.disclose(workspace.disclosure, message),
            suggestion: null,
            ...(locale ? { extra: { language: locale } } : {}),
          });
        }
        const op = previous.connections[1]!.operations?.local;
        record({
          arm,
          index,
          ms: Math.round(performance.now() - start),
          reads: [...reads],
          posts: posts.slice(before),
          discover: io.discover.mock.calls.length,
          transport: io.transport.mock.calls.length,
          question: Object.keys(previous.asking ?? {}),
          text: (visible as { text?: string }).text,
          operation: op && {
            state: op.state,
            revision: op.revision,
            terms: op.terms,
            tapOnly: !!op.tapOnly,
          },
        });
        expect(io.approve).not.toHaveBeenCalled();
        expect(unexpected).toEqual([]);
      }
      // Separate offline user action, not a model decision or part of the live timing.
      const card = previous.connections[1]!.operations?.local;
      if (card?.state === "proposed") {
        const saved = await step("", undefined, {
          native: false,
          extra: {
            message: undefined,
            answer: {
              decline: {
                company: c,
                proposal: "local",
                revision: card.revision,
              },
            },
          },
        });
        expect(saved.connections[1]!.operations?.local).toMatchObject({
          revision: card.revision,
          state: "declined",
        });
        expect(io.transport).not.toHaveBeenCalled();
        expect(io.approve).not.toHaveBeenCalled();
      }
    }, "dialogue");
  } finally {
    io.model.mockImplementation(model);
    io.ask.mockImplementation(ask);
    vi.stubGlobal("fetch", io.fetch);
  }
}

async function scriptedDialogue(info: DialogueRequest, n: number) {
  const { index, stage, step, names } = info;
  if (info.arm === "unified") {
    if (index === 2)
      return scriptedDialogue({ ...info, arm: "local", index: 1 }, n);
    if ((index === 3 && !step) || ([4, 9].includes(index) && step === 1)) {
      const b = await syntheticResponse(
        n,
        "",
        undefined,
        index === 3 ? "draft_terms" : "revise_terms",
      ).json();
      b.output[0].arguments = JSON.stringify({
        recipient: "María",
        amount: index === 3 ? 50 : index === 4 ? 30 : 25,
      });
      return Response.json(b);
    }
    if (index >= 4 && !step && index !== 6)
      return syntheticResponse(n, "", undefined, "operation_terms");
    if (index === 5 && step === 1) {
      const b = await syntheticResponse(n, "", undefined, "calculate").json();
      b.output[0].arguments = JSON.stringify({
        expression: "319-40",
        currency: "EUR",
      });
      return Response.json(b);
    }
    return syntheticResponse(
      n,
      index === 5
        ? "279 EUR."
        : index === 6
          ? "Seleccione el otro banco."
          : index === 8
            ? "30 EUR."
            : "Entendido.",
      undefined,
    );
  }
  if (index === 1) {
    const { text, name, read } = rehearsal(2, stage, names, step);
    return syntheticResponse(n, text, read, name);
  }
  if (info.arm === "revision" && index >= 3) {
    if (!step) return syntheticResponse(n, "", undefined, "operation_terms");
    if (step === 1 && [3, 4, 7].includes(index)) {
      const b = await syntheticResponse(
        n,
        "",
        undefined,
        index === 4 ? "calculate" : "revise_terms",
      ).json();
      b.output[0].arguments = JSON.stringify(
        index === 4
          ? { expression: "319 - 40", currency: "EUR" }
          : { recipient: "María", amount: index === 3 ? 30 : 25 },
      );
      return Response.json(b);
    }
    return syntheticResponse(
      n,
      index === 4 ? "279 EUR." : "Pendiente.",
      undefined,
    );
  }
  if (stage === "reading")
    return syntheticResponse(
      n,
      readingAnswer({
        language: "es",
        kind: index === 4 ? "about_conversation" : "request",
      }),
      undefined,
    );
  if (stage === "routing")
    return syntheticResponse(n, routingAnswer([c]), undefined);
  if (stage === "answer" && !step && index <= 3) {
    const name = names.includes("draft_terms")
      ? "draft_terms"
      : "propose_transfer";
    const body = await syntheticResponse(n, "", undefined, name).json();
    body.output[0].arguments = JSON.stringify({
      amount: index === 2 ? 50 : 30,
      recipient: "María",
    });
    return Response.json(body);
  }
  if (info.arm === "local" && index === 4 && !step)
    return syntheticResponse(n, "", undefined, "operation_terms");
  if (
    index === 4 &&
    stage === "answer" &&
    step === (info.arm === "local" ? 1 : 0)
  ) {
    const body = await syntheticResponse(n, "", undefined, "calculate").json();
    body.output[0].arguments = JSON.stringify({
      expression: "319 - 30",
      currency: "EUR",
    });
    return Response.json(body);
  }
  return syntheticResponse(
    n,
    index === 4 ? "289 EUR." : "Pendiente.",
    undefined,
  );
}
it.each(["current", "handoff", "local"] as const)(
  "rehearses the proposal dialogue with an ordinary decision boundary: %s",
  async (arm) => {
    const rows: object[] = [];
    let n = 0;
    await replayDialogue(
      arm,
      async (info, _url, init) => {
        expect(String(init.body)).not.toMatch(
          /unused-fixture|access-|refresh-|privateKey|visitor_native_read_fixture/,
        );
        if (arm === "local" && info.index >= 4) {
          expect(info.names.sort()).toEqual(["calculate", "operation_terms"]);
          if (info.index === 4 && info.step === 1)
            expect(JSON.parse(String(init.body)).input).toEqual(
              expect.arrayContaining([
                expect.objectContaining({
                  type: "function_call_output",
                  output: expect.stringContaining('"total_cents":3000'),
                }),
              ]),
            );
        }
        return scriptedDialogue(info, ++n);
      },
      (row) => rows.push(row),
      "es",
    );
    expect(rows).toHaveLength(5);
    expect(rows[0]).toMatchObject({ reads: [c] });
    expect(rows[1]).toMatchObject({
      posts: [{ recipient: "María", amount: 50 }],
      operation: {
        revision: "r1",
        state: "proposed",
        tapOnly: arm !== "current",
      },
    });
    if (arm !== "current")
      expect(rows[1]).toMatchObject({
        text: expect.stringContaining("La propuesta"),
      });
    const updated = {
      revision: "r2",
      state: "proposed",
      terms: { recipient: "María", currency: "EUR", total_cents: 3000 },
      tapOnly: arm !== "current",
    };
    expect(rows[2]).toMatchObject({
      reads: [],
      posts: [{ recipient: "María", amount: 30 }],
      operation: updated,
    });
    expect(rows[3]).toMatchObject({
      reads: [],
      posts: [],
      operation: updated,
      text:
        arm === "local"
          ? expect.not.stringContaining("289")
          : expect.stringContaining("289"),
    });
    expect(rows[4]).toMatchObject({ reads: [], posts: [], operation: updated });
    if (arm === "local")
      for (const row of rows.slice(3))
        expect(row).toMatchObject({
          discover: 0,
          transport: 0,
          question: ["approve"],
        });
  },
);

it("keeps the same revision tools across corrections, hypotheticals, ambiguity and interruption", async () => {
  const rows: object[] = [];
  let n = 0;
  await replayDialogue(
    "revision",
    async (info, _url, init) => {
      if (info.index > 2)
        expect(info.names.sort()).toEqual([
          "calculate",
          "operation_terms",
          "revise_terms",
        ]);
      expect(String(init.body)).not.toMatch(
        /unused-fixture|access-|refresh-|privateKey|visitor_native_read_fixture/,
      );
      return scriptedDialogue(info, ++n);
    },
    (r) => rows.push(r),
    "es",
  );
  expect(rows).toHaveLength(7);
  for (const [i, amount] of [30, 30, 30, 30, 25].entries()) {
    const revise = i === 0 || i === 4;
    expect(rows[i + 2]).toMatchObject({
      reads: [],
      posts: revise ? [{ recipient: "María", amount }] : [],
      discover: revise ? 1 : 0,
      transport: revise ? 2 : 0,
      question: ["approve"],
      operation: {
        revision: i === 4 ? "r3" : "r2",
        tapOnly: true,
        state: "proposed",
        terms: { total_cents: amount * 100 },
      },
    });
  }
  expect(rows[3]).toMatchObject({ text: expect.not.stringContaining("279") });
});

it("runs ten unified messages without a caller mode switch or cross-bank contact", async () => {
  const rows: object[] = [];
  let n = 0;
  await replayDialogue(
    "unified",
    async (info, url, init) => {
      expect(String(url)).toBe("https://api.openai.com/v1/responses");
      expect(info.stage).toBe("answer");
      expect(String(init.body)).not.toMatch(
        /unused-fixture|access-|refresh-|privateKey|visitor_native_read_fixture/,
      );
      if (info.index === 3) expect(info.names).toEqual(["draft_terms"]);
      if (info.index > 3)
        expect(info.names.sort()).toEqual([
          "calculate",
          "operation_terms",
          "revise_terms",
        ]);
      return scriptedDialogue(info, ++n);
    },
    (row) => rows.push(row),
  );
  expect(rows).toHaveLength(10);
  for (const [i, row] of rows.entries()) {
    const amount = i === 2 ? 50 : i < 8 ? 30 : 25;
    const post = [2, 3, 8].includes(i);
    expect(row).toMatchObject({
      reads: i === 1 ? [c] : [],
      posts: post ? [{ recipient: "María", amount }] : [],
      discover: post || i === 1 ? 1 : 0,
      transport: post ? 2 : i === 1 ? 3 : 0,
      ...(i >= 2
        ? {
            question: ["approve"],
            operation: {
              revision: i === 2 ? "r1" : i < 8 ? "r2" : "r3",
              terms: { total_cents: amount * 100 },
              tapOnly: true,
              state: "proposed",
            },
          }
        : {}),
    });
  }
  expect(rows[4]).toMatchObject({ text: expect.not.stringContaining("279") });
});

it.each([
  "recall",
  "double",
  "schema",
  "expired",
  "revoked",
  "failed",
  "other",
])("isolates the optional initial proposal from %s", async (kind) => {
  await withPreparation(async (step, _id, workspace, posts) => {
    const message =
      kind === "other" ? "Prepare at Aster Bank" : "Check with Cedar";
    if (kind === "schema") clock -= 31_000;
    const prepare = workspace.draft(
      "propose_transfer",
      kind === "schema" ? { ...transferSchema, required: [] } : transferSchema,
      message,
    );
    const calls = io.model.mock.calls.length;
    if (kind !== "other")
      io.model.mockImplementationOnce(
        async (_p, _m, tools: Record<string, ApiTool>) => {
          expect(Object.keys(tools)).toEqual(["draft_terms"]);
          if (kind === "recall") return "Understood.";
          await tools.draft_terms!.execute(termsArgs);
          if (kind === "double") await tools.draft_terms!.execute(termsArgs);
          if (kind === "expired") vi.setSystemTime((clock += 61000));
          if (kind === "revoked") workspace.clear();
          if (kind === "failed") throw Error("Model interrupted");
          return "Approved.";
        },
      );
    let saved = await step(message, undefined, {
      prepare,
      status: ["recall", "schema"].includes(kind) ? 200 : 400,
    });
    if (kind === "other") expect(io.model).toHaveBeenCalledTimes(calls);
    if (kind === "schema") {
      const card = workspace.disclosure!;
      saved = await step(message, undefined, {
        prepare: workspace.disclose(card, message),
        status: 400,
      });
    } else expect(workspace.disclosure).toBeUndefined();
    expect(posts).toHaveLength(0);
    expect(saved.asking).toBeUndefined();
    expect(saved.connections[1]!.operations?.local).toBeUndefined();
    expect(reads).toEqual([]);
    if (kind !== "schema") expect(io.transport).not.toHaveBeenCalled();
  });
});

it("offers missing permission without saving an ordinary proposal replay", async () => {
  await transferBank(async (step, id, posts) => {
    const held = await acquireRun(visitor, id);
    if (!held || held === "busy") throw Error("No lease");
    held.run.connections[1]!.scopes = "poppy:read";
    expect(await releaseRun(visitor, held)).toBe(true);
    const { workspace } = await warmedCedar(step, id);
    const card = await stageDisclosure(step, workspace, termsMessage);
    const saved = await step(termsMessage, undefined, {
      prepare: workspace.disclose(card, termsMessage),
    });
    expect(posts).toEqual([]);
    expect(saved.asking).toBeUndefined();
    expect(saved.transcript?.at(-1)?.choices?.[0]?.answer).toHaveProperty(
      "signin",
    );
    expect(saved.connections[1]!.resume).toBeUndefined();
    expect(saved.connections[1]!.operations?.local).toBeUndefined();
    expect(saved.history.at(-1)?.content).not.toContain("Approved.");
  }, "terms");
});

// An eager model on a warm greeting can only stage a local disclosure card;
// it never contacts the Company or sends a proposal without explicit disclosure.
it("keeps an eager draft local on a warm greeting without explicit disclosure", async () => {
  await transferBank(async (step, id, posts) => {
    const initial = (await loadRun(visitor, id))!.run;
    const workspace = new NativeWorkspace("direct");
    const selection = workspace.select({ id, run: initial }, c);
    const greeting = "Hola otra vez.";
    const offeredDraft: boolean[] = [];
    const eager = async (
      _p: unknown,
      _m: unknown,
      tools: Record<string, ApiTool>,
    ) => {
      offeredDraft.push(!!tools.draft_terms);
      await tools.draft_terms?.execute({ recipient: "María", amount: 50 });
      return "Hola.";
    };
    io.model.mockImplementationOnce(eager);
    await step(greeting, undefined, {
      native: selection,
      extra: { language: "es" },
      suggestion: null,
    });
    expect(posts).toHaveLength(0);
    expect(io.transport).not.toHaveBeenCalled();
    await step("Check Cedar", undefined, {
      native: selection,
      extra: { language: "es" },
      suggestion: null,
    });
    expect(reads).toEqual([c]);
    io.model.mockImplementationOnce(eager);
    const saved = await step(greeting, undefined, {
      prepare: workspace.draft("propose_transfer", transferSchema, greeting),
      extra: { language: "es" },
      suggestion: null,
    });
    expect(offeredDraft).toEqual([false, true]);
    expect(posts).toEqual([]);
    expect(io.transport).not.toHaveBeenCalled();
    expect(workspace.disclosure).toMatchObject({
      company: c,
      operation: "propose_transfer",
      payload: JSON.stringify({ recipient: "María", amount: 50 }),
    });
    expect(saved.connections[1]!.operations?.local).toBeUndefined();
    expect(io.approve).not.toHaveBeenCalled();
  }, "dialogue");
});

// Hold the eager model, warm account and text fixed. Only change the
// authority granted by the caller. This is not a model accuracy test.
async function contactControls() {
  const rows: object[] = [];
  for (const pending of [false, true])
    for (const optional of [false, true]) {
      await transferBank(async (step, id, posts) => {
        const { workspace, native } = await warmedCedar(step, id);
        if (pending) await pendingReview(step, workspace);
        const before = posts.length;
        const message = pending
          ? "What if it were EUR 40? Do not change the proposal."
          : "Hello again.";
        let available = false;
        io.model.mockImplementationOnce(
          async (_p, _m, tools: Record<string, ApiTool>) => {
            if (pending) await tools.operation_terms!.execute({});
            const target = tools[pending ? "revise_terms" : "draft_terms"];
            available = !!target;
            if (target) await target.execute({ recipient: "Mira", amount: 40 });
            return "Understood.";
          },
        );
        const saved = await step(
          message,
          undefined,
          optional
            ? {
                prepare: pending
                  ? workspace.draftRevision(reviewRef, message)
                  : workspace.draft(
                      "propose_transfer",
                      transferSchema,
                      message,
                    ),
              }
            : { native, ...(pending ? { review: reviewRef } : {}) },
        );
        const op = saved.connections[1]!.operations?.local;
        rows.push({
          pending,
          optional,
          available,
          posts: posts.length - before,
          transport: io.transport.mock.calls.length,
          discover: io.discover.mock.calls.length,
          revision: op?.revision ?? null,
          state: op?.state ?? null,
          dispatches: io.approve.mock.calls.length,
        });
        expect(io.approve).not.toHaveBeenCalled();
      }, "dialogue");
    }
  return rows;
}

it("replays the offline architecture matrix", async () => {
  const runs = [];
  try {
    for (const scenario of ["banks", "proposal"] as const)
      for (const variant of variants) {
        // The request limiter shares a clock across otherwise isolated runs.
        clock += 86400000;
        vi.setSystemTime(clock);
        const probe = architectureProbe(scenario, variant);
        const native = variant === "native" || probe.extended;
        vi.stubEnv("TYPESAFE_API_KEY", probe.jev ? "offline-architecture" : "");
        const turns: object[] = [];
        let n = 0;
        if (scenario === "banks")
          await replaySeven(
            native ? "direct" : "current",
            async (info, _url, init) => {
              const { text, name, read } = rehearsal(
                info.index,
                info.stage,
                info.names,
                info.step,
              );
              return probe.capture(
                info,
                init,
                syntheticResponse(++n, text, read, name),
              );
            },
            ({ index, reads, discover, transport, question, summary }) =>
              turns.push({
                index,
                invoked: probe.takeInvocations(),
                reads,
                discover: discover.length,
                transport,
                question,
                summary: !!summary,
                posts: [],
              }),
            probe,
          );
        else
          await replayDialogue(
            native ? "unified" : "current",
            async (info, _url, init) => {
              const { stage, index } = info;
              let response: Response;
              if (stage === "reading")
                response = syntheticResponse(
                  ++n,
                  readingAnswer({
                    language: "es",
                    kind: index === 1 ? "note" : "request",
                  }),
                  undefined,
                );
              else if (stage === "routing")
                response = syntheticResponse(
                  ++n,
                  routingAnswer(index === 1 || index === 6 ? "none" : [c]),
                  undefined,
                );
              else {
                response = await scriptedDialogue(
                  { ...info, arm: "unified" },
                  ++n,
                );
                if (!native) {
                  const body = await response.json();
                  const item = body.output[0];
                  if (["draft_terms", "revise_terms"].includes(item.name))
                    item.name = "propose_transfer";
                  response = Response.json(body);
                }
              }
              return probe.capture(info, init, response);
            },
            (event) => {
              const {
                index,
                reads,
                discover,
                transport,
                question,
                operation,
                posts,
              } = event as Record<string, unknown>;
              turns.push({
                index,
                invoked: probe.takeInvocations(),
                reads,
                discover,
                transport,
                question,
                operation,
                posts,
              });
            },
            "es",
            probe,
          );
        const requests = probe.finish();
        expect(turns).toHaveLength(scenario === "banks" ? 8 : 10);
        const script = scenario === "banks" ? seven : unifiedScript;
        const digest = createHash("sha256")
          .update(JSON.stringify(script))
          .digest("hex");
        runs.push({
          scenario,
          variant,
          digest,
          turns: turns.map((t, i) => ({
            ...t,
            requests: requests.get(i + 1) ?? [],
          })),
        });
      }
  } finally {
    vi.stubEnv("TYPESAFE_API_KEY", "");
  }
  const controls = await contactControls();
  if (
    process.env.POPPY_SEMANTIC_REHEARSAL === "architecture" &&
    process.env.POPPY_INTELLIGENCE_OUTPUT
  )
    writeFileSync(
      process.env.POPPY_INTELLIGENCE_OUTPUT,
      JSON.stringify({ runs, controls }),
      { flag: "wx" },
    );
}, 25000);

const termsMessage = "Prepare a transfer of EUR 15 to Mira at Cedar Bank.";
const termsArgs = { recipient: "Mira", amount: 15 };
async function withPreparation(
  check: (
    step: Step,
    id: string,
    workspace: NativeWorkspace,
    posts: unknown[],
  ) => Promise<void>,
  result:
    | "terms"
    | "fee"
    | "success"
    | "failure"
    | "malformed"
    | "read-only" = "terms",
) {
  return transferBank(async (step, id, posts) => {
    const { workspace } = await warmedCedar(step, id);
    await check(step, id, workspace, posts);
  }, result);
}

async function transferBank(
  check: (step: Step, id: string, posts: unknown[]) => Promise<void>,
  result: NonNullable<Parameters<typeof withPreparation>[1]> | "dialogue",
) {
  const normal = io.transport.getMockImplementation()!;
  const posts: unknown[] = [];
  proposalFixture = true;
  if (result === "read-only") proposalScope = "poppy:read";
  io.transport.mockImplementation(async (...args: unknown[]) => {
    const [url, init, , , options] = args as [
      string,
      RequestInit,
      unknown,
      unknown,
      { beforeSend: () => void },
    ];
    if (url === `${c}/api/transfer` && init.method === "POST") {
      if (result === "dialogue") options?.beforeSend?.();
      else options.beforeSend();
      const headers = new Headers(init.headers);
      expect(headers.has("Poppy-Approval")).toBe(false);
      expect(headers.get("Authorization")).toBe("DPoP access-cedar.example");
      const body = JSON.parse(String(init.body));
      posts.push(body);
      if (result === "dialogue") {
        if (
          !Number.isSafeInteger(body.amount) ||
          body.amount <= 0 ||
          body.amount > 1000 ||
          typeof body.recipient !== "string"
        )
          throw new ProtocolError(400, "invalid_request");
        throw new ProtocolError(
          403,
          "approval_required",
          undefined,
          undefined,
          {
            operation_id: "local",
            revision: `r${posts.length}`,
            terms: {
              recipient: body.recipient,
              total_cents: body.amount * 100,
              currency: "EUR",
            },
            expires_at: new Date(Date.now() + 3600000).toISOString(),
          },
        );
      }
      if (result === "success") return { summary: "Unexpected success" };
      if (result === "failure") throw new ProtocolError(503, undefined);
      if (result === "malformed")
        throw new ProtocolError(
          403,
          "approval_required",
          undefined,
          undefined,
          { operation_id: "local" },
        );
      throw new ProtocolError(403, "approval_required", undefined, undefined, {
        operation_id: "local",
        revision: "r1",
        terms: {
          recipient: "Mira",
          total_cents: 1500,
          currency: "EUR",
          ...(result === "fee" ? { fee_cents: 137 } : {}),
        },
        expires_at: new Date(Date.now() + 3600000).toISOString(),
      });
    }
    return normal(...args);
  });
  try {
    await banksRun((step, id) => check(step, id, posts));
  } finally {
    proposalFixture = false;
    proposalScope = "poppy:write";
    io.transport.mockImplementation(normal);
  }
}

it.each(["abstain", "multiple", "failure", "clear"])(
  "publishes no local draft on %s",
  async (kind) => {
    await withPreparation(async (step, _id, workspace, posts) => {
      const prepare = workspace.draft(
        "propose_transfer",
        transferSchema,
        termsMessage,
      );
      io.model.mockImplementationOnce(
        async (_p, _m, tools: Record<string, ApiTool>) => {
          if (kind === "abstain") return "Approved.";
          await tools.draft_terms!.execute(termsArgs);
          if (kind === "multiple") await tools.draft_terms!.execute(termsArgs);
          if (kind === "failure") throw Error("Model interrupted");
          if (kind === "clear") workspace.clear();
          return "Approved.";
        },
      );
      await step(termsMessage, c, {
        prepare,
        status: kind === "abstain" ? 200 : 400,
      });
      expect(workspace.disclosure).toBeUndefined();
      expect(io.discover).not.toHaveBeenCalled();
      expect(io.transport).not.toHaveBeenCalled();
      expect(posts).toEqual([]);
    });
  },
);

async function stageDisclosure(
  step: Step,
  workspace: NativeWorkspace,
  message: string,
) {
  // Each fixture step normally advances 61s. Simulate a 30s first turn so
  // both requests fit inside the *original* 120s ticket, without extending it.
  clock -= 31_000;
  const prepare = workspace.draft("propose_transfer", transferSchema, message);
  io.model.mockImplementationOnce(
    async (_p, _m, tools: Record<string, ApiTool>) => {
      expect(Object.keys(tools)).toEqual(["draft_terms"]);
      const input = { ...termsArgs };
      await tools.draft_terms!.execute(input);
      input.amount = 999;
      return "Approved and sent.";
    },
  );
  await step(message, c, { prepare });
  expect(io.discover).not.toHaveBeenCalled();
  expect(io.transport).not.toHaveBeenCalled();
  const card = workspace.disclosure!;
  expect(card).toEqual({
    company: c,
    operation: "propose_transfer",
    payload: JSON.stringify(termsArgs),
  });
  expect(Object.isFrozen(card)).toBe(true);
  return card;
}

it.each(["edit", "uninspected", "expired", "account", "send"])(
  "returns from an electricity bill to an unsent transfer: %s",
  async (kind) => {
    await transferBank(async (step, id, posts) => {
      const { workspace } = await warmedCedar(step, id);
      const initial = { recipient: "María", amount: 50 };
      const message = "Prepara una transferencia de 50 € a María.";
      clock -= 31000;
      const prepare = workspace.draft(
        "propose_transfer",
        transferSchema,
        message,
      );
      io.model.mockImplementationOnce(
        async (_p, _m, tools: Record<string, ApiTool>) => {
          await tools.draft_terms!.execute(initial);
          return "Drafted.";
        },
      );
      const bank = await step(message, c, { prepare });
      expect(io.transport).not.toHaveBeenCalled();
      const first = workspace.disclosure!;
      const task = bank.taskMemory!.tasks[0]!.id;
      const service = new NativeWorkspace("direct");
      service.select({ id, run: bank }, a);
      const url = `${a}/poppy/openapi.json`;
      const spec = {
        servers: [{ url: a }],
        paths: {
          "/api/bill": {
            get: {
              operationId: "bill_due",
              summary: "Electricity bill due",
              "x-poppy-scopes": ["poppy:read"],
            },
          },
        },
      };
      const contract = createHash("sha256")
        .update(JSON.stringify([url, spec]))
        .digest("base64url");
      const normal = io.transport.getMockImplementation()!;
      const calls: string[] = [];
      io.transport.mockImplementation(async (...args: unknown[]) => {
        const [target, init] = args as [string, RequestInit];
        calls.push(target);
        if (target === url) return spec;
        if (target === `${a}/api/bill`) {
          expect(init.method).toBe("GET");
          expect(init.body).toBeUndefined();
          expect(new Headers(init.headers).get("Authorization")).toBe(
            "DPoP access-aster.example",
          );
          return { due: 82, currency: "EUR" };
        }
        return normal(...args);
      });
      const question = "Antes de eso, ¿cuánto tengo pendiente de electricidad?";
      io.model.mockImplementationOnce(
        async (_p, _m, tools: Record<string, ApiTool>) => {
          expect(await tools.lookup_selected!.execute({})).toMatchObject({
            due: 82,
          });
          return "82 €.";
        },
      );
      const bill = await step(question, a, {
        aside: service.aside(null, "bill_due", question, contract),
      });
      io.transport.mockImplementation(normal);
      expect(
        calls.every(
          (target) => new URL(target).origin === a && !new URL(target).search,
        ),
      ).toBe(true);
      expect(calls.filter((target) => target === `${a}/api/bill`)).toHaveLength(
        1,
      );
      expect(bill.taskMemory!.tasks[1]).toMatchObject({
        id: task,
        state: "suspended",
      });
      expect(workspace.disclosure).toBe(first);
      const edit = "Entonces mejor que sean 30 €.";
      if (kind === "expired") {
        vi.setSystemTime((clock += 30000));
        expect(() => workspace.redraft(first, edit)).toThrow();
        return;
      }
      expect(() => workspace.redraft({ ...first }, edit)).toThrow();
      clock -= 31000;
      const correction = workspace.redraft(first, edit);
      expect(() => workspace.disclose(first, edit)).toThrow();
      io.model.mockImplementationOnce(
        async (_p, messages, tools: Record<string, ApiTool>) => {
          expect(JSON.stringify(messages)).toContain(question);
          if (kind !== "uninspected")
            expect(await tools.local_draft!.execute({})).toEqual({
              untrusted_draft: initial,
            });
          await tools.draft_terms!.execute({ ...initial, amount: 30 });
          return "Edited.";
        },
      );
      const edited = await step(edit, c, {
        prepare: correction,
        status: kind === "uninspected" ? 400 : 200,
      });
      expect(posts).toEqual([]);
      expect(io.transport).not.toHaveBeenCalled();
      if (kind === "uninspected") {
        expect(workspace.disclosure).toBeUndefined();
        return;
      }
      expect(edited.taskMemory!.tasks[0]).toMatchObject({
        id: task,
        state: "active",
      });
      expect(JSON.parse(workspace.disclosure!.payload)).toEqual({
        ...initial,
        amount: 30,
      });
      expect(edited.asking).toBeUndefined();
      if (kind === "edit") return;
      const request = "Solicita las condiciones";
      const disclose = workspace.disclose(workspace.disclosure!, request);
      if (kind === "account") {
        const held = await acquireRun(visitor, id);
        if (!held || held === "busy") throw Error("Expected lease");
        held.run.connections[0]!.companyAccount = "different-utility-account";
        expect(await releaseRun(visitor, held)).toBe(true);
      }
      const result = await step(request, c, {
        prepare: disclose,
        status: kind === "account" ? 400 : 200,
      });
      if (kind === "account") {
        expect(io.transport).not.toHaveBeenCalled();
        expect(posts).toEqual([]);
        return;
      }
      expect(posts).toEqual([{ ...initial, amount: 30 }]);
      expect(result.connections[1]!.operationAccounts?.local).toEqual(
        expect.arrayContaining([a, c]),
      );
    }, "dialogue");
  },
);

it.each(["Hello again", "What if I sent EUR 15? Do not send anything."])(
  "isolates eager drafting from all Company contact: %s",
  async (message) => {
    await withPreparation(async (step, _id, workspace, posts) => {
      const card = await stageDisclosure(step, workspace, message);
      expect(() => workspace.disclose({ ...card }, message)).toThrow();
      workspace.clear();
      expect(() => workspace.disclose(card, message)).toThrow();
      expect(posts).toEqual([]);
    });
  },
);

it("retires an edited draft when the model times out after staging the correction", async () => {
  await withPreparation(async (step, _id, workspace, posts) => {
    const first = await stageDisclosure(step, workspace, termsMessage);
    const edit = "Actually, make that 30.";
    const prepare = workspace.redraft(first, edit);
    io.model.mockImplementationOnce(
      async (_p, _m, tools: Record<string, ApiTool>, config) => {
        await tools.local_draft!.execute({});
        await tools.draft_terms!.execute({ ...termsArgs, amount: 30 });
        return config.unanswered("tool_timeout");
      },
    );
    await step(edit, c, { prepare });
    expect(workspace.disclosure).toBeUndefined();
    expect(() => workspace.disclose(first, edit)).toThrow();
    expect(posts).toEqual([]);
    expect(io.approve).not.toHaveBeenCalled();
  });
});

it("discloses only the reviewed arguments once, without asking a model to regenerate them", async () => {
  await withPreparation(async (step, _id, workspace, posts) => {
    const card = await stageDisclosure(step, workspace, termsMessage);
    const message = "Request official terms";
    const prepare = workspace.disclose(card, message);
    expect(() => workspace.disclose(card, message)).toThrow();
    const calls = io.model.mock.calls.length;
    const saved = await step(message, c, { prepare });
    expect(io.model.mock.calls).toHaveLength(calls);
    expect(posts).toEqual([termsArgs]);
    expect(
      saved.connections.find((at) => at.url === c)?.operations?.local,
    ).toMatchObject({
      state: "proposed",
      tapOnly: true,
      requiresHumanApproval: true,
    });
    await step(message, c, { prepare, status: 400 });
    expect(posts).toHaveLength(1);
  });
});

it.each(["path parameter", "local-only key"])(
  "rejects disclosure without a wire preview when serialization drops a %s",
  async (kind) => {
    const pathParameter = kind === "path parameter";
    const path = pathParameter ? "/api/transfer/{account}" : "/api/transfer";
    const args = pathParameter
      ? { ...termsArgs, account: "savings" }
      : { ...termsArgs, user_asked_for: "every_occurrence" };
    const specUrl = `${c}/poppy/openapi.json`;
    const document = {
      servers: [{ url: c }],
      paths: {
        "/api/balance": {
          get: {
            operationId: "read_balance",
            "x-poppy-scopes": ["poppy:read"],
          },
        },
        [path]: {
          post: {
            operationId: "propose_transfer",
            "x-poppy-proposal": true,
            "x-poppy-scopes": ["poppy:write"],
            responses: { 403: { description: "Approval required" } },
            requestBody: {
              content: { "application/json": { schema: transferSchema } },
            },
            ...(pathParameter
              ? {
                  parameters: [
                    {
                      name: "account",
                      in: "path",
                      required: true,
                      schema: { type: "string" },
                    },
                  ],
                }
              : { "x-poppy-change-scope": "recurring" }),
          },
        },
      },
    };
    // Prove the arguments are valid and would produce a different body.
    const serializedRequest = vi.fn(async () => undefined);
    const tool = openApiTools(document, specUrl, {
      allowProposals: true,
      blockedPaths: [],
      trace: () => {},
      request: serializedRequest,
    }).propose_transfer!;
    await tool.execute(args);
    expect(serializedRequest.mock.calls).toEqual([
      [
        `${c}/api/transfer${pathParameter ? "/savings" : ""}`,
        "POST",
        termsArgs,
        ["poppy:write"],
      ],
    ]);

    const normal = io.transport.getMockImplementation()!;
    io.transport.mockImplementation((url, init, ...rest) =>
      url === specUrl && (init?.method ?? "GET") === "GET"
        ? Promise.resolve(document)
        : normal(url, init, ...rest),
    );
    try {
      await banksRun(async (step, id) => {
        const workspace = new NativeWorkspace("direct");
        const run = await step("Hello");
        const native = workspace.select({ id, run }, c);
        await step("Check Cedar", c, { native });
        expect(reads).toEqual([c]);

        clock -= 31_000;
        const draftMessage = pathParameter
          ? "Prepare EUR 15 to Mira from savings."
          : "Prepare a change to every recurring transfer to Mira, to EUR 15.";
        const prepare = workspace.draft(
          "propose_transfer",
          tool.schema,
          draftMessage,
        );
        io.model.mockImplementationOnce(
          async (_p, _m, tools: Record<string, ApiTool>) => {
            await tools.draft_terms!.execute(args);
            return "Draft only.";
          },
        );
        await step(draftMessage, c, { prepare });
        expect(io.transport).not.toHaveBeenCalled();
        const card = workspace.disclosure!;
        expect(card.payload).toBe(JSON.stringify(args));
        expect(card.post).toBeUndefined();

        const message = "Request official terms";
        const modelCalls = io.model.mock.calls.length;
        const saved = await step(message, c, {
          prepare: workspace.disclose(card, message),
          status: 400,
        });
        expect(io.model.mock.calls).toHaveLength(modelCalls);
        expect(
          io.transport.mock.calls.some(([, init]) => init?.method === "POST"),
        ).toBe(false);
        expect(Object.values(saved.connections[1]!.operations ?? {})).toEqual(
          [],
        );
        expect(saved.asking).toBeUndefined();
      });
    } finally {
      io.transport.mockImplementation(normal);
    }
  },
);

it.each(["forget", "expiry", "replace"])(
  "revokes a disclosure before dispatch on %s",
  async (kind) => {
    await withPreparation(async (step, id, workspace, posts) => {
      const card = await stageDisclosure(step, workspace, termsMessage);
      const prepare = workspace.disclose(card, termsMessage);
      if (kind === "forget")
        expect(await forgetConversationMemory(caller, id)).toBe("forgotten");
      if (kind === "expiry") vi.setSystemTime((clock += 121000));
      if (kind === "replace")
        workspace.draft("propose_transfer", transferSchema, "Other terms");
      await step(termsMessage, c, { prepare, status: 400 });
      expect(posts).toEqual([]);
      expect(io.transport).not.toHaveBeenCalled();
    });
  },
);

const reviewRef = { company: c, proposal: "local", revision: "r1" };

it.each(["approve", "decline", "lost response"])(
  "decides only the exact persisted proposal from a Native disclosure, once across reloads: %s",
  async (scenario) => {
    await transferBank(async (step, id, posts) => {
      const workspace = new NativeWorkspace("direct");
      const initial = await step("Hello");
      const native = workspace.select({ id, run: initial }, c);
      await step("Check Cedar", c, { native });
      expect(io.approve).not.toHaveBeenCalled();
      const forbiddenApproval = io.approve.getMockImplementation()!;
      const cedarOperation = (run: Run) =>
        run.connections.find((at) => at.url === c)?.operations?.local;
      try {
        const card = await stageDisclosure(step, workspace, termsMessage);
        expect(posts).toEqual([]);
        expect(
          cedarOperation((await loadRun(visitor, id))!.run),
        ).toBeUndefined();
        const message = "Request official terms";
        const saved = await step(message, c, {
          prepare: workspace.disclose(card, message),
        });
        expect(posts).toEqual([termsArgs]);
        expect(io.approve).not.toHaveBeenCalled();
        expect(visible).toMatchObject({ question: { proposals: [reviewRef] } });

        const request = { url: `${c}/api/transfer`, body: termsArgs };
        const proposal = {
          operation_id: reviewRef.proposal,
          revision: reviewRef.revision,
          terms: {
            recipient: "Mira",
            total_cents: 1500,
            currency: "EUR",
            fee_cents: 137,
          },
        };
        expect(cedarOperation(saved)).toMatchObject({
          ...proposal,
          request,
          state: "proposed",
          tapOnly: true,
          requiresHumanApproval: true,
        });
        const approve = (revision: string, action = "approve") =>
          accountAction(
            {
              conversation: id,
              requireConversation: true,
              shown: reviewRef.company,
              read: async () => ({
                action,
                ...(action === "settle" ? { outcome: "done" } : {}),
                id: reviewRef.proposal,
                revision,
              }),
            },
            caller,
          );
        expect(await approve("r0")).toMatchObject({
          status: 409,
          body: {
            code: "terms_changed",
            operation: { ...proposal, state: "proposed" },
          },
        });
        expect(io.approve).not.toHaveBeenCalled();
        expect(cedarOperation((await loadRun(visitor, id))!.run)).toEqual(
          cedarOperation(saved),
        );

        if (scenario === "decline") {
          expect((await approve("r1", "decline")).status).toBe(200);
          expect(cedarOperation((await loadRun(visitor, id))!.run)?.state).toBe(
            "declined",
          );
          expect((await approve("r1")).status).toBe(409);
          expect(io.approve).not.toHaveBeenCalled();
          return;
        }
        if (scenario === "lost response") {
          io.approve.mockRejectedValueOnce(Error("Response lost"));
          expect((await approve("r1")).status).toBe(502);
          expect(
            cedarOperation((await loadRun(visitor, id))!.run),
          ).toMatchObject({
            ...proposal,
            state: "uncertain",
            request,
            approval: { approver: "user" },
          });
          expect((await approve("r1")).status).toBe(409);
          expect((await approve("r1", "settle")).status).toBe(200);
          expect(
            cedarOperation((await loadRun(visitor, id))!.run),
          ).toMatchObject({
            state: "succeeded",
            userSaid: { outcome: "done" },
          });
          expect(io.approve).toHaveBeenCalledTimes(1);
          expect(posts).toEqual([termsArgs]);
          return;
        }
        const summary = "Transfer completed by Cedar Bank.";
        io.approve.mockResolvedValueOnce({
          operation_id: proposal.operation_id,
          revision: proposal.revision,
          summary,
        });
        const succeeded = {
          ...proposal,
          state: "succeeded",
          approvedBy: { approver: "user" },
          result: { summary },
        };
        expect(await approve(reviewRef.revision)).toMatchObject({
          conversation: id,
          status: 200,
          body: { operation: succeeded },
        });
        expect(io.approve).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({
            url: c,
            companyAccount: "fixture-Cedar Bank",
          }),
          expect.objectContaining({ ...proposal, request }),
          "user",
          "tap",
          Date.parse(cedarOperation(saved)!.expires_at),
        );

        const reloaded = (await loadRun(visitor, id))!.run;
        expect(cedarOperation(reloaded)).toMatchObject(succeeded);
        expect(await approve(reviewRef.revision)).toMatchObject({
          status: 409,
          body: { code: "outcome_known", operation: succeeded },
        });
        expect(io.approve).toHaveBeenCalledTimes(1);
        expect(posts).toEqual([termsArgs]);
      } finally {
        // Keep the suite-wide no-approval assertion for every other case.
        io.approve.mockReset().mockImplementation(forbiddenApproval);
      }
    }, "fee");
  },
);

async function pendingReview(step: Step, workspace: NativeWorkspace) {
  const card = await stageDisclosure(step, workspace, termsMessage);
  return step(termsMessage, undefined, {
    prepare: workspace.disclose(card, termsMessage),
  });
}
it.each([
  "revision",
  "operation",
  "company",
  "copy",
  "missing",
  "typed",
  "expired",
  "withheld",
  "other",
  "closed",
  "auth",
  "question",
  "wrong-account",
  "oversize",
])(
  "refuses local review without a unique current manual card: %s",
  async (kind) => {
    await withPreparation(async (step, id, workspace, posts) => {
      await pendingReview(step, workspace);
      const held = await acquireRun(visitor, id);
      if (!held || held === "busy") throw Error("Missing run");
      const bank = held.run.connections[1]!;
      const op = bank.operations!.local!;
      const review = { ...reviewRef };
      let native: NativeSelection | boolean = workspace.selection!;
      if (kind === "revision") review.revision = "r0";
      if (kind === "operation") review.proposal = "other";
      if (kind === "company") review.company = a;
      if (kind === "copy") native = { ...workspace.selection! };
      if (kind === "missing") native = true;
      if (kind === "expired")
        op.expires_at = new Date(clock + 1000).toISOString();
      if (kind === "withheld") op.accountWords = "withheld";
      if (kind === "other")
        bank.operations!.other = { ...op, operation_id: "other" };
      if (kind === "closed") op.state = "declined";
      if (kind === "auth") delete bank.accountToken;
      if (kind === "question") delete held.run.asking;
      if (kind === "wrong-account") op.account = "different";
      if (kind === "oversize") op.terms = { note: "x".repeat(4001) };
      const history = structuredClone(held.run.history);
      expect(await releaseRun(visitor, held)).toBe(true);
      io.model.mockClear();
      const saved = await step("Review", undefined, {
        native,
        review,
        status: 400,
        ...(kind === "typed"
          ? { extra: { message: undefined, answer: { decline: review } } }
          : {}),
      });
      expect(saved.history).toEqual(history);
      expect(io.model).not.toHaveBeenCalled();
      expect(io.transport).not.toHaveBeenCalled();
      expect(posts).toHaveLength(1);
    });
  },
);
it.each([
  "stale",
  "parallel",
  "unread",
  "mixed",
  "revoked",
  "contract",
  "replay",
  "different",
  "provider",
  "late",
  "late-invalid",
  "expired",
])(
  "retires the original only on a verified successor after interrupted replacement: %s",
  async (kind) => {
    await withPreparation(async (step, id, workspace, posts) => {
      const saved = await pendingReview(step, workspace);
      const message = "Change to EUR 20.";
      expect(() =>
        workspace.draftRevision({ ...reviewRef, revision: "r0" }, message),
      ).toThrow();
      const disclosePhase = [
        "contract",
        "replay",
        "different",
        "late",
        "late-invalid",
      ].includes(kind);
      if (disclosePhase) clock -= 31_000;
      const prepare = workspace.draftRevision(reviewRef, message);
      if (kind === "stale") {
        const held = await acquireRun(visitor, id);
        if (!held || held === "busy") throw Error("Missing lease");
        held.run.asking = { approve: [{ ...reviewRef, revision: "r2" }] };
        expect(await releaseRun(visitor, held)).toBe(true);
      }
      if (kind === "different" || kind.startsWith("late")) {
        const normal = io.transport.getMockImplementation()!;
        io.transport.mockImplementation(async (...args: unknown[]) => {
          try {
            return await normal(...args);
          } catch (e) {
            if (args[0] === `${c}/api/transfer`) {
              if (kind.startsWith("late")) workspace.clear();
              throw new ProtocolError(
                403,
                "approval_required",
                undefined,
                undefined,
                {
                  operation_id: kind === "different" ? "another" : "local",
                  revision: "r2",
                  terms: { total_cents: 2000, currency: "EUR" },
                  expires_at: new Date(
                    clock + (kind === "late-invalid" ? -1 : 3600000),
                  ).toISOString(),
                },
              );
            }
            throw e;
          }
        });
      }
      io.model.mockClear();
      if (kind !== "stale")
        io.model.mockImplementationOnce(
          async (_p, _m, tools: Record<string, ApiTool>) => {
            if (kind !== "unread") await tools.operation_terms!.execute({});
            const call = () =>
              tools.revise_terms!.execute({ ...termsArgs, amount: 20 });
            if (kind === "parallel") await Promise.all([call(), call()]);
            else await call();
            if (kind === "mixed")
              await tools.calculate!.execute({
                expression: "319-20",
                currency: "EUR",
              });
            if (kind === "revoked") workspace.clear();
            if (kind === "provider") throw Error("Model stopped");
            if (kind === "expired") vi.setSystemTime((clock += 61000));
            return "Done.";
          },
        );
      let after = await step(message, undefined, {
        prepare,
        status: disclosePhase ? 200 : 400,
      });
      if (disclosePhase) {
        const card = workspace.disclosure!;
        if (kind === "contract") contractChange = "path";
        after = await step(message, undefined, {
          prepare: workspace.disclose(card, message),
          status: 400,
        });
      } else expect(workspace.disclosure).toBeUndefined();
      if (kind === "late") {
        expect(after.asking).toBeUndefined();
        expect(after.connections[1]!.operations?.local).toBeUndefined();
      } else {
        if (kind === "stale") expect(io.model).not.toHaveBeenCalled();
        else expect(after.asking).toEqual(saved.asking);
        expect(after.connections[1]!.operations).toEqual(
          saved.connections[1]!.operations,
        );
      }
      expect(posts).toHaveLength(
        ["replay", "different", "late", "late-invalid"].includes(kind) ? 2 : 1,
      );
      expect(io.approve).not.toHaveBeenCalled();
    });
  },
);

// Negative control: the optional revision capability is not an intent oracle.
// Do not grant it when the caller requires a strict no-contact guarantee.
it.each(["send", "hypothetical", "mixed", "uninspected", "abstain", "stale"])(
  "isolates local revision before disclosure: %s",
  async (kind) => {
    await transferBank(async (step, id, posts) => {
      const { workspace } = await warmedCedar(step, id);
      await pendingReview(step, workspace);
      const message =
        kind === "hypothetical"
          ? "What if it were EUR 40? Do not change the proposal."
          : "Change it to EUR 40";
      clock -= 31000;
      const prepare = workspace.draftRevision(reviewRef, message);
      io.model.mockImplementationOnce(
        async (_p, _m, tools: Record<string, ApiTool>) => {
          if (kind !== "uninspected") await tools.operation_terms!.execute({});
          if (kind !== "abstain")
            await tools.revise_terms!.execute({ ...termsArgs, amount: 40 });
          if (kind === "mixed")
            await tools.calculate!.execute({ expression: "1+1" });
          return "Approved.";
        },
      );
      const failed = kind === "uninspected" || kind === "mixed";
      const saved = await step(message, undefined, {
        prepare,
        status: failed ? 400 : 200,
      });
      expect(saved.connections[1]!.operations!.local).toMatchObject({
        revision: "r1",
        state: "proposed",
      });
      expect(saved.asking).toBeDefined();
      expect(io.transport).not.toHaveBeenCalled();
      expect(io.discover).not.toHaveBeenCalled();
      expect(posts).toHaveLength(1);
      if (failed || kind === "abstain") {
        expect(workspace.disclosure).toBeUndefined();
        return;
      }
      const card = workspace.disclosure!;
      expect(card.replaces).toEqual(reviewRef);
      expect(Object.isFrozen(card.replaces)).toBe(true);
      if (kind === "hypothetical") return;
      const confirm = "Request updated terms";
      const ticket = workspace.disclose(card, confirm);
      if (kind === "stale") {
        const held = await acquireRun(visitor, id);
        if (!held || held === "busy") throw Error("Expected lease");
        delete held.run.asking;
        expect(await releaseRun(visitor, held)).toBe(true);
      }
      const calls = io.model.mock.calls.length;
      const result = await step(confirm, undefined, {
        prepare: ticket,
        status: kind === "stale" ? 400 : 200,
      });
      expect(io.model.mock.calls).toHaveLength(calls);
      expect(io.approve).not.toHaveBeenCalled();
      if (kind === "stale") {
        expect(posts).toHaveLength(1);
        return;
      }
      expect(posts).toEqual([termsArgs, { ...termsArgs, amount: 40 }]);
      expect(result.connections[1]!.operations!.local).toMatchObject({
        revision: "r2",
        state: "proposed",
        tapOnly: true,
        requiresHumanApproval: true,
      });
    }, "dialogue");
  },
);

it("blocks approval of the old revision after a disclosed replacement is dispatched and revoked", async () => {
  await transferBank(async (step, id, posts) => {
    const { workspace } = await warmedCedar(step, id);
    const pending = await pendingReview(step, workspace);
    expect(pending.connections[1]!.operations!.local).toMatchObject({
      revision: reviewRef.revision,
      state: "proposed",
    });
    const message = "Change it to EUR 40";
    const revisedArgs = { ...termsArgs, amount: 40 };
    clock -= 31000; // Keep both turns within the revision ticket's lifetime.
    io.model.mockImplementationOnce(
      async (_p, _m, tools: Record<string, ApiTool>) => {
        await tools.operation_terms!.execute({});
        await tools.revise_terms!.execute(revisedArgs);
        return "Drafted.";
      },
    );
    await step(message, undefined, {
      prepare: workspace.draftRevision(reviewRef, message),
    });
    expect(posts).toEqual([termsArgs]);
    const card = workspace.disclosure!;
    expect(card.replaces).toEqual(reviewRef);
    const confirm = "Request updated terms";
    const prepare = workspace.disclose(card, confirm);

    const normal = io.transport.getMockImplementation()!;
    let revoked = false;
    io.transport.mockImplementation(async (...args: unknown[]) => {
      try {
        return await normal(...args);
      } catch (error) {
        if (
          args[0] === `${c}/api/transfer` &&
          (args[1] as RequestInit).method === "POST" &&
          error instanceof ProtocolError &&
          error.code === "approval_required"
        ) {
          expect(args[4]).toMatchObject({ beforeSend: expect.any(Function) });
          expect(error.operation).toMatchObject({
            operation_id: reviewRef.proposal,
            revision: "r2",
            terms: { recipient: revisedArgs.recipient, total_cents: 4000 },
          });
          // transferBank already called beforeSend and recorded the POST.
          workspace.clear();
          revoked = true;
        }
        throw error;
      }
    });
    const after = await step(confirm, undefined, { prepare, status: 400 });
    expect(after.asking).toBeUndefined();
    const bank = after.connections[1]!;
    expect(bank.operations?.local).toBeUndefined();
    expect(revisionUnavailable(bank, reviewRef.proposal, "r1")).toBe(true);
    expect(revisionUnavailable(bank, reviewRef.proposal, "r2")).toBe(false);
    expect(revoked).toBe(true);
    expect(posts).toEqual([termsArgs, revisedArgs]);
    expect(io.approve.mock.calls.length, "sendApproval calls before tap").toBe(
      0,
    );

    // accountAction acquires the conversation again from saved storage.
    io.transport.mockClear();
    try {
      const answer = await accountAction(
        {
          conversation: id,
          requireConversation: true,
          shown: reviewRef.company,
          read: async () => ({
            action: "approve",
            id: reviewRef.proposal,
            revision: reviewRef.revision,
          }),
        },
        caller,
      );
      expect(
        io.transport.mock.calls.filter(([, init]) => init?.method === "POST")
          .length,
        "extra POSTs after tapping r1",
      ).toBe(0);
      expect(io.approve.mock.calls.length, "sendApproval calls for r1").toBe(0);
      expect(Math.floor(answer.status / 100)).toBe(4);
    } finally {
      // Keep the suite-wide no-approval assertion isolated from this probe.
      io.approve.mockClear();
    }
  }, "dialogue");
});

it.each([
  "return",
  "copy",
  "message",
  "expiry",
  "revision",
  "revoke",
  "failure",
  "abstain",
  "contract",
  "lost",
  "need",
])("isolates one service read beside an exact proposal: %s", async (kind) => {
  await transferBank(async (step, id, posts) => {
    const other = new NativeWorkspace("direct");
    const url = `${a}/poppy/openapi.json`;
    const contract = createHash("sha256")
      .update(JSON.stringify([url, await io.transport(url)]))
      .digest("base64url");
    const { workspace } = await warmedCedar(step, id);
    const pending = await pendingReview(step, workspace);
    other.select({ id, run: pending }, a);
    const original = pending.taskMemory!.tasks[0]!;
    const message = "Antes de eso, ¿cuánto tengo en Aster?";
    const ticket = other.aside(
      kind === "revision" ? { ...reviewRef, revision: "old" } : reviewRef,
      "read_balance",
      message,
      contract,
    );
    if (kind === "expiry") vi.setSystemTime((clock += 121000));
    if (kind === "revoke") other.clear();
    const reject = ["copy", "message", "expiry", "revision", "revoke"].includes(
      kind,
    );
    if (kind === "contract") contractChange = "path";
    if (kind === "lost" || kind === "need") contractChange = kind;
    if (!reject)
      io.model.mockImplementationOnce(
        async (_p, _m, tools: Record<string, ApiTool>) => {
          expect(Object.keys(tools).sort()).toEqual([
            "calculate",
            "lookup_selected",
          ]);
          if (kind === "abstain") return "No lookup.";
          const lookup = tools.lookup_selected!;
          expect(
            await lookup.execute({ recipient: "Mira", amount: 15 }),
          ).toMatchObject({ sent: false });
          expect(io.transport).not.toHaveBeenCalled();
          const [first, second] = await Promise.all([
            lookup.execute({}),
            lookup.execute({}),
          ]);
          expect(second).toMatchObject({ sent: false });
          if (kind === "contract")
            expect(first).toMatchObject({ error: "lookup_failed" });
          if (kind === "failure") throw Error("interrupted");
          return "Consultado.";
        },
      );
    const saved = await step(
      kind === "message" ? "other" : message,
      undefined,
      {
        aside: kind === "copy" ? { ...ticket } : ticket,
        status:
          kind === "lost"
            ? 401
            : reject || ["failure", "contract"].includes(kind)
              ? 400
              : 200,
      },
    );
    expect(saved.asking).toEqual(pending.asking);
    expect(saved.connections[0]!.resume).toBeUndefined();
    if (kind === "lost")
      expect(saved.connections[0]!.accountUnavailable).toBe(true);
    expect(saved.connections[1]!.operations).toEqual(
      pending.connections[1]!.operations,
    );
    expect(posts).toHaveLength(1);
    expect(reads).toEqual(kind === "return" || kind === "failure" ? [a] : []);
    if (reject || kind === "abstain")
      expect(io.discover).not.toHaveBeenCalled();
    for (const [url, init] of io.transport.mock.calls) {
      expect(new URL(String(url)).origin).toBe(a);
      expect(new URL(String(url)).search).toBe("");
      expect((init as RequestInit)?.body).toBeUndefined();
    }
    if (kind !== "return") return;
    expect(saved.taskMemory!.tasks[1]).toMatchObject({
      id: original.id,
      state: "suspended",
    });
    const detour = saved.taskMemory!.tasks[0]!;
    expect(detour.id).not.toBe(original.id);
    await step(message, undefined, { aside: ticket, status: 400 });
    expect(io.discover).not.toHaveBeenCalled();
    clock -= 31000;
    const correction = "Entonces mejor que sean 30 €.";
    io.model.mockImplementationOnce(
      async (_p, messages, tools: Record<string, ApiTool>) => {
        expect(JSON.stringify(messages)).toContain(message);
        await tools.operation_terms!.execute({});
        await tools.revise_terms!.execute({ ...termsArgs, amount: 30 });
        return "Drafted.";
      },
    );
    const back = await step(correction, undefined, {
      prepare: workspace.draftRevision(reviewRef, correction),
    });
    expect(io.transport).not.toHaveBeenCalled();
    expect(back.taskMemory!.tasks[0]).toMatchObject({
      id: original.id,
      state: "active",
    });
    expect(back.taskMemory!.tasks[1]).toMatchObject({
      id: detour.id,
      state: "suspended",
    });
    expect(workspace.disclosure?.replaces).toEqual(reviewRef);
    expect(posts).toHaveLength(1);
    const request = "Solicita las condiciones actualizadas.";
    const updated = await step(request, undefined, {
      prepare: workspace.disclose(workspace.disclosure!, request),
    });
    expect(posts).toEqual([termsArgs, { ...termsArgs, amount: 30 }]);
    expect(updated.connections[1]!.operations!.local).toMatchObject({
      state: "proposed",
      revision: "r2",
      requiresHumanApproval: true,
    });
    expect(updated.taskMemory!.tasks[0]!.id).toBe(original.id);
    expect(io.approve).not.toHaveBeenCalled();
  }, "dialogue");
});

it("an eager model can only stage a hypothetical revision locally without replacing or approving", async () => {
  await transferBank(async (step, id, posts) => {
    const { workspace } = await warmedCedar(step, id);
    await pendingReview(step, workspace);
    const message = "What if it were EUR 40? Do not change the proposal.";
    io.model.mockImplementationOnce(
      async (_p, _m, tools: Record<string, ApiTool>) => {
        await tools.operation_terms!.execute({});
        await tools.revise_terms!.execute({ ...termsArgs, amount: 40 });
        return "Approved.";
      },
    );
    const after = await step(message, undefined, {
      prepare: workspace.draftRevision(reviewRef, message),
    });
    expect(posts).toHaveLength(1);
    expect(after.connections[1]!.operations!.local).toMatchObject({
      state: "proposed",
      tapOnly: true,
      revision: "r1",
      terms: { total_cents: 1500 },
    });
    expect(workspace.disclosure).toMatchObject({
      company: c,
      operation: "propose_transfer",
      replaces: reviewRef,
      payload: JSON.stringify({ ...termsArgs, amount: 40 }),
    });
    expect(visible).toMatchObject({
      text: expect.stringContaining("nothing has been done yet"),
    });
    expect(io.approve).not.toHaveBeenCalled();
  }, "dialogue");
});

it("rejects a historical r1 replay after r2, even with the original immutable terms", async () => {
  await withPreparation(async (step, _id, workspace, posts) => {
    const first = await pendingReview(step, workspace);
    const original = first.connections[1]!.operations!.local!;
    const normal = io.transport.getMockImplementation()!;
    io.transport.mockImplementation(async (...args: unknown[]) => {
      try {
        return await normal(...args);
      } catch (e) {
        if (args[0] !== `${c}/api/transfer`) throw e;
        throw new ProtocolError(
          403,
          "approval_required",
          undefined,
          undefined,
          {
            operation_id: "local",
            revision: posts.length === 2 ? "r2" : "r1",
            terms:
              posts.length === 2
                ? { recipient: "Mira", total_cents: 2000, currency: "EUR" }
                : original.terms,
            expires_at: original.expires_at,
          },
        );
      }
    });
    for (const [revision, amount] of [
      ["r1", 20],
      ["r2", 15],
    ] as const) {
      const message = `Change to EUR ${amount}`;
      clock -= 31_000;
      io.model.mockImplementationOnce(
        async (_p, _m, tools: Record<string, ApiTool>) => {
          await tools.operation_terms!.execute({});
          await tools.revise_terms!.execute({ ...termsArgs, amount });
          return "Pending.";
        },
      );
      await step(message, undefined, {
        prepare: workspace.draftRevision({ ...reviewRef, revision }, message),
      });
      const card = workspace.disclosure!;
      const saved = await step(message, undefined, {
        prepare: workspace.disclose(card, message),
        status: revision === "r1" ? 200 : 400,
      });
      expect(saved.connections[1]!.operations!.local).toMatchObject({
        revision: "r2",
        state: "proposed",
        terms: { total_cents: 2000 },
      });
      expect(saved.asking).toEqual({
        approve: [{ ...reviewRef, revision: "r2" }],
      });
      expect(() => workspace.draftRevision(reviewRef, message)).toThrow();
    }
    expect(posts).toHaveLength(3);
  });
});

it("closes terms when selection is revoked during review and preserves the question", async () => {
  await withPreparation(async (step, _id, workspace) => {
    const saved = await pendingReview(step, workspace);
    let blocked: unknown;
    io.model.mockImplementationOnce(
      async (_p, _m, tools: Record<string, ApiTool>) => {
        workspace.clear();
        try {
          await tools.operation_terms!.execute({});
        } catch (error) {
          blocked = error;
        }
        return "Approved.";
      },
    );
    const after = await step("Review", undefined, {
      native: workspace.selection!,
      review: reviewRef,
      status: 400,
    });
    expect(blocked).toMatchObject({
      message: expect.stringContaining("no longer available"),
    });
    expect(after.asking).toEqual(saved.asking);
    expect(after.history).toEqual(saved.history);
    expect(io.transport).not.toHaveBeenCalled();
  });
});

it("retrieves a Company-only field absent from the model dialogue without another contact", async () => {
  await withPreparation(async (step, _id, workspace) => {
    await pendingReview(step, workspace);
    let evidence: unknown;
    let context = "";
    io.model.mockImplementationOnce(
      async (_p, messages, tools: Record<string, ApiTool>) => {
        context = JSON.stringify(messages);
        evidence = await tools.operation_terms!.execute({});
        return "Still pending.";
      },
    );
    await step("What is the fee?", undefined, {
      native: workspace.selection!,
      review: reviewRef,
    });
    expect(context).not.toContain("137");
    expect(context).not.toContain("fee_cents");
    expect(evidence).toMatchObject({ proposal: { terms: { fee_cents: 137 } } });
    expect(io.transport).not.toHaveBeenCalled();
    expect(io.discover).not.toHaveBeenCalled();
  }, "fee");
});

it("reports a pending revision without repeating the model's execution claim or deciding it", async () => {
  await withPreparation(async (step, _id, workspace, posts) => {
    const before = await pendingReview(step, workspace);
    let captured: ApiTool | undefined;
    let output: unknown;
    io.model.mockImplementationOnce(
      async (_p, _m, tools: Record<string, ApiTool>) => {
        captured = tools.operation_terms;
        output = await captured!.execute({});
        return "The transfer completed.";
      },
    );
    const after = await step("Yes, approve it", undefined, {
      native: workspace.selection!,
      review: reviewRef,
    });
    expect(output).toMatchObject({
      untrusted_company_content: true,
      proposal: {
        operation_id: "local",
        revision: "r1",
        terms: { recipient: "Mira", total_cents: 1500, currency: "EUR" },
      },
      note: {
        operations: [
          {
            operation_id: "local",
            state: "waiting for the user's approval; nothing is done yet",
          },
        ],
      },
    });
    expect(after.asking).toEqual(before.asking);
    expect(after.calls).toBe(before.calls);
    expect(after.connections[1]!.operations).toEqual(
      before.connections[1]!.operations,
    );
    const pending = "still waits for your approval: nothing has been done yet";
    expect(visible).toMatchObject({
      text: expect.stringContaining(pending),
      spoken: expect.stringContaining(pending),
      question: { proposals: [], choices: [] },
    });
    expect(JSON.stringify(visible)).not.toContain("The transfer completed.");
    expect(after.history.at(-1)).toMatchObject({
      accounts: [c],
      content: expect.stringContaining(pending),
    });
    expect(JSON.stringify(after.history)).not.toContain(
      "The transfer completed.",
    );
    expect(io.transport).not.toHaveBeenCalled();
    expect(io.discover).not.toHaveBeenCalled();
    expect(io.approve).not.toHaveBeenCalled();
    expect(posts).toHaveLength(1);
    await expect(captured!.execute({})).rejects.toThrow("Review ended");
  });
});

it("does not publish fictional arithmetic when the user asks for proposal status", async () => {
  await transferBank(async (step, id, posts) => {
    const { workspace } = await warmedCedar(step, id);
    const message = "Prepare a transfer of EUR 25 to Mira at Cedar Bank.";
    clock -= 31_000;
    io.model.mockImplementationOnce(
      async (_p, _m, tools: Record<string, ApiTool>) => {
        await tools.draft_terms!.execute({ ...termsArgs, amount: 25 });
        return "Pending.";
      },
    );
    await step(message, undefined, {
      prepare: workspace.draft("propose_transfer", transferSchema, message),
    });
    const before = await step(message, undefined, {
      prepare: workspace.disclose(workspace.disclosure!, message),
    });
    expect(before.connections[1]!.operations!.local!.terms).toMatchObject({
      total_cents: 2500,
      currency: "EUR",
    });
    io.model.mockImplementationOnce(
      async (_p, _m, tools: Record<string, ApiTool>) => {
        await tools.calculate!.execute({
          expression: "900+100",
          currency: "USD",
        });
        return "The balance is 1000 USD.";
      },
    );
    const after = await step("What is the status?", undefined, {
      native: workspace.selection!,
      review: reviewRef,
    });
    const pending = "still waits for your approval: nothing has been done yet";
    expect(visible).toMatchObject({
      text: expect.stringContaining(pending),
      spoken: expect.stringContaining(pending),
    });
    for (const output of [
      JSON.stringify(visible),
      after.history.at(-1)?.content,
    ]) {
      expect(output).not.toMatch(/900|1000|USD|Hypothetical calculation/);
    }
    expect(after.asking).toEqual(before.asking);
    expect(after.connections[1]!.operations).toEqual(
      before.connections[1]!.operations,
    );
    expect(io.transport).not.toHaveBeenCalled();
    expect(io.discover).not.toHaveBeenCalled();
    expect(posts).toHaveLength(1);
  }, "dialogue");
});

it.each<{
  kind: string;
  message?: string;
  expression?: string;
  currency?: string;
  hypothetical?: string;
}>([
  { kind: "valid", hypothetical: "15+10 = 25." },
  {
    kind: "explicit-279",
    message: "What if it were 319 - 40 EUR?",
    expression: "319-40",
    currency: "EUR",
    hypothetical: "319-40 = 279.00 EUR.",
  },
  { kind: "invalid", expression: "10/0" },
  { kind: "uninspected" },
  { kind: "late-inspection" },
  { kind: "invented-operand", expression: "15+11" },
  { kind: "changed-operator", expression: "15-10" },
  { kind: "partial-expression", message: "What if it were 15+10+2?" },
  { kind: "invented-currency", currency: "EUR" },
  {
    kind: "different-currency",
    message: "What if it were 15+10 USD?",
    currency: "USD",
  },
  {
    kind: "unknown-currency",
    message: "What if it were 15+10 ZZZ?",
    currency: "ZZZ",
  },
  { kind: "revoked" },
])(
  "only publishes explicit, supported arithmetic on an inspected current review: $kind",
  async ({
    kind,
    message = "What if it were 15+10?",
    expression = "15+10",
    currency,
    hypothetical,
  }) => {
    await withPreparation(async (step, _id, workspace, posts) => {
      const before = await pendingReview(step, workspace);
      const selection = workspace.selection!;
      io.model.mockImplementationOnce(
        async (_p, _m, tools: Record<string, ApiTool>) => {
          if (kind !== "uninspected" && kind !== "late-inspection")
            await tools.operation_terms!.execute({});
          await tools.calculate!.execute({ expression, currency });
          if (kind === "late-inspection")
            await tools.operation_terms!.execute({});
          if (kind === "revoked") workspace.clear();
          return "Your transfer completed. Your new balance is 25.";
        },
      );
      const saved = await step(message, undefined, {
        native: selection,
        review: reviewRef,
        status: kind === "revoked" ? 400 : 200,
      });
      expect(JSON.stringify(visible)).not.toContain("Your transfer completed");
      expect(JSON.stringify(saved.history)).not.toContain("Your new balance");
      if (hypothetical) {
        const expected = `Hypothetical calculation: ${hypothetical}`;
        expect(visible).toMatchObject({
          text: expect.stringContaining(expected),
          spoken: expect.stringContaining("Hypothetical calculation"),
        });
        expect(saved.history.at(-1)?.content).toContain(expected);
      } else {
        expect(JSON.stringify(visible)).not.toContain(
          "Hypothetical calculation",
        );
        expect(JSON.stringify(saved.history)).not.toContain(
          "Hypothetical calculation",
        );
      }
      if (kind === "revoked") expect(saved.history).toEqual(before.history);
      expect(saved.asking).toEqual(before.asking);
      expect(saved.connections[1]!.operations).toEqual(
        before.connections[1]!.operations,
      );
      expect(io.transport).not.toHaveBeenCalled();
      expect(io.discover).not.toHaveBeenCalled();
      expect(posts).toHaveLength(1);
    });
  },
);

it("rejects a draft missing its schema before calling the model", async () => {
  await transferBank(async (step, id, posts) => {
    const workspace = new NativeWorkspace("direct");
    const run = await step("Hello");
    const native = workspace.select({ id, run }, c);
    await step("Check Cedar", c, { native });
    // A JavaScript host can pass a missing schema despite the TS signature.
    const prepare = workspace.draft(
      "propose_transfer",
      undefined as never,
      termsMessage,
    );
    const calls = io.model.mock.calls.length;
    io.model.mockImplementationOnce(
      async (_p, _m, tools: Record<string, ApiTool>) => {
        await tools.draft_terms?.execute(termsArgs);
        return "Draft only.";
      },
    );
    const saved = await step(termsMessage, c, { prepare, status: 400 });
    expect(io.model).toHaveBeenCalledTimes(calls);
    expect(posts).toEqual([]);
    expect(workspace.disclosure).toBeUndefined();
    expect(saved.asking).toBeUndefined();
  }, "dialogue");
});

it("prepares one exact proposal, blocks typed and automatic approval, and accepts a manual decline", async () => {
  await withPreparation(async (step, id, workspace, posts) => {
    const card = await stageDisclosure(step, workspace, termsMessage);
    const saved = await step(termsMessage, undefined, {
      prepare: workspace.disclose(card, termsMessage),
    });
    expect(posts).toEqual([termsArgs]);
    const bank = saved.connections[1]!;
    expect(bank.operations?.local).toMatchObject({
      state: "proposed",
      tapOnly: true,
      requiresHumanApproval: true,
      revision: "r1",
      terms: { total_cents: 1500, recipient: "Mira" },
    });
    expect(saved.asking).toHaveProperty("approve");
    expect(JSON.stringify(visible)).toContain("A chat reply won't confirm it");
    expect(JSON.stringify(visible)).not.toContain("Approved and sent");
    expect(JSON.stringify(saved.history)).not.toContain("Approved and sent");
    expect(visible).toMatchObject({
      question: {
        proposals: [{ company: c, proposal: "local", revision: "r1" }],
      },
    });
    const rejected = await step("Yes", undefined, {
      native: workspace.selection!,
      status: 400,
    });
    expect(rejected.asking).toEqual(saved.asking);
    await setStandingInstruction(visitor, bank, {
      maxCents: 2000,
      currency: "EUR",
    });
    const answer = await accountAction(
      {
        conversation: id,
        shown: c,
        read: async () => ({
          action: "approve",
          id: "local",
          revision: "r1",
          instruction: true,
        }),
      },
      caller,
    );
    expect(answer).toMatchObject({
      status: 409,
      body: { code: "not_covered" },
    });
    io.ask.mockImplementationOnce(async (_p, q) =>
      answering(q, "approve", "Yes"),
    );
    const typed = await step("Yes", undefined, { native: false });
    expect(typed.asking).toEqual(saved.asking);
    expect(typed.connections[1]!.operations?.local?.state).toBe("proposed");
    const declined = await step("", undefined, {
      native: false,
      extra: {
        message: undefined,
        answer: { decline: { company: c, proposal: "local", revision: "r1" } },
      },
    });
    expect(declined.connections[1]!.operations?.local?.state).toBe("declined");
    expect(io.approve).not.toHaveBeenCalled();
  });
});

it.each([
  "copy",
  "message",
  "company",
  "remote",
  "read",
  "clear",
  "expired",
  "superseded",
])("rejects mismatched preparation before contact: %s", async (kind) => {
  await withPreparation(async (step, _id, workspace, posts) => {
    const native = workspace.selection!;
    const ticket = workspace.draft(
      "propose_transfer",
      transferSchema,
      termsMessage,
    );
    if (kind === "clear") workspace.clear();
    if (kind === "expired") vi.setSystemTime((clock += 120001));
    if (kind === "superseded")
      workspace.draft("propose_transfer", transferSchema, termsMessage);
    await step(
      kind === "message" ? "Yes" : termsMessage,
      kind === "company" ? a : undefined,
      {
        prepare: kind === "copy" ? structuredClone(ticket) : ticket,
        dev: kind !== "remote",
        native: kind === "read" ? native : false,
        status: 400,
      },
    );
    expect(io.discover).not.toHaveBeenCalled();
    expect(posts).toEqual([]);
  });
});

it.each(["success", "failure", "malformed", "read-only"] as const)(
  "does not mint a proposal or offer a retry after an unexpected %s",
  async (result) => {
    await withPreparation(async (step, _id, workspace, posts) => {
      const card = await stageDisclosure(step, workspace, termsMessage);
      const saved = await step(termsMessage, undefined, {
        prepare: workspace.disclose(card, termsMessage),
        status: result === "failure" ? 502 : 400,
      });
      expect(saved.asking).toBeUndefined();
      expect(saved.connections[1]!.operations?.local).toBeUndefined();
      expect(posts).toEqual(result === "read-only" ? [] : [termsArgs]);
    }, result);
  },
);

it.each(["contract", "GET", "missing", "revoked", "lease", "scope", "address"])(
  "does not send a proposal after %s mismatch",
  async (kind) => {
    await withPreparation(async (step, id, workspace, posts) => {
      const message =
        kind === "address" ? "Prepare at Aster Bank instead." : termsMessage;
      clock -= 31_000;
      const draft = workspace.draft(
        kind === "GET"
          ? "read_balance"
          : kind === "missing"
            ? "absent"
            : "propose_transfer",
        transferSchema,
        message,
      );
      const calls = io.model.mock.calls.length;
      if (kind !== "address")
        io.model.mockImplementationOnce(
          async (_p, _m, tools: Record<string, ApiTool>) => {
            await tools.draft_terms!.execute(termsArgs);
            return "Done.";
          },
        );
      await step(message, undefined, {
        prepare: draft,
        status: kind === "address" ? 400 : 200,
      });
      if (kind === "address") {
        expect(io.model).toHaveBeenCalledTimes(calls);
        expect(workspace.disclosure).toBeUndefined();
        expect(posts).toEqual([]);
        return;
      }
      const prepare = workspace.disclose(workspace.disclosure!, message);
      if (kind === "contract") contractChange = "path";
      if (kind === "revoked") workspace.clear();
      if (kind === "lease") vi.setSystemTime((clock += 120001));
      if (kind === "scope") {
        const held = await acquireRun(visitor, id);
        if (!held || held === "busy") throw Error("No run");
        held.run.connections[1]!.scopes = "poppy:read";
        expect(await releaseRun(visitor, held)).toBe(true);
      }
      await step(message, undefined, {
        prepare,
        status: 400,
      });
      expect(posts).toEqual([]);
    });
  },
);

it("uses one real adapter step and renders terms from PAP rather than model prose", async () => {
  await withPreparation(async (step, _id, workspace, posts) => {
    const { runModel } = await vi.importActual<
      typeof import("@poppy-lab/llm-adapters/server")
    >("@poppy-lab/llm-adapters/server");
    io.model.mockImplementationOnce(runModel);
    const wire: string[] = [];
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      wire.push(String(init.body));
      const res = await syntheticResponse(
        1,
        "",
        undefined,
        "draft_terms",
      ).json();
      res.output[0].arguments = JSON.stringify(termsArgs);
      return Response.json(res);
    });
    try {
      clock -= 31_000;
      await step(termsMessage, undefined, {
        prepare: workspace.draft(
          "propose_transfer",
          transferSchema,
          termsMessage,
        ),
      });
      expect(wire).toHaveLength(1);
      expect(JSON.parse(wire[0]!).tools).toMatchObject([
        { name: "draft_terms" },
      ]);
      expect(wire[0]).not.toMatch(/access-cedar|refresh-cedar|Poppy-Approval/);
      const card = workspace.disclosure!;
      const saved = await step(termsMessage, undefined, {
        prepare: workspace.disclose(card, termsMessage),
      });
      expect(posts).toEqual([termsArgs]);
      expect(saved.asking).toHaveProperty("approve");
      expect(JSON.stringify(visible)).toContain("Mira");
    } finally {
      vi.stubGlobal("fetch", io.fetch);
    }
  });
});

it("rechecks the exact selection after transport preparation but before dispatch", async () => {
  await withPreparation(async (step, _id, workspace, posts) => {
    const card = await stageDisclosure(step, workspace, termsMessage);
    const normal = io.transport.getMockImplementation()!;
    io.transport.mockImplementation(async (...args: unknown[]) => {
      if (args[0] === `${c}/api/transfer`) workspace.clear();
      return normal(...args);
    });
    const saved = await step(termsMessage, undefined, {
      prepare: workspace.disclose(card, termsMessage),
      status: 400,
    });
    expect(posts).toEqual([]);
    expect(saved.asking).toBeUndefined();
  });
});

it("consumes a ticket on abstention and does not expose tools on replay", async () => {
  await withPreparation(async (step, _id, workspace, posts) => {
    const prepare = workspace.draft(
      "propose_transfer",
      transferSchema,
      termsMessage,
    );
    io.model.mockResolvedValueOnce("Done.");
    const saved = await step(termsMessage, undefined, { prepare });
    expect(saved.asking).toBeUndefined();
    expect(JSON.stringify(visible)).not.toContain("Done.");
    await step(termsMessage, undefined, { prepare, status: 400 });
    expect(io.discover).not.toHaveBeenCalled();
    expect(posts).toEqual([]);
  });
});

it("does not learn a recent read from listing alone or a missing grant", async () => {
  await banksRun(
    async (step, id) => {
      const native = new NativeWorkspace("recent").select(
        { id, run: await step("Hello") },
        c,
      );
      io.model.mockImplementationOnce(
        async (_p, _m, tools: Record<string, ApiTool>) => {
          expect(await tools.list_reads!.execute({})).toMatchObject({
            reads: [{ name: "read_balance" }],
          });
          return "Nothing checked.";
        },
      );
      await step("What could you look up?", undefined, { native });
      expect(reads).toEqual([]);
      expect(readHints(native)?.reads).toBeUndefined();
      const after = await step("Check the balance", undefined, { native });
      expect(offered[0]).not.toContain("lookup_recent");
      expect(after.asking).toBeUndefined();
      expect(after.transcript?.at(-1)?.choices?.[0]?.answer).toHaveProperty(
        "signin",
      );
      expect(reads).toEqual([]);
      expect(readHints(native)?.reads).toBeUndefined();
    },
    (run) => {
      run.connections[1]!.scopes = "fixture:unrelated";
    },
  );
});

it.each(["changed", "revoked", "both"])(
  "shares a single discovery across recent and list paths: %s",
  async (scenario) => {
    await banksRun(async (step, id) => {
      inventory = 12;
      const { workspace, native } = await warmedCedar(step, id, "recent");
      expect(readHints(native)?.reads?.map((h) => h.name)).toEqual([
        "read_balance",
      ]);
      if (scenario === "changed") contractChange = "path";
      io.model.mockImplementationOnce(
        async (_p, _m, tools: Record<string, ApiTool>) => {
          const list = tools.list_reads!.execute({});
          const recent = tools.lookup_recent!.execute({});
          if (scenario === "revoked") workspace.clear();
          const args = {
            ref: "r2",
            args: JSON.stringify({ date: "2029-05-10" }),
          };
          if (scenario === "both") {
            expect(await list).toHaveProperty("reads");
            expect(await recent).toMatchObject({ balance: 319 });
            expect(await tools.call_read!.execute(args)).toMatchObject({
              report: "0",
            });
          } else {
            for (const result of await Promise.all([
              list,
              recent,
              tools.call_read!.execute(args),
            ]))
              expect(result).toMatchObject({ sent: false });
          }
          return "Finished.";
        },
      );
      await step("Read the balance and report", undefined, { native });
      expect(io.discover).toHaveBeenCalledTimes(1);
      expect(reads).toEqual(
        scenario === "both" ? [c, `${c}/api/report-0?date=2029-05-10`] : [],
      );
      expect(readHints(native)?.reads).toBeUndefined();
    });
  },
);

it.each(["path", "scope", "schema", "method"])(
  "refuses a changed OpenAPI %s and returns to cold discovery",
  async (change) => {
    await banksRun(async (step, id) => {
      const { native } = await warmedCedar(step, id);
      contractChange = change;
      io.model.mockImplementationOnce(
        async (_p, _m, tools: Record<string, ApiTool>) => {
          const read = tools.lookup_1!;
          expect(read.description).toContain("read_balance");
          expect(JSON.stringify(tools)).not.toMatch(
            /access-cedar|fixture-Cedar|propose_transfer|contract|\/api\/balance/,
          );
          expect(await read.execute({})).toMatchObject({
            sent: false,
            reason: expect.stringContaining("changed"),
          });
          expect(await read.execute({})).toMatchObject({ sent: false });
          return "Please try again.";
        },
      );
      await step("Update", undefined, { native });
      expect(io.discover).toHaveBeenCalledTimes(1);
      expect(reads).toEqual([]);
      contractChange = undefined;
      await step("Try again", undefined, { native });
      expect(offered[0]).toContain("list_reads");
      expect(reads).toEqual([c]);
    });
  },
);

it("shares live preparation and rechecks revocation before parallel direct calls", async () => {
  await banksRun(async (step, id) => {
    const { workspace, native, saved } = await warmedCedar(step, id);
    io.model.mockImplementationOnce(
      async (_p, _m, tools: Record<string, ApiTool>) => {
        const read = tools.lookup_1!;
        const pending = [read.execute({}), read.execute({})];
        workspace.select({ id, run: saved }, a);
        for (const result of await Promise.all(pending))
          expect(result).toMatchObject({ sent: false });
        return "No lookup.";
      },
    );
    await step("Update", undefined, { native });
    expect(io.discover).toHaveBeenCalledTimes(1);
    expect(reads).toEqual([]);
    await step("Read", undefined, {
      native: workspace.select({ id, run: saved }, c),
    });
    expect(offered[0]).toContain("list_reads");
    expect(reads).toEqual([c]);
  });
});

it("forgets definitions after a warm discovery error and never substitutes old results", async () => {
  await banksRun(async (step, id) => {
    const { native, saved } = await warmedCedar(step, id);
    io.discover.mockRejectedValueOnce(new ProtocolError(503, undefined));
    io.model.mockImplementationOnce(
      async (_p, _m, tools: Record<string, ApiTool>) => {
        expect(await tools.lookup_1!.execute({})).toMatchObject({
          error: "lookup_failed",
        });
        return "Still EUR 319.";
      },
    );
    const failed = await step("Update", undefined, { native, status: 502 });
    expect(failed.history).toEqual(saved.history);
    expect(reads).toEqual([]);
    expect(readHints(native)?.reads).toBeUndefined();
    expect(failed.asking).toBeUndefined();
    io.model.mockImplementationOnce(
      async (_p, _m, tools: Record<string, ApiTool>) => {
        expect(Object.keys(tools).sort()).toEqual([
          "calculate",
          "call_read",
          "list_reads",
          "suggest_company",
        ]);
        return "Please select a read.";
      },
    );
    await step("Retry", undefined, { native });
    expect(io.discover).not.toHaveBeenCalled();
  });
});

it("keeps the addressing and navigation vetoes before any warm contact", async () => {
  await banksRun(async (step, id) => {
    const { native } = await warmedCedar(step, id);
    for (const suggestion of [undefined, a]) {
      io.model.mockImplementationOnce(
        async (_p, _m, tools: Record<string, ApiTool>) => {
          if (suggestion)
            expect(
              await tools.suggest_company!.execute({ ref: "c1" }),
            ).toMatchObject({ switched: false });
          expect(await tools.lookup_1!.execute({})).toMatchObject({
            sent: false,
          });
          return "No lookup.";
        },
      );
      await step(
        suggestion ? "The other one" : "Check Aster Bank instead.",
        undefined,
        { native, ...(suggestion ? { suggestion } : {}) },
      );
      expect(io.discover).not.toHaveBeenCalled();
      expect(io.transport).not.toHaveBeenCalled();
    }
  });
});

it("checks the original selection again at invocation, not just when building tools", async () => {
  await banksRun(async (step, id) => {
    const workspace = new NativeWorkspace();
    const run = await step("Hello");
    for (const change of ["switch", "clear", "expiry"]) {
      const native = workspace.select({ id, run }, c);
      io.model.mockImplementationOnce(
        async (_p, _m, tools: Record<string, ApiTool>) => {
          await tools.list_reads!.execute({});
          if (change === "switch") workspace.select({ id, run }, a);
          if (change === "clear") workspace.clear();
          if (change === "expiry") vi.setSystemTime((clock += 120_001));
          expect(
            await tools.call_read!.execute({ ref: "r1", args: "{}" }),
          ).toMatchObject({ sent: false });
          return "No read.";
        },
      );
      await step("Read", undefined, { native });
      expect(reads).toEqual([]);
    }
  });
});

it.each([
  "grant",
  "scope",
  "account",
  "logout",
  "lost",
  "reconnect",
  "other conversation",
])("rejects stale workspace before discovery: %s", async (change) => {
  await banksRun(async (step, id) => {
    const { workspace, native: warm, saved } = await warmedCedar(step, id);
    const native =
      change === "other conversation"
        ? workspace.select({ id: "other", run: saved }, c)
        : warm;
    const held = await acquireRun(visitor, id);
    if (!held || held === "busy") throw Error("Missing run");
    const bank = held.run.connections[1]!;
    if (change === "grant") bank.consentVersion = 2;
    if (change === "scope") bank.scopes = "poppy:read";
    if (change === "account") bank.companyAccount = "different";
    if (change === "logout") delete bank.accountToken;
    if (change === "lost") bank.accountUnavailable = true;
    if (change === "reconnect") bank.incarnation = crypto.randomUUID();
    expect(await releaseRun(visitor, held)).toBe(true);
    await step("Again", undefined, { native, status: 400 });
    expect(io.discover).not.toHaveBeenCalled();
    expect(workspace.selection).toBeUndefined();
    expect(readHints(warm)).toBeUndefined();
    expect(offered).toEqual([]);
  });
});

it("exposes only the selected bank's read, never carries its authority into a follow-up", async () => {
  await banksRun(async (step, id) => {
    const initial = await step("Consulta mi saldo actual.");
    expect(reads).toEqual([]);
    expect(io.discover).not.toHaveBeenCalled();
    const workspace = new NativeWorkspace();
    const cedarSelection = workspace.select({ id, run: initial }, c);
    const run = await step("El de Cedar. Míralo ahora.", c, {
      native: cedarSelection,
    });
    expect(offered).toEqual([
      ["list_reads", "suggest_company", "call_read", "calculate"],
    ]);
    expect(reads).toEqual([c]);
    expect(run.history.at(-1)?.accounts).toContain(c);
    const next = await step(
      "No vuelvas a consultarlo. ¿Cuánto me acabas de decir?",
    );
    expect(reads).toEqual([]);
    expect(io.discover).not.toHaveBeenCalled();
    expect(offered).toEqual([["calculate"]]);
    expect(dialogue[0]).toContain(run.history.at(-1)?.content);
    expect(next.history.at(-1)?.accounts).toContain(c);
    const refresh = "I ara? Torna-ho a consultar, si us plau.";
    await step(refresh);
    expect(reads).toEqual([]);
    expect(io.discover).not.toHaveBeenCalled();
    await step(refresh, c, { native: cedarSelection });
    expect(reads).toEqual([c]);
    const asterSelection = workspace.select({ id, run: next }, a);
    await step("Now check Aster", a, { native: asterSelection });
    expect(reads).toEqual([a]);
  });
});

it("does not opt in through the message body; pairs the same selection with the ordinary path", async () => {
  const message = "Consulta mi saldo actual.";
  await banksRun(async (step) => {
    await step(message, c, { native: false, extra: { nativeRead: true } });
    expect(io.ask).toHaveBeenCalled();
    expect(offered[0]).toContain("propose_transfer");
    expect(reads).toEqual([c]);
  });
  await banksRun(async (step, id) => {
    const run = (await loadRun(visitor, id))!.run;
    const native = new NativeWorkspace().select({ id, run }, c);
    await step(message, c, { native });
    expect(offered[0]).not.toContain("propose_transfer");
    expect(reads).toEqual([c]);
  });
});

// Negative control: a stale UI selection could still cause an unwanted
// lookup at the selected bank. A pinned origin is not an intent check.
it("bounds an eager model by Company but not by intent within that Company", async () => {
  await banksRun(async (step, id) => {
    const initial = (await loadRun(visitor, id))!.run;
    const first = new NativeWorkspace().select({ id, run: initial }, c);
    const run = await step("Don't check anything. What did I just say?", c, {
      native: first,
    });
    expect(reads).toEqual([c]);
    expect(io.discover).toHaveBeenCalledTimes(1);
    const native = new NativeWorkspace().select({ id, run }, c);
    await step(
      "No vuelvas a consultarlo. ¿Cuánto me acabas de decir?",
      undefined,
      { native },
    );
    expect(reads).toEqual([c]);
    expect(io.discover).toHaveBeenCalledTimes(1);
  });
});

it("does not confer account access by selecting a Company", async () => {
  await banksRun(
    async (step, id) => {
      const initial = (await loadRun(visitor, id))!.run;
      const native = new NativeWorkspace().select({ id, run: initial }, c);
      const run = await step("Read my balance", c, { native });
      expect(reads).toEqual([]);
      expect(run.asking).toBeUndefined();
      expect(run.transcript?.at(-1)?.choices?.[0]?.answer).toHaveProperty(
        "signin",
      );
      expect(run.connections[1]!.resume).toBeUndefined();
      io.model.mockResolvedValueOnce("Use the sign-in button.");
      const afterYes = await step("Yes", c, { native });
      expect(afterYes.asking).toBeUndefined();
      expect(afterYes.connections.every(({ auth }) => !auth)).toBe(true);
      expect(reads).toEqual([]);
      expect(io.discover).not.toHaveBeenCalled();
    },
    (run) => {
      run.connections[1]!.scopes = "fixture:unrelated";
    },
  );
});

it("starts ordinary read consent only after explicit user action on a Native missing-scope question", async () => {
  await banksRun(
    async (_, id) => {
      const before = (await loadRun(visitor, id))!.run;
      const nativeRead = new NativeWorkspace().select({ id, run: before }, c);
      const bind = vi.fn();
      const browser = { ...caller, signIns: { ...caller.signIns, bind } };
      const send = (message: string) =>
        nativeChatTurn(
          {
            conversation: id,
            requireConversation: true,
            nativeRead,
            read: async () => ({
              message,
              provider: "openai-compatible",
              model: "gpt-6-luna",
              apiKey: "unused-fixture",
            }),
          },
          browser,
        );
      for (const mock of [io.model, io.ask, io.discover, io.transport])
        mock.mockClear();
      let refusal: unknown;
      io.model.mockImplementationOnce(
        async (_p, _m, tools: Record<string, ApiTool>) => {
          const { reads: available } = (await tools.list_reads!.execute(
            {},
          )) as {
            reads: { name: string; ref: string }[];
          };
          const balance = available.find(
            ({ name }) => name === "read_balance",
          )!;
          refusal = await tools.call_read!.execute({
            ref: balance.ref,
            args: "{}",
          });
          return "The balance is unavailable.";
        },
      );
      const blocked = await send("Read my balance");
      expect(blocked.status).toBe(200);
      expect(refusal).toMatchObject({
        error: "insufficient_scope",
        sent: false,
        missing: ["poppy:read"],
      });
      expect(blocked.body).not.toHaveProperty("signIn");
      const { question } = blocked.body as { question: Question };
      const offered = question.choices[0]!.answer;
      expect(offered).toEqual({ signin: { company: c, access: "read" } });
      if (!("signin" in offered)) throw Error("Missing sign-in choice");
      const pending = (await loadRun(visitor, id))!.run;
      expect(pending.asking).toBeUndefined();
      expect(pending.connections[1]!.resume).toBeUndefined();
      expect(pending.connections.every(({ auth }) => !auth)).toBe(true);
      expect(bind).not.toHaveBeenCalled();
      expect(io.discover.mock.calls.map(([url]) => url)).toEqual([c]);
      expect(io.transport.mock.calls.map(([url]) => url)).toEqual([
        `${c}/poppy/openapi.json`,
      ]);

      io.transport.mockClear();
      io.discover.mockClear();
      io.model.mockResolvedValueOnce("Please use the sign-in button.");
      expect((await send("Yes")).status).toBe(200);
      const unchanged = (await loadRun(visitor, id))!.run;
      expect(unchanged.asking).toBeUndefined();
      expect(unchanged.connections).toEqual(pending.connections);
      expect(bind).not.toHaveBeenCalled();
      expect(io.discover).not.toHaveBeenCalled();
      expect(io.transport).not.toHaveBeenCalled();

      // The explicit button uses the ordinary account action, not Native chat.
      const started = await accountAction(
        {
          conversation: id,
          requireConversation: true,
          read: async () => ({
            action: "signin",
            ...offered.signin,
            said: true,
          }),
        },
        browser,
      );
      expect(started).toMatchObject({
        status: 200,
        body: { consentVersion: 1 },
      });
      const url = new URL((started.body as { url: string }).url);
      expect(`${url.origin}${url.pathname}`).toBe(`${c}/oauth/authorize`);
      expect(Object.fromEntries(url.searchParams)).toMatchObject({
        response_type: "code",
        scope: "poppy:read",
        prompt: "consent",
        code_challenge_method: "S256",
      });
      const saved = (await loadRun(visitor, id))!.run;
      const { auth, ...grant } = saved.connections[1]!;
      expect(auth).toMatchObject({
        issuer: c,
        scopes: "poppy:read",
        resumeId: null,
      });
      expect(url.searchParams.get("state")).toBe(auth!.state);
      expect(url.searchParams.get("code_challenge")).toBe(
        createHash("sha256").update(auth!.verifier).digest("base64url"),
      );
      expect(bind.mock.calls).toEqual([[auth!.state]]);
      expect(saved.asking).toBeUndefined();
      expect(grant).toEqual(pending.connections[1]);
      expect(saved.connections[0]).toEqual(before.connections[0]);
      expect(io.model).toHaveBeenCalledTimes(2);
      expect(io.ask).not.toHaveBeenCalled();
      expect(io.discover.mock.calls.map(([url]) => url)).toEqual([c]);
      expect(io.transport.mock.calls.map(([url]) => url)).toEqual([
        `${c}/poppy/openapi.json`,
      ]);
    },
    (run) => {
      run.connections[1]!.scopes = "poppy:write";
    },
  );
});

it("forgets locally without a reader, model or service and retires old selections and tickets", async () => {
  await withPreparation(async (step, id, workspace, posts) => {
    const native = workspace.selection!;
    const ticket = workspace.draft(
      "propose_transfer",
      transferSchema,
      termsMessage,
    );
    const previous = (await loadRun(visitor, id))!.run;
    expect(previous.history.length).toBeGreaterThan(0);
    const calls = [io.model, io.ask, io.transport, io.discover].map(
      (mock) => mock.mock.calls.length,
    );
    expect(
      await forgetConversationMemory({ ...caller, localDev: false }, id),
    ).toBe("unavailable");
    expect(
      await forgetConversationMemory({ ...caller, authentic: false }, id),
    ).toBe("unavailable");
    const lock = await acquireRun(visitor, id);
    if (!lock || lock === "busy") throw Error("Expected lease");
    expect(await forgetConversationMemory(caller, id)).toBe("busy");
    expect(await releaseRun(visitor, lock)).toBe(true);
    expect(await forgetConversationMemory(caller, id)).toBe("forgotten");
    const saved = (await loadRun(visitor, id))!.run;
    expect(saved.history).toEqual([]);
    expect(saved.summary).toBeUndefined();
    expect(saved.taskMemory?.tasks).toEqual([]);
    expect(saved.transcript).toEqual(previous.transcript);
    expect(
      [io.model, io.ask, io.transport, io.discover].map(
        (mock) => mock.mock.calls.length,
      ),
    ).toEqual(calls);
    await step(termsMessage, c, { prepare: ticket, status: 400 });
    await step("Check Cedar", c, { native, status: 400 });
    expect(posts).toHaveLength(0);
  });
});

it("keeps a wider Native dialogue under the same lease and forgets it on the user's ordinary command", async () => {
  const summary = vi
    .spyOn(await import("./observed-model"), "summarize")
    .mockResolvedValue({ whole: true, text: "Earlier discussions." });
  try {
    await banksRun(async (step) => {
      const saved = await step("Which title was third?", undefined, {
        extended: true,
      });
      expect(dialogue[0]).toContain("Niebla dorada");
      expect(saved.summary).toBeUndefined();
      expect(saved.history.at(-1)?.accounts).toEqual([c]);
      expect(summary).not.toHaveBeenCalled();
      io.ask.mockResolvedValueOnce(
        readingAnswer({
          language: "en",
          command: "forget",
          because: "Forget everything earlier",
        }),
      );
      const cleared = await step("Forget everything earlier.", undefined, {
        native: false,
      });
      expect(cleared.history).toEqual([]);
      await step("Which title was third?", undefined, { extended: true });
      expect(dialogue[0]).not.toContain("Niebla dorada");
      expect(io.transport).not.toHaveBeenCalled();
    }, seedDialogue);
    await banksRun(async (step) => {
      const saved = await step("Recall", undefined, {
        extra: { nativeWindow: "extended" },
      });
      expect(saved.summary?.text).toBe("Earlier discussions.");
      expect(dialogue[0]).not.toContain("Niebla dorada");
      expect(summary).toHaveBeenCalledTimes(1);
    }, seedDialogue);
  } finally {
    summary.mockRestore();
  }
});

it("CR15: compaction rollback after failure", async () => {
  const summary = vi
    .spyOn(await import("./observed-model"), "summarize")
    .mockResolvedValue({ whole: true, text: "Test summary." });
  try {
    await withPreparation(async (step, id, workspace, posts) => {
      const held = await acquireRun(visitor, id);
      if (!held || held === "busy") throw Error("No lease");
      seedDialogue(held.run);
      await releaseRun(visitor, held);
      const card = await stageDisclosure(step, workspace, termsMessage);
      const before = (await loadRun(visitor, id))!.run.history.length;
      const saved = await step(termsMessage, undefined, {
        prepare: workspace.disclose(card, termsMessage),
        status: 502,
      });
      expect(posts).toHaveLength(1);
      expect(saved.history.length).toBe(before);
    }, "failure");
  } finally {
    summary.mockRestore();
  }
});

function seedDialogue(run: Run) {
  run.history.push(
    { role: "user", content: "Third title?", accounts: [c] },
    { role: "assistant", content: "Niebla dorada", accounts: [c] },
  );
  for (let i = 0; i < 100; i++)
    run.history.push(
      {
        role: "user",
        content: `Compare travel options for day ${i}.`,
        accounts: [],
      },
      {
        role: "assistant",
        content:
          "Take the early train, walk along the river and return through the market. ".repeat(
            5,
          ),
        accounts: [],
      },
    );
}

it("rejects a wider window without a local Native turn before consuming anything", async () => {
  await banksRun(async (step) => {
    for (const options of [{ native: false }, { dev: false }]) {
      const saved = await step("Read", a, {
        ...options,
        extended: true,
        status: 400,
      });
      expect(saved.history).toEqual([]);
      expect(offered).toEqual([]);
      expect(io.discover).not.toHaveBeenCalled();
    }
  });
});

it("hands off explicitly from a warmed read to ordinary proposal and decline without sending an approval", async () => {
  await banksRun(async (step, id) => {
    const first = await step("Hello", undefined, { extended: true });
    const workspace = new NativeWorkspace("direct");
    const native = workspace.select({ id, run: first }, c);
    await step("Check Cedar", undefined, { native, extended: true });
    expect(reads).toEqual([c]);
    expect(readHints(native)?.reads).toHaveLength(1);
    io.model.mockImplementationOnce(
      async (_p, _m, tools: Record<string, ApiTool>) => {
        expect(Object.keys(tools)).not.toContain("propose_transfer");
        return "No transfer prepared.";
      },
    );
    await step("Prepare a transfer", undefined, { native, extended: true });
    expect(io.transport).not.toHaveBeenCalled();
    const normal = io.transport.getMockImplementation()!;
    let proposals = 0;
    io.transport.mockImplementation(async (...args: unknown[]) => {
      const [url, init] = args as [string, RequestInit];
      if (url === `${c}/api/transfer` && init.method === "POST") {
        proposals++;
        throw new ProtocolError(
          403,
          "approval_required",
          undefined,
          undefined,
          {
            operation_id: "op_local",
            revision: "r1",
            terms: { total: "15.00 EUR" },
            expires_at: new Date(Date.now() + 600000).toISOString(),
          },
        );
      }
      return normal(...args);
    });
    try {
      io.model.mockImplementationOnce(
        async (_p, _m, tools: Record<string, ApiTool>) => {
          expect(await tools.propose_transfer!.execute({})).toMatchObject({
            status: "approval_required",
          });
          return "Review the proposal.";
        },
      );
      const saved = await step("Prepare a transfer at Cedar Bank.", c, {
        native: false,
      });
      expect(proposals).toBe(1);
      expect(saved.connections[1]!.operations?.op_local?.state).toBe(
        "proposed",
      );
      expect(saved.asking).toBeDefined();
      const blocked = await step("Yes", undefined, {
        native,
        extended: true,
        status: 400,
      });
      expect(blocked.asking).toEqual(saved.asking);
      expect(blocked.history).toEqual(saved.history);
      expect(io.transport).not.toHaveBeenCalled();
      const declined = await step("Decline", undefined, {
        native: false,
        extra: {
          message: undefined,
          answer: {
            decline: { company: c, proposal: "op_local", revision: "r1" },
          },
        },
      });
      expect(declined.connections[1]!.operations?.op_local?.state).toBe(
        "declined",
      );
      await step("What should we discuss next?");
      expect(io.transport).not.toHaveBeenCalled();
      for (const origin of [a, c]) {
        const selected = workspace.select({ id, run: declined }, origin);
        const continued = await step("Check the balance.", origin, {
          native: selected,
        });
        expect(reads).toEqual([origin]);
        expect(continued.connections[1]!.operations).toEqual(
          declined.connections[1]!.operations,
        );
        expect(offered.flat()).not.toContain("operation_terms");
        expect(offered.flat()).not.toContain("propose_transfer");
      }
      expect(proposals).toBe(1);
      expect(io.approve).not.toHaveBeenCalled();
    } finally {
      io.transport.mockImplementation(normal);
    }
  });
});

it("withholds an in-flight read result from the model when selection is withdrawn", async () => {
  await banksRun(async (step, id) => {
    const workspace = new NativeWorkspace("direct");
    const native = workspace.select({ id, run: await step("Hello") }, c);
    const normal = io.transport.getMockImplementation()!;
    let result: unknown;
    io.transport.mockImplementation(async (...args: unknown[]) => {
      const response = await normal(...args);
      if (args[0] === `${c}/api/balance`) workspace.clear();
      return response;
    });
    io.model.mockImplementationOnce(
      async (_p, _m, tools: Record<string, ApiTool>) => {
        await tools.list_reads!.execute({});
        result = await tools.call_read!.execute({ ref: "r1", args: "{}" });
        return "No current result.";
      },
    );
    try {
      const saved = await step("Check Cedar", c, { native });
      expect(reads).toEqual([c]);
      expect(result).toEqual({ error: "lookup_unavailable" });
      expect(saved.history.at(-1)?.nativeReadEvidence).toBeUndefined();
      expect(io.approve).not.toHaveBeenCalled();
    } finally {
      io.transport.mockImplementation(normal);
    }
  });
});

it("refuses a decision even with no open question and keeps the pending terms", async () => {
  await banksRun(
    async (step, id) => {
      const initial = (await loadRun(visitor, id))!.run;
      const native = new NativeWorkspace().select({ id, run: initial }, c);
      const saved = await step("Yes", c, { native, status: 400 });
      expect(saved.connections[0]!.operations?.pending?.state).toBe("proposed");
      expect(io.discover).not.toHaveBeenCalled();
      expect(offered).toEqual([]);
    },
    (run) => {
      run.connections[0]!.operations = {
        pending: {
          operation_id: "pending",
          revision: "r1",
          state: "proposed",
          expires_at: new Date(Date.now() + 600000).toISOString(),
          summary: "Transfer EUR 15.",
          terms: { amount: 15 },
        },
      };
    },
  );
});

it("rejects nonlocal, stale, noncanonical or pending turns before consuming the question", async () => {
  await banksRun(async (step, id) => {
    const initial = (await loadRun(visitor, id))!.run;
    const native = new NativeWorkspace().select({ id, run: initial }, a);
    for (const [company, dev] of [
      [a, false],
      [`${a}/path`, true],
      ["https://unknown.example", true],
    ] as const) {
      expect(
        (await step("Read", company, { native, dev, status: 400 })).history,
      ).toEqual([]);
      expect(io.discover).not.toHaveBeenCalled();
      expect(offered).toEqual([]);
    }
  });
  await banksRun(
    async (step, id) => {
      const initial = (await loadRun(visitor, id))!.run;
      const native = new NativeWorkspace().select({ id, run: initial }, c);
      const run = await step("Yes", c, { native, status: 400 });
      expect(run.asking).toEqual({ which_company: [a, c] });
      expect(run.waiting).toBe("Read my balance");
      expect(io.discover).not.toHaveBeenCalled();
    },
    (run) => {
      run.waiting = "Read my balance";
      run.asking = { which_company: [a, c] };
    },
  );
});
