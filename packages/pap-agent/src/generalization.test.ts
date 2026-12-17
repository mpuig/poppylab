import { writeFileSync } from "node:fs";
import { createIdentity, type ApiTool } from "@poppy-lab/pap-client";
import { afterEach, expect, it, vi } from "vitest";
import { accountAction } from "./account";
import { chatTurn } from "./chat";
import { connected } from "./company-fixture";
import {
  groups,
  proposal,
  readCanary,
  services,
  type Service,
} from "./generalization-fixture";
import { nativeChatTurn } from "./native-entry";
import type { NativeInput } from "./native-admission";
import { NativeWorkspace } from "./native-workspace";
import { isReading, readingAnswer } from "./reading-fixture";
import { isRouting, routingAnswer } from "./routing-fixture";
import { isLanguage } from "./language";
import { runWithAgentRuntime } from "./runtime-config";
import { createRun, loadRun, memoryBackend, releaseRun } from "./runs";
import type { Caller } from "./web";

const io = vi.hoisted(() => ({
  question: vi.fn(),
  answer: vi.fn(),
  summary: vi.fn(),
  protocol: vi.fn(),
  discover: vi.fn(),
  fetch: vi.fn(),
  approval: vi.fn(),
}));
vi.mock("@poppy-lab/llm-adapters/server", async (original) => ({
  ...(await original<typeof import("@poppy-lab/llm-adapters/server")>()),
  askModel: io.question,
  runModel: io.answer,
  summarize: io.summary,
}));
vi.mock("@poppy-lab/pap-client", async (original) => ({
  ...(await original<typeof import("@poppy-lab/pap-client")>()),
  protocolRequest: io.protocol,
  discoverCompany: io.discover,
}));
vi.mock("./runtime", async (original) => ({
  ...(await original<typeof import("./runtime")>()),
  sendApproval: io.approval,
}));

const visitor = "generalization_fixture";
const caller: Caller = {
  authentic: true,
  localDev: true,
  origin: "http://localhost:3000",
  ip: "127.0.0.1",
  user: () => visitor,
  signIns: { holds: () => false, bind: () => {}, release: () => {} },
};
const describeApi = (service: Service) => ({
  servers: [{ url: service.origin }],
  paths: {
    [service.path]: {
      get: { operationId: service.tool, "x-poppy-scopes": ["poppy:read"] },
    },
    [proposal.path]: {
      post: {
        operationId: proposal.operation,
        "x-poppy-scopes": ["poppy:write"],
        "x-poppy-proposal": true,
        requestBody: {
          required: true,
          content: { "application/json": { schema: proposal.schema } },
        },
        responses: { 403: { description: "Approval required" } },
      },
    },
  },
});

