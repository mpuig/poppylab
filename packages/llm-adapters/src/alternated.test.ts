/**
 * The turns as each provider is sent them: the roles alternate, the
 * user's first, whatever the caller gives. The agent sends the summary of
 * the conversation's earlier part as a user turn before the first user
 * turn, and two lines of its own can come in a row.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { alternated, askModel, runModel } from "./server";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

/** A summary, then turns with two of the same role in a row. */
const turns: Array<{ role: "user" | "assistant"; content: string }> = [
  { role: "user", content: "(Session memory: …)" },
  { role: "user", content: "¿cuánto debo?" },
  { role: "assistant", content: "183,78 USD." },
  { role: "assistant", content: "Company operation succeeded." },
  { role: "user", content: "¿y ahora?" },
];
const alternate = (roles: string[]) => {
  expect(roles[0]).toBe("user");
  roles.forEach((role, i) => i && expect(role).not.toBe(roles[i - 1]));
};

describe("the turns a model is sent", () => {
  it("alternate, the user's first, with nothing left out", () => {
    expect(alternated(turns)).toEqual([
      { role: "user", content: "(Session memory: …)\n\n¿cuánto debo?" },
      {
        role: "assistant",
        content: "183,78 USD.\n\nCompany operation succeeded.",
      },
      { role: "user", content: "¿y ahora?" },
    ]);
    expect(
      alternated([
        { role: "assistant", content: "Hecho." },
        { role: "user", content: "gracias" },
      ]).map((m) => m.role),
    ).toEqual(["user", "assistant", "user"]);
  });

  it("alternate at Workers AI's binding", async () => {
    const binding = {
      run: vi.fn(async () => ({
        choices: [
          {
            index: 0,
            message: { role: "assistant", content: "Vale." },
            finish_reason: "stop",
          },
        ],
        usage: { prompt_tokens: 1, completion_tokens: 1, neurons: 1 },
      })),
    };
    await runModel("workers-ai", turns, {}, { workersAi: { binding } });
    const input = (binding.run.mock.calls[0] as unknown[])[1] as {
      messages: Array<{ role: string }>;
    };
    alternate(
      input.messages.filter((m) => m.role !== "system").map((m) => m.role),
    );
  });

  /** The provider's request body, with `answer` as its response. */
  const capture = (answer: unknown) => {
    const bodies: Array<Record<string, unknown>> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        bodies.push(JSON.parse(String(init?.body)));
        return Response.json(answer);
      }),
    );
    return bodies;
  };

  it("alternate at an OpenAI-compatible endpoint", async () => {
    vi.stubEnv("OPENAI_BASE_URL", "https://llm.example/v1");
    vi.stubEnv("OPENAI_API_KEY", "key");
    const bodies = capture({
      id: "c1",
      object: "chat.completion",
      created: 1,
      model: "m",
      choices: [
        {
          index: 0,
          message: { role: "assistant", content: "Vale." },
          finish_reason: "stop",
        },
      ],
    });
    await runModel("openai-compatible", turns, {});
    const messages = bodies[0]!.messages as Array<{ role: string }>;
    alternate(messages.filter((m) => m.role !== "system").map((m) => m.role));
  });

  it("alternate at Anthropic", async () => {
    const bodies = capture({
      id: "msg_1",
      type: "message",
      role: "assistant",
      model: "claude-sonnet-4-6",
      content: [{ type: "text", text: "Vale." }],
      stop_reason: "end_turn",
      usage: { input_tokens: 1, output_tokens: 1 },
    });
    await runModel("anthropic", turns, {}, { apiKey: "key" });
    alternate(
      (bodies[0]!.messages as Array<{ role: string }>).map((m) => m.role),
    );
  });

  it("alternate at Gemini", async () => {
    const bodies = capture({
      candidates: [
        {
          content: { role: "model", parts: [{ text: "Vale." }] },
          finishReason: "STOP",
        },
      ],
      usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1 },
    });
    await runModel("google", turns, {}, { apiKey: "key" });
    alternate(
      (bodies[0]!.contents as Array<{ role: string }>).map((m) =>
        m.role === "model" ? "assistant" : m.role,
      ),
    );
  });
});

describe("Workers AI's words for a request too long", () => {
  const failing = (message: string) => ({
    run: vi.fn(async () => {
      throw new Error(message);
    }),
  });
  const code = (message: string) =>
    askModel(
      "workers-ai",
      { system: "s", prompt: "p" },
      { workersAi: { binding: failing(message) } },
    ).catch((error: { code?: string }) => error.code);

  it("are a request too long for the context, and a slow one is not", async () => {
    expect(
      await code("5021: The input exceeds the model's context window"),
    ).toBe("provider_context");
    expect(await code("Too many input tokens for this model")).toBe(
      "provider_context",
    );
    expect(await code("The model took too long to respond")).toBe(
      "provider_unavailable",
    );
    expect(await code("Request is taking too long, timed out")).toBe(
      "provider_unavailable",
    );
  });
});
