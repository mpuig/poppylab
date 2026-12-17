import { describe, expect, it, vi } from "vitest";
import { answerQuestion } from "./chat-answers";
import type { ChatRequest } from "./chat-body";
import { askToResume, keepRequest } from "./chat-questions";
import { matchesResumeAnswer, currentResume } from "./chat-resume";
import { rememberedTasks, beginRoutedTask } from "./task-memory";
import { chooseCompany } from "./chat-companies";
import * as several from "./chat-several";
import { recordCompanyTurn, type HeldTurn } from "./chat-turn";
import { connected } from "./company-fixture";
import { jevRoutingContext } from "./jev-routing-context";
import type { Reading } from "./message-reading";
import { turnConnection } from "./routing";
import type { Operation, Run } from "./runtime";
import { forgetEarlier } from "./session-memory";
import {
  resumeTask,
  TASK_CANCELLED,
  TASK_RESUMED,
  taskControlOf,
  taskRoutingContext,
} from "./task-routing-context";
import {
  backToPublic,
  forgetCompany,
  keepEarlierSignIn,
  recordTurn,
  removeConnection,
  shownTranscript,
} from "./transcript";
import type { Caller } from "./web";

const power = "https://power.example";
const bank = "https://bank.example";
const shop = "https://shop.example";
const conversation = (): Run => ({
  expires: Date.now() + 60_000,
  calls: 0,
  busy: false,
  history: [],
  connections: [
    connected(power, "Power Utility"),
    connected(bank, "My Bank"),
    connected(shop, "Corner Shop"),
  ],
});
const followsOn: Reading = {
  language: null,
  kind: "request",
  answer: null,
  besides: null,
  command: null,
  mentions: [],
  follows_on: true,
  outcome: null,
  only_acknowledges: null,
  because: null,
};
const context = (run: Run) =>
  taskRoutingContext(
    run.history,
    new Set(run.connections.map((connection) => connection.url)),
    run.transcript,
  );
const bill = (run: Run) =>
  recordTurn(
    run,
    run.connections[1]!,
    "Check my power bill PRIVATE-012 and what it would leave in checking",
    "PRIVATE-RESULT",
    {
      turn: run.connections.slice(0, 2),
      told: "PRIVATE-MODEL-RESULT",
      typed: null,
    },
  );

async function routeMessage(
  run: Run,
  message: string,
  options: {
    provider?: string;
    reading?: Reading | null | undefined;
    hint?: string | undefined;
    pressed?: ChatRequest["pressed"];
    catalog?: HeldTurn["catalog"];
  } = {},
) {
  const open = run.asking;
  delete run.asking;
  const turn: HeldTurn = {
    conversation: run,
    catalog: options.catalog ?? [],
    modelConfig: { apiKey: undefined, model: undefined },
    provider: options.provider ?? "anthropic",
    message,
    asked: message,
    ...(options.pressed ? {} : { written: message }),
    typed: undefined,
    also: [],
    scope: {
      stage: "request",
      parts: [],
      trace: [],
      knewLost: false,
      did: { changed: false, kept: 0 },
    },
    ...(options.reading !== undefined
      ? { read: async () => (turn.reading = options.reading ?? null) }
      : {}),
    open,
  };
  const request: ChatRequest = {
    body: { companies: true, company: options.hint },
    direct: undefined,
    pressed: options.pressed,
    written: message,
    example: false,
    provider: turn.provider,
    modelConfig: turn.modelConfig,
    turnstile: undefined,
  };
  const beforeRouting = await answerQuestion(turn, request, open, {} as Caller);
  if (beforeRouting && "reply" in beforeRouting)
    return { reply: beforeRouting.reply, turn };
  expect(beforeRouting).toBeUndefined();
  const reply = await chooseCompany(turn, request);
  return { reply, turn };
}

async function typed(...args: Parameters<typeof routeMessage>) {
  const { reply, turn } = await routeMessage(...args);
  expect(turn.scope.connection).toBeUndefined();
  return reply;
}

async function answered(
  run: Run,
  message: string,
  options: Parameters<typeof routeMessage>[2] = {},
) {
  const { reply, turn } = await routeMessage(run, message, options);
  expect(reply).toBeUndefined();
  const at = turn.scope.connection!;
  expect(at).toBeDefined();
  await turn.read?.();
  recordCompanyTurn(turn, at, "Answer", {
    ...(turn.also.length ? { turn: [...turn.also, at] } : {}),
  });
}

