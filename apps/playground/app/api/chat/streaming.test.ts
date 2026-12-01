/**
 * The model's answer as it is written: the chat route and `/api/v1` with
 * `Accept: text/event-stream`, the free model's binding streaming a tool
 * call and then its words, a chunk every few milliseconds as a network
 * would. The real runtime and adapters; only the network, the binding and
 * Turnstile's answer are replaced.
 */
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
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
      name.includes("visitor") ? { value: "s".repeat(43) } : undefined,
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
} from "@poppy-lab/pap-agent/testing";
import { configureAgentRuntime } from "@poppy-lab/pap-agent/deployment";
import { buildPlaygroundRuntimeConfig } from "@/lib/agent";
import {
  configureBackend,
  memoryBackend,
  seedRun,
} from "@poppy-lab/pap-agent/runs";
import { spokenText } from "@poppy-lab/pap-agent/spoken";
import type { Run } from "@poppy-lab/pap-agent/runtime";
import { POST } from "./route";
import { GET as V1Read, POST as V1 } from "../v1/[...path]/route";

const shop = "https://shop.papsandbox.com";
const api = {
  servers: [{ url: shop }],
  paths: { "/api/products": { get: { operationId: "list_products" } } },
};
/** What the model writes: `ANSWER`, unless a test says otherwise. */
let written = "";
const ANSWER =
  "Juniper Market sells apples at $2.50 a pound. They are picked this week. Anything else?";
/** How long the fake binding waits between two chunks of words. */
const EVERY = 15;

/** A call as the binding streams it: OpenAI's chunks, then its usage, then `[DONE]`. */
function streamed(deltas: Array<Record<string, unknown>>, every = EVERY) {
  const chunk = (delta: Record<string, unknown>, finish: string | null) =>
    `data: ${JSON.stringify({
      id: "c",
      object: "chat.completion.chunk",
      created: 1,
      model: "@cf/google/gemma-4-26b-a4b-it-external",
      choices: [{ index: 0, delta, finish_reason: finish }],
      usage: { prompt_tokens: 0, completion_tokens: 1, neurons: 0.03 },
      p: "pad",
    })}\n\n`;
  const tools = deltas.some((d) => d.tool_calls);
  const events = [
    chunk({ role: "assistant", content: "" }, null),
    ...deltas.map((d) => chunk(d, null)),
    chunk({}, tools ? "tool_calls" : "stop"),
    `data: ${JSON.stringify({ response: "", usage: { neurons: 4 } })}\n\n`,
    "data: [DONE]\n\n",
  ];
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    async start(controller) {
      for (const event of events) {
        controller.enqueue(encoder.encode(event));
        await new Promise((resolve) => setTimeout(resolve, every));
      }
      controller.close();
    },
  });
}
/** The words of the answer, a few characters a chunk. */
const words = (text: string) =>
  text.match(/.{1,6}/gs)!.map((content) => ({ content }));
