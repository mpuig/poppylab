import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ApiTool } from "@poppy-lab/pap-client";
import { ModelRequestError } from "@poppy-lab/llm-adapters/server";
import { chatTurn } from "./chat";
import { connected } from "./company-fixture";
import { nativeChatTurn } from "./native-entry";
import type { Operation, Run } from "./run-types";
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

let clock = Date.now();
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime((clock += 61_000));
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
  publicMode = false,
) =>
  runWithAgentRuntime(
    {
      serving: true,
      storage,
      publicMode,
      ...(publicMode ? { publicOrigin: "https://agent.example" } : {}),
    },
    async () => {
      const held = await createRun(visitor);
      setup(held.run);
      expect(await releaseRun(visitor, held)).toBe(true);
      await work(held.id);
    },
  );

type ModelConfig = { context: string; unanswered: () => string };
const optionsIn = (
  config: ModelConfig,
): ReturnType<typeof taskNavigation>["options"] =>
  JSON.parse(config.context.split(" Options: ").at(-1)!);

function ordinaryModel(
  answer: (
    tools: Record<string, ApiTool>,
    config: ModelConfig,
    dialogue: string[],
  ) => Promise<string>,
  expectedTools = [
    "calculate",
    "list_connected_companies",
    "list_services",
    "navigate_task",
    "suggest_company",
  ],
) {
  io.model.mockImplementationOnce(
    async (
      _provider: string,
      messages: { content: string }[],
      tools: Record<string, ApiTool>,
      config: ModelConfig,
    ) => {
      expect(Object.keys(tools).sort()).toEqual(expectedTools);
      return answer(
        tools,
        config,
        messages.map(({ content }) => content),
      );
    },
  );
}

it("binds a status-only answer to the observed account without contacting a Company", () =>
  fixture(async (id) => {
    ordinaryModel(async (tools) => {
      expect(await tools.list_connected_companies!.execute({})).toEqual({
        ok: true,
        companies: [
          { name: "Public", origin: publicOrigin, status: "signed_out" },
          { name: "Private", origin: privateOrigin, status: "signed_in" },
        ],
      });
      return "Private is signed in.";
    });
    expect(
      await nativeChatTurn(
        input(id, "Which ones are signed in?", "en"),
        caller,
      ),
    ).toMatchObject({ status: 200, body: { text: "Private is signed in." } });
    expect(
      (await loadRun(visitor, id))!.run.history.at(-1)?.accounts,
    ).toContain(privateOrigin);
  }));

it("rejects overlapping status calls even when the first resolves last", () =>
  fixture(async (id) => {
    const before = (await loadRun(visitor, id))!.run;
    ordinaryModel(async (tools) => {
      const read = () => tools.list_connected_companies!.execute({});
      const [first, second] = await Promise.all([read(), read()]);
      expect(first).toMatchObject({ ok: true });
      expect(second).toMatchObject({ ok: false });
      return "FORGED status";
    });
    const result = await nativeChatTurn(
      input(id, "Check my connections", "en"),
      caller,
    );
    expect(result.status).toBe(200);
    expect(JSON.stringify(result.body)).not.toContain("FORGED");
    expect((await loadRun(visitor, id))!.run.history).toEqual(before.history);
  }));

it.each([
  "list_services",
  "navigate_task",
  "calculate",
  "malformed",
  "duplicate",
])("rejects status mixed with %s", (mode) =>
  fixture(async (id) => {
    for (const first of [true, false]) {
      const before = (await loadRun(visitor, id))!.run;
      ordinaryModel(async (tools, config) => {
        const check = () => tools.list_connected_companies!.execute({});
        if (first) await check();
        if (mode === "navigate_task")
          await tools.navigate_task!.execute({
            action: "pause",
            ref: optionsIn(config)[0]!.ref,
          });
        else if (mode === "calculate")
          await tools.calculate!.execute({ expression: "2+3" });
        else if (mode === "malformed")
          await tools.list_connected_companies!.execute({ extra: 1 });
        else if (mode === "duplicate") await check();
        else await tools.list_services!.execute({});
        if (!first) await check();
        return "FORGED status";
      });
      const result = await nativeChatTurn(
        input(id, "Show my connections", "en"),
        caller,
      );
      expect(result.status).toBe(200);
      expect(JSON.stringify(result.body)).not.toMatch(
        /FORGED|suggestedCompany|taskReceipt/,
      );
      const after = (await loadRun(visitor, id))!.run;
      expect(after.history).toEqual(before.history);
      expect(after.taskMemory).toEqual(before.taskMemory);
    }
  }),
);