describe("history-derived task routing", () => {
  it("does not suspend the balance in the legacy CR-12 history", () => {
    const history = [
      { role: "user", company: "bank", content: "Check my balance" },
      { role: "assistant", company: "bank", content: "ok" },
      { role: "user", company: "bank", content: "What about yesterday?" },
      { role: "assistant", company: "bank", content: "ok" },
      { role: "user", content: "Never mind" },
      { role: "assistant", content: TASK_CANCELLED },
    ] as const;
    const tasks = taskRoutingContext(history, new Set(["bank"]));
    expect(tasks).toEqual({
      active: undefined,
      suspended: [],
      cancelled: true,
    });
    expect(resumeTask(tasks, "previous")).toBeUndefined();
  });

  it.each([
    [
      "en",
      "Check my balance",
      "What about yesterday?",
      "Never mind",
      "Resume the previous task",
    ],
    [
      "es",
      "Consulta mi saldo",
      "¿Y el de ayer?",
      "Olvídalo",
      "Retoma la tarea anterior",
    ],
  ] as const)(
    "keeps one active balance task without a model in %s",
    async (language, first, followUp, cancel, resume) => {
      const run = conversation();
      run.language = language;
      run.connections = [run.connections[1]!];
      await answered(run, first);
      await answered(run, followUp);
      expect(run.history.at(-2)?.continuingTopic).toBeUndefined();
      expect(context(run)).toMatchObject({
        active: { companies: [bank], topic: "balance" },
        suspended: [],
      });
      await typed(run, cancel);
      expect(context(run).suspended).toEqual([]);
      expect(await turnConnection(run, resume)).toEqual({
        taskControl: "noMatch",
      });
    },
  );

  it("retains structured routing evidence and resumes only the distinct suspended task", async () => {
    const run = conversation();
    bill(run);
    await answered(run, "Check my balance", { hint: bank });
    // Not a recognized fallback fragment: the reading supplies the relationship.
    await answered(run, "Could you compare that with the morning it posted?", {
      hint: bank,
      reading: followsOn,
    });
    expect(run.history.at(-2)?.continuingTopic).toBe("balance");
    expect(run.transcript?.at(-2)).not.toHaveProperty("continuingTopic");
    expect(
      shownTranscript({
        history: run.history,
        connections: run.connections,
      }).at(-2),
    ).not.toHaveProperty("continuingTopic");
    await typed(run, "Never mind");
    expect(context(run)).toEqual({
      active: undefined,
      cancelled: true,
      suspended: [{ companies: [power, bank], topic: "bill" }],
    });
    await typed(run, "Resume the previous task");
    expect(context(run).active).toEqual({
      companies: [power, bank],
      topic: "bill",
    });
    expect(run.calls).toBe(0);
  });

  it.each([false, true])(
    "keeps a structured topic past the routing window (several Companies: %s)",
    async (several) => {
      const run = conversation();
      const at = run.connections[1]!;
      const group = several ? run.connections.slice(0, 2) : [at];
      const companies = group.map(({ url }) => url);
      recordTurn(run, at, "Check my balance", "OK", { turn: group });
      for (const day of [
        "Monday",
        "Tuesday",
        "Wednesday",
        "Thursday",
        "Friday",
        "Saturday",
        "Sunday",
      ]) {
        const asked = `And ${day}?`;
        recordCompanyTurn(
          {
            written: asked,
            asked,
            typed: undefined,
            conversation: run,
            reading: followsOn,
          },
          at,
          "OK",
          { turn: group },
        );
      }
      const history = run.history.slice(-12);
      expect(
        history
          .filter(({ role }) => role === "user")
          .map(({ continuingTopic }) => continuingTopic),
      ).toEqual(Array(6).fill("balance"));
      expect(history.some(({ content }) => content.includes("balance"))).toBe(
        false,
      );
      const connected = new Set(run.connections.map(({ url }) => url));
      expect(jevRoutingContext(history, connected)).toEqual({
        active_task: { company: bank, topic: "balance" },
        recent_tasks: [],
      });
      expect(context(run).active).toEqual({ companies, topic: "balance" });
      if (several) {
        expect(
          taskRoutingContext(history, new Set([bank, shop])).active,
        ).toBeUndefined();
        expect(
          await turnConnection(
            run,
            "Could you compare that with last year?",
            undefined,
            {
              ask: async () => "unsure",
              reading: async () => followsOn,
            },
          ),
        ).toEqual({ connection: at, also: [group[0]] });
      }

      await typed(run, "Resume the balance");
      expect(run.history.at(-1)?.resumedTask).toEqual({
        companies,
        topic: "balance",
      });
      await typed(run, "Cancel this task");
      expect(context(run)).toEqual({
        active: undefined,
        suspended: [],
        cancelled: true,
      });
      expect(await turnConnection(run, "Resume the balance")).toEqual({
        taskControl: "noMatch",
      });
      expect(await turnConnection(run, "Do it")).toEqual({
        taskControl: "needRequest",
      });
      forgetEarlier(run);
      expect(context(run)).toEqual({
        active: undefined,
        suspended: [],
        cancelled: false,
      });
      expect(run.calls).toBe(0);
    },
  );

  it.each([
    {
      request: "Actually, my insurance claim",
      company: bank,
      topic: "other",
      reading: { ...followsOn, follows_on: false },
    },
    {
      request: "What about my recent transfers?",
      company: bank,
      topic: "other",
      reading: { ...followsOn, follows_on: false },
    },
    {
      request: "What about my utility bill?",
      company: bank,
      topic: "bill",
      reading: followsOn,
    },
    {
      request: "What about yesterday?",
      company: shop,
      topic: "other",
      reading: followsOn,
    },
  ])(
    "does not continue a balance task for $request routed to $company",
    async ({ request, company, topic, reading }) => {
      const run = conversation();
      await answered(run, "Check my balance", { hint: bank });
      await answered(run, request, { hint: company, reading });
      expect(run.history.at(-2)?.continuingTopic).toBeUndefined();
      expect(context(run)).toMatchObject({
        active: { companies: [company], topic },
        suspended: [{ companies: [bank], topic: "balance" }],
      });
    },
  );

  it("recognizes the Spanish contraction only in a standalone return to a known topic", () => {
    expect(taskControlOf("¡Volvamos al saldo!")).toEqual({ resume: "balance" });
    expect(taskControlOf("Volvamos al recibo")).toEqual({ resume: "bill" });
    expect(taskControlOf("Volvamos al tema anterior")).toEqual({
      resume: "previous",
    });
    expect(taskControlOf("Volvamos al saldo y paga el recibo")).toBeUndefined();
    expect(taskControlOf("Volvamos al mercado")).toBeUndefined();
    expect(taskControlOf("No volvamos al saldo")).toBeUndefined();
  });

  it.each(["Back to the bill", "Volvamos a la factura"])(
    "resumes the ordered group locally with %s, then routes a new follow-up",
    async (message) => {
      const run = conversation();
      if (message.startsWith("Volvamos")) run.language = "es";
      bill(run);
      recordTurn(run, run.connections[1]!, "Show my balance", "A side check");
      expect(context(run).suspended).toEqual([
        { companies: [power, bank], topic: "bill" },
      ]);
      const pending: Operation = {
        operation_id: "pending",
        revision: "r1",
        state: "proposed",
        summary: "Change",
        terms: {},
        expires_at: new Date(Date.now() + 60_000).toISOString(),
      };
      run.connections[1]!.operations = { pending };
      const reply = await typed(run, message);
      expect(reply?.body).toMatchObject({
        mode: "own",
        company: [],
        text: expect.stringContaining(
          run.language === "es" ? "Volvemos" : "back to that topic",
        ),
      });
      expect(run.connections[1]!.operations.pending).toEqual(pending);
      expect(run.calls).toBe(0);
      expect(context(run).active).toEqual({
        companies: [power, bank],
        topic: "bill",
      });

      const ask = vi.fn(async (_question: { prompt: string }) => "unsure");
      expect(
        await turnConnection(run, "How much would be left?", undefined, {
          ask,
          reading: async () => followsOn,
        }),
      ).toEqual({
        connection: run.connections[1],
        also: [run.connections[0]],
      });
      expect(ask).toHaveBeenCalledOnce();
      const { prompt } = ask.mock.calls[0]![0];
      expect(prompt).not.toContain("PRIVATE");
      expect(JSON.parse(prompt)).not.toHaveProperty("last_turn_companies");
      expect(JSON.parse(prompt)).toMatchObject({
        message: "How much would be left?",
        last_turn_company: bank,
        task_context: { active: { companies: [power, bank], topic: "bill" } },
      });
    },
  );

  it("keeps the confirmed ordered task when the resume pair slides the routing window", async () => {
    const run = conversation();
    bill(run);
    for (const message of [
      "Check my balance",
      "What about yesterday?",
      "And today?",
      "Last week?",
      "Last month?",
    ])
      recordTurn(run, run.connections[1]!, message, "Answer");
    const resumed = { companies: [power, bank], topic: "bill" };
    expect(run.history).toHaveLength(12);
    expect(context(run)).toMatchObject({
      active: { companies: [bank], topic: "balance" },
      suspended: [resumed],
    });
    expect((await typed(run, "Resume the bill"))?.body).toMatchObject({
      text: expect.stringContaining("back to that topic"),
    });
    expect(run.history).toHaveLength(14);
    expect(run.history.at(-1)?.resumedTask).toEqual(resumed);
    for (const view of [
      run,
      { history: run.history, connections: run.connections },
    ])
      expect(
        shownTranscript(view).every((entry) => !("resumedTask" in entry)),
      ).toBe(true);
    expect(context(run)).toMatchObject({ active: resumed, cancelled: false });
    expect(run.calls).toBe(0);
    expect(
      await turnConnection(run, "How much would be left?", undefined, {
        ask: async () => "unsure",
        reading: async () => followsOn,
      }),
    ).toEqual({ connection: run.connections[1], also: [run.connections[0]] });
    await typed(run, "Never mind");
    expect(context(run)).toMatchObject({ active: undefined, cancelled: true });
  });

  it.each([
    ["no trusted snapshot", {}],
    [
      "invalid topic",
      { resumedTask: { topic: "invoice", companies: [power, bank] } },
    ],
    [
      "topic mismatch",
      {
        resumedTask: { topic: "balance", companies: [power, bank] },
        content: TASK_RESUMED.balance,
      },
    ],
    ["non-array group", { resumedTask: { topic: "bill", companies: power } }],
    ["empty group", { resumedTask: { topic: "bill", companies: [] } }],
    [
      "oversized group",
      {
        resumedTask: {
          topic: "bill",
          companies: [power, bank, shop, "https://fourth.example"],
        },
      },
    ],
    [
      "duplicate member",
      { resumedTask: { topic: "bill", companies: [power, power] } },
    ],
    [
      "disconnected member",
      {
        resumedTask: {
          topic: "bill",
          companies: ["https://gone.example", bank],
        },
      },
    ],
    [
      "direct reply",
      {
        resumedTask: { topic: "bill", companies: [power, bank] },
        direct: true,
      },
    ],
    [
      "Company reply",
      {
        resumedTask: { topic: "bill", companies: [power, bank] },
        company: bank,
      },
    ],
    [
      "unconfirmed reply",
      {
        resumedTask: { topic: "bill", companies: [power, bank] },
        content: "No matching task",
      },
    ],
  ])(
    "keeps the task cancelled after an invalid resume: %s",
    (_label, reply) => {
      const run = conversation();
      run.connections.push(
        connected("https://fourth.example", "Fourth Company"),
      );
      bill(run);
      recordTurn(run, run.connections[1]!, "Check my balance", "Answer");
      run.history.push(
        { role: "user", content: "Never mind" },
        { role: "assistant", content: TASK_CANCELLED },
        { role: "user", content: "Resume the bill", using: [power, bank] },
        // Exercise the runtime validation of persisted data rather than TS's type checking.
        {
          role: "assistant",
          content: TASK_RESUMED.bill,
          ...reply,
        } as Run["history"][number],
      );
      expect(context(run)).toEqual({
        active: undefined,
        suspended: [{ topic: "bill", companies: [power, bank] }],
        cancelled: true,
      });
    },
  );

  it.each([backToPublic, keepEarlierSignIn, forgetCompany, removeConnection])(
    "does not restore a stale resume snapshot after %s and reconnecting its Company",
    async (reset) => {
      const run = conversation();
      bill(run);
      await typed(run, "Resume the bill");
      run.history = run.history.slice(-2);
      expect(context(run).active?.companies).toEqual([power, bank]);
      const connection = run.connections[0]!;
      reset(run, connection);
      if (!run.connections.includes(connection))
        run.connections.push(connected(power, "Power Utility"));
      expect(run.history).toEqual([]);
      expect(await turnConnection(run, "Resume the bill")).toEqual({
        taskControl: "noMatch",
      });
    },
  );

  it("drops only the active topic; rejects an unanchored follow-up and keeps suspended topics", async () => {
    const run = conversation();
    bill(run);
    recordTurn(run, run.connections[1]!, "Show my balance", "A side check");
    expect((await typed(run, "Cancel this task"))?.body).toMatchObject({
      text: expect.stringContaining("pending approval"),
    });
    expect(context(run)).toMatchObject({
      active: undefined,
      cancelled: true,
      suspended: [{ companies: [power, bank], topic: "bill" }],
    });
    const ask = vi.fn(async () => bank);
    const reading = vi.fn(async () => ({ ...followsOn, follows_on: false }));
    expect(
      await turnConnection(run, "Pay it now please", undefined, {
        ask,
        reading,
      }),
    ).toEqual({ taskControl: "needRequest" });
    expect(ask).not.toHaveBeenCalled();
    expect(reading).not.toHaveBeenCalled();
    expect(
      await turnConnection(run, "Cancel my Corner Shop order", undefined, {
        ask: async () => shop,
      }),
    ).toEqual({ connection: run.connections[2] });
  });

  it.each([
    {
      language: "en",
      cancel: "Never mind",
      followUp: "Do it",
      provider: "demo",
      reading: undefined,
    },
    {
      language: "en",
      cancel: "Cancel this task",
      followUp: "Pay it",
      provider: "anthropic",
      reading: null,
    },
    {
      language: "es",
      cancel: "Olvídalo",
      followUp: "Pues págala",
      provider: "anthropic",
      reading: { ...followsOn, follows_on: false },
    },
    {
      language: "es",
      cancel: "Olvídalo",
      followUp: "Págala ahora, por favor.",
      provider: "anthropic",
      reading: { ...followsOn, follows_on: false },
    },
    {
      language: "en",
      cancel: "Cancel this task",
      followUp: "Pay it now please",
      provider: "anthropic",
      reading: null,
    },
    {
      language: "es",
      cancel: "Olvídalo",
      followUp: "Sí, hazlo ahora por favor",
      provider: "anthropic",
      reading: null,
    },
    {
      language: "es",
      cancel: "Olvídalo",
      followUp: "Sí, continúa",
      provider: "anthropic",
      reading: null,
    },
  ] as const)(
    "asks a fresh request for $followUp after $cancel with one Company",
    async ({ language, cancel, followUp, provider, reading }) => {
      const run = conversation();
      run.language = language;
      run.connections = [run.connections[0]!];
      const connection = run.connections[0]!;
      recordTurn(run, connection, "Show my bill", "The bill is ready");
      expect(await turnConnection(run, followUp)).toEqual({
        connection,
        fallback: true,
      });
      const pending: Operation = {
        operation_id: "pending",
        revision: "r1",
        state: "proposed",
        summary: "Bill payment",
        terms: {},
        expires_at: new Date(Date.now() + 60_000).toISOString(),
      };
      connection.operations = { pending };
      run.asking = {
        approve: [{ company: power, proposal: "pending", revision: "r1" }],
      };
      run.waiting = "Show my bill";
      const wrongReading: Reading = {
        ...followsOn,
        follows_on: false,
        command: "forget",
        answer: {
          option: {
            id: "approve",
            means: "approve",
            proposal: run.asking.approve[0]!,
          },
        },
        because: cancel,
      };
      expect(
        (
          await typed(run, cancel, {
            provider,
            reading: provider === "demo" ? undefined : wrongReading,
          })
        )?.body,
      ).toMatchObject({
        mode: "own",
        company: [],
        text: expect.stringContaining(
          language === "es" ? "He dejado" : "dropped the current topic",
        ),
      });
      expect(run.asking).toBeUndefined();
      expect(run.waiting).toBeUndefined();
      expect(
        (
          await typed(run, followUp, {
            provider,
            reading,
            hint: language === "es" ? power : undefined,
          })
        )?.body,
      ).toMatchObject({
        mode: "own",
        company: [],
        text: expect.stringContaining(
          language === "es" ? "nueva petición" : "new request",
        ),
      });
      expect(run.asking).toBeUndefined();
      expect(run.waiting).toBeUndefined();
      expect(connection.operations.pending).toEqual(pending);
      expect(run.calls).toBe(0);
      expect(context(run).cancelled).toBe(true);
      const fresh =
        language === "es"
          ? "Paga mi factura de electricidad ahora, por favor."
          : "Pay my electricity bill now please";
      const routed = await routeMessage(run, fresh, { reading: followsOn });
      expect(routed.reply).toBeUndefined();
      expect(routed.turn.scope.connection).toBe(connection);
    },
  );

  it("discards the cancelled request waiting for sign-in and resumes a suspended topic without replaying it", async () => {
    const run = conversation();
    bill(run);
    const connection = run.connections[1]!;
    recordTurn(run, connection, "Show my balance", "Sign in first");
    connection.resume = {
      at: Date.now(),
      access: "read",
      asked: "Show my balance",
    };
    run.asking = { signin: { company: bank, access: "read" } };
    await typed(run, "Cancel this task");
    expect(connection.resume).toBeUndefined();
    expect((await typed(run, "Pay it"))?.body).toMatchObject({
      mode: "own",
      company: [],
      text: expect.stringContaining("new request"),
    });
    expect((await typed(run, "Resume the bill"))?.body).toMatchObject({
      mode: "own",
      company: [],
      text: expect.stringContaining("back to that topic"),
    });
    expect(context(run)).toMatchObject({
      active: { companies: [power, bank], topic: "bill" },
      cancelled: false,
    });
    expect(run.calls).toBe(0);
  });

  it.each([6, 80])(
    "never resumes a cancelled login request after %i follow-ups and reload",
    async (count) => {
      let run = conversation();
      const at = run.connections[1]!;
      recordTurn(run, at, "Show my balance", "Sign in first");
      keepRequest(run, at, "Show my balance", { access: "read" }, true);
      at.auth = {
        state: "pending",
        verifier: "mock",
        expires: Date.now() + 60_000,
        issuer: bank,
        scopes: "read",
      };
      for (let n = 0; n < count; n++) {
        const asked = `And day ${n}?`;
        recordCompanyTurn(
          {
            written: asked,
            asked,
            conversation: run,
            typed: undefined,
            reading: followsOn,
          },
          at,
          "OK",
        );
        run.history = run.history.slice(-12);
      }
      run = JSON.parse(JSON.stringify(run)) as Run;
      await typed(run, "Cancel this task");
      const completed = run.connections[1]!;
      expect(completed.auth?.state).toBe("pending");
      delete completed.auth;
      completed.accountToken = "mock-token";
      completed.scopes = "read";
      backToPublic(run, completed);
      expect(askToResume(run, completed)).toBeUndefined();
      expect(await turnConnection(run, "Resume the balance")).toEqual({
        taskControl: "noMatch",
      });
    },
  );

  it("distinguishes two new requests for the same topic and company", async () => {
    const run = conversation();
    await answered(run, "Show my checking balance", { hint: bank });
    await answered(run, "Show my savings balance", { hint: bank });
    expect(await turnConnection(run, "Resume the balance")).toEqual({
      taskControl: "noMatch",
    });
    expect((await typed(run, "Resume the previous task"))?.body).toMatchObject({
      text: expect.stringContaining("back to that topic"),
    });
  });

  it("drops an outstanding sign-in request on cancellation after a local resume", async () => {
    const run = conversation();
    bill(run);
    const [utility, bankConnection] = run.connections;
    utility!.resume = {
      at: Date.now(),
      access: "read",
      asked: run.history[0]!.content,
      read: true,
    };
    recordTurn(run, bankConnection!, "Check my balance", "OK");
    await typed(run, "Resume the bill");
    expect(context(run).active?.topic).toBe("bill");
    expect(utility!.resume).toBeDefined();
    await typed(run, "Cancel this task");
    expect(utility!.resume).toBeUndefined();
    expect(run.calls).toBe(0);
  });

  it("drops the waiting request on a non-primary group member, not a different request on its primary", async () => {
    const run = conversation();
    bill(run);
    const [utility, bankConnection] = run.connections;
    utility!.resume = {
      at: Date.now(),
      access: "read",
      asked: run.history[0]!.content,
      read: true,
    };
    const unrelated = {
      at: Date.now(),
      access: "read" as const,
      asked: "Show a separate invoice from last year",
      read: true as const,
    };
    bankConnection!.resume = unrelated;
    await typed(run, "Cancel this task");
    expect(utility!.resume).toBeUndefined();
    expect(bankConnection!.resume).toEqual(unrelated);
  });

  it("does not widen a named correction back to the earlier group", async () => {
    const run = conversation();
    bill(run);
    const ask = vi.fn(async () => bank);
    expect(
      await turnConnection(
        run,
        "Actually, use Power Utility instead",
        undefined,
        { ask, reading: async () => followsOn },
      ),
    ).toEqual({ connection: run.connections[0] });
    expect(
      await turnConnection(run, "No, not Power Utility", undefined, {
        ask,
        reading: async () => followsOn,
      }),
    ).toEqual({ ask: run.connections, why: "none" });
    expect(ask).not.toHaveBeenCalled();
    expect(
      await turnConnection(run, "Actually, what about $60?", undefined, {
        ask,
        reading: async () => followsOn,
      }),
    ).toEqual({ connection: run.connections[1], also: [run.connections[0]] });
  });

  it("declines ambiguous topic matches; excludes forgotten history and disconnected groups", async () => {
    const run = conversation();
    bill(run);
    recordTurn(run, run.connections[2]!, "Show the invoice", "Other invoice");
    expect(await turnConnection(run, "Resume the bill")).toEqual({
      taskControl: "noMatch",
    });
    run.connections.shift();
    expect(context(run).suspended).toEqual([]);
    forgetEarlier(run);
    expect(run.transcript?.length).toBeGreaterThan(0);
    expect(await turnConnection(run, "Resume the bill")).toEqual({
      taskControl: "noMatch",
    });
  });

  it("only recovers a legacy group from exact retained user and assistant evidence", () => {
    const run = conversation();
    recordTurn(run, run.connections[1]!, "Check my bill", "Read both", {
      turn: run.connections.slice(0, 2),
    });
    delete run.history[0]!.using;
    expect(context(run).active?.companies).toEqual([power, bank]);
    run.history[1]!.content = "Unrelated answer";
    expect(context(run).active?.companies).toEqual([bank]);
  });

  it("keeps the task labels through a structured amount correction and bounds suspended hints", () => {
    const run = conversation();
    bill(run);
    const id = rememberedTasks(run).active?.id;
    const asked = "Actually, $60";
    recordCompanyTurn(
      {
        written: asked,
        asked,
        typed: undefined,
        conversation: run,
        reading: followsOn,
      },
      run.connections[1]!,
      "Recalculated",
      { turn: run.connections.slice(0, 2) },
    );
    expect(run.history.at(-2)).toMatchObject({
      taskId: id,
      continuingTopic: "bill",
    });
    expect(context(run)).toMatchObject({
      active: { companies: [power, bank], topic: "bill" },
      suspended: [],
    });
    for (const connection of run.connections)
      recordTurn(run, connection, "Show my balance", "Answer");
    expect(context(run).suspended).toHaveLength(2);
    expect(context(run).suspended.map((task) => task.companies)).toEqual([
      [bank],
      [power],
    ]);
  });
});

