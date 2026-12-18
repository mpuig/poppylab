/** B2: replay structured choices and task changes across durable turn boundaries. */
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { createIdentity, type ApiTool } from "@poppy-lab/pap-client";
import { chatTurn } from "./chat";
import * as chatAnswers from "./chat-answers";
import * as chatModelPolicy from "./chat-model-policy";
import { connected } from "./company-fixture";
import { isReading, readingAnswer, readingSent } from "./reading-fixture";
import { routingAnswer } from "./routing-fixture";
import { runWithAgentRuntime } from "./runtime-config";
import { createRun, loadRun, memoryBackend, releaseRun } from "./runs";
import type { Run, Connection } from "./run-types";
import type { Caller } from "./web";

const io = vi.hoisted(() => ({
  ask: vi.fn(),
  answer: vi.fn(),
  connect: vi.fn(),
  approve: vi.fn(),
  fetch: vi.fn(),
}));
vi.mock("@poppy-lab/llm-adapters/server", async (original) => ({
  ...(await original<typeof import("@poppy-lab/llm-adapters/server")>()),
  askModel: io.ask,
  runModel: io.answer,
  summarize: async () => ({ text: "", whole: true }),
}));
vi.mock("./runtime", async (original) => ({
  ...(await original<typeof import("./runtime")>()),
  connect: io.connect,
  sendApproval: io.approve,
}));
const a = "https://aster.example",
  b = "https://birch.example",
  c = "https://cedar.example";
