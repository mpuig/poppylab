/**
 * The free model's provider: the AI SDK's OpenAI-compatible model with
 * every call handed to a Workers AI binding, here a fake one.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { askModel, runModel, WORKERS_AI_MODEL } from "./server";

afterEach(() => {
  vi.restoreAllMocks();
});

type Input = {
  messages: Array<{ role: string; content: unknown }>;
  tools?: Array<{ function: { name: string } }>;
  max_tokens?: number;
  chat_template_kwargs?: { enable_thinking: boolean };
};
const completion = (message: Record<string, unknown>, neurons = 10) => ({
  choices: [
    {
      index: 0,
      message: { role: "assistant", ...message },
      finish_reason: message.tool_calls ? "tool_calls" : "stop",
    },
  ],
  usage: { prompt_tokens: 100, completion_tokens: 10, neurons },
});
/**
 * A streamed call as the binding sends it: OpenAI's chunks, each with its
 * own tokens' Neurons and padding, then the call's usage in the older
 * shape, then `[DONE]`, cut at odd places as a network would.
 */
const streamed = (deltas: Array<Record<string, unknown>>, neurons = 1) => {
  const chunk = (delta: Record<string, unknown>, finish: string | null) => ({
    id: "c1",
    object: "chat.completion.chunk",
    created: 1,
    model: "@cf/google/gemma-4-26b-a4b-it-external",
    choices: [
      {
        index: 0,
        delta: {
          reasoning_content: null,
          ...delta,
          // A stream names each tool call by its place.
          ...(Array.isArray(delta.tool_calls)
            ? {
                tool_calls: delta.tool_calls.map((c: object, index) => ({
                  index,
                  ...c,
                })),
              }
            : {}),
        },
        finish_reason: finish,
      },
    ],
    usage: { prompt_tokens: 0, completion_tokens: 1, neurons: 0.03 },
    p: "padding",
  });
  const tools = deltas.some((d) => d.tool_calls);
  const events = [
    chunk({ role: "assistant", content: "" }, null),
    ...deltas.map((d) => chunk(d, null)),
    chunk({}, tools ? "tool_calls" : "stop"),
    {
      response: "",
      usage: { prompt_tokens: 50, completion_tokens: 9, neurons },
    },
  ].map((event) => `data: ${JSON.stringify(event)}\n\n`);
  const bytes = new TextEncoder().encode(`${events.join("")}data: [DONE]\n\n`);
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (let at = 0; at < bytes.length; at += 37)
        controller.enqueue(bytes.slice(at, at + 37));
      controller.close();
    },
  });
};
const call = (name: string) => ({
  content: null,
  tool_calls: [
    {
      id: `call_${name}`,
      type: "function",
      function: { name, arguments: "{}" },
    },
  ],
});

async function toolRoundTrip(result: unknown) {
  const execute = vi.fn(async () => result);
  const binding = {
    run: vi.fn(async (_model: string, input: Record<string, unknown>) =>
      (input as Input).messages.some((m) => m.role === "tool")
        ? completion({ content: "Done." })
        : completion(call("read")),
    ),
  };
  const answer = await runModel(
    "workers-ai",
    [{ role: "user", content: "Read this." }],
    { read: { description: "Read", execute } },
    { workersAi: { binding } },
  );
  const input = binding.run.mock.calls[1]![1] as Input;
  return {
    content: input.messages.find((m) => m.role === "tool")?.content,
    answer,
    execute,
    binding,
  };
}

