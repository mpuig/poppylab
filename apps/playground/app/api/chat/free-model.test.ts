/**
 * The chat route with the free model: a turn past Turnstile runs the
 * model through the Workers AI binding and counts what it cost; a turn
 * without a good token, or past a limit, runs in demo mode and says why
 * in one line. The real runtime and adapters; only the network, the
 * binding and Turnstile's answer are replaced.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const transport = vi.hoisted(() =>
  vi.fn<(url: string, init?: RequestInit) => Promise<unknown>>(),
);
const discover = vi.hoisted(() => vi.fn());
vi.mock("@poppy-lab/pap-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@poppy-lab/pap-client")>()),
  protocolRequest: transport,
  discoverCompany: discover,
}));
vi.mock("node:fs/promises", () => ({
  mkdir: vi.fn(async () => {}),
  writeFile: vi.fn(async () => {}),
  readFile: vi.fn(async () => {
    throw Object.assign(new Error("fixture missing"), { code: "ENOENT" });
  }),
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      name.includes("visitor") ? { value: "f".repeat(43) } : undefined,
    set: vi.fn(),
  }),
}));
vi.mock("@poppy-lab/pap-agent/deployment", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@poppy-lab/pap-agent/deployment")>()),
  serving: () => true,
  publicMode: () => false,
  isAccountCompany: () => true,
  proposalsAllowed: () => true,
}));
import {
  connected,
  discovered,
  READING_INTRO,
  readingAnswer,
  ROUTING_INTRO,
  routingAsBefore,
} from "@poppy-lab/pap-agent/testing";
import { receiptFor } from "../approval-fixture";
import { createIdentity } from "@poppy-lab/pap-client";
import { configureAgentRuntime } from "@poppy-lab/pap-agent/deployment";
import {
  addNeurons,
  dailyNeurons,
  FREE_LIMITS,
  neuronsToday,
} from "@poppy-lab/pap-agent/free-model";
import { buildPlaygroundRuntimeConfig } from "@/lib/agent";
import {
  configureBackend,
  memoryBackend,
  seedRun,
} from "@poppy-lab/pap-agent/runs";
import type { Run } from "@poppy-lab/pap-agent/runtime";
import { POST } from "./route";

const shop = "https://shop.papsandbox.com";
const api = {
  servers: [{ url: shop }],
  paths: { "/api/products": { get: { operationId: "list_products" } } },
};

/** What the reading of the User's message costs, in Neurons. */
const READING_NEURONS = 2.5;
/** The binding's call for the reading of the User's message, if this is one. */
/** What the routing question costs, in Neurons. */
const ROUTING_NEURONS = 1.5;
/**
 * The binding's call for the reading of the User's message, or for the
 * routing question (asked since the catalog has other Companies to offer),
 * if this is one: the reading reads English, and the routing question
 * answers with the one connected Company.
 */
const reading = (model: string, input: Record<string, unknown>) => {
  const text = JSON.stringify(input.messages ?? []);
  const routing = text.includes(ROUTING_INTRO);
  if (!text.includes(READING_INTRO) && !routing) return undefined;
  (routing ? routings : readings).push({ model, input });
  const messages = input.messages as Array<{ content: string }>;
  return {
    choices: [
      {
        index: 0,
        message: {
          role: "assistant",
          content: routing
            ? routingAsBefore(messages.at(-1)!.content)
            : readingAnswer({ language: "en" }),
        },
        finish_reason: "stop",
      },
    ],
    usage: {
      prompt_tokens: 10,
      completion_tokens: 5,
      neurons: routing ? ROUTING_NEURONS : READING_NEURONS,
    },
  };
};
const routings: Array<{ model: string; input: Record<string, unknown> }> = [];
const readings: Array<{ model: string; input: Record<string, unknown> }> = [];
/** What the binding was asked, and what it answers: a tool call, then words. */
const asked: Array<{ model: string; input: Record<string, unknown> }> = [];
const binding = {
  run: vi.fn(async (model: string, input: Record<string, unknown>) => {
    const read = reading(model, input);
    if (read) return read;
    asked.push({ model, input });
    const first = asked.length % 2 === 1;
    return {
      choices: [
        {
          index: 0,
          message: first
            ? {
                role: "assistant",
                content: null,
                tool_calls: [
                  {
                    id: "call_1",
                    type: "function",
                    function: { name: "list_products", arguments: "{}" },
                  },
                ],
              }
            : { role: "assistant", content: "Juniper sells apples." },
          finish_reason: first ? "tool_calls" : "stop",
        },
      ],
      usage: { prompt_tokens: 10, completion_tokens: 5, neurons: 21.5 },
    };
  }),
};
/** Turnstile's siteverify: `good` passes for this host and the chat's action. */
const siteverify = vi.fn(async (_url: string, init?: RequestInit) => {
  const token = new URLSearchParams(String(init?.body)).get("response");
  return Response.json(
    token === "good"
      ? { success: true, hostname: "localhost", action: "chat" }
      : token === "other-action"
        ? { success: true, hostname: "localhost", action: "login" }
        : { success: false, "error-codes": ["invalid-input-response"] },
  );
});

