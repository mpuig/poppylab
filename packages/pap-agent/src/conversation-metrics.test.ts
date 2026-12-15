import { expect, it, vi } from "vitest";
import { turnEvents } from "./answer-stream";
import type { ConversationObservation } from "./conversation-metrics";
import { observe } from "./observe";
import { askModel, runModel, summarize } from "./observed-model";
import { runWithAgentRuntime } from "./runtime-config";
import { ConversationReadConflict } from "./runs";
import { RunNotSaved } from "./run-size";

vi.mock("@poppy-lab/llm-adapters/server", () => ({
  askModel: async () => {
    throw new Error("private failure");
  },
  summarize: async () => ({ text: "private", whole: true }),
  runModel: async (
    _provider: unknown,
    _messages: unknown,
    _tools: unknown,
    config: { onMetric?: typeof observe },
  ) => {
    config?.onMetric?.("recovery.answer");
    return "private answer";
  },
}));

it("isolates overlapping requests and never serializes prompts, errors, answers or unknown labels", async () => {
  const a: ConversationObservation[] = [],
    b: ConversationObservation[] = [];
  await Promise.all([
    runWithAgentRuntime({ observe: (s) => a.push(s) }, async () => {
      await expect(
        askModel("private", { system: "private", prompt: "private" }),
      ).rejects.toThrow("private failure");
      await summarize("private", { system: "private", prompt: "private" });
      observe("private" as never);
    }),
    runWithAgentRuntime({ observe: (s) => b.push(s) }, async () => {
      expect(await runModel("private", [], {})).toBe("private answer");
      expect(new RunNotSaved("conflict")).toBeInstanceOf(Error);
      expect(new ConversationReadConflict()).toBeInstanceOf(Error);
    }),
  ]);
  observe("turn.success");
  expect(a.map((s) => s.metric)).toEqual([
    "system_two.question_error",
    "system_two.summary",
  ]);
  expect(b.map((s) => s.metric)).toEqual([
    "recovery.answer",
    "system_two.answer",
    "storage.save_conflict",
    "storage.read_conflict",
  ]);
  expect(JSON.stringify([a, b])).not.toContain("private");
  expect(a[0]).toEqual({
    schema: "poppy.conversation.v1",
    metric: "system_two.question_error",
    ms: expect.any(Number),
  });
});

it("does not block or repeat model calls if the observer throws or rejects", async () => {
  for (const observe of [
    () => {
      throw new Error("sink");
    },
    () => Promise.reject(new Error("sink")),
    () => new Promise<void>(() => {}),
  ]) {
    await runWithAgentRuntime({ observe }, async () => {
      expect(await runModel("private", [], {})).toBe("private answer");
    });
  }
});

it("binds stream cancellation to its original request, not the reader's scope", async () => {
  const samples: ConversationObservation[] = [];
  const other = vi.fn();
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const response = await runWithAgentRuntime(
    { observe: (s) => samples.push(s) },
    () =>
      turnEvents(async (send) => {
        send({ type: "message.delta" });
        await pending;
        return { last: { type: "turn" } };
      }),
  );
  await runWithAgentRuntime({ observe: other }, () => response.body!.cancel());
  release();
  expect(other).not.toHaveBeenCalled();
  expect(samples.map((s) => s.metric)).toEqual(["stream.cancelled"]);
});

it("measures a single emitted non-empty delta or the final JSON answer, never an error", async () => {
  const samples: ConversationObservation[] = [];
  await runWithAgentRuntime({ observe: (s) => samples.push(s) }, async () => {
    const response = await turnEvents(async (send) => {
      for (const text of [" ", "private", "private"]) {
        const delta = { type: "message.delta", text };
        send(delta);
      }
      return { last: { type: "turn" } };
    });
    await response.text();
    for (const type of ["answer", "error"])
      await turnEvents(async () => ({
        last: { type, body: { text: "private" } },
        instead: () => new Response(),
      }));
  });
  expect(samples.map((s) => s.metric)).toEqual([
    "first_text.delta",
    "first_text.final",
  ]);
  expect(JSON.stringify(samples)).not.toContain("private");
});