describe("Workers AI through its binding", () => {
  it("runs a tool loop, sends the assistant's empty content as text, and reports each call's Neurons", async () => {
    const inputs: Input[] = [];
    const binding = {
      run: vi.fn(async (_model: string, input: Record<string, unknown>) => {
        inputs.push(input as Input);
        return inputs.length === 1
          ? completion(call("list_products"), 16.5)
          : completion({ content: "Apples." }, 21);
      }),
    };
    const onUsage = vi.fn();
    const execute = vi.fn(async () => ({ products: ["Apples"] }));
    const text = await runModel(
      "workers-ai",
      [{ role: "user", content: "What do you sell?" }],
      { list_products: { description: "List products", execute } },
      { workersAi: { binding, onUsage } },
    );
    expect(text).toBe("Apples.");
    expect(execute).toHaveBeenCalledTimes(1);
    expect(binding.run.mock.calls.map(([model]) => model)).toEqual([
      WORKERS_AI_MODEL,
      WORKERS_AI_MODEL,
    ]);
    expect(inputs[0]!.tools!.map((t) => t.function.name)).toEqual([
      "list_products",
    ]);
    // The binding refuses `content: null` after a tool call (5006).
    const assistant = inputs[1]!.messages.find((m) => m.role === "assistant")!;
    expect(assistant.content).toBe("");
    // Thinking stays on for a turn.
    expect(inputs[0]!.chat_template_kwargs).toBeUndefined();
    expect(onUsage.mock.calls).toEqual([[16.5], [21]]);
  });

  it.each([
    ["oversized ASCII", { detail: "a".repeat(16_000), requested: "tail" }],
    ["oversized UTF-8", { detail: "界".repeat(6_000), requested: "tail" }],
    ["split surrogate", { detail: "😀".repeat(8_000), requested: "tail" }],
    [
      "nested status",
      {
        nested: { status: "approval_required" },
        detail: "a".repeat(16_000),
        requested: "tail",
      },
    ],
  ])(
    "sends a bounded JSON omission rather than partial data: %s",
    async (_case, result) => {
      const { content, answer, execute, binding } = await toolRoundTrip(result);
      expect(typeof content).toBe("string");
      const notice = JSON.parse(content as string);
      expect(notice).toBe(
        "Tool result omitted: it exceeded the size limit. Its contents are not available.",
      );
      expect(
        new TextEncoder().encode(content as string).byteLength,
      ).toBeLessThanOrEqual(16_000);
      expect(answer).toBe("Done.");
      expect(execute).toHaveBeenCalledOnce();
      expect(binding.run).toHaveBeenCalledTimes(2);
      expect(result.requested).toBe("tail");
    },
  );

  it.each([
    ["exact UTF-8 limit", { detail: "界".repeat(5_329) }],
    [
      "ordinary approval",
      { status: "approval_required", terms: { detail: "牛乳 🥛" } },
    ],
    ["ordinary cancellation", { declined: true }],
    ["undefined", undefined],
  ])("leaves the JSON serialization unchanged: %s", async (_case, result) => {
    const { content } = await toolRoundTrip(result);
    expect(content).toBe(JSON.stringify(result) ?? "null");
  });

  it.each([
    [
      "approval_required",
      "Nothing was done; the exact terms are waiting for approval in chat.",
    ],
    [
      "outcome_unknown",
      "The previous approval's outcome is unknown; nothing new was proposed.",
    ],
  ])(
    "preserves %s without sending oversized terms",
    async (status, meaning) => {
      const result = { status, terms: { detail: "界".repeat(6_000) } };
      const { content, execute, binding } = await toolRoundTrip(result);
      expect(JSON.parse(content as string)).toBe(
        `Tool result omitted: it exceeded the size limit. Returned status: ${status}. ${meaning}`,
      );
      expect(execute).toHaveBeenCalledOnce();
      expect(binding.run).toHaveBeenCalledTimes(2);
    },
  );

  it("does not serialize a tool result after caller scope loss", async () => {
    const controller = new AbortController();
    const reason = new Error("Caller scope reduced");
    const toJSON = vi.fn(() => ({ detail: "界".repeat(6_000) }));
    const execute = vi.fn(async () => {
      controller.abort(reason);
      return { toJSON };
    });
    const binding = { run: vi.fn(async () => completion(call("read"))) };
    await expect(
      runModel(
        "workers-ai",
        [{ role: "user", content: "Read this." }],
        { read: { description: "Read", execute } },
        { workersAi: { binding }, signal: controller.signal },
      ),
    ).rejects.toBe(reason);
    expect(execute).toHaveBeenCalledOnce();
    expect(toJSON).not.toHaveBeenCalled();
    expect(binding.run).toHaveBeenCalledOnce();
  });

  it("takes two steps more than another model, and no more", async () => {
    const binding = {
      run: vi.fn(async () => completion(call("list_products"))),
    };
    await runModel(
      "workers-ai",
      [{ role: "user", content: "Loop" }],
      {
        list_products: {
          description: "List products",
          execute: async () => ({}),
        },
      },
      { workersAi: { binding } },
    );
    expect(binding.run).toHaveBeenCalledTimes(7);
  });

  it("asks a short question with thinking off, so it fits its tokens", async () => {
    const binding = {
      run: vi.fn(async (_model: string, _input: Record<string, unknown>) =>
        completion({ content: "https://bank-demo.poppylab.dev" }),
      ),
    };
    const answer = await askModel(
      "workers-ai",
      { system: "Which Company?", prompt: "what is my bank account" },
      { workersAi: { binding } },
    );
    expect(answer).toBe("https://bank-demo.poppylab.dev");
    const input = binding.run.mock.calls[0]![1] as Input;
    expect(input.chat_template_kwargs).toEqual({ enable_thinking: false });
    expect(input.max_tokens).toBe(64);
  });

  it("says what the visitor can do when the allocation is used up or the binding fails", async () => {
    const failing = (message: string) => ({
      run: vi.fn(async () => {
        throw new Error(message);
      }),
    });
    const ask = (binding: ReturnType<typeof failing>) =>
      askModel(
        "workers-ai",
        { system: "s", prompt: "p" },
        { workersAi: { binding } },
      ).catch((error: Error & { code?: string }) => error);
    const used = await ask(
      failing("4006: you have used up your daily free allocation"),
    );
    expect(used).toMatchObject({
      code: "provider_quota",
      message:
        "The free model is busy or has used its allowance for now. Try again later, or switch to Demo mode or your own model.",
    });
    const broken = await ask(failing("5000: internal detail never shown"));
    expect(broken).toMatchObject({ code: "provider_unavailable" });
    expect(String((broken as Error).message)).not.toContain("internal detail");
  });

  it("estimates fallback Neurons when Workers AI omits or zeros usage.neurons", async () => {
    const responses: Array<Record<string, unknown>> = [
      {
        choices: [
          {
            index: 0,
            message: { role: "assistant", content: "from tokens" },
            finish_reason: "stop",
          },
        ],
        usage: { prompt_tokens: 450, completion_tokens: 60 },
      },
      {
        choices: [
          {
            index: 0,
            message: { role: "assistant", content: "small tokens" },
            finish_reason: "stop",
          },
        ],
        usage: { prompt_tokens: 50, completion_tokens: 10, neurons: 0 },
      },
      {
        choices: [
          {
            index: 0,
            message: { role: "assistant", content: "no usage" },
            finish_reason: "stop",
          },
        ],
      },
      {
        choices: [
          {
            index: 0,
            message: { role: "assistant", content: "negative neurons" },
            finish_reason: "stop",
          },
        ],
        usage: { prompt_tokens: 300, completion_tokens: 5, neurons: -10 },
      },
    ];
    let index = 0;
    const binding = {
      run: vi.fn(async () => responses[index++]!),
    };
    const onUsage = vi.fn();
    for (let i = 0; i < responses.length; i++) {
      await askModel(
        "workers-ai",
        { system: "s", prompt: "p" },
        { workersAi: { binding, onUsage } },
      );
    }
    expect(onUsage.mock.calls).toEqual([[51], [20], [20], [31]]);
  });

  it("streams the answer through the binding, tools and all, and counts the whole call's Neurons once", async () => {
    const inputs: Array<Input & { stream?: boolean }> = [];
    const binding = {
      run: vi.fn(async (_model: string, input: Record<string, unknown>) => {
        inputs.push(input as Input);
        return inputs.length === 1
          ? streamed([{ tool_calls: call("list_products").tool_calls }], 2.5)
          : streamed(
              [
                { content: "We sell" },
                { content: " apples. They" },
                { content: " are fresh." },
              ],
              1.75,
            );
      }),
    };
    const onUsage = vi.fn();
    const pieces: string[] = [];
    const text = await runModel(
      "workers-ai",
      [{ role: "user", content: "What do you sell?" }],
      {
        list_products: {
          description: "List products",
          execute: async () => ({ products: ["Apples"] }),
        },
      },
      { workersAi: { binding, onUsage }, onText: (t) => pieces.push(t) },
    );
    expect(text).toBe("We sell apples. They are fresh.");
    expect(pieces.join("").trim()).toBe(text);
    expect(pieces.slice(0, 3)).toEqual([
      "We sell",
      " apples. They",
      " are fresh.",
    ]);
    expect(inputs.map((input) => input.stream)).toEqual([true, true]);
    // The binding still refuses `content: null` after a tool call.
    const assistant = inputs[1]!.messages.find((m) => m.role === "assistant")!;
    expect(assistant.content).toBe("");
    // Each call's total, from the binding's last event: not every chunk's.
    expect(onUsage.mock.calls).toEqual([[2.5], [1.75]]);
  });

  it("keeps what the model said before a tool, as a paragraph of the answer", async () => {
    let calls = 0;
    const binding = {
      run: vi.fn(async () =>
        ++calls === 1
          ? streamed([
              { content: "Let me look." },
              { tool_calls: call("list_products").tool_calls },
            ])
          : streamed([{ content: "Apples." }]),
      ),
    };
    const pieces: string[] = [];
    const text = await runModel(
      "workers-ai",
      [{ role: "user", content: "What do you sell?" }],
      {
        list_products: {
          description: "List products",
          execute: async () => ({}),
        },
      },
      { workersAi: { binding }, onText: (t) => pieces.push(t) },
    );
    expect(text).toBe("Let me look.\n\nApples.");
    expect(pieces.join("").trim()).toBe(text);
  });

  it("answers whole when the stream fails before anything was said or done", async () => {
    let calls = 0;
    const binding = {
      run: vi.fn(async (_model: string, input: Record<string, unknown>) => {
        calls++;
        if (input.stream) return { not: "a stream" };
        return completion({ content: "Apples." });
      }),
    };
    const pieces: string[] = [];
    const text = await runModel(
      "workers-ai",
      [{ role: "user", content: "What do you sell?" }],
      {},
      { workersAi: { binding }, onText: (t) => pieces.push(t) },
    );
    expect(text).toBe("Apples.");
    expect(pieces).toEqual([]);
    expect(calls).toBe(2);
  });

  it("is refused without a binding", async () => {
    await expect(
      askModel("workers-ai", { system: "s", prompt: "p" }),
    ).rejects.toThrow(/runs only on the deployed site/);
  });

  it("aborts a hanging binding call on timeout without unhandled rejection", async () => {
    let rejectLate: ((error: Error) => void) | undefined;
    const binding = {
      run: vi.fn(
        () =>
          new Promise((_resolve, reject) => {
            rejectLate = reject;
          }),
      ),
    };
    const onUsage = vi.fn();
    const error = await askModel(
      "workers-ai",
      { system: "s", prompt: "p" },
      { workersAi: { binding, onUsage } },
      { timeout: 25, maxOutputTokens: 400 },
    ).catch((err: Error & { code?: string }) => err);
    expect(error).toMatchObject({ code: "provider_timeout" });
    expect(onUsage).not.toHaveBeenCalled();
    // Settling the losing binding promise later must not cause an unhandled rejection.
    rejectLate?.(new Error("binding failed after timeout"));
    await new Promise((resolve) => setTimeout(resolve, 10));
  });

  it("counts late non-streaming Neurons and cancels a late stream after timeout", async () => {
    let resolveLateCompletion: ((value: unknown) => void) | undefined;
    const nonStreamingBinding = {
      run: vi.fn(
        () =>
          new Promise((resolve) => {
            resolveLateCompletion = resolve;
          }),
      ),
    };
    const onUsage = vi.fn();
    const askError = await askModel(
      "workers-ai",
      { system: "s", prompt: "p" },
      { workersAi: { binding: nonStreamingBinding, onUsage } },
      { timeout: 25, maxOutputTokens: 400 },
    ).catch((err: Error & { code?: string }) => err);
    expect(askError).toMatchObject({ code: "provider_timeout" });
    expect(onUsage).not.toHaveBeenCalled();

    resolveLateCompletion?.(completion({ content: "late" }, 37.5));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(onUsage.mock.calls).toEqual([[37.5]]);

    const controller = new AbortController();
    vi.spyOn(AbortSignal, "timeout").mockReturnValue(controller.signal);
    let resolveLateStream: ((value: unknown) => void) | undefined;
    const streamingBinding = {
      run: vi.fn(
        () =>
          new Promise((resolve) => {
            resolveLateStream = resolve;
            queueMicrotask(() =>
              controller.abort(
                new DOMException(
                  "The operation was aborted due to timeout",
                  "TimeoutError",
                ),
              ),
            );
          }),
      ),
    };
    const streamUsage = vi.fn();
    const streamError = await runModel(
      "workers-ai",
      [{ role: "user", content: "Hello?" }],
      {},
      {
        workersAi: { binding: streamingBinding, onUsage: streamUsage },
        onText: () => {},
      },
    ).catch((err: Error & { code?: string }) => err);
    expect(streamError).toMatchObject({ code: "provider_timeout" });

    const cancel = vi.fn();
    resolveLateStream?.(new ReadableStream<Uint8Array>({ cancel }));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(streamUsage).not.toHaveBeenCalled();
  });

  it("removes the abort listener added for the binding when it settles normally", async () => {
    const controller = new AbortController();
    const origAdd = controller.signal.addEventListener.bind(controller.signal);
    const origRemove = controller.signal.removeEventListener.bind(
      controller.signal,
    );
    const active = new Set<EventListenerOrEventListenerObject>();
    const addedForBinding: EventListenerOrEventListenerObject[] = [];
    let bindingStarted = false;
    vi.spyOn(controller.signal, "addEventListener").mockImplementation(
      (type, listener, options) => {
        if (type === "abort" && listener) {
          active.add(listener);
          if (bindingStarted) addedForBinding.push(listener);
        }
        origAdd(type, listener, options);
      },
    );
    vi.spyOn(controller.signal, "removeEventListener").mockImplementation(
      (type, listener, options) => {
        if (type === "abort" && listener) active.delete(listener);
        origRemove(type, listener, options);
      },
    );
    vi.spyOn(AbortSignal, "timeout").mockReturnValue(controller.signal);
    const binding = {
      run: vi.fn(() => {
        bindingStarted = true;
        return new Promise((resolve) =>
          queueMicrotask(() => resolve(completion({ content: "ok" }))),
        );
      }),
    };
    const answer = await askModel(
      "workers-ai",
      { system: "s", prompt: "p" },
      { workersAi: { binding } },
    );
    expect(answer).toBe("ok");
    expect(addedForBinding).toHaveLength(1);
    expect(active.has(addedForBinding[0]!)).toBe(false);
    expect(active.size).toBe(0);
  });

  it("aborts a hanging non-streaming runModel call on timeout", async () => {
    const controller = new AbortController();
    vi.spyOn(AbortSignal, "timeout").mockReturnValue(controller.signal);
    const binding = {
      run: vi.fn(
        () =>
          new Promise(() => {
            queueMicrotask(() =>
              controller.abort(
                new DOMException(
                  "The operation was aborted due to timeout",
                  "TimeoutError",
                ),
              ),
            );
          }),
      ),
    };
    const error = await runModel(
      "workers-ai",
      [{ role: "user", content: "Hello?" }],
      {},
      { workersAi: { binding } },
    ).catch((err: Error & { code?: string }) => err);
    expect(error).toMatchObject({ code: "provider_timeout" });
    expect(binding.run).toHaveBeenCalledTimes(1);
  });

  it("does not invoke the binding when the signal is already aborted", async () => {
    vi.spyOn(AbortSignal, "timeout").mockReturnValue(
      AbortSignal.abort(
        new DOMException(
          "The operation was aborted due to timeout",
          "TimeoutError",
        ),
      ),
    );
    const binding = {
      run: vi.fn(async () => completion({ content: "never" })),
    };
    const error = await askModel(
      "workers-ai",
      { system: "s", prompt: "p" },
      { workersAi: { binding } },
    ).catch((err: Error & { code?: string }) => err);
    expect(error).toMatchObject({ code: "provider_timeout" });
    expect(binding.run).not.toHaveBeenCalled();
  });

  it("throws provider_timeout on a streaming abort before any output instead of falling back to whole", async () => {
    const controller = new AbortController();
    vi.spyOn(AbortSignal, "timeout").mockReturnValue(controller.signal);
    const binding = {
      run: vi.fn(
        () =>
          new Promise(() => {
            queueMicrotask(() =>
              controller.abort(
                new DOMException(
                  "The operation was aborted due to timeout",
                  "TimeoutError",
                ),
              ),
            );
          }),
      ),
    };
    const error = await runModel(
      "workers-ai",
      [{ role: "user", content: "Hello?" }],
      {},
      { workersAi: { binding }, onText: () => {} },
    ).catch((err: Error & { code?: string }) => err);
    expect(error).toMatchObject({ code: "provider_timeout" });
    expect(binding.run).toHaveBeenCalledTimes(1);
  });

  it("ends with what was written plus unanswered when a streaming turn times out after a tool call", async () => {
    const controller = new AbortController();
    vi.spyOn(AbortSignal, "timeout").mockReturnValue(controller.signal);
    let calls = 0;
    const binding = {
      run: vi.fn(async () => {
        calls++;
        if (calls === 1) {
          return streamed([
            { content: "Let me look." },
            { tool_calls: call("list_products").tool_calls },
          ]);
        }
        // Step 2 returns a stream that hangs until the timeout signal aborts it.
        return new ReadableStream<Uint8Array>({
          start() {
            queueMicrotask(() =>
              controller.abort(
                new DOMException(
                  "The operation was aborted due to timeout",
                  "TimeoutError",
                ),
              ),
            );
          },
        });
      }),
    };
    const execute = vi.fn(async () => ({ products: ["Apples"] }));
    const pieces: string[] = [];
    const text = await runModel(
      "workers-ai",
      [{ role: "user", content: "What do you sell?" }],
      { list_products: { description: "List products", execute } },
      {
        workersAi: { binding },
        onText: (t) => pieces.push(t),
        unanswered: () => "Stopped after checking.",
      },
    );
    expect(execute).toHaveBeenCalledTimes(1);
    expect(binding.run).toHaveBeenCalledTimes(2);
    expect(text).toBe("Let me look.\n\nStopped after checking.");
    expect(pieces.join("").trim()).toBe(text);
  });

  it("ends with what was written plus unanswered when a non-streaming turn times out after a tool call", async () => {
    const controller = new AbortController();
    vi.spyOn(AbortSignal, "timeout").mockReturnValue(controller.signal);
    let calls = 0;
    const binding = {
      run: vi.fn(() => {
        calls++;
        if (calls === 1) {
          return Promise.resolve(
            completion({
              content: "Let me look.",
              tool_calls: call("list_products").tool_calls,
            }),
          );
        }
        return new Promise(() => {
          queueMicrotask(() =>
            controller.abort(
              new DOMException(
                "The operation was aborted due to timeout",
                "TimeoutError",
              ),
            ),
          );
        });
      }),
    };
    const execute = vi.fn(async () => ({ products: ["Apples"] }));
    const text = await runModel(
      "workers-ai",
      [{ role: "user", content: "What do you sell?" }],
      { list_products: { description: "List products", execute } },
      {
        workersAi: { binding },
        unanswered: () => "Stopped after checking.",
      },
    );
    expect(execute).toHaveBeenCalledTimes(1);
    expect(binding.run).toHaveBeenCalledTimes(2);
    expect(text).toBe("Let me look.\n\nStopped after checking.");
  });

  it("serializes a tool returning undefined as null instead of failing the tool call", async () => {
    const inputs: Input[] = [];
    const binding = {
      run: vi.fn(async (_model: string, input: Record<string, unknown>) => {
        inputs.push(input as Input);
        return inputs.length === 1
          ? completion(call("void_tool"))
          : completion({ content: "Done." });
      }),
    };
    const execute = vi.fn(async () => undefined);
    const text = await runModel(
      "workers-ai",
      [{ role: "user", content: "Run the tool." }],
      { void_tool: { description: "Returns nothing", execute } },
      { workersAi: { binding } },
    );
    expect(text).toBe("Done.");
    expect(execute).toHaveBeenCalledTimes(1);
    const toolMessage = inputs[1]!.messages.find((m) => m.role === "tool");
    expect(toolMessage).toBeDefined();
    expect(toolMessage!.content).toBe("null");
  });
});