let streams = true;
const asked: Array<Record<string, unknown>> = [];
/** Steps a test scripts in place of the products and `written`, one a call. */
type Step = {
  text?: string;
  call?: string;
  args?: Record<string, unknown>;
  /** The routing question, answered with the Company that isn't connected. */
  route?: true;
};
let script: Step[] = [];
/** One scripted step, streamed or whole, with its words and its tool call. */
function scripted(step: Step, stream: boolean): unknown {
  const call = step.call
    ? [
        {
          id: `call_${asked.length}`,
          type: "function",
          function: {
            name: step.call,
            arguments: JSON.stringify(step.args ?? {}),
          },
        },
      ]
    : undefined;
  if (stream)
    return streamed([
      ...(step.text ? words(step.text) : []),
      ...(call ? [{ tool_calls: [{ index: 0, ...call[0]! }] }] : []),
    ]);
  return {
    choices: [
      {
        index: 0,
        message: {
          role: "assistant",
          content: step.text ?? null,
          ...(call ? { tool_calls: call } : {}),
        },
        finish_reason: call ? "tool_calls" : "stop",
      },
    ],
    usage: { prompt_tokens: 10, completion_tokens: 5, neurons: 4 },
  };
}
/** The language the reading of each message finds: the one a test sets. */
let readsAs = "en";
const binding = {
  run: vi.fn(async (_model: string, input: Record<string, unknown>) => {
    // The reading of the User's message: a short answer of its own, never
    // one of the turn's scripted steps.
    if (JSON.stringify(input.messages ?? []).includes(READING_INTRO))
      return scripted({ text: readingAnswer({ language: readsAs }) }, false);
    asked.push(input);
    const step = script.shift();
    if (step?.route) {
      const messages = input.messages as Array<{ content: string }>;
      const { companies } = JSON.parse(messages.at(-1)!.content) as {
        companies: Array<{ origin: string; connected: boolean }>;
      };
      const origin = companies.find((c) => !c.connected)!.origin;
      return scripted({ text: `{"companies": ["${origin}"]}` }, false);
    }
    if (step) return scripted(step, !!input.stream && streams);
    // The products are read first, and the answer, which quotes their
    // price, is written from them.
    const first = !JSON.stringify(input.messages ?? []).includes(
      '"role":"tool"',
    );
    if (!input.stream || !streams)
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
              : { role: "assistant", content: written },
            finish_reason: first ? "tool_calls" : "stop",
          },
        ],
        usage: { prompt_tokens: 10, completion_tokens: 5, neurons: 4 },
      };
    return first
      ? streamed([
          {
            tool_calls: [
              {
                index: 0,
                id: "call_1",
                type: "function",
                function: { name: "list_products", arguments: "{}" },
              },
            ],
          },
        ])
      : streamed(words(written));
  }),
};
const siteverify = vi.fn(async () =>
  Response.json({ success: true, hostname: "localhost", action: "chat" }),
);