it.each([true, false])(
  "never combines service listing with navigation (list first: %s)",
  (first) =>
    fixture(
      async (id) => {
        const before = (await loadRun(visitor, id))!.run;
        ordinaryModel(async ({ list_services, navigate_task }, config) => {
          const [task] = optionsIn(config);
          if (first) await list_services!.execute({});
          await navigate_task!.execute({ action: "pause", ref: task!.ref });
          if (!first) await list_services!.execute({});
          return "Forged task receipt";
        });
        const result = await nativeChatTurn(
          input(id, "Pause and suggest a service", "en"),
          caller,
        );
        expect(result.status).toBe(200);
        expect(result.body).not.toHaveProperty("taskReceipt");
        expect(result.body).not.toHaveProperty("suggestedCompany");
        expect(result.body).not.toHaveProperty("summary");
        expect(JSON.stringify(result.body)).not.toContain("Forged");
        const after = (await loadRun(visitor, id))!.run;
        expect(after.taskMemory).toEqual(before.taskMemory);
        expect(after.history).toEqual(before.history);
        expect(after.summary).toEqual(before.summary);
      },
      (run) => {
        seed(run);
        run.summary = {
          text: "An earlier topic.",
          through: 1,
          at: Date.now(),
          companies: [],
          accounts: [],
          held: {},
        };
      },
    ),
);

it("answers, calculates, pauses and resumes through the same no-target Native API", () =>
  fixture(async (id) => {
    const send = (message: string) =>
      nativeChatTurn(input(id, message, "en"), caller);
    const before = (await loadRun(visitor, id))?.run.taskMemory;
    ordinaryModel(async (_tools, _config, dialogue) => {
      expect(dialogue).toContain("public answer not needed for navigation");
      return "We were discussing a return label.";
    });
    expect(await send("What were we discussing?")).toMatchObject({
      status: 200,
      body: { text: "We were discussing a return label." },
    });
    ordinaryModel(async ({ calculate }, _config, dialogue) => {
      expect(dialogue).toContain("We were discussing a return label.");
      expect(await calculate!.execute({ expression: "0.1 + 0.2" })).toEqual({
        result: "0.3",
        exact: true,
      });
      return "It is 0.3.";
    });
    expect(await send("What is 0.1 + 0.2?")).toMatchObject({
      status: 200,
      body: { text: "It is 0.3." },
    });
    expect((await loadRun(visitor, id))?.run.taskMemory).toEqual(before);
    for (const [action, message, state, revision] of [
      ["pause", "Deixem en suspens el tema de l’etiqueta", "suspended", 2],
      ["resume", "Revenons à l’étiquette de retour", "active", 3],
    ] as const) {
      ordinaryModel(async ({ navigate_task }, config) => {
        const [task, hidden] = optionsIn(config);
        expect(task?.context).toContain("La meva etiqueta de devolució");
        expect(hidden?.context).toEqual([]);
        expect(
          await navigate_task!.execute({ action, ref: task?.ref }),
        ).toEqual({ staged: true });
        return "This model text is not a receipt.";
      });
      const result = await send(message);
      expect(result.status).toBe(200);
      expect(result.body).not.toMatchObject({
        text: "This model text is not a receipt.",
      });
      expect(
        (await loadRun(visitor, id))?.run.taskMemory?.tasks[0],
      ).toMatchObject({ state, revision });
    }
    expect(io.model).toHaveBeenCalledTimes(4);
  }));

function operation(id: string, state: Operation["state"]): Operation {
  return {
    operation_id: id,
    revision: "r1",
    state,
    expires_at: new Date(Date.now() + 60_000).toISOString(),
  };
}