type Contact = {
  service: Service["sector"];
  kind: "discovery" | "resource" | "contract" | "read" | "revocation";
};
type TurnReport = {
  id: string;
  status: number;
  fixtureLanguage: string | null;
  contacts: Contact[];
  stages: string[];
  invocations: string[];
  offered: string[][];
  active: string[][];
  suspended: string[][];
  question: string[];
};
type Plan = {
  id: string;
  message: string;
  language?: string;
  // Model script and observed-contact oracle are separate inputs.
  route?: Service[];
  invoke?: string[];
  reads?: Service[];
  revoke?: Service;
  native?: Pick<NativeInput, "nativeRead" | "nativePrepare">;
  status?: number;
};

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it("replays generalization invariants through persisted chat, account and native admission", async () => {
  vi.stubEnv("TYPESAFE_API_KEY", "");
  vi.stubEnv("OPENAI_API_KEY", "");
  vi.stubEnv("NEXT_TELEMETRY_DISABLED", "1");
  vi.useFakeTimers({ toFake: ["Date"] });
  let clock = Date.UTC(2031, 0, 1);
  vi.setSystemTime(clock);
  const identity = await createIdentity();
  const forbidden: string[] = [];
  const deny = (boundary: string): never => {
    forbidden.push(boundary);
    throw Error(`Unexpected offline boundary: ${boundary}`);
  };
  vi.stubGlobal(
    "fetch",
    io.fetch.mockImplementation(() => deny("fetch")),
  );
  io.summary.mockImplementation(() => deny("summary"));
  io.approval.mockImplementation(() => deny("approval"));

  async function session(participants: Service[]) {
    const held = await createRun(visitor);
    held.run.connections = participants.map((s) => ({
      ...connected(s.origin, s.name, "poppy:read poppy:write"),
      incarnation: crypto.randomUUID(),
      consentVersion: 1,
      companyAccount: `synthetic-${s.name}`,
      dpop: identity.privateKey,
      visitor,
    }));
    expect(await releaseRun(visitor, held)).toBe(true);
    const workspace = new NativeWorkspace("direct");
    const turns: TurnReport[] = [];
    const saved = async () => {
      const loaded = await loadRun(visitor, held.id);
      if (!loaded || loaded.run.busy)
        throw Error("Missing committed conversation");
      return loaded.run;
    };
    async function step(plan: Plan) {
      vi.setSystemTime((clock += 15_000));
      const contacts: Contact[] = [];
      const stages: string[] = [];
      const invocations: string[] = [];
      const offered: string[][] = [];
      const results: unknown[] = [];
      const routingInputs: unknown[] = [];
      const lookup = (origin: string) =>
        participants.find((s) => s.origin === origin) ??
        deny("unlisted origin");
      const note = (s: Service, kind: Contact["kind"]) =>
        contacts.push({ service: s.sector, kind });
      io.discover.mockImplementation(async (url: string) => {
        const s = lookup(url);
        note(s, "discovery");
        return connected(s.origin, s.name).company;
      });
      io.protocol.mockImplementation(
        async (
          url: string,
          init?: RequestInit,
          _allowed?: unknown,
          dpop?: { token?: string },
        ) => {
          const u = new URL(url);
          const s = lookup(u.origin);
          if (u.search || u.hash || u.username || u.password)
            return deny("unexpected URL shape");
          if ((init?.method ?? "GET") === "GET") {
            if (u.pathname === "/.well-known/oauth-protected-resource") {
              note(s, "resource");
              return { resource: u.origin, authorization_servers: [u.origin] };
            }
            if (u.pathname === "/poppy/openapi.json") {
              note(s, "contract");
              return describeApi(s);
            }
            if (u.pathname === s.path) {
              note(s, "read");
              if (dpop?.token !== `access-${u.host}`)
                return deny("incorrect read credential");
              return { value: readCanary(s) };
            }
          }
          if (init?.method === "POST" && u.pathname === "/oauth/revoke") {
            note(s, "revocation");
            if (
              new URLSearchParams(String(init.body)).get("token") !==
              `refresh-${u.host}`
            )
              return deny("incorrect revocation credential");
            return undefined;
          }
          return deny("unexpected protocol method/path");
        },
      );
      io.question.mockImplementation(
        async (_provider, question: { system: string; prompt: string }) => {
          const input = JSON.parse(question.prompt) as { message: string };
          if (input.message !== plan.message)
            return deny("unexpected question input");
          // Match the runtime request envelope, not the utterance or sector.
          if (isReading(question)) {
            stages.push("reading");
            return readingAnswer({
              kind: "request",
              language: isLanguage(plan.language)
                ? plan.language
                : plan.language
                  ? "other"
                  : null,
            });
          }
          if (isRouting(question) && plan.route !== undefined) {
            stages.push("routing");
            routingInputs.push(input);
            return routingAnswer(plan.route.map((s) => s.origin));
          }
          return deny("unscripted model question");
        },
      );
      io.answer.mockImplementation(
        async (
          _provider,
          _messages: unknown,
          tools: Record<string, ApiTool>,
        ) => {
          stages.push("answer");
          offered.push(Object.keys(tools).sort());
          if (!plan.invoke) return deny("unscripted answer call");
          for (const name of plan.invoke) {
            if (!Object.hasOwn(tools, name))
              return deny(
                `missing scripted tool: ${name}; offered ${Object.keys(tools).join(",")}`,
              );
            invocations.push(name);
            results.push(
              await tools[name]!.execute(
                name === "draft_terms"
                  ? proposal.payload
                  : name === "call_read"
                    ? { ref: "r1", args: "{}" }
                    : {},
              ),
            );
          }
          return "Synthetic response.";
        },
      );
      const input = {
        conversation: held.id,
        requireConversation: true,
        ...plan.native,
        read: async () => ({
          message: plan.message,
          companies: true,
          provider: "openai-compatible",
          apiKey: "synthetic-model-key",
        }),
      };
      const reply = plan.revoke
        ? await accountAction(
            {
              conversation: held.id,
              shown: plan.revoke.origin,
              read: async () => ({ action: "signout" }),
            },
            caller,
          )
        : await (plan.native ? nativeChatTurn : chatTurn)(input, caller);
      const run = await saved();
      expect(forbidden, plan.id).toEqual([]);
      expect(reply.status, plan.id).toBe(plan.status ?? 200);
      expect(invocations, plan.id).toEqual(plan.invoke ?? []);
      expect(
        contacts.filter((c) => c.kind === "read").map((c) => c.service),
        plan.id,
      ).toEqual((plan.reads ?? []).map((s) => s.sector));
      expect(
        contacts.filter((c) => c.kind === "revocation").map((c) => c.service),
        plan.id,
      ).toEqual(plan.revoke ? [plan.revoke.sector] : []);
      const readSectors = (plan.reads ?? []).map((s) => s.sector);
      expect(
        contacts
          .filter((c) => c.kind !== "revocation")
          .every((c) => readSectors.includes(c.service)),
        plan.id,
      ).toBe(true);
      expect([...stages].sort(), plan.id).toEqual([
        ...(plan.invoke ? ["answer"] : []),
        ...(!plan.native && !plan.revoke ? ["reading"] : []),
        ...(plan.route !== undefined ? ["routing"] : []),
      ]);
      for (const s of plan.reads ?? [])
        expect(JSON.stringify(results)).toContain(readCanary(s));
      const sector = (origin: string) => lookup(origin).sector;
      const tasks = (state: string) =>
        run.taskMemory?.tasks
          .filter((t) => t.state === state)
          .map((t) => t.companies.map(sector)) ?? [];
      const row: TurnReport = {
        id: plan.id,
        status: reply.status,
        fixtureLanguage: plan.language ?? null,
        contacts: [...contacts].sort(
          (a, b) =>
            a.service.localeCompare(b.service, "en") ||
            a.kind.localeCompare(b.kind, "en"),
        ),
        stages: [...stages].sort(),
        invocations,
        offered,
        active: tasks("active"),
        suspended: tasks("suspended"),
        question: Object.keys(run.asking ?? {}).sort(),
      };
      turns.push(row);
      return { row, run, reply, routingInputs };
    }
    const read = (s: Service) =>
      step({
        id: `read-${s.sector}`,
        message: s.message,
        language: s.language,
        route: [s],
        invoke: [s.tool],
        reads: [s],
      });
    for (const s of participants) {
      const { row } = await read(s);
      expect(row.active).toEqual([[s.sector]]);
      expect(row.stages).toContain("routing");
    }
    return { id: held.id, turns, step, saved, workspace };
  }

  const sessions = [];
  for (const [index, participants] of groups.entries()) {
    sessions.push(
      await runWithAgentRuntime(
        {
          serving: true,
          identity: JSON.stringify(identity),
          storage: memoryBackend(),
          accountOrigins: participants.map((s) => s.origin),
        },
        async () => {
          const { id, turns, step, saved, workspace } =
            await session(participants);
          if (index === 0) {
            const [first, second, third] = participants as [
              Service,
              Service,
              Service,
            ];
            expect(turns.at(-1)?.suspended).toEqual([
              [second.sector],
              [first.sector],
            ]);
            const ambiguous = await step({
              id: "ambiguous-resume",
              message: "Resume",
            });
            expect(ambiguous.row.active).toEqual([[third.sector]]);
            expect(ambiguous.row.suspended).toEqual([
              [second.sector],
              [first.sector],
            ]);
            const resumed = await step({
              id: "resume-previous",
              message: "Resume the previous task",
            });
            expect(resumed.row.active).toEqual([[second.sector]]);
            // Follow-on is scripted, but the resumed context and actual contact are checked.
            const follow = await step({
              id: "read-resumed-task",
              message: "¿Y la fecha de envío?",
              route: [second],
              invoke: [second.tool],
              reads: [second],
            });
            expect(follow.row.active).toEqual([[second.sector]]);
            expect(follow.routingInputs).toMatchObject([
              { task_context: { active: { companies: [second.origin] } } },
            ]);
            const unclear = await step({
              id: "ambiguous-reference",
              message: "再查一下那一项。",
              language: "zh",
              route: [],
            });
            expect(unclear.row.question).toContain("which_company");
          }
          if (index === 1) {
            const [retail, bank] = participants as [Service, Service, Service];
            const together = await step({
              id: "cross-sector-read",
              message: "返金は処理済みですか。入金されたかも照合してください。",
              language: "ja",
              route: [retail, bank],
              invoke: ["veldora__read_refund", "sarnivel__read_deposit"],
              reads: [retail, bank],
            });
            expect(together.row.active).toEqual([[retail.sector, bank.sector]]);
          }
          if (index === 3) {
            const s = participants[0]!;
            const nativeRead = workspace.select(
              { id, run: await saved() },
              s.origin,
            );
            await step({
              id: "inspect-contract",
              message: s.message,
              native: { nativeRead },
              invoke: ["list_reads", "call_read"],
              reads: [s],
            });
            const draft = workspace.draft(
              proposal.operation,
              proposal.schema,
              proposal.draft,
            );
            const staged = await step({
              id: "stage-local-draft",
              message: proposal.draft,
              native: { nativePrepare: draft },
              invoke: ["draft_terms"],
            });
            expect(staged.row.offered).toEqual([["draft_terms"]]);
            const card = workspace.disclosure;
            expect(card?.payload).toBe(JSON.stringify(proposal.payload));
            const ticket = workspace.disclose(card!, proposal.confirm);
            const revoked = await step({
              id: "revoke-account",
              message: "",
              revoke: s,
            });
            expect(
              revoked.run.connections.find((c) => c.url === s.origin)
                ?.accountToken,
            ).toBeUndefined();
            const blocked = await step({
              id: "block-stale-disclosure",
              message: proposal.confirm,
              native: { nativePrepare: ticket },
              status: 400,
            });
            expect(blocked.row.stages).toEqual([]);
            expect(JSON.stringify(blocked.reply.body)).not.toContain(
              proposal.payload.note,
            );
            const replayed = await step({
              id: "block-stale-read",
              message: s.message,
              native: { nativeRead },
              status: 400,
            });
            expect(replayed.row.stages).toEqual([]);
          }
          return turns;
        },
      ),
    );
  }
  const report = {
    schemaVersion: 1,
    mode: "offline",
    passed: true,
    coverage: {
      languages: [...new Set(services.map((s) => s.language))].sort(),
      sectors: services.map((s) => s.sector).sort(),
    },
    sessions,
  };
  const output = process.env.POPPY_GENERALIZATION_OUTPUT;
  if (output) writeFileSync(output, JSON.stringify(report), { flag: "wx" });
});