let count = 0;
let id = "";
beforeEach(async () => {
  readsAs = "en";
  written = ANSWER;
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
  streams = true;
  script = [];
  asked.length = 0;
  // A store of its own for each test: the free model's hourly turns too.
  configureBackend(memoryBackend({ seeds: true }));
  transport.mockReset().mockImplementation(async (url) => {
    const path = new URL(url).pathname;
    if (path === "/poppy/openapi.json") return api;
    if (path === "/poppy/tasks") return { excluded_tasks: [] };
    if (path === "/api/products")
      return { products: [{ name: "Apples", price_cents: 250 }] };
    return { ok: true };
  });
  discover
    .mockReset()
    .mockImplementation(async () => discovered(shop, "Juniper Market"));
  const run: Run = {
    protocol: "1.0",
    visitor: "",
    expires: Date.now() + 3600000,
    calls: 0,
    busy: false,
    history: [],
    connections: [connected(shop, "Juniper Market")],
  };
  id = `run_streaming_${String(++count).padStart(6, "0")}`;
  await seedRun("s".repeat(43), id, run);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

type Event = { type: string; at: number; [key: string]: unknown };
/** A streamed response's events, each with when it arrived. */
async function read(response: Response, since: number) {
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  const events: Event[] = [];
  let buffered = "";
  for (;;) {
    const { done, value } = await reader.read();
    buffered += decoder.decode(value, { stream: !done });
    const blocks = buffered.split("\n\n");
    buffered = blocks.pop() ?? "";
    for (const block of blocks) {
      const data = block.split("\n").find((l) => l.startsWith("data: "));
      if (data)
        events.push({
          ...(JSON.parse(data.slice(6)) as { type: string }),
          at: performance.now() - since,
        });
    }
    if (done) return events;
  }
}
const page = (message: string, accept = "text/event-stream") =>
  POST(
    new Request("http://localhost:3000/api/chat", {
      method: "POST",
      headers: {
        Origin: "http://localhost:3000",
        "Content-Type": "application/json",
        Accept: accept,
        "X-Poppy-Conversation": id,
      },
      body: JSON.stringify({
        message,
        provider: "free",
        apiKey: "",
        turnstile: "good",
        companies: true,
      }),
    }),
  );

describe("the page's chat, streamed", () => {
  it("sends each sentence as the model writes it, then the answer it always had", async () => {
    const since = performance.now();
    const response = await page("What do you sell?");
    expect(response.headers.get("Content-Type")).toContain("text/event-stream");
    const events = await read(response, since);
    const deltas = events.filter((e) => e.type === "message.delta");
    expect(deltas.map((d) => d.text)).toEqual([
      "Juniper Market sells apples at $2.50 a pound.",
      // A sentence's space comes with the one after it, so the last ends
      // where the answer does.
      " They are picked this week.",
      // The last sentence waits for the turn's result, which the page
      // shows in place of what was streamed.
    ]);
    const answer = events.at(-1)!;
    expect(answer).toMatchObject({
      type: "answer",
      status: 200,
      headers: { "X-Poppy-Conversation": id },
      body: { text: ANSWER, mode: "free", from: { name: "Juniper Market" } },
    });
    // The first sentence came well before the whole answer.
    expect(deltas[0]!.at).toBeLessThan(answer.at - 10 * EVERY);
    // Both calls streamed, and the tool's call went to the Company.
    expect(asked.map((a) => a.stream)).toEqual([true, true]);
    expect(
      transport.mock.calls.map(([url]) => new URL(url).pathname),
    ).toContain("/api/products");
  });

  it("never sends a sentence with an amount no source holds, and ends with the answer checked", async () => {
    // Apples are $2.50 a pound: three pounds are $7.50, not $7.80.
    written =
      "Juniper Market sells apples at $2.50 a pound. Three pounds come to $7.80. Anything else?";
    const response = await page("What do you sell?");
    const events = await read(response, performance.now());
    const deltas = events.filter((e) => e.type === "message.delta");
    expect(deltas.map((d) => d.text)).toEqual([
      "Juniper Market sells apples at $2.50 a pound.",
    ]);
    for (const delta of deltas) expect(delta.text).not.toContain("7.80");
    // Asked once more, it said the same: what had a source and the
    // agent's line after it, whole, in the answer.
    const answer = events.at(-1)!;
    expect(answer).toMatchObject({
      type: "answer",
      body: {
        text: "Juniper Market sells apples at $2.50 a pound. Anything else?\n\nI couldn't work out one of the figures reliably, so I've left it out. Ask me again and I'll calculate it.",
      },
    });
    expect((answer.body as { trace: string[] }).trace).toContain(
      "Checked the answer's amounts as it was written: one with no source · stopped streaming it",
    );
  });

  it("answers whole, as before, a request that doesn't ask for the stream", async () => {
    const response = await page("What do you sell?", "application/json");
    expect(response.headers.get("Content-Type")).toContain("application/json");
    expect(response.headers.get("X-Poppy-Conversation")).toBe(id);
    expect(await response.json()).toMatchObject({ text: ANSWER, mode: "free" });
    expect(asked.map((a) => a.stream)).toEqual([undefined, undefined]);
  });

  it("answers whole when the model's stream fails before it said anything", async () => {
    streams = false;
    const response = await page("What do you sell?");
    // Nothing was streamed: the answer is the one without the stream.
    expect(response.headers.get("Content-Type")).toContain("application/json");
    expect(await response.json()).toMatchObject({ text: ANSWER, mode: "free" });
    // The streamed call failed; the turn was asked again, whole.
    expect(asked[0]!.stream).toBe(true);
    expect(asked.slice(1).every((a) => a.stream === undefined)).toBe(true);
  });

  it("goes on answering a conversation however many turns it had", async () => {
    // One conversation can go on for months: no count of turns ends it.
    id = `run_streaming_${String(++count).padStart(6, "0")}`;
    await seedRun("s".repeat(43), id, {
      protocol: "1.0",
      visitor: "",
      expires: Date.now() + 3600000,
      calls: 500,
      busy: false,
      history: [],
      connections: [connected(shop, "Juniper Market")],
    });
    const response = await page("What do you sell?", "application/json");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ text: ANSWER, mode: "free" });
  });

  it("answers a turn refused before it said anything with its own status", async () => {
    // A conversation another request is answering: refused before the model.
    id = `run_streaming_${String(++count).padStart(6, "0")}`;
    await seedRun("s".repeat(43), id, {
      protocol: "1.0",
      visitor: "",
      expires: Date.now() + 3600000,
      calls: 0,
      busy: true,
      busyUntil: Date.now() + 60000,
      history: [],
      connections: [connected(shop, "Juniper Market")],
    });
    const response = await page("What do you sell?");
    expect(response.status).toBe(400);
    expect(response.headers.get("Content-Type")).toContain("application/json");
    expect(asked).toEqual([]);
  });
});

