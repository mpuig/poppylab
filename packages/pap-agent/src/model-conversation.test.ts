import { ModelRequestError } from "@poppy-lab/llm-adapters/server";
import { beforeEach, expect, it, vi } from "vitest";
import { connected } from "./company-fixture";
import { signalScopeLoss } from "./scope-loss";
import { forgetReducedScope } from "./transcript";
import { answerConversation } from "./model-conversation";
import {
  forgetEarlier,
  MEMORY_LIMITS,
  tokensOf,
  wouldSummarize,
} from "./session-memory";

const io = vi.hoisted(() => ({ runModel: vi.fn(), summarize: vi.fn() }));
vi.mock("./observed-model", () => io);

beforeEach(() => {
  io.runModel.mockReset();
  io.summarize.mockReset().mockResolvedValue({
    whole: true,
    text: "The user asked about an account.",
  });
});

const figure = "The balance is €765.43.";
const tooLong = () => new ModelRequestError("provider_context", "Too long.");
function fixture() {
  const sent: string[] = [];
  const turn: Parameters<typeof answerConversation>[0] = {
    provider: "openai-compatible",
    modelConfig: { apiKey: "fixture", model: "fixture" },
    asked: "How much?",
    message: "How much?",
    typed: undefined,
    stream: { text: (s) => sent.push(s), line: vi.fn() },
    scope: { stage: "request", trace: [], did: { changed: false, kept: 0 } },
    conversation: {
      expires: Date.now() + 60000,
      calls: 0,
      busy: true,
      connections: [],
      history: [
        { role: "user", content: "Earlier request" },
        { role: "assistant", content: figure + " x".repeat(1500) },
        { role: "user", content: "Recent request" },
        { role: "assistant", content: "Recent reply" },
      ],
    },
  };
  const execute = vi.fn(async () => ({ answer: figure }));
  const tool = { description: "Test", schema: { type: "object" }, execute };
  const options = {
    prepare: vi.fn(() => ({
      instructions: "Answer briefly.",
      tools: { read: tool },
      metadata: { list: tool },
    })),
    unanswered: () => "No answer.",
    finish: vi.fn(),
  };
  return { turn, options, sent, execute };
}

it.each(["read", "list"])(
  "records a failed %s before execution and never replays it",
  async (name) => {
    const { turn, options, execute } = fixture();
    const calls: string[] = [];
    execute.mockImplementationOnce(async () => {
      expect(calls).toEqual([name]);
      throw tooLong();
    });
    io.runModel.mockImplementation(async (_p, _m, tools) =>
      tools[name].execute({}),
    );
    await expect(
      answerConversation(turn, {
        ...options,
        onTool: (key) => calls.push(key),
      }),
    ).rejects.toMatchObject({ code: "provider_context" });
    expect(execute).toHaveBeenCalledTimes(1);
    expect(io.runModel).toHaveBeenCalledTimes(1);
    expect(options.finish).toHaveBeenCalledTimes(1);
  },
);

it.each(["standard", "extended"] as const)(
  "uses only the retry context as evidence for final and streamed amounts: %s",
  async (window) => {
    const { turn, options, sent } = fixture();
    io.runModel
      .mockRejectedValueOnce(tooLong())
      .mockImplementationOnce(async (_p, messages, _t, config) => {
        expect(JSON.stringify(messages)).not.toContain("765.43");
        config.onText(figure);
        return figure;
      });
    const text = await answerConversation(turn, { ...options, window });
    expect(io.runModel).toHaveBeenCalledTimes(2);
    expect(options.prepare).toHaveBeenCalledTimes(2);
    expect(options.finish).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(turn.scope.context)).not.toContain("765.43");
    expect(text).not.toContain("765.43");
    expect(sent.join("")).not.toContain("765.43");
  },
);

it.each(["standard", "extended"] as const)(
  "compacts only above the %s threshold and preserves whole exchanges",
  async (window) => {
    const { turn, options } = fixture();
    const run = turn.conversation;
    const threshold = window === "standard" ? 8000 : 16000;
    const keep = threshold / 2;
    run.history = [];
    let total = tokensOf(turn.asked);
    const words = [
      "early trains",
      "accessible museums",
      "quiet parks",
      "local lunches",
      "coastal walks",
    ];
    for (let i = 0; total < threshold - 200; i++) {
      const user = `What about ${words[i % words.length]} for day ${i + 1}?`;
      const assistant = `For day ${i + 1}, reserve the morning for ${words[i % words.length]}. Leave room for a break near the river and check the timetable before heading back to the station.`;
      run.history.push(
        { role: "user", content: user },
        { role: "assistant", content: assistant },
      );
      total += tokensOf(user) + tokensOf(assistant);
    }
    const last = run.history.at(-1)!;
    last.content += " ".repeat(4 * (threshold - total));
    expect(wouldSummarize(run, turn.asked, window)).toBe(false);
    last.content += " more";
    expect(wouldSummarize(run, turn.asked, window)).toBe(true);
    const original = run.history.slice();
    io.runModel.mockResolvedValueOnce("Done.");
    await answerConversation(turn, { ...options, window });
    expect(io.summarize).toHaveBeenCalledTimes(1);
    expect(run.history[0]!.role).toBe("user");
    expect(run.history).toEqual(original.slice(-run.history.length));
    const size = run.history.reduce((sum, t) => sum + tokensOf(t.content), 0);
    expect(size).toBeLessThanOrEqual(keep);
    expect(size).toBeGreaterThan(keep - 100);
    expect(MEMORY_LIMITS.stored).toBe(24000);
  },
);

