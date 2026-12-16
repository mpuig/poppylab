import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ApiTool } from "@poppy-lab/pap-client";
import { chatTurn } from "./chat";
import { connected } from "./company-fixture";
import { nativeChatTurn } from "./native-entry";
import type { Run } from "./run-types";
import { runWithAgentRuntime } from "./runtime-config";
import {
  acquireRun,
  createRun,
  loadRun,
  memoryBackend,
  releaseRun,
  type Held,
} from "./runs";
import { taskNavigation } from "./task-navigation";
import type { Caller } from "./web";

const io = vi.hoisted(() => ({
  model: vi.fn(),
  ask: vi.fn(),
  summary: vi.fn(),
  discover: vi.fn(),
  pap: vi.fn(),
  fetch: vi.fn(),
}));
vi.mock("@poppy-lab/llm-adapters/server", async (original) => ({
  ...(await original<typeof import("@poppy-lab/llm-adapters/server")>()),
  runModel: io.model,
  askModel: io.ask,
  summarize: io.summary,
}));
vi.mock("@poppy-lab/pap-client", async (original) => ({
  ...(await original<typeof import("@poppy-lab/pap-client")>()),
  discoverCompany: io.discover,
  protocolRequest: io.pap,
}));

const visitor = "visitor_task_navigation_fixture";
const publicOrigin = "https://public.example";
const privateOrigin = "https://private.example";
const caller: Caller = {
  authentic: true,
  localDev: true,
  ip: "127.0.0.1",
  origin: "http://localhost:3000",
  user: () => visitor,
  signIns: { holds: () => false, bind: () => {}, release: () => {} },
};