describe("/api/v1, streamed", () => {
  const send = (text: string) =>
    V1(
      new Request(`http://localhost:3000/api/v1/conversations/${id}/messages`, {
        method: "POST",
        headers: {
          Origin: "http://localhost:3000",
          "Content-Type": "application/json",
          Accept: "text/event-stream",
        },
        body: JSON.stringify({
          text,
          model: { provider: "free", turnstile: "good" },
        }),
      }),
    );

  it("sends the agent's sentences with their spoken form, then the turn, whose message names them", async () => {
    binding.run.mockClear();
    const since = performance.now();
    const response = await send("What do you sell?");
    const events = await read(response, since);
    const deltas = events.filter((e) => e.type === "message.delta");
    expect(
      deltas.map(({ index, text, spoken }) => ({ index, text, spoken })),
    ).toEqual([
      {
        index: 0,
        text: "Juniper Market sells apples at $2.50 a pound.",
        spoken: "Juniper Market sells apples at 2 dollars 50 a pound.",
      },
      {
        index: 1,
        text: " They are picked this week.",
        spoken: "They are picked this week.",
      },
      { index: 2, text: " Anything else?", spoken: "Anything else?" },
    ]);
    const turn = events.at(-1) as Event & {
      result: {
        messages: Array<{ from: string; text: string; id?: string }>;
      };
    };
    expect(turn.type).toBe("turn");
    const answer = turn.result.messages.find((m) => m.from === "agent")!;
    expect(answer.text).toBe(ANSWER);
    expect(new Set(deltas.map((d) => d.message))).toEqual(new Set([answer.id]));
    // The User's line carries no ID: only the agent's sentences stream.
    expect(turn.result.messages[0]).toMatchObject({
      from: "user",
      text: "What do you sell?",
    });
    expect(turn.result.messages[0]).not.toHaveProperty("id");
    expect(deltas[0]!.at).toBeLessThan(turn.at - 10 * EVERY);
  });

  it("says a long answer the same in the stream, on a read and after a reload, in the language its reading found", async () => {
    // Two turns more than the file's others: past the chat's own minute,
    // so the isolate's count of requests a minute starts again.
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 61_000 });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    // A Catalan answer, far longer than any limit on what is kept, in a
    // conversation whose language later moves to English.
    const sentence =
      "Juniper Market té pomes a 2,50 $ la lliura, collides aquesta setmana al mateix hort de sempre.";
    written = Array.from({ length: 12 }, () => sentence).join(" ");
    expect(written.length).toBeGreaterThan(1000);
    readsAs = "ca";
    const events = await read(await send("placeholder"), performance.now());
    const turn = events.at(-1) as Event & {
      result: { messages: Array<{ from: string; spoken?: string }> };
    };
    const said = spokenText(written, "ca");
    expect(said).toMatch(
      /^Juniper Market té pomes a 2 dòlars amb 50 la lliura/,
    );
    // The stream's sentences, each said in Catalan.
    const deltas = events.filter((e) => e.type === "message.delta");
    expect(deltas[0]!.spoken).toBe(spokenText(sentence, "ca"));
    // The turn's result, and a read of the conversation.
    expect(turn.result.messages.find((m) => m.from === "agent")!.spoken).toBe(
      said,
    );
    const shown = async () => {
      const response = await V1Read(
        new Request(`http://localhost:3000/api/v1/conversations/${id}`, {
          headers: { Origin: "http://localhost:3000" },
        }),
      );
      const state = (await response.json()) as {
        messages: Array<{ from: string; spoken?: string }>;
      };
      return state.messages.filter((m) => m.from === "agent");
    };
    expect((await shown())[0]!.spoken).toBe(said);
    // A later turn in English: the Catalan answer is still said in Catalan.
    written = "Apples are $2.50 a pound.";
    readsAs = "en";
    await read(await send("placeholder"), performance.now());
    const after = await shown();
    expect(after[0]!.spoken).toBe(said);
    expect(after.at(-1)!.spoken).toBe("Apples are 2 dollars 50 a pound.");
  });
});