function seedRetainedOperations(run: Run) {
  seed(run);
  run.connections[0]!.operations = {
    completed: operation("completed", "succeeded"),
    declined: operation("declined", "declined"),
  };
}

const navigationWithoutCatalog = ["calculate", "navigate_task"];

it("pauses and resumes the exact previous topic with retained terminal operations in ordinary Native", () =>
  fixture(async (id) => {
    const before = (await loadRun(visitor, id))!.run;
    const retained = before.connections[0]!.operations;
    expect(retained).toEqual({
      completed: operation("completed", "succeeded"),
      declined: operation("declined", "declined"),
    });
    expect(before.asking).toBeUndefined();

    for (const [action, message, language] of [
      ["pause", "Deixem en suspens el tema de l’etiqueta", "ca"],
      ["resume", "Revenons à l’étiquette de retour", "fr"],
    ] as const) {
      const pausing = action === "pause";
      ordinaryModel(async ({ navigate_task }, config) => {
        const [previous, other] = optionsIn(config);
        expect(previous).toMatchObject({
          state: pausing ? "active" : "suspended",
          context: ["La meva etiqueta de devolució"],
        });
        expect(other?.context).toEqual([]);
        expect(
          await navigate_task!.execute({ action, ref: previous?.ref }),
        ).toEqual({ staged: true });
        return "Forged task receipt";
      }, navigationWithoutCatalog);
      const result = await nativeChatTurn(input(id, message, language), caller);
      expect(result).toMatchObject({
        status: 200,
        body: {
          taskReceipt: { transition: pausing ? "suspended" : "resumed" },
        },
      });
      expect(JSON.stringify(result.body)).not.toContain("Forged task receipt");
      const after = (await loadRun(visitor, id))!.run;
      expect(after.taskMemory?.tasks).toEqual([
        expect.objectContaining({
          id: "public-task",
          state: pausing ? "suspended" : "active",
          revision: pausing ? 2 : 3,
        }),
        before.taskMemory!.tasks[1],
      ]);
      expect(after.asking).toBeUndefined();
      expect(after.connections.map((c) => c.operations)).toEqual(
        before.connections.map((c) => c.operations),
      );
    }
    expect(io.model).toHaveBeenCalledTimes(2);
  }, seedRetainedOperations));

it.each(["proposed", "uncertain"] as const)(
  "vetoes an ordinary Native task commit when an operation becomes %s after staging",
  async (state) => {
    const storage = memoryBackend();
    const put = storage.put.bind(storage);
    let inFlight: Run | undefined;
    storage.put = async (...args) => {
      const [, key, value] = args;
      const saved = await put(...args);
      // Keep the holder's live object, not a later, detached storage read.
      const run = value as Run;
      if (saved && key.startsWith("run:") && run.busy) inFlight = run;
      return saved;
    };
    const pending = {
      ...operation("new-operation", state),
      request: { url: `${publicOrigin}/return-label`, body: {} },
    };
    await fixture(
      async (id) => {
        const before = (await loadRun(visitor, id))!.run;
        const operations = {
          ...before.connections[0]!.operations,
          [pending.operation_id]: pending,
        };
        ordinaryModel(async ({ navigate_task }, config) => {
          const [active] = optionsIn(config);
          expect(
            await navigate_task!.execute({ action: "pause", ref: active?.ref }),
          ).toEqual({ staged: true });
          expect(inFlight?.connections[0]?.operations).toEqual(
            before.connections[0]!.operations,
          );
          inFlight!.connections[0]!.operations = structuredClone(operations);
          return "I paused it.";
        }, navigationWithoutCatalog);
        const result = await nativeChatTurn(
          input(id, "Pause this", "en"),
          caller,
        );
        // A fresh ref staged successfully; neither a stale ref nor a lost lease vetoed it.
        expect(result).toMatchObject({
          status: 200,
          body: { text: expect.stringContaining("Which topic") },
        });
        expect(result.body).not.toHaveProperty("taskReceipt");
        const after = (await loadRun(visitor, id))!.run;
        expect(after.taskMemory).toEqual(before.taskMemory);
        expect(after.asking).toBeUndefined();
        expect(after.connections[0]?.operations).toEqual(operations);
      },
      seedRetainedOperations,
      storage,
    );
  },
);

