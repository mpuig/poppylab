import { expect, it, vi } from "vitest";
import { severalTurn } from "./chat-several";
import type { HeldTurn } from "./chat-turn";
import { connected } from "./company-fixture";
import { runModel, summarize } from "./observed-model";
import { ProposalsFull } from "./operation-store";
import { connect } from "./runtime";

vi.mock("./observed-model", () => ({ runModel: vi.fn(), summarize: vi.fn() }));
vi.mock("./runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./runtime")>()),
  connect: vi.fn(),
}));

it.each(["returns an answer", "fails"])(
  "settles the first Company's ProposalsFull before the answer is flushed when the provider %s",
  async (provider) => {
    const power = connected("https://power.example", "Power");
    const bank = connected("https://bank.example", "Bank");
    const companies = [power, bank];
    const first = new ProposalsFull();
    const later = new ProposalsFull();
    vi.mocked(connect).mockImplementation(async (connection) => ({
      "propose.change": {
        description: "Proposes a change.",
        schema: { type: "object" },
        execute: async () => {
          throw connection === power ? first : later;
        },
      },
    }));
    const text = vi.fn();
    const turn: HeldTurn = {
      scope: {
        connection: bank,
        stage: "request",
        parts: [],
        trace: [],
        knewLost: false,
        did: { changed: false, kept: 0 },
      },
      conversation: {
        expires: Date.now() + 60000,
        calls: 0,
        busy: true,
        connections: companies,
        history: [
          { role: "user", content: "Earlier request" },
          { role: "assistant", content: "x".repeat(36000) },
          { role: "user", content: "Recent request" },
          { role: "assistant", content: "Recent reply" },
        ],
      },
      catalog: [],
      provider: "openai-compatible",
      modelConfig: { apiKey: undefined, model: "fixture" },
      message: "Use both Companies.",
      asked: "Use both Companies.",
      typed: undefined,
      also: [power],
      stream: { line: vi.fn(), text },
    };
    const prior = turn.conversation.history;
    vi.mocked(summarize).mockResolvedValueOnce({
      whole: true,
      text: "Earlier conversation.",
    });
    const failures: unknown[] = [];
    vi.mocked(runModel).mockImplementationOnce(
      async (_p, _m, tools, config) => {
        expect(Object.keys(tools)).toEqual([
          "power__propose_change",
          "bank__propose_change",
          "calculate",
        ]);
        for (const name of ["power__propose_change", "bank__propose_change"])
          await tools[name]!.execute().catch((error: unknown) =>
            failures.push(error),
          );
        config!.onText!("Buffered answer");
        if (provider === "fails") throw new Error("Provider failed");
        return "Buffered answer";
      },
    );

    await expect(severalTurn(turn, companies, bank)).rejects.toBe(first);
    expect(failures).toEqual([first, later]);
    expect(turn.scope.failure?.connection).toBe(power);
    expect(turn.scope.failure?.error).toBe(first);
    expect(text).not.toHaveBeenCalled();
    expect(turn.conversation.history).toBe(prior);
    expect(turn.conversation.summary).toBeUndefined();
  },
);