function seed(run: Run) {
  const now = Date.now();
  run.connections = [
    { ...connected(publicOrigin, "Public"), incarnation: "public-instance" },
    {
      ...connected(privateOrigin, "Private", "read"),
      incarnation: "private-instance",
      companyAccount: "private-account",
    },
  ];
  run.taskMemory = {
    tasks: [
      {
        id: "public-task",
        revision: 1,
        companies: [publicOrigin],
        accounts: [],
        topic: "other",
        touched: now,
        transition: "new",
        state: "active",
      },
      {
        id: "private-task",
        revision: 1,
        companies: [privateOrigin],
        accounts: [privateOrigin],
        topic: "other",
        touched: now,
        transition: "new",
        state: "suspended",
      },
    ],
  };
  run.history = [
    {
      role: "user",
      company: privateOrigin,
      taskId: "private-task",
      accounts: [privateOrigin],
      content: "private account excerpt",
    },
    {
      role: "assistant",
      company: privateOrigin,
      accounts: [privateOrigin],
      content: "private result",
    },
    {
      role: "user",
      company: publicOrigin,
      taskId: "public-task",
      accounts: [],
      content: "La meva etiqueta de devolució",
    },
    {
      role: "assistant",
      company: publicOrigin,
      accounts: [],
      content: "public answer not needed for navigation",
    },
  ];
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.stubGlobal("fetch", io.fetch);
  for (const forbidden of [io.fetch, io.pap, io.discover, io.ask, io.summary])
    forbidden.mockImplementation(() => {
      throw Error("Offline navigation only");
    });
});
afterEach(() => {
  for (const forbidden of [io.fetch, io.pap, io.discover, io.ask, io.summary])
    expect(forbidden).not.toHaveBeenCalled();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const input = (id: string, message: string, language: string) => ({
  conversation: id,
  requireConversation: true,
  nativeTaskNavigation: true as const,
  read: async () => ({
    message,
    language,
    provider: "openai-compatible",
    apiKey: "offline-fixture",
  }),
});
const fixture = (
  work: (id: string) => Promise<void>,
  setup = seed,
  storage = memoryBackend(),
) =>
  runWithAgentRuntime({ serving: true, storage }, async () => {
    const held = await createRun(visitor);
    setup(held.run);
    expect(await releaseRun(visitor, held)).toBe(true);
    await work(held.id);
  });

function model(
  choose: (
    options: ReturnType<typeof taskNavigation>["options"],
    tool: ApiTool,
  ) => Promise<unknown>,
) {
  io.model.mockImplementation(
    async (
      _provider: string,
      messages: { content: string }[],
      tools: Record<string, ApiTool>,
      config: { context: string },
    ) => {
      expect(Object.keys(tools)).toEqual(["navigate_task"]);
      expect(messages).toHaveLength(1);
      expect(config.context).toContain("La meva etiqueta de devolució");
      for (const withheld of [
        "private account excerpt",
        "private result",
        "public answer",
        "private-account",
        privateOrigin,
        "public-task",
        "private-task",
      ])
        expect(config.context).not.toContain(withheld);
      await choose(
        JSON.parse(config.context.split(" Options: ").at(-1)!),
        tools.navigate_task!,
      );
      return "The transfer was sent.";
    },
  );
}

it("pauses in Catalan and resumes the exact prior topic in French without a service call", () =>
  fixture(async (id) => {
    model(async ([active, hidden], tool) => {
      expect(active?.state).toBe("active");
      expect(hidden?.context).toEqual([]);
      await tool.execute({ action: "pause", ref: active?.ref });
    });
    const paused = await nativeChatTurn(
      input(id, "Deixem aquest tema en suspens, si us plau", "ca"),
      caller,
    );
    expect(paused).toMatchObject({
      status: 200,
      body: { text: expect.stringContaining("en pausa") },
    });
    expect(
      (await loadRun(visitor, id))?.run.taskMemory?.tasks[0],
    ).toMatchObject({ id: "public-task", state: "suspended", revision: 2 });
    model(async ([previous], tool) =>
      tool.execute({ action: "resume", ref: previous?.ref }),
    );
    const resumed = await nativeChatTurn(
      input(id, "Revenons au premier sujet de la liste", "fr"),
      caller,
    );
    expect(resumed).toMatchObject({
      status: 200,
      body: { text: expect.stringContaining("Revenons") },
    });
    expect(
      (await loadRun(visitor, id))?.run.taskMemory?.tasks[0],
    ).toMatchObject({ id: "public-task", state: "active", revision: 3 });
  }));

it.each(["clarify", "abstain", "duplicate", "conflict", "forged"])(
  "leaves task state unchanged on %s",
  (choice) =>
    fixture(async (id) => {
      const before = (await loadRun(visitor, id))?.run.taskMemory;
      model(async ([active, suspended], tool) => {
        if (choice === "abstain") return;
        if (choice === "clarify")
          return tool.execute({ action: "clarify", ref: null });
        if (choice === "forged")
          return tool.execute({ action: "pause", ref: "public-task" });
        await tool.execute({ action: "pause", ref: active?.ref });
        return choice === "duplicate"
          ? tool.execute({ action: "pause", ref: active?.ref })
          : tool.execute({ action: "resume", ref: suspended?.ref });
      });
      const result = await nativeChatTurn(
        input(id, "Reprenons celui-là. Et renvoyez le paiement ?", "fr"),
        caller,
      );
      expect(result).toMatchObject({
        status: 200,
        body: { text: expect.stringContaining("Quel sujet") },
      });
      expect((await loadRun(visitor, id))?.run.taskMemory).toEqual(before);
    }),
);

it.each([
  "revision",
  "group",
  "state",
  "account",
  "grant",
  "generation",
  "lease",
  "expiry",
  "pending",
])("revalidates %s after staging", (change) =>
  fixture(async (id) => {
    const held = (await acquireRun(visitor, id)) as Held;
    const frame = taskNavigation(held);
    const task = held.run.taskMemory!.tasks[1]!;
    expect(
      await frame.tool.execute({
        action: "resume",
        ref: frame.options[1]?.ref,
      }),
    ).toEqual({ staged: true });
    switch (change) {
      case "revision":
        task.revision!++;
        break;
      case "group":
        task.companies = [publicOrigin];
        break;
      case "state":
        task.state = "waiting-login";
        break;
      case "account":
        held.run.connections[1]!.companyAccount = "replacement";
        break;
      case "grant":
        held.run.connections[1]!.consentVersion = 777;
        break;
      case "generation":
        held.run.memoryGeneration = "forgotten";
        break;
      case "lease":
        held.run.lockId = "different";
        break;
      case "expiry":
        vi.setSystemTime(held.run.busyUntil!);
        break;
      case "pending":
        held.run.waiting = "open request";
        break;
    }
    const baseline = structuredClone(held.run.taskMemory);
    frame.close();
    expect(frame.commit()).toBeUndefined();
    expect(held.run.taskMemory).toEqual(baseline);
  }),
);

it("rejects a ref from another frame and late calls", () =>
  fixture(async (id) => {
    const held = (await acquireRun(visitor, id)) as Held;
    const first = taskNavigation(held);
    const second = taskNavigation(held);
    expect(
      await second.tool.execute({
        action: "pause",
        ref: first.options[0]?.ref,
      }),
    ).toEqual({ staged: false });
    first.close();
    second.close();
    expect(
      await first.tool.execute({ action: "pause", ref: first.options[0]?.ref }),
    ).toEqual({ staged: false });
    expect(first.commit()).toBe("clarify");
    expect(second.commit()).toBe("clarify");
  }));

it("rejects mixed, public, and nonlocal inputs before the model", () =>
  fixture(async (id) => {
    const base = input(id, "Pause", "en");
    expect((await chatTurn(base, caller)).status).toBe(400);
    expect(
      (await nativeChatTurn(base, { ...caller, localDev: false })).status,
    ).toBe(400);
    expect(
      (await nativeChatTurn({ ...base, nativeRead: true }, caller)).status,
    ).toBe(400);
    expect(
      (
        await nativeChatTurn(
          { ...base, nativeAside: { selection: { company: publicOrigin } } },
          caller,
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await nativeChatTurn(
          {
            ...base,
            read: async () => ({ ...(await base.read()), companies: true }),
          },
          caller,
        )
      ).status,
    ).toBe(400);
    expect(io.model).not.toHaveBeenCalled();
  }));

it("refuses pending work without consuming it", () =>
  fixture(
    async (id) => {
      const before = (await loadRun(visitor, id))?.run;
      expect(
        (await nativeChatTurn(input(id, "Pause", "en"), caller)).status,
      ).toBe(400);
      const after = (await loadRun(visitor, id))?.run;
      expect(after?.waiting).toBe(before?.waiting);
      expect(after?.taskMemory).toEqual(before?.taskMemory);
      expect(io.model).not.toHaveBeenCalled();
    },
    (run) => {
      seed(run);
      run.waiting = "Do not consume me";
    },
  ));

it("leaves legacy history unselectable without an exact task revision", () =>
  fixture(
    async (id) => {
      io.model.mockImplementation(
        async (_provider, _messages, tools, config) => {
          expect(config.context).toContain("Options: []");
          await tools.navigate_task.execute({
            action: "resume",
            ref: "legacy guessing",
          });
          return "I resumed it.";
        },
      );
      const result = await nativeChatTurn(input(id, "Resume", "en"), caller);
      expect(result).toMatchObject({
        status: 200,
        body: { text: expect.stringContaining("Which topic") },
      });
      expect(
        (await loadRun(visitor, id))?.run.taskMemory?.tasks[0]?.state,
      ).toBe("active");
    },
    (run) => {
      seed(run);
      delete run.taskMemory;
    },
  ));

it("does not commit a staged action when the model loop falls back after a timeout", () =>
  fixture(async (id) => {
    io.model.mockImplementation(async (_provider, _messages, tools, config) => {
      const [active] = JSON.parse(config.context.split(" Options: ").at(-1));
      await tools.navigate_task.execute({ action: "pause", ref: active.ref });
      return config.unanswered();
    });
    const result = await nativeChatTurn(input(id, "Pause this", "en"), caller);
    expect(result).toMatchObject({
      status: 200,
      body: { text: expect.stringContaining("Which topic") },
    });
    expect(
      (await loadRun(visitor, id))?.run.taskMemory?.tasks[0],
    ).toMatchObject({ state: "active", revision: 1 });
  }));

it("does not report success if the guarded save loses the lease", async () => {
  const storage = memoryBackend();
  await fixture(
    async (id) => {
      model(async ([active], tool) => {
        await tool.execute({ action: "pause", ref: active?.ref });
        const entry = await loadRun(visitor, id);
        expect(
          await storage.put(
            visitor,
            `run:${id}`,
            {
              ...entry!.run,
              lockId: "another-writer",
            },
            entry!.version,
          ),
        ).toBe(true);
      });
      const result = await nativeChatTurn(
        input(id, "Pause this", "en"),
        caller,
      );
      expect(result).toMatchObject({
        status: 409,
        body: { code: "conversation_save_conflict" },
      });
      expect(result.body).not.toHaveProperty("text");
    },
    seed,
    storage,
  );
});