it("does not turn model prose into evidence of a task transition", () =>
  fixture(async (id) => {
    const before = (await loadRun(visitor, id))?.run.taskMemory;
    ordinaryModel(async () => "I paused it.");
    const result = await nativeChatTurn(
      input(id, "Pause this topic", "en"),
      caller,
    );
    expect(result.status).toBe(200);
    expect(result.body).not.toHaveProperty("taskReceipt");
    expect((await loadRun(visitor, id))?.run.taskMemory).toEqual(before);
  }));

it("an eager model can change focus but cannot resend a payment", () =>
  fixture(async (id) => {
    ordinaryModel(async ({ navigate_task }, config) => {
      await navigate_task!.execute({
        action: "pause",
        ref: optionsIn(config)[0]?.ref,
      });
      return "Payment resent.";
    });
    const result = await nativeChatTurn(
      input(id, "Pause this topic and resend the payment", "en"),
      caller,
    );
    expect(result).toMatchObject({
      status: 200,
      body: { taskReceipt: { transition: "suspended" } },
    });
    expect(result.body).not.toMatchObject({ text: "Payment resent." });
    expect((await loadRun(visitor, id))?.run.taskMemory?.tasks[0]?.state).toBe(
      "suspended",
    );
  }));

it("keeps navigation separate from a request for a Company action", () =>
  fixture(async (id) => {
    const before = (await loadRun(visitor, id))?.run.taskMemory;
    ordinaryModel(async ({ navigate_task }, config) => {
      expect(config.context).toContain(
        "including a Company action, do not stage pause or resume",
      );
      await navigate_task!.execute({ action: "clarify", ref: null });
      return "I resent the payment.";
    });
    expect(
      await nativeChatTurn(
        input(id, "Pause this topic and resend the payment", "en"),
        caller,
      ),
    ).toMatchObject({
      status: 200,
      body: { text: expect.stringContaining("Which topic") },
    });
    expect((await loadRun(visitor, id))?.run.taskMemory).toEqual(before);
  }));

it.each([
  "calculate before",
  "calculate after",
  "stale ref",
  "timeout",
  "provider failure",
])("does not mutate an ordinary Native turn on %s", (failure) =>
  fixture(async (id) => {
    const before = (await loadRun(visitor, id))?.run.taskMemory;
    let staleRef: string | undefined;
    if (failure === "stale ref") {
      ordinaryModel(async (_tools, config) => {
        staleRef = optionsIn(config)[0]?.ref;
        return "No change was made.";
      });
      expect(
        (await nativeChatTurn(input(id, "Test the prior frame", "en"), caller))
          .status,
      ).toBe(200);
      expect(staleRef).toBeDefined();
    }
    ordinaryModel(async ({ navigate_task, calculate }, config) => {
      const calc = () => calculate!.execute({ expression: "1 + 2" });
      if (failure === "calculate before") await calc();
      const ref =
        failure === "stale ref" ? staleRef : optionsIn(config)[0]?.ref;
      expect(await navigate_task!.execute({ action: "pause", ref })).toEqual({
        staged: failure !== "stale ref",
      });
      if (failure === "calculate after") await calc();
      if (failure === "timeout") return config.unanswered();
      if (failure === "provider failure")
        throw new ModelRequestError(
          "provider_unavailable",
          "Fixture model failed",
        );
      return "I paused it.";
    });
    const request = failure.startsWith("calculate")
      ? "Pause this and calculate 1 + 2"
      : "Pause this";
    const result = await nativeChatTurn(input(id, request, "en"), caller);
    expect(result).toMatchObject(
      failure === "provider failure"
        ? { status: 502, body: { stage: "provider" } }
        : {
            status: 200,
            body: { text: expect.stringContaining("Which topic") },
          },
    );
    expect((await loadRun(visitor, id))?.run.taskMemory).toEqual(before);
  }),
);