let count = 0;
let id = "";
async function conversation(overrides: Partial<Run> = {}) {
  const run: Run = {
    protocol: "1.0",
    visitor: "",
    expires: Date.now() + 3600000,
    calls: 0,
    busy: false,
    history: [],
    connections: [connected(shop, "Juniper Market")],
    ...overrides,
  };
  id = `run_free_model_${String(++count).padStart(4, "0")}`;
  await seedRun("f".repeat(43), id, run);
}
const say = async (
  message: string,
  turnstile?: string,
  /** Sent by the button of one of demo mode's examples. */
  button = false,
) => {
  const response = await POST(
    new Request("http://localhost:3000/api/chat", {
      method: "POST",
      headers: {
        Origin: "http://localhost:3000",
        "Content-Type": "application/json",
        "X-Poppy-Conversation": id,
      },
      body: JSON.stringify({
        ...(button ? { answer: { message } } : { message }),
        provider: "free",
        apiKey: "",
        // The page sends its own name for the model: never used.
        model: "cf/some/costly-model",
        // As the page sends it: Iris works out the Company.
        companies: true,
        ...(turnstile ? { turnstile } : {}),
      }),
    }),
  );
  return { status: response.status, answer: await response.json() };
};

// Two hours apart, so the hourly limits start again for each test. From the
// next UTC midnight: the chat's per-minute window starts from the real clock
// when the module loads, and a fake clock behind it would never reset it.
let now = Math.ceil(Date.now() / 86400000) * 86400000;
beforeEach(async () => {
  configureBackend(memoryBackend({ seeds: true }));
  vi.useFakeTimers({ toFake: ["Date"], now: (now += 2 * 3600000 + 1) });
  vi.stubEnv("TURNSTILE_SITE_KEY", "site-key");
  vi.stubEnv("TURNSTILE_SECRET_KEY", "secret-key");
  vi.stubGlobal("fetch", siteverify);
  configureAgentRuntime(() => {
    const base = buildPlaygroundRuntimeConfig();
    return {
      ...base,
      freeModel: { ...base.freeModel, binding },
    };
  });
  asked.length = 0;
  readings.length = 0;
  routings.length = 0;
  binding.run.mockClear();
  siteverify.mockClear();
  transport.mockReset().mockImplementation(async (url, init) => {
    const path = new URL(url).pathname;
    if (path === "/poppy/openapi.json") return api;
    if (path === "/poppy/tasks") return { excluded_tasks: [] };
    if (path === "/api/products") return { products: [{ name: "Apples" }] };
    if (path === "/api/account/basket/items")
      return {
        ...receiptFor(init),
        operation_id: "op_1",
        summary: "Basket updated.",
      };
    return { ok: true };
  });
  discover
    .mockReset()
    .mockImplementation(async () => discovered(shop, "Juniper Market"));
  await conversation();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("a free-model turn", () => {
  it("runs the deployment's model through the binding and counts its Neurons", async () => {
    const before = await neuronsToday();
    const turn = await say("What do you sell?", "good");
    expect(turn.status).toBe(200);
    expect(turn.answer.text).toBe("Juniper sells apples.");
    expect(turn.answer.mode).toBe("free");
    expect(turn.answer.before).toBeUndefined();
    // The deployment's model, never the one the request names; the tool's
    // call went to the Company, and the assistant's empty content went as "".
    expect(asked.map((a) => a.model)).toEqual([
      "@cf/google/gemma-4-26b-a4b-it",
      "@cf/google/gemma-4-26b-a4b-it",
    ]);
    const messages = asked[1]!.input.messages as Array<{
      role: string;
      content: unknown;
    }>;
    expect(messages.find((m) => m.role === "assistant")!.content).toBe("");
    expect(
      transport.mock.calls.map(([url]) => new URL(url).pathname),
    ).toContain("/api/products");
    // The reading of the message and the routing question, by the same
    // model after the check, are counted as part of the turn.
    expect(readings.map((a) => a.model)).toEqual([
      "@cf/google/gemma-4-26b-a4b-it",
    ]);
    expect(routings.map((a) => a.model)).toEqual([
      "@cf/google/gemma-4-26b-a4b-it",
    ]);
    expect(await neuronsToday()).toBe(
      before + 43 + READING_NEURONS + ROUTING_NEURONS,
    );
    expect(siteverify).toHaveBeenCalledTimes(1);
    expect(String(siteverify.mock.calls[0]![1]!.body)).toContain(
      "secret=secret-key",
    );
  });

  it("rejects pre-flight failures with 400 without verifying Turnstile, calling the model, or spending quota", async () => {
    await conversation({ busy: true, busyUntil: Date.now() + 60_000 });
    const busy = await say("What do you sell?", "good");
    expect(busy.status).toBe(400);

    expect(siteverify).not.toHaveBeenCalled();
    expect(binding.run).not.toHaveBeenCalled();

    // The visitor still has their entire hourly free-model quota.
    await conversation();
    for (let turn = 0; turn < FREE_LIMITS.visitor.hour; turn++) {
      const ok = await say("What do you sell?", "good");
      expect(ok.status).toBe(200);
      expect(ok.answer.mode).toBe("free");
    }
  });
});

describe("a turn the free model doesn't take runs in demo mode", () => {
  const demo = "so this turn ran in demo mode, with guided examples";

  it("without a token, asking nothing of Turnstile or the model", async () => {
    const turn = await say("Tell me a joke.");
    expect(turn.status).toBe(200);
    expect(turn.answer.mode).toBe("own");
    expect(turn.answer.before).toBe(
      `The browser check for the free model hadn't finished, ${demo}. Send it again in a moment.`,
    );
    // Demo mode's own answer follows the line, with its examples.
    expect(turn.answer.text).toMatch(/^Demo mode runs these examples/);
    expect(turn.answer.choices.length).toBeGreaterThan(0);
    expect(siteverify).not.toHaveBeenCalled();
    expect(binding.run).not.toHaveBeenCalled();
  });

  it("a typed command waits for the check like any typed words; a scripted example's button needs none, and says nothing of it", async () => {
    // Typed words are the model's to read first, a command too: without
    // a token, the turn runs in demo mode, which reads no typed words and
    // carries out no command, and answers with its examples.
    const command = await say("placeholder connect words");
    expect(command.status).toBe(200);
    expect(command.answer.before).toBe(
      `The browser check for the free model hadn't finished, ${demo}. Send it again in a moment.`,
    );
    expect(command.answer.text).toMatch(/^Demo mode runs these examples/);
    expect(discover).not.toHaveBeenCalled();
    // A scripted example's button runs it as the demo runs it, saying
    // nothing of it.
    const example = await say("What are your products?", undefined, true);
    expect(example.answer.before).toBeUndefined();
    expect(example.answer.text).not.toContain("browser check");
    expect(siteverify).not.toHaveBeenCalled();
    expect(binding.run).not.toHaveBeenCalled();
  });

  describe("a button that answers a question a held message waits for", () => {
    const ref = { company: shop, proposal: "op_1", revision: "r1" };
    /**
     * Iris asked about a change, the reading of the next message gave no
     * answer, and the message waits for the question's answer (`holdRequest`).
     */
    async function held() {
      const connection = connected(
        shop,
        "Juniper Market",
        "poppy:read poppy:write",
      );
      connection.dpop = (await createIdentity()).privateKey;
      connection.operations = {
        op_1: {
          operation_id: "op_1",
          revision: "r1",
          state: "proposed",
          expires_at: new Date(Date.now() + 600000).toISOString(),
          terms: { total_cents: 450, currency: "USD" },
          request: { url: `${shop}/api/account/basket/items`, body: {} },
        },
      };
      await conversation({
        connections: [connection],
        asking: { approve: [ref] },
        waiting: "What do you sell?",
        waitingTyped: true,
        transcript: [
          {
            role: "assistant",
            content: "Juniper Market wants to add oranges. Shall I approve it?",
            choices: [
              {
                label: "Approve the change at Juniper Market",
                answer: { approve: ref },
              },
            ],
          },
        ],
      });
    }
    const approve = async (turnstile?: string, noDecisions = false) => {
      const response = await POST(
        new Request("http://localhost:3000/api/chat", {
          method: "POST",
          headers: {
            Origin: "http://localhost:3000",
            "Content-Type": "application/json",
            "X-Poppy-Conversation": id,
          },
          body: JSON.stringify({
            ...(noDecisions
              ? { message: "Yes", noDecisions }
              : { answer: { approve: ref } }),
            provider: "free",
            apiKey: "",
            companies: true,
            ...(turnstile ? { turnstile } : {}),
          }),
        }),
      );
      return { status: response.status, answer: await response.json() };
    };
    const approvals = () =>
      transport.mock.calls.filter(([, init]) =>
        JSON.stringify(init ?? {}).includes("Poppy-Approval"),
      );

    it("cannot turn a text reply into approval during decision recovery", async () => {
      await held();
      const turn = await approve("good", true);
      expect(turn.status).toBe(200);
      expect(approvals()).toHaveLength(0);
    });

    it("passes the check and the limits, approves, and goes on with the message on the free model", async () => {
      await held();
      const turn = await approve("good");
      expect(turn.status).toBe(200);
      expect(approvals()).toHaveLength(1);
      expect(siteverify).toHaveBeenCalledTimes(1);
      expect(turn.answer.before).toMatch(/approved/);
      expect(turn.answer.text).toBe("Juniper sells apples.");
      expect(turn.answer.mode).toBe("free");
    });

    it("still approves when the check doesn't pass, then says the message wasn't asked, and never to press again", async () => {
      await held();
      const turn = await approve();
      expect(turn.status).toBe(200);
      expect(approvals()).toHaveLength(1);
      expect(binding.run).not.toHaveBeenCalled();
      // The approval first, then the message that waited.
      expect(turn.answer.text).toMatch(
        /^Done\. You approved .* The free model couldn't take “What do you sell” just now, so I haven't asked it: type it again when you want it\.$/,
      );
      // No line before it that says to send the button again.
      expect(turn.answer.before).toBeUndefined();
      expect(JSON.stringify(turn.answer)).not.toMatch(/Send it again/);
    });
  });

  it("a scripted example typed is the User's own words, for the free model", async () => {
    const typed = await say("What are your products?", "good");
    expect(typed.answer.mode).toBe("free");
    expect(binding.run).toHaveBeenCalled();
  });

  it("with a token Turnstile refuses, or one for another action", async () => {
    for (const token of ["bad", "other-action"]) {
      const turn = await say("What do you sell?", token);
      expect(turn.answer.before).toBe(
        `Cloudflare's browser check didn't pass, ${demo}. Send it again in a moment.`,
      );
    }
    expect(binding.run).not.toHaveBeenCalled();
  });

  it("past the visitor's turns for the hour, until the hour is over", async () => {
    for (let turn = 0; turn < FREE_LIMITS.visitor.hour; turn++)
      expect((await say("What do you sell?", "good")).answer.mode).toBe("free");
    const over = await say("What do you sell?", "good");
    expect(over.answer.before).toBe(
      `You've used the free model's ${FREE_LIMITS.visitor.hour} turns for this hour, ${demo}. Try again later, or use your own model.`,
    );
    expect(over.answer.mode).not.toBe("free");
    // A new conversation each time stays under its own turn limit.
    vi.setSystemTime((now += 3600000 + 1));
    await conversation();
    expect((await say("What do you sell?", "good")).answer.mode).toBe("free");
  });

  it("past the day's cap for every visitor, until the next UTC day", async () => {
    await addNeurons(dailyNeurons());
    const turn = await say("What do you sell?", "good");
    expect(turn.answer.before).toBe(
      `The free model has used today's allowance for everyone, ${demo}. It starts again at midnight UTC, or you can use your own model.`,
    );
    expect(siteverify).not.toHaveBeenCalled();
    vi.setSystemTime((now += 86400000));
    await conversation();
    expect((await say("What do you sell?", "good")).answer.mode).toBe("free");
  });

  it("where there is no binding, saying the free model runs only on the deployed site", async () => {
    configureAgentRuntime(() => {
      const base = buildPlaygroundRuntimeConfig();
      return {
        ...base,
        freeModel: { ...base.freeModel, binding: undefined },
      };
    });
    const turn = await say("What do you sell?", "good");
    expect(turn.answer.before).toBe(
      `The free model runs only on the deployed site, ${demo}.`,
    );
  });

  it("until the Turnstile secret is set", async () => {
    vi.stubEnv("TURNSTILE_SECRET_KEY", "");
    const turn = await say("What do you sell?", "good");
    expect(turn.answer.before).toBe(
      `The free model is off on this deployment, ${demo}.`,
    );
  });
});

describe("a free-model turn that summarizes the conversation's earlier part", () => {
  /** Earlier turns at Juniper, signed out, past the budget together. */
  const earlier = Array.from({ length: 20 }, (_, i) => [
    {
      role: "user" as const,
      content: `pregunta ${i}`,
      company: shop,
      accounts: [],
    },
    {
      role: "assistant" as const,
      content: `${"Juniper vende manzanas, peras y uvas. ".repeat(50)}${i}`,
      company: shop,
      accounts: [],
    },
  ]).flat();
  /** The summary's call has no tools; the turn's answers in one step. */
  const answering = () =>
    binding.run.mockImplementation(
      async (model: string, input: Record<string, unknown>) => {
        const read = reading(model, input);
        if (read) return read;
        asked.push({ model, input });
        const summary = !input.tools;
        return {
          choices: [
            {
              index: 0,
              message: {
                role: "assistant",
                content: summary
                  ? "## What the user is trying to do\n- Buy fruit."
                  : "Juniper sells apples.",
              },
              finish_reason: "stop",
            },
          ],
          usage: {
            prompt_tokens: 10,
            completion_tokens: 5,
            neurons: summary ? 30 : 21.5,
          },
        };
      },
    );

  it("summarizes with the same model and binding, and counts both calls", async () => {
    answering();
    await conversation({ history: structuredClone(earlier) });
    const before = await neuronsToday();
    const turn = await say("¿y fresas?", "good");
    expect(turn.status).toBe(200);
    expect(turn.answer.mode).toBe("free");
    expect(turn.answer.summary.text).toContain("Buy fruit.");
    const [summary, answer] = asked;
    expect(summary!.model).toBe("@cf/google/gemma-4-26b-a4b-it");
    expect(summary!.input.chat_template_kwargs).toEqual({
      enable_thinking: false,
    });
    expect(await neuronsToday()).toBe(
      before + 30 + 21.5 + READING_NEURONS + ROUTING_NEURONS,
    );
    // The turn's messages alternate, the summary at the start of the
    // first user message, as the model's chat template needs.
    const roles = (
      answer!.input.messages as Array<{ role: string; content: string }>
    ).filter((m) => m.role !== "system");
    expect(roles[0]).toMatchObject({ role: "user" });
    expect(roles[0]!.content).toMatch(/^\(Session memory: /);
    roles.forEach((m, i) => i && expect(m.role).not.toBe(roles[i - 1]!.role));
  });

  it("is let in only with room for the summary's call besides the turn's", async () => {
    answering();
    // Room for a turn (200) under the day's cap, not for its summary too.
    await addNeurons(dailyNeurons() - (await neuronsToday()) - 300);
    // A Spanish conversation: the line comes before any reading, in the
    // language the conversation has.
    await conversation({ history: structuredClone(earlier), language: "es" });
    const summarizing = await say("¿y fresas?", "good");
    expect(summarizing.answer.mode).not.toBe("free");
    expect(summarizing.answer.before).toMatch(/ha agotado la cuota/);
    // A turn that doesn't summarize still fits.
    await conversation();
    expect((await say("What do you sell?", "good")).answer.mode).toBe("free");
  });
});