describe("login continuation routing", () => {
  const asked = "Compare my power bill with my checking balance";
  const corrected = "Actually, show only my power bill from Wednesday";
  const read = { access: "read", scopes: ["poppy:read"] } as const;

  function waitForPower(run: Run, recorded = true) {
    const [utility, primary] = run.connections;
    const companies = [utility!, primary!];
    if (recorded)
      recordTurn(run, primary!, asked, "Sign in at Power Utility first", {
        turn: companies,
      });
    else
      beginRoutedTask(
        run,
        asked,
        companies.map((c) => c.url),
      );
    keepRequest(
      run,
      utility!,
      asked,
      { ...read, scopes: [...read.scopes] },
      true,
    );
    return utility!;
  }

  it.each([true, false])(
    "restores ordered participants after reload, even when the first needed sign-in (recorded: %s)",
    async (recorded) => {
      const run = conversation();
      const at = waitForPower(run, recorded);
      expect(at.resume?.companies).toEqual([power, bank]);
      const restored: Run = JSON.parse(JSON.stringify(run));
      // Routing does not have to recover the exact text from model history.
      restored.history = [];
      const utility = restored.connections[0]!;
      Object.assign(utility, { accountToken: "granted", scopes: "poppy:read" });
      const pressed = askToResume(restored, utility)?.choices[0]?.answer;
      expect(pressed).toMatchObject({
        resume: power,
        resumeId: expect.any(String),
      });
      if (!pressed || !("resume" in pressed))
        throw new Error("Expected Continue");
      const { turn, reply } = await routeMessage(restored, "Continue", {
        pressed,
        hint: shop,
      });
      expect(reply).toBeUndefined();
      expect(turn.asked).toBe(asked);
      expect(turn.scope.connection).toBe(restored.connections[1]);
      expect(turn.also).toEqual([utility]);
      expect(utility.resume).toBeUndefined();
    },
  );

  it("uses a legacy wait's exact single-Company anchor, not its wider task hint", async () => {
    const run = conversation();
    const at = waitForPower(run);
    const wait = at.resume!;
    delete wait.companies;
    run.history = [
      { role: "user", company: power, content: asked, taskId: wait.taskId! },
      { role: "assistant", company: power, content: "Sign in first" },
    ];
    run.transcript = [];
    Object.assign(at, { accountToken: "granted", scopes: "poppy:read" });
    const pressed = askToResume(run, at)?.choices[0]?.answer;
    if (!pressed || !("resume" in pressed))
      throw new Error("Expected Continue");
    const { turn, reply } = await routeMessage(run, "Continue", { pressed });
    expect(reply).toBeUndefined();
    expect(turn.scope.connection).toBe(at);
    expect(turn.also).toEqual([]);
  });

  it("restores the scripted pair without billing at the sign-in Company alone", async () => {
    const run = conversation();
    const asked = "Pay my Fernwick bill from checking.";
    const [utility, primary] = run.connections;
    recordTurn(run, primary!, asked, "Sign in first", {
      turn: [utility!, primary!],
    });
    keepRequest(run, utility!, asked, { access: "read" });
    utility!.accountToken = "granted";
    const catalog = [
      { url: power, name: "Fernwick", key: "fernwick" },
      { url: bank, name: "Harborline", key: "harborline" },
    ].map((c) => ({ ...c, topics: [], area: {}, oneAccountPerSession: false }));
    const pressed = askToResume(run, utility!)?.choices[0]?.answer;
    if (!pressed || !("resume" in pressed))
      throw new Error("Expected Continue");
    const noNetwork = new Error("scripted pair dispatched");
    const severalTurn = vi
      .spyOn(several, "severalTurn")
      .mockRejectedValueOnce(noNetwork);
    try {
      await expect(
        routeMessage(run, "Continue", {
          pressed,
          catalog,
          provider: "demo",
          hint: shop,
        }),
      ).rejects.toBe(noNetwork);
      expect(severalTurn).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ asked }),
        [utility, primary],
        primary,
      );
    } finally {
      severalTurn.mockRestore();
    }
  });

  it.each([
    "participant removed",
    "participant access lost",
    "requested scope missing",
  ] as const)("rejects a once-valid Continue when %s", async (change) => {
    const run = conversation();
    const [utility, at] = run.connections;
    Object.assign(at!, { accountToken: "bank-grant", scopes: "poppy:read" });
    waitForPower(run);
    Object.assign(utility!, {
      accountToken: "power-grant",
      scopes: "poppy:read",
    });
    const pressed = askToResume(run, utility!)?.choices[0]?.answer;
    if (!pressed || !("resume" in pressed))
      throw new Error("Expected Continue");
    if (change === "participant removed") run.connections.splice(1, 1);
    else if (change === "participant access lost")
      at!.accountUnavailable = true;
    else utility!.scopes = "";
    expect(currentResume(run, run.asking)).toBeUndefined();
    const { turn, reply } = await routeMessage(run, "Continue", { pressed });
    expect(reply).toBeDefined();
    expect(turn.asked).toBe("Continue");
    expect(turn.scope.connection).toBeUndefined();
    expect(turn.also).toEqual([]);
  });

  it("does not route a supplied unknown target to the last remaining Company", async () => {
    const run = conversation();
    run.connections.splice(1);
    const { turn, reply } = await routeMessage(run, "Show my balance", {
      hint: bank,
    });
    expect(reply).toBeDefined();
    expect(turn.scope.connection).toBeUndefined();
  });

  it("invalidates the pending wait before a narrowed correction has an answer or a new consent", async () => {
    const run = conversation();
    const at = waitForPower(run);
    at.auth = {
      state: "pending",
      verifier: "mock",
      expires: Date.now() + 60_000,
      issuer: power,
      scopes: "poppy:read",
    };
    run.asking = { signin: { company: power, access: "read" } };
    const { turn } = await routeMessage(run, corrected, { hint: power });
    expect(turn.asked).toBe(corrected);
    expect(at.resume).toBeUndefined();
    expect(at.auth?.state).toBe("pending");
    Object.assign(at, { accountToken: "granted", scopes: "poppy:read" });
    expect(askToResume(run, at)).toBeUndefined();
    expect(shownTranscript(run).some((entry) => entry.goOn?.auto)).toBe(false);
  });

  it("disarms an advertised automatic button and uses a fresh nonce for a corrected, narrowed wait", async () => {
    const run = conversation();
    const at = waitForPower(run);
    Object.assign(at, { accountToken: "granted", scopes: "poppy:read" });
    const stale = askToResume(run, at)?.choices[0]?.answer;
    if (!stale || !("resume" in stale)) throw new Error("Expected Continue");
    expect(shownTranscript(run).at(-1)?.goOn?.auto).toBe(true);
    const { turn } = await routeMessage(run, corrected, { hint: power });
    expect(turn.asked).toBe(corrected);
    expect(shownTranscript(run).at(-1)?.goOn).toBeUndefined();
    recordCompanyTurn(turn, at, "Sign in first");
    keepRequest(run, at, corrected, { access: "read" }, true);
    const next = askToResume(run, at)?.choices[0]?.answer;
    if (!next || !("resume" in next)) throw new Error("Expected Continue");
    expect(matchesResumeAnswer(run.asking, stale)).toBe(false);
    const rejected = await routeMessage(structuredClone(run), "Continue", {
      pressed: stale,
    });
    expect(rejected.reply).toBeDefined();
    expect(rejected.turn.asked).toBe("Continue");
    const resumed = await routeMessage(run, "Continue", {
      pressed: next,
      hint: bank,
    });
    expect(resumed.reply).toBeUndefined();
    expect(resumed.turn.asked).toBe(corrected);
    expect(resumed.turn.scope.connection).toBe(at);
    expect(resumed.turn.also).toEqual([]);
    expect(rememberedTasks(run).active?.companies).toEqual([power]);
  });
});
