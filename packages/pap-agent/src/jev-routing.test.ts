import { afterEach, describe, expect, it, vi } from "vitest";
import { connected } from "./company-fixture";
import { jevRoutingContext } from "./jev-routing-context";
import { turnConnection } from "./routing";
import type { Run, Turn } from "./runtime";
import { forgetEarlier } from "./session-memory";
import { SIGNALS } from "./system-one";
import { recordTurn } from "./transcript";

const fernwick = "https://fernwick.example";
const harborline = "https://harborline.example";
const message = "Pues págala";
const noul = (noul: number) => ({ type: "noul", noul });
const target = (choice: string) => ({
  type: "choice",
  choice,
  confidence: 0.95,
});

function conversation(): Run {
  const run: Run = {
    protocol: "1.0",
    expires: Date.now() + 60000,
    calls: 0,
    busy: false,
    history: [],
    connections: [
      connected(fernwick, "Fernwick"),
      connected(harborline, "Harborline"),
    ],
  };
  recordTurn(
    run,
    run.connections[0]!,
    "Mira mi factura de Fernwick, ref PRIVATE-123",
    "Debes $156.37",
  );
  recordTurn(
    run,
    run.connections[1]!,
    "¿Qué saldo tengo en Harborline?",
    "Checking account PRIVATE-456",
  );
  return run;
}

function mockJev(overrides: Record<string, unknown> = {}) {
  vi.stubEnv("TYPESAFE_API_KEY", "test-key");
  const fetchMock = vi.fn(async (_url: string, _init: RequestInit) =>
    Response.json({
      answers: {
        target: target(fernwick),
        needs_multiple: noul(0.02),
        correction: noul(0.02),
        topic_change: noul(0.02),
        continuation: noul(0.95),
        interruption: noul(0.02),
        ...overrides,
      },
    }),
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("Jev routing context", () => {
  it("can route the elliptical payment request to the earlier bill rather than the latest balance", async () => {
    const run: Run = JSON.parse(JSON.stringify(conversation()));
    const ids = run.taskMemory!.tasks.map((task) => task.id);
    run.history = [];
    delete run.transcript;
    const fetchMock = mockJev();
    const ask = vi.fn(async () => harborline);
    expect(await turnConnection(run, message, undefined, { ask })).toEqual({
      connection: run.connections[0],
    });
    expect(ask).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = String(fetchMock.mock.calls[0]![1].body);
    expect(body).not.toMatch(/PRIVATE-|156\.37|Mira mi factura|Qué saldo/);
    for (const id of ids) expect(body).not.toContain(id);
    const { state, questions } = JSON.parse(body);
    expect(state).toEqual({
      message,
      active_task: { company: harborline, topic: "balance" },
      recent_tasks: [{ company: fernwick, topic: "bill" }],
      companies: [
        { origin: fernwick, name: "Fernwick", connected: true },
        { origin: harborline, name: "Harborline", connected: true },
      ],
    });
    expect(Object.keys(questions).sort()).toEqual(
      ["target", "needs_multiple", ...Object.keys(SIGNALS)].sort(),
    );
    for (const [name, instructions] of Object.entries(SIGNALS))
      expect(questions[name]).toEqual({ type: "noul", instructions });
  });

  it("bounds the history scan and omits direct, summary, outcome and disconnected turns", () => {
    const user: Turn = { role: "user", content: "factura", company: fernwick };
    const unrelated: Turn = {
      role: "assistant",
      content: "balance",
      company: harborline,
    };
    const eligible: Turn = { ...user, content: "saldo", company: harborline };
    const connected = new Set([fernwick, harborline]);
    const history = [
      user,
      ...Array<Turn>(12).fill(unrelated),
      { ...user, direct: true as const },
      { ...user, summary: true as const },
      { ...user, outcome: true as const },
      { ...user, company: "https://removed.example" },
      eligible,
      eligible,
    ];
    expect(jevRoutingContext(history, connected)).toEqual({
      active_task: { company: harborline, topic: "balance" },
      recent_tasks: [],
    });
  });

  it("does not reconstruct forgotten tasks from the visible transcript", async () => {
    const run = conversation();
    const fetchMock = mockJev();
    forgetEarlier(run);
    expect(run.transcript?.length).toBeGreaterThan(0);
    const ask = vi.fn(async () => "unsure");
    expect(
      await turnConnection(run, message, undefined, { ask }),
    ).toMatchObject({ ask: run.connections });
    expect(ask).toHaveBeenCalledOnce();
    expect(
      JSON.parse(String(fetchMock.mock.calls[0]![1].body)).state,
    ).not.toHaveProperty("active_task");
  });

  it.each([
    { correction: noul(0.9) },
    { interruption: noul(0.9) },
    { topic_change: noul(0.9) },
    { needs_multiple: noul(0.9) },
    { continuation: { type: "noul", noul: "0.95" } },
    { correction: undefined },
    { target: target("unsure") },
  ])(
    "defers risky, conflicting, or unusable answers to ordinary routing (%j)",
    async (answers) => {
      mockJev(answers);
      const run = conversation();
      const ask = vi.fn(async () => "unsure");
      expect(
        await turnConnection(run, message, undefined, { ask }),
      ).toMatchObject({ ask: run.connections });
      expect(ask).toHaveBeenCalledOnce();
    },
  );

  it("allows a fresh target on a topic change and does not override a named company", async () => {
    mockJev({ topic_change: noul(0.95), continuation: noul(0.02) });
    const run = conversation();
    const ask = vi.fn(async () => "unsure");
    expect(
      await turnConnection(
        run,
        "When is my next electric bill due?",
        undefined,
        { ask },
      ),
    ).toEqual({ connection: run.connections[0] });
    expect(ask).not.toHaveBeenCalled();
    expect(
      await turnConnection(run, "What is my Harborline balance?", undefined, {
        ask,
      }),
    ).toEqual({ connection: run.connections[1] });
    expect(ask).toHaveBeenCalledOnce();
  });

  it("keeps ordinary routing when Jev times out", async () => {
    const run = conversation();
    vi.stubEnv("TYPESAFE_API_KEY", "test-key");
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_url: string, init: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init.signal!.addEventListener(
              "abort",
              () => reject(init.signal!.reason),
              { once: true },
            );
          }),
      ),
    );
    expect(
      await turnConnection(run, message, undefined, {
        timeout: 5,
        ask: async () => fernwick,
      }),
    ).toEqual({ connection: run.connections[0] });
  });

  it("keeps ordinary routing when Jev rejects the request", async () => {
    const run = conversation();
    vi.stubEnv("TYPESAFE_API_KEY", "test-key");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 503 })),
    );
    expect(
      await turnConnection(run, message, undefined, {
        ask: async () => fernwick,
      }),
    ).toEqual({ connection: run.connections[0] });
  });
});