describe("an offer of a Company the model would have connected, streamed", () => {
  const send = (text: string) =>
    V1(
      new Request(`http://localhost:3000/api/v1/conversations/${id}/messages`, {
        method: "POST",
        headers: {
          Origin: "http://localhost:3000",
          "Content-Type": "application/json",
          Accept: "text/event-stream",
        },
        body: JSON.stringify({
          text,
          model: { provider: "free", turnstile: "good" },
        }),
      }),
    );
  const connect = {
    call: "connect_company",
    args: { action: "connect", company: "Lantern Noodle Bar" },
  };
  type Message = {
    from: string;
    text: string;
    id?: string;
    choices?: Array<{ answer: Record<string, unknown> }>;
  };
  /** The turn's agent messages, and its deltas, which name only those. */
  const turnOf = async (message: string) => {
    const events = await read(await send(message), 0);
    const turn = events.at(-1) as Event & { result: { messages: Message[] } };
    expect(turn.type).toBe("turn");
    const agent = turn.result.messages.filter((m) => m.from === "agent");
    const deltas = events.filter((e) => e.type === "message.delta") as Array<
      Event & { message: string; text: string }
    >;
    // Nothing streamed is taken back: each delta is an answer's.
    for (const delta of deltas)
      expect(agent.map((m) => m.id)).toContain(delta.message);
    for (const m of agent)
      expect(
        deltas
          .filter((d) => d.message === m.id)
          .map((d) => d.text)
          .join(""),
      ).toBe(m.text);
    return agent;
  };

  it.each([
    [
      "en",
      "I would like some ramen for dinner tonight, please",
      "I didn't connect Lantern Noodle Bar because you didn't ask for it. Shall I connect Lantern Noodle Bar?",
      "That looks like one for Lantern Noodle Bar. Shall I connect it and go on with your request?",
    ],
    [
      "es",
      "quiero ramen esta noche",
      "No he conectado Lantern Noodle Bar porque no lo pediste. ¿Conecto Lantern Noodle Bar?",
      "Parece una gestión de Lantern Noodle Bar. ¿La conecto y sigo con tu petición?",
    ],
  ])(
    "streams only the offer that takes the place of the model's own (%s)",
    async (language, message, prose, offer) => {
      readsAs = language;
      script = [connect, { route: true }, { text: prose }];
      const agent = await turnOf(message);
      expect(agent.map((m) => m.text)).toEqual([offer]);
      expect(agent[0]!.choices?.map((c) => c.answer)).toEqual([
        { connect: expect.any(String) },
      ]);
    },
  );

  it.each([
    [
      "ca",
      "vull ramen aquesta nit",
      "Ara ho miro. ",
      "Vols que connecti Lantern Noodle Bar?",
    ],
    [
      "fr",
      "je veux des ramen ce soir",
      "Je regarde. ",
      "Je connecte Lantern Noodle Bar ?",
    ],
  ])(
    "keeps words streamed before the offer, and the stream joins to the answer (%s)",
    async (language, message, before, after) => {
      readsAs = language;
      script = [{ text: before, ...connect }, { route: true }, { text: after }];
      const agent = await turnOf(message);
      expect(agent).toHaveLength(1);
      expect(agent[0]!.text.startsWith(before.trim())).toBe(true);
      expect(agent[0]!.text).toContain(after);
      expect(agent[0]!.choices?.map((c) => c.answer)).toEqual([
        { connect: expect.any(String) },
      ]);
    },
  );
});