it("never resurrects forgotten turns when a compacted attempt fails", async () => {
  const { turn, options } = fixture();
  const run = turn.conversation;
  run.history[1]!.content = "x".repeat(36000);
  io.runModel.mockImplementationOnce(async () => {
    forgetEarlier(run);
    throw Error("provider lost");
  });
  await expect(answerConversation(turn, options)).rejects.toThrow(
    "provider lost",
  );
  expect(io.summarize).toHaveBeenCalledOnce();
  expect(run.history.length).toBe(0);
  expect(run.summary).toBeUndefined();
});

it("restores extended history if the compacted call fails", async () => {
  const { turn, options } = fixture();
  const run = turn.conversation;
  run.history[1]!.content = "x".repeat(68000);
  const prior = structuredClone(run.history);
  io.runModel.mockRejectedValueOnce(new Error("offline failure"));
  await expect(
    answerConversation(turn, { ...options, window: "extended" }),
  ).rejects.toThrow("offline failure");
  expect(io.summarize).toHaveBeenCalledTimes(1);
  expect(run.history).toEqual(prior);
  expect(run.summary).toBeUndefined();
});

it.each(["read", "list", "text"])(
  "never retries a context error after %s",
  async (action) => {
    const { turn, options, execute } = fixture();
    io.runModel.mockImplementationOnce(async (_p, _m, tools, config) => {
      if (action === "text") config.onText("Partial");
      else await tools[action].execute({});
      throw tooLong();
    });
    await expect(answerConversation(turn, options)).rejects.toMatchObject({
      code: "provider_context",
    });
    expect(io.runModel).toHaveBeenCalledTimes(1);
    expect(io.summarize).not.toHaveBeenCalled();
    expect(execute).toHaveBeenCalledTimes(action === "text" ? 0 : 1);
    expect(options.finish).toHaveBeenCalledTimes(1);
  },
);

it("does not flush a buffered fragment when local tool settlement fails", async () => {
  const { turn, options, sent } = fixture();
  turn.conversation.history[1]!.content = "x".repeat(36000);
  const prior = structuredClone(turn.conversation.history);
  options.finish.mockRejectedValueOnce(new Error("No room for the proposal"));
  io.runModel.mockImplementationOnce(async (_p, _m, _tools, config) => {
    config.onText("Buffered answer");
    return "Buffered answer";
  });
  await expect(answerConversation(turn, options)).rejects.toThrow(
    "No room for the proposal",
  );
  expect(sent).toEqual([]);
  expect(io.summarize).toHaveBeenCalledOnce();
  expect(turn.conversation.summary).toBeUndefined();
  expect(turn.conversation.history).toEqual(prior);
});

it.each(["list", "read"])(
  "distinguishes metadata and business evidence from %s",
  async (action) => {
    const { turn, options, sent } = fixture();
    turn.conversation.history = [];
    io.runModel.mockImplementationOnce(async (_p, _m, tools, config) => {
      await tools[action].execute({});
      config.onText(figure);
      return figure;
    });
    const text = await answerConversation(turn, options);
    expect(text.includes("765.43")).toBe(action === "read");
    expect(sent.join("").includes("765.43")).toBe(action === "read");
  },
);

it("does not install a summary completed after its grant lost scopes", async () => {
  const { turn, options } = fixture();
  const run = turn.conversation;
  const c = connected("https://bank.example", "Bank", "balance profile");
  run.connections = [c];
  run.history = Array.from({ length: 24 }, (_, i) => ({
    content: figure + "x".repeat(1700),
    role: i % 2 === 0 ? "user" : "assistant",
    company: c.url,
    accounts: [c.url],
  }));
  io.summarize.mockImplementationOnce(async () => {
    forgetReducedScope(run, c);
    signalScopeLoss(run, c);
    return { whole: true, text: figure };
  });
  await expect(answerConversation(turn, options)).rejects.toMatchObject({
    name: "AccountScopeReduced",
  });
  expect(io.summarize).toHaveBeenCalledOnce();
  expect(io.runModel).not.toHaveBeenCalled();
  expect(run.summary).toBeUndefined();
  expect(run.history).toEqual([]);
});