const visitor = "visitor_transition_fixture";
const caller: Caller = {
  authentic: true,
  localDev: true,
  ip: "127.0.0.1",
  origin: "http://localhost:3000",
  user: () => visitor,
  signIns: { holds: () => false, bind: () => {}, release: () => {} },
};
let identity: string;
let clock = Date.UTC(2031, 0, 1);
const reads: string[] = [];
const correction = "Actually, Tuesday";
const unrelatedCorrection = "Actually, show my insurance claim";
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
  io.connect.mockImplementation(async (connection: Connection) => ({
    inspect_status: {
      description: "Fixture status",
      readOnly: true,
      execute: async () => {
        reads.push(connection.url);
        return { status: "available" };
      },
    },
  }));
  io.answer.mockImplementation(
    async (
      _provider: unknown,
      _messages: unknown,
      tools: Record<string, ApiTool>,
    ) => {
      for (const [name, tool] of Object.entries(tools))
        if (name.endsWith("inspect_status")) await tool.execute({});
      return "Fixture response.";
    },
  );
  io.ask.mockImplementation(
    async (_p: unknown, q: { system: string; prompt: string }) => {
      if (!isReading(q)) return routingAnswer([]);
      switch (readingSent(q).message) {
        case correction:
          return readingAnswer({ kind: "request", follows_on: true });
        case unrelatedCorrection:
          return readingAnswer({ kind: "request", follows_on: false });
        default:
          return readingAnswer();
      }
    },
  );
});
afterAll(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

type Input = (
  | { message: string; company?: string }
  | { answer: { company: string } | { together: string[] } }
) & { provider?: "free" | "anthropic" };
type Step = (input: Input, status?: number) => Promise<Run>;
const conversation = (
  reverse: boolean,
  seed: (run: Run) => void,
  check: (step: Step, initial: Run) => Promise<void>,
) =>
  runWithAgentRuntime(
    { serving: true, identity, storage: memoryBackend() },
    async () => {
      const held = await createRun(visitor);
      held.run.language = "en";
      const group = [
        connected(a, "Aster"),
        connected(b, "Birch"),
        connected(c, "Cedar"),
      ];
      held.run.connections = reverse ? group.reverse() : group;
      seed(held.run);
      expect(await releaseRun(visitor, held)).toBe(true);
      const saved = async () => {
        const loaded = await loadRun(visitor, held.id);
        if (!loaded || loaded.run.busy) throw Error("Missing or locked run");
        return loaded.run;
      };
      await check(
        async (input, status = 200) => {
          vi.setSystemTime((clock += 61_000));
          reads.length = 0;
          io.ask.mockClear();
          io.answer.mockClear();
          io.connect.mockClear();
          const result = await chatTurn(
            {
              conversation: held.id,
              requireConversation: true,
              read: async () => ({
                companies: true,
                provider: "anthropic",
                apiKey: "unused-fixture",
                ...input,
              }),
            },
            caller,
          );
          expect(io.fetch).not.toHaveBeenCalled();
          expect(io.approve).not.toHaveBeenCalled();
          if (status !== 200) {
            expect(reads, JSON.stringify(input)).toEqual([]);
            expect(result.body).toMatchObject({ code: "invalid_answer" });
          }
          expect(result.status, JSON.stringify(input)).toBe(status);
          return saved();
        },
        structuredClone(await saved()),
      );
    },
  );

const pending = "Check the current status";
const waiting = (asking: Run["asking"]) => (run: Run) => {
  if (asking) run.asking = structuredClone(asking);
  run.waiting = pending;
  run.waitingTyped = true;
};
const durable = (run: Run) => ({
  asking: run.asking,
  waiting: run.waiting,
  typed: run.waitingTyped,
  removing: run.removing,
  history: run.history,
  transcript: run.transcript,
  memory: run.taskMemory,
  calls: run.calls,
});
const active = (r: Run) =>
  r.taskMemory?.tasks.find((t) => t.state !== "suspended");
const groups = [a, b, c].flatMap((x) => [
  [x],
  ...[a, b, c]
    .filter((y) => y !== x)
    .flatMap((y) => [
      [x, y],
      [x, y, ...[a, b, c].filter((z) => z !== x && z !== y)],
    ]),
]);
const button = (origins: string[]): Input => ({
  answer:
    origins.length === 1 ? { company: origins[0]! } : { together: origins },
});
// Non-routing questions must not release retained text to a Company button.
// Seed only their discriminants and references, not live account grants.
const ref = { company: a, proposal: "pending", revision: "r1" };
const otherQuestions = [
  { approve: [ref] },
  { correction: { approve: ref } },
  { signin: { company: a, access: "read" } },
  { signout: [a] },
  { resume: a },
  { invitation: a },
  { retry: { company: a, asked: pending } },
  { connect: { company: c, name: "Cedar", asked: pending } },
] satisfies NonNullable<Run["asking"]>[];
const states: { name: string; asking: Run["asking"]; allowed: string[][] }[] = [
  { name: "which", asking: { which_company: [a, b] }, allowed: [[a], [b]] },
  {
    name: "pair",
    asking: { together: { at: b, also: [a] } },
    allowed: [[b], [a, b]],
  },
  {
    name: "triple",
    asking: { together: { at: c, also: [b, a] } },
    allowed: [[c], [b, a, c]],
  },
  ...otherQuestions.map((asking) => ({
    name: Object.keys(asking)[0]!,
    asking,
    allowed: [],
  })),
  { name: "orphan", asking: undefined, allowed: [] },
];
it.each(states)(
  "accepts only the current question's exact Company choices: $name",
  async ({ asking, allowed }) => {
    expect(new Set(groups.map((g) => g.join())).size).toBe(15);
    for (const reverse of [false, true])
      for (const group of groups) {
        const valid = allowed.some(
          (expected) => expected.join() === group.join(),
        );
        await conversation(reverse, waiting(asking), async (step, initial) => {
          const run = await step(button(group), valid ? 200 : 400);
          expect(io.ask).not.toHaveBeenCalled();
          if (!valid) {
            expect(io.connect).not.toHaveBeenCalled();
            expect(io.answer).not.toHaveBeenCalled();
            expect(reads).toEqual([]);
            expect(durable(run)).toEqual(durable(initial));
            return;
          }
          expect(reads).toEqual(group);
          expect(active(run)?.companies).toEqual(group);
          expect(run.history.at(-2)?.content).toBe(pending);
          expect(run.asking).toBeUndefined();
          expect(run.waiting).toBeUndefined();
          expect(run.waitingTyped).toBeUndefined();
        });
      }
  },
);

it("does not use a Company choice to clear a pending removal", async () => {
  await conversation(
    false,
    (r) => {
      r.removing = { remove: [a] };
    },
    async (step, initial) => {
      const run = await step(button([a]), 400);
      expect(durable(run)).toEqual(durable(initial));
    },
  );
});

it("does not consume an unrelated prompt even when it has no retained input", async () => {
  await conversation(
    false,
    (r) => {
      r.asking = { retry: { asked: "Earlier request", company: a } };
    },
    async (step, initial) => {
      const run = await step(button([b]), 400);
      expect(durable(run)).toEqual(durable(initial));
      expect(io.answer).not.toHaveBeenCalled();
    },
  );
});

it.each(["anthropic", "free"] as const)(
  "only classifies model use for free admission (provider: %s)",
  async (provider) => {
    const classify = vi.spyOn(chatModelPolicy, "modelUseFor");
    try {
      await conversation(
        false,
        () => {},
        async (step) => {
          await step({ message: "Check my status", company: a, provider });
          const free = provider === "free";
          expect(classify).toHaveBeenCalledTimes(free ? 1 : 0);
          // Free is unavailable in this fixture. It falls back to demo, which
          // neither reads the message with a model nor contacts this Company.
          expect(io.ask).toHaveBeenCalledTimes(free ? 0 : 1);
          expect(io.answer).toHaveBeenCalledTimes(free ? 0 : 1);
          expect(reads).toEqual(free ? [] : [a]);
        },
      );
    } finally {
      classify.mockRestore();
    }
  },
);

it("asks a fresh invitation without previewing question priority when there is no Company offer", async () => {
  const preview = vi.spyOn(chatAnswers, "asksAfter");
  try {
    await conversation(
      false,
      () => {},
      async (step) => {
        io.connect.mockImplementationOnce(async (connection: Connection) => {
          connection.conversation = {
            id: "fixture-thread",
            endpoint: `${a}/conversation`,
            seen: [],
            invitation: { event: "fixture-invitation" },
          };
          return {};
        });
        const run = await step({ message: "Check my status", company: a });
        expect(run.asking).toEqual({ invitation: a });
        expect(preview.mock.calls.length).toBe(0);
      },
    );
  } finally {
    preview.mockRestore();
  }
});

it("revises an explicitly targeted other task only with a structured follow-on", async () => {
  await conversation(
    false,
    () => {},
    async (step) => {
      const first = await step({
        message: "Show Monday's transfers",
        company: a,
      });
      const task = active(first)!;
      expect(task).toMatchObject({ topic: "other", revision: 1 });

      const corrected = await step({ message: correction, company: a });
      expect(reads).toEqual([a]);
      expect(corrected.history.at(-2)).toMatchObject({
        taskId: task.id,
        continuingTopic: "other",
      });
      expect(active(corrected)).toMatchObject({
        id: task.id,
        topic: "other",
        revision: 2,
        transition: "correction",
      });

      const unrelated = await step({
        message: unrelatedCorrection,
        company: a,
      });
      expect(reads).toEqual([a]);
      expect(unrelated.history.at(-2)?.continuingTopic).toBeUndefined();
      expect(active(unrelated)?.id).not.toBe(task.id);
      expect(active(unrelated)).toMatchObject({
        companies: [a],
        topic: "other",
        revision: 1,
        transition: "new",
      });
      expect(unrelated.taskMemory?.tasks).toMatchObject([
        { state: "active" },
        { id: task.id, state: "suspended", revision: 2 },
      ]);
    },
  );
});

it.each([false, true])(
  "a task control supersedes a pending question without replaying its input (reverse: %s)",
  async (reverse) => {
    await conversation(
      reverse,
      () => {},
      async (step) => {
        const first = await step({ message: "My balance", company: a });
        const task = active(first)!;
        expect(task).toMatchObject({
          state: "active",
          revision: 1,
          companies: [a],
        });
        expect(reads).toEqual([a]);
        const corrected = await step({ message: correction, company: a });
        expect(corrected.history.at(-2)?.continuingTopic).toBe("balance");
        expect(active(corrected)).toMatchObject({
          id: task.id,
          revision: 2,
          transition: "correction",
        });
        const pending = await step({ message: "Compare Birch and Cedar" });
        expect(pending.asking).toHaveProperty("which_company");
        expect(active(pending)?.id).toBe(task.id);
        expect(reads).toEqual([]);
        const paused = await step({ message: "Pause this task" });
        expect(paused.asking).toBeUndefined();
        expect(paused.waiting).toBeUndefined();
        expect(paused.taskMemory?.tasks).toMatchObject([
          { id: task.id, state: "suspended" },
        ]);
        expect(reads).toEqual([]);
        const obsolete = await step(button([b]));
        expect(reads).toEqual([]);
        expect(obsolete.taskMemory).toEqual(paused.taskMemory);
        const resumed = await step({ message: "Resume my balance" });
        expect(active(resumed)).toMatchObject({
          id: task.id,
          revision: 2,
          transition: "resume",
        });
        expect(reads).toEqual([]);
        const cancelled = await step({ message: "Cancel this task" });
        expect(cancelled.taskMemory?.ended).toMatchObject({
          id: task.id,
          state: "cancelled",
        });
        expect(reads).toEqual([]);
        const fragment = await step({ message: "And yesterday?" });
        expect(reads).toEqual([]);
        expect(active(fragment)).toBeUndefined();
        const next = await step({ message: "My balance", company: a });
        expect(reads).toEqual([a]);
        expect(active(next)?.id).not.toBe(task.id);
        expect(active(next)?.revision).toBe(1);
      },
    );
  },
);

it("retains the actual request after a stale choice, consumes it once and keeps the reply distinct", async () => {
  await conversation(
    false,
    () => {},
    async (step) => {
      const asked = await step({ message: "Compare Aster and Birch" });
      expect(asked.asking).toEqual({ which_company: [a, b] });
      expect(asked.waiting).toBe("Compare Aster and Birch");
      expect(reads).toEqual([]);
      const stale = await step(button([c]), 400);
      expect(durable(stale)).toEqual(durable(asked));
      const answered = await step(button([a]));
      expect(reads).toEqual([a]);
      expect(answered.history.at(-2)?.content).toBe(asked.waiting);
      expect(
        answered.transcript
          ?.filter((e) => e.role === "user")
          .map((e) => e.content),
      ).toEqual([asked.waiting, "Aster"]);
      const replay = await step(button([a]));
      expect(reads).toEqual([]);
      expect(replay.taskMemory).toEqual(answered.taskMemory);
    },
  );
});