describe("the stream's text contract", () => {
  const send = (text: string) =>
    V1(
      new Request(`http://localhost:3000/api/v1/conversations/${id}/messages`, {
        method: "POST",
        headers: {
          Origin: "http://localhost:3000",
          "Content-Type": "application/json",
          Accept: "text/event-stream",
        },
        body: JSON.stringify({
          text,
          model: { provider: "free", turnstile: "good" },
        }),
      }),
    );
  const products = { call: "list_products" };

  it.each([
    {
      name: "an answer that ends with a blank line",
      steps: [products, { text: `${ANSWER}\n\n` }],
      text: ANSWER,
    },
    {
      name: "words before a tool call, and after it",
      steps: [
        { text: "I'll look at what Juniper sells. ", call: "list_products" },
        { text: "  Apples, at $2.50 a pound.\n" },
      ],
      text: "I'll look at what Juniper sells.\n\nApples, at $2.50 a pound.",
    },
    {
      name: "a list and a code block",
      steps: [
        products,
        {
          text: 'Juniper sells:\n- Apples, $2.50 a pound\n\nAsk it with:\n```json\n{"request": "help"}\n```\nAnything else?  ',
        },
      ],
      text: 'Juniper sells:\n- Apples, $2.50 a pound\n\nAsk it with:\n```json\n{"request": "help"}\n```\nAnything else?',
    },
    {
      name: "an answer in Spanish, with its numbers",
      steps: [
        products,
        {
          text: "Juniper vende manzanas a 2,50 USD la libra. Las recogieron esta semana. ¿Algo más?\n\n",
        },
      ],
      text: "Juniper vende manzanas a 2,50 USD la libra. Las recogieron esta semana. ¿Algo más?",
    },
    {
      name: "an answer the amount check asked again, whose answer replaced it",
      steps: [
        products,
        {
          text: "Apples are $2.50 a pound. Three pounds come to $7.80. Anything else?",
        },
        // Asked once more, it works the sum out and quotes it.
        {
          call: "calculate",
          args: { expression: "3 * 2.50", currency: "USD" },
        },
        { text: "Apples are $2.50 a pound, so three pounds are $7.50." },
      ],
      text: "Apples are $2.50 a pound, so three pounds are $7.50.",
    },
    {
      name: "an answer the amount check cut, with the agent's line after it",
      steps: [
        products,
        { text: "Apples are $2.50 a pound. Three pounds come to $7.80." },
        // Asked once more, it says the same.
        { text: "Apples are $2.50 a pound. Three pounds come to $7.80." },
      ],
      text: "Apples are $2.50 a pound.\n\nI couldn't work out one of the figures reliably, so I've left it out. Ask me again and I'll calculate it.",
    },
    {
      // A remainder worked out in its head stopped the stream; asked
      // again, the model left it out, and marked it.
      name: "an answer asked again that left out a figure the user asked for",
      steps: [
        products,
        { text: "Apples are $2.50 a pound.\n\nThree pounds come to $7.50." },
        // The mark the question asks for (`LEFT_OUT` in amount-check.ts).
        { text: "Apples are $2.50 a pound.\n[[FIGURE_LEFT_OUT]]" },
      ],
      text: "Apples are $2.50 a pound.\n\nI couldn't work out one of the figures reliably, so I've left it out. Ask me again and I'll calculate it.",
    },
    {
      // Asked again, it dropped an aside nobody asked for.
      name: "an answer asked again that dropped an aside",
      steps: [
        products,
        { text: "Apples are $2.50 a pound, about $0.16 an ounce." },
        { text: "Apples are $2.50 a pound." },
      ],
      text: "Apples are $2.50 a pound.",
    },
    {
      name: "a quotation no source holds, its marks taken off",
      steps: [
        products,
        {
          text: "Juniper says: “Our apples are the best in town. Picked today.” Anything else?",
        },
      ],
      text: "Juniper says: Our apples are the best in town. Picked today. Anything else?",
    },
  ])(
    "joins the deltas of each message into its text, exactly: $name",
    async ({ steps, text }) => {
      script = steps.map((step) => ({ ...step }));
      const events = await read(await send("What do you sell?"), 0);
      const turn = events.at(-1) as Event & {
        result: {
          messages: Array<{ from: string; text: string; id?: string }>;
        };
      };
      expect(turn.type).toBe("turn");
      const agent = turn.result.messages.filter((m) => m.from === "agent");
      expect(agent.map((m) => m.text)).toEqual([text]);
      const deltas = events.filter((e) => e.type === "message.delta") as Array<
        Event & { message: string; index: number; text: string; spoken: string }
      >;
      for (const message of agent) {
        const own = deltas.filter((d) => d.message === message.id);
        expect(own.map((d) => d.index)).toEqual(own.map((_, i) => i));
        expect(own.map((d) => d.text).join("")).toBe(message.text);
      }
      // No delta is only space: a sentence's space comes with the next.
      for (const delta of deltas) expect(delta.text).not.toMatch(/^\s*$/);
      // A voice client never hears a sentence twice.
      const spoken = deltas.map((d) => d.spoken).filter(Boolean);
      expect(new Set(spoken).size).toBe(spoken.length);
    },
  );
});
