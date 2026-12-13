import { describe, expect, it, vi } from "vitest";
import { answerQuestion } from "./chat-answers";
import type { ChatRequest } from "./chat-body";
import { chooseCompany } from "./chat-companies";
import type { HeldTurn } from "./chat-turn";
import { connected } from "./company-fixture";
import type { Reading } from "./message-reading";
import { turnConnection } from "./routing";
import type { Operation, Run } from "./runtime";
import { forgetEarlier } from "./session-memory";
import { taskRoutingContext } from "./task-routing-context";
import { recordTurn } from "./transcript";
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

async function routeTyped(
  run: Run,
  message: string,
  options: {
    provider?: string;
    reading?: Reading | null | undefined;
    hint?: string | undefined;
  } = {},
) {
  const open = run.asking;
  delete run.asking;
  const turn: HeldTurn = {
    conversation: run,
    catalog: [],
    modelConfig: { apiKey: undefined, model: undefined },
    provider: options.provider ?? "anthropic",
    message,
    asked: message,
    written: message,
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
    prepare: vi.fn(),
  };
  const request: ChatRequest = {
    body: { companies: true, company: options.hint },
    direct: undefined,
    pressed: undefined,
    written: message,
    example: false,
    provider: turn.provider,
    modelConfig: turn.modelConfig,
    turnstile: undefined,
  };
  const beforeRouting = await answerQuestion(turn, request, open, {} as Caller);
  expect(beforeRouting).toBeUndefined();
  const reply = await chooseCompany(turn, request);
  return { reply, turn };
}

async function typed(...args: Parameters<typeof routeTyped>) {
  const { reply, turn } = await routeTyped(...args);
  expect(turn.scope.connection).toBeUndefined();
  expect(turn.prepare).not.toHaveBeenCalled();
  return reply;
}

describe("history-derived task routing", () => {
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
      expect(JSON.parse(prompt)).toMatchObject({
        message: "How much would be left?",
        task_context: { active: { companies: [power, bank], topic: "bill" } },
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
      const routed = await routeTyped(run, fresh, { reading: followsOn });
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

  it("keeps the same task labels through an amount correction and bounds suspended hints", () => {
    const run = conversation();
    bill(run);
    recordTurn(run, run.connections[1]!, "Actually, $60", "Recalculated", {
      turn: run.connections.slice(0, 2),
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