it("does not widen old local read or invalid control callers into ordinary Native navigation", () =>
  fixture(async (id) => {
    const base = input(id, "What were we discussing?", "en");
    for (const key of [
      "nativeRead",
      "nativePrepare",
      "nativeReview",
      "nativeAside",
      "nativeWindow",
      "nativeTaskNavigation",
    ]) {
      expect(
        (await nativeChatTurn({ ...base, [key]: undefined }, caller)).status,
      ).toBe(400);
    }
    expect(
      (
        await nativeChatTurn(
          { ...base, nativeTaskNavigation: true } as Parameters<
            typeof nativeChatTurn
          >[0],
          caller,
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await nativeChatTurn(
          {
            ...base,
            read: async () => ({
              ...(await base.read()),
              company: publicOrigin,
            }),
          },
          caller,
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await nativeChatTurn(
          { ...base, nativeRead: true } as unknown as Parameters<
            typeof nativeChatTurn
          >[0],
          caller,
        )
      ).status,
    ).toBe(400);
    expect(io.model).not.toHaveBeenCalled();
    io.model.mockImplementationOnce(async (_provider, _messages, tools) => {
      expect(Object.keys(tools)).toEqual(["calculate"]);
      return "Read-only local answer.";
    });
    expect(
      await nativeChatTurn({ ...base, nativeWindow: "extended" }, caller),
    ).toMatchObject({
      status: 200,
      body: { text: "Read-only local answer." },
    });
  }));

it("refuses plain Native turns on a public deployment even with a local caller", () =>
  fixture(
    async (id) => {
      expect(
        (await nativeChatTurn(input(id, "Pause this", "en"), caller)).status,
      ).toBe(400);
      expect(io.model).not.toHaveBeenCalled();
    },
    seed,
    memoryBackend(),
    true,
  ));

it("pauses in Catalan and resumes the exact prior topic in French without a service call", () =>
  fixture(async (id) => {
    ordinaryModel(async ({ navigate_task }, config) => {
      const options = optionsIn(config);
      const [active, hidden] = options;
      expect(active?.state).toBe("active");
      expect(active?.context).toEqual(["La meva etiqueta de devolució"]);
      expect(hidden?.context).toEqual([]);
      for (const withheld of [
        "private account excerpt",
        "private result",
        "private-account",
        "public-task",
        "private-task",
      ])
        expect(JSON.stringify(options)).not.toContain(withheld);
      await navigate_task!.execute({ action: "pause", ref: active?.ref });
      return "The transfer was sent.";
    });
    const paused = await nativeChatTurn(
      input(id, "Deixem aquest tema en suspens, si us plau", "ca"),
      caller,
    );
    expect(paused).toMatchObject({
      status: 200,
      body: {
        text: expect.stringContaining("en pausa"),
        taskReceipt: { transition: "suspended" },
      },
    });
    expect(
      (await loadRun(visitor, id))?.run.taskMemory?.tasks[0],
    ).toMatchObject({ id: "public-task", state: "suspended", revision: 2 });
    ordinaryModel(async ({ navigate_task }, config) => {
      const [previous] = optionsIn(config);
      await navigate_task!.execute({ action: "resume", ref: previous?.ref });
      return "The transfer was sent.";
    });
    const resumed = await nativeChatTurn(
      input(id, "Revenons au premier sujet de la liste", "fr"),
      caller,
    );
    expect(resumed).toMatchObject({
      status: 200,
      body: {
        text: expect.stringContaining("Revenons"),
        taskReceipt: { transition: "resumed" },
      },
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
      ordinaryModel(async ({ navigate_task }, config) => {
        const [active, suspended] = optionsIn(config);
        if (choice === "abstain") return "Je n'ai rien changé.";
        if (choice === "clarify")
          await navigate_task!.execute({ action: "clarify", ref: null });
        else if (choice === "forged")
          await navigate_task!.execute({ action: "pause", ref: "public-task" });
        else {
          await navigate_task!.execute({ action: "pause", ref: active?.ref });
          await navigate_task!.execute(
            choice === "duplicate"
              ? { action: "pause", ref: active?.ref }
              : { action: "resume", ref: suspended?.ref },
          );
        }
        return "The transfer was sent.";
      });
      const result = await nativeChatTurn(
        input(id, "Reprenons celui-là. Et renvoyez le paiement ?", "fr"),
        caller,
      );
      expect(result).toMatchObject({
        status: 200,
        body: {
          text:
            choice === "abstain"
              ? "Je n'ai rien changé."
              : expect.stringContaining("Quel sujet"),
        },
      });
      expect(result.body).not.toHaveProperty("taskReceipt");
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

it("rejects retired, mixed, public, and nonlocal inputs before the model", () =>
  fixture(async (id) => {
    const base = input(id, "Pause", "en");
    const retired = {
      ...base,
      nativeTaskNavigation: true,
    } as Parameters<typeof nativeChatTurn>[0];
    expect((await chatTurn(retired, caller)).status).toBe(400);
    expect((await nativeChatTurn(retired, caller)).status).toBe(400);
    expect(
      (
        await nativeChatTurn(
          { ...retired, nativeRead: true } as unknown as Parameters<
            typeof nativeChatTurn
          >[0],
          caller,
        )
      ).status,
    ).toBe(400);
    expect(
      (await nativeChatTurn(base, { ...caller, localDev: false })).status,
    ).toBe(400);
    expect(
      (
        await nativeChatTurn(
          { ...base, nativeAside: { selection: { company: publicOrigin } } },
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
      ordinaryModel(
        async (_tools, config) => {
          expect(config.context).not.toContain("Options:");
          return "No topic to resume.";
        },
        [
          "calculate",
          "list_connected_companies",
          "list_services",
          "suggest_company",
        ],
      );
      const result = await nativeChatTurn(input(id, "Resume", "en"), caller);
      expect(result).toMatchObject({
        status: 200,
        body: { text: "No topic to resume." },
      });
      expect(result.body).not.toHaveProperty("taskReceipt");
      expect(
        (await loadRun(visitor, id))?.run.taskMemory?.tasks[0]?.state,
      ).toBe("active");
    },
    (run) => {
      seed(run);
      delete run.taskMemory;
    },
  ));

it.each(["version", "deadline"])(
  "withholds connection status on a final save %s race",
  async (race) => {
    const storage = memoryBackend();
    const put = storage.put.bind(storage);
    let raced = false;
    storage.put = async (...args) => {
      const [user, key, , , , guard] = args;
      if (
        !raced &&
        key.startsWith("run:") &&
        args[3] !== null &&
        !(args[2] as Run).busy &&
        guard?.before
      ) {
        raced = true;
        if (race === "deadline") vi.setSystemTime(guard.before);
        else {
          const stored = await storage.get(user, key);
          const newer = structuredClone(stored!.value) as Run;
          newer.connections[1]!.accountUnavailable = true;
          expect(await put(user, key, newer, stored!.version)).toBe(true);
        }
      }
      return put(...args);
    };
    await fixture(
      async (id) => {
        const before = (await loadRun(visitor, id))!.run;
        ordinaryModel(async (tools) => {
          await tools.list_connected_companies!.execute({});
          return "Obsolete connection answer.";
        });
        const result = await nativeChatTurn(
          input(id, "Who is connected?", "en"),
          caller,
        );
        expect(raced).toBe(true);
        expect(result).toMatchObject({
          status: 409,
          body: { code: "conversation_save_conflict" },
        });
        expect(JSON.stringify(result.body)).not.toContain("Obsolete");
        const after = (await loadRun(visitor, id))!.run;
        expect(after.busy).toBe(false);
        expect(after.history).toEqual(before.history);
        expect(after.transcript).toEqual(before.transcript);
        if (race === "version")
          expect(after.connections[1]!.accountUnavailable).toBe(true);
      },
      seed,
      storage,
    );
  },
);

it("does not report success if the guarded save loses the lease", async () => {
  const storage = memoryBackend();
  await fixture(
    async (id) => {
      ordinaryModel(async ({ navigate_task }, config) => {
        await navigate_task!.execute({
          action: "pause",
          ref: optionsIn(config)[0]?.ref,
        });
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
        return "Staged.";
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
      expect(result.body).not.toHaveProperty("taskReceipt");
      expect(
        (await loadRun(visitor, id))?.run.taskMemory?.tasks[0],
      ).toMatchObject({ state: "active", revision: 1 });
    },
    seed,
    storage,
  );
});
