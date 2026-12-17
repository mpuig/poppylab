/**
 * `/api/v1`, the agent's channel-neutral API, held to its OpenAPI
 * description: every route the server has is described and every route
 * described is served, and the answers of real conversations (a new one in
 * demo mode, and the two stored before the core was a package) and of the
 * agent account (created and signed in to with a software passkey, from
 * the page and from an app) match their schemas, member by member.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.hoisted(() => {
  vi.stubEnv("NODE_ENV", "development");
  vi.stubEnv("PAP_ALLOW_PRIVATE_NETWORK", "true");
});
const papMocks = vi.hoisted(() => ({
  discoverCompany: undefined as
    ((...args: unknown[]) => Promise<unknown>) | undefined,
  protocolRequest: undefined as
    ((...args: unknown[]) => Promise<unknown>) | undefined,
}));
vi.mock("@poppy-lab/pap-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@poppy-lab/pap-client")>();
  return {
    ...actual,
    discoverCompany: ((...args: Parameters<typeof actual.discoverCompany>) =>
      papMocks.discoverCompany
        ? papMocks.discoverCompany(...args)
        : actual.discoverCompany(...args)) as typeof actual.discoverCompany,
    protocolRequest: ((...args: Parameters<typeof actual.protocolRequest>) =>
      papMocks.protocolRequest
        ? papMocks.protocolRequest(...args)
        : actual.protocolRequest(...args)) as typeof actual.protocolRequest,
  };
});
// The browser's cookies: its visitor's, and an account's once one signs in.
const browser = vi.hoisted(() => new Map<string, string>());
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      name.includes("visitor")
        ? { value: "t".repeat(43) }
        : browser.has(name)
          ? { value: browser.get(name)! }
          : undefined,
    set: (name: string, value: string, options: { maxAge?: number }) => {
      if (options.maxAge === 0 || !value) browser.delete(name);
      else browser.set(name, value);
    },
  }),
}));
import { ROUTES } from "@poppy-lab/pap-agent/api-http";
import { openApiDocument } from "@poppy-lab/pap-agent/openapi";
import { createHash } from "node:crypto";
import {
  configureBackend,
  createRun,
  listConversations,
  memoryBackend,
  seedRun,
  storage,
} from "@poppy-lab/pap-agent/runs";
import type { Run } from "@poppy-lab/pap-agent/runtime";
import { TRANSCRIPT_LIMITS } from "@poppy-lab/pap-agent/transcript";
import { softwareAuthenticator } from "@poppy-lab/pap-agent/testing";
import two from "../account/fixtures/stored-two-companies.json";
import { DELETE, GET, POST } from "./[...path]/route";

type Schema = {
  $ref?: string;
  type?: string | string[];
  enum?: unknown[];
  properties?: Record<string, Schema>;
  required?: string[];
  items?: Schema;
  oneOf?: Schema[];
  anyOf?: Schema[];
};
const document = openApiDocument();
const schemas = document.components.schemas as Record<string, Schema>;
/** Where `value` doesn't match `schema`, as paths; none when it does. */
function mismatches(value: unknown, schema: Schema, at = "$"): string[] {
  if (schema.$ref)
    return mismatches(value, schemas[schema.$ref.split("/").at(-1)!]!, at);
  if (schema.oneOf) {
    const fits = schema.oneOf.filter((s) => !mismatches(value, s, at).length);
    return fits.length === 1 ? [] : [`${at}: fits ${fits.length} of oneOf`];
  }
  if (schema.anyOf)
    return schema.anyOf.some((s) => !mismatches(value, s, at).length)
      ? []
      : [`${at}: fits none of anyOf`];
  if (schema.enum && !schema.enum.includes(value))
    return [`${at}: ${String(value)} not in enum`];
  const types = [schema.type ?? []].flat();
  const kind =
    value === null
      ? "null"
      : Array.isArray(value)
        ? "array"
        : Number.isInteger(value)
          ? "integer"
          : typeof value;
  if (
    types.length &&
    !types.includes(kind) &&
    !(kind === "integer" && types.includes("number"))
  )
    return [`${at}: ${kind}, not ${types.join("|")}`];
  if (kind === "array" && schema.items)
    return (value as unknown[]).flatMap((v, i) =>
      mismatches(v, schema.items!, `${at}[${i}]`),
    );
  if (kind === "object" && schema.properties) {
    const object = value as Record<string, unknown>;
    return [
      ...(schema.required ?? [])
        .filter((k) => !(k in object))
        .map((k) => `${at}.${k}: missing`),
      ...Object.entries(object).flatMap(([k, v]) =>
        schema.properties![k]
          ? mismatches(v, schema.properties![k]!, `${at}.${k}`)
          : [`${at}.${k}: not described`],
      ),
    ];
  }
  return [];
}
/** The schema of an operation's answer with this status. */
const answerOf = (operation: string, status: number) => {
  for (const methods of Object.values(document.paths))
    for (const op of Object.values(methods) as Array<{
      operationId: string;
      responses: Record<
        string,
        { content?: Record<string, { schema: Schema }> }
      >;
    }>)
      if (op.operationId === operation) {
        const content = op.responses[String(status)]?.content;
        expect(content, `${operation} ${status} is described`).toBeDefined();
        return Object.values(content!)[0]!.schema;
      }
  throw new Error(`No operation ${operation}`);
};

const agent = "http://localhost:3000";
const call = async (
  method: "GET" | "POST" | "DELETE",
  path: string,
  body?: object,
  headers: Record<string, string> = {},
) => {
  const request = new Request(`${agent}/api/v1${path}`, {
    method,
    headers: {
      ...(headers.authorization || headers.origin === ""
        ? {}
        : { origin: agent }),
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...Object.fromEntries(
        Object.entries(headers).filter(([, value]) => value !== ""),
      ),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const response = await { GET, POST, DELETE }[method](request);
  return {
    status: response.status,
    data: (await response.json()) as Record<string, unknown>,
  };
};
const fits = (operation: string, answer: { status: number; data: unknown }) =>
  expect(mismatches(answer.data, answerOf(operation, answer.status))).toEqual(
    [],
  );

beforeEach(() => {
  configureBackend(memoryBackend());
  browser.clear();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  papMocks.discoverCompany = undefined;
  papMocks.protocolRequest = undefined;
});

it("describes every route it serves, and serves every route it describes", async () => {
  const described = Object.entries(document.paths).flatMap(([path, methods]) =>
    Object.entries(methods as Record<string, { operationId: string }>).map(
      ([method, op]) => `${method.toUpperCase()} ${path} ${op.operationId}`,
    ),
  );
  expect(described.sort()).toEqual(
    ROUTES.map((r) => `${r.method} /api/v1${r.path} ${r.operation}`).sort(),
  );
  const served = await GET(new Request(`${agent}/api/v1/openapi.json`));
  expect(await served.json()).toEqual(document);
});

it("returns one safe error shape for malformed conversation input", async () => {
  const created = await call("POST", "/conversations", {
    ignored: "unknown request members stay compatible",
  });
  expect(created.status).toBe(201);
  const id = created.data.id as string;

  const malformed = await call("POST", `/conversations/${id}/messages`, {
    text: "Hello",
    model: {
      provider: "openai-compatible",
      apiKey: { submitted: "sentinel-api-key-7a3f" },
    },
  });
  expect(malformed).toEqual({
    status: 400,
    data: {
      code: "invalid_request",
      error: "model.apiKey must be a string of at most 2,048 characters.",
    },
  });
  expect(JSON.stringify(malformed)).not.toContain("sentinel-api-key-7a3f");

  const tooLong = await call("POST", `/conversations/${id}/messages`, {
    text: "m".repeat(2001),
  });
  expect(tooLong).toEqual({
    status: 400,
    data: {
      code: "invalid_request",
      error: "text must be a string of at most 2,000 characters.",
    },
  });

  const access = await call("POST", `/conversations/${id}/sign-ins`, {
    company: "https://company.example",
    access: "admin",
  });
  expect(access).toEqual({
    status: 400,
    data: {
      code: "invalid_request",
      error: "access must be read or write.",
    },
  });
});

it("serves nothing, and reads no body, on a deployment that isn't configured", async () => {
  vi.stubEnv("NODE_ENV", "production");
  try {
    const refused = await call("GET", `/conversations/${"x".repeat(43)}`);
    expect(refused.status).toBe(403);
    expect(refused.data.code).toBe("disabled");
    const unread = await POST(
      new Request(`${agent}/api/v1/conversations`, {
        method: "POST",
        headers: { origin: agent, "Content-Type": "text/plain" },
        body: "not JSON",
      }),
    );
    expect(unread.status).toBe(403);
    expect(((await unread.json()) as { code: string }).code).toBe("disabled");
  } finally {
    vi.stubEnv("NODE_ENV", "development");
  }
});

describe("a new conversation in demo mode", () => {
  it("starts, takes a message and a choice, and answers as described", async () => {
    const started = await call("POST", "/conversations", {});
    expect(started.status).toBe(201);
    fits("startConversation", started);
    const id = started.data.id as string;
    expect(started.data).toMatchObject({
      active: true,
      companies: [],
      messages: [],
    });

    const said = await call("POST", `/conversations/${id}/messages`, {
      text: "hello there",
    });
    expect(said.status).toBe(200);
    fits("sendMessage", said);
    const messages = said.data.messages as Array<{
      from: string;
      text: string;
      choices?: unknown[];
    }>;
    expect(messages[0]).toEqual({ from: "user", text: "hello there" });
    expect(messages.at(-1)).toMatchObject({ from: "agent" });
    expect(messages.at(-1)!.choices!.length).toBeGreaterThan(0);

    // A choice names a Company by origin: one the conversation doesn't have is refused.
    const chose = await call("POST", `/conversations/${id}/answers`, {
      answer: { company: "https://bank.example" },
    });
    expect(chose.status).toBe(400);
    fits("answerChoice", chose);
    expect(chose.data.code).toBe("company_not_connected");
    // So is each of several, the answer to "shall I look there too?": the
    // choice is read as described, and its Companies are checked.
    const together = await call("POST", `/conversations/${id}/answers`, {
      answer: { together: ["https://bank.example", "https://food.example"] },
    });
    expect(together.status).toBe(400);
    fits("answerChoice", together);
    expect(together.data.code).toBe("company_not_connected");
    // One Company, the same one twice, or more than a turn uses: malformed.
    for (const origins of [
      ["https://bank.example"],
      ["https://bank.example", "https://bank.example"],
      [
        "https://a.example",
        "https://b.example",
        "https://c.example",
        "https://d.example",
      ],
    ]) {
      const malformed = await call("POST", `/conversations/${id}/answers`, {
        answer: { together: origins },
      });
      expect(malformed.status).toBe(400);
      expect(malformed.data.code).toBe("invalid_request");
    }

    const read = await call("GET", `/conversations/${id}`);
    fits("getConversation", read);
    expect((read.data.messages as unknown[]).length).toBe(messages.length);
  });

  it("streams a demo turn's answer in the same events as a model's, each as described", async () => {
    const started = await call("POST", "/conversations", {});
    const id = started.data.id as string;
    const response = await POST(
      new Request(`${agent}/api/v1/conversations/${id}/messages`, {
        method: "POST",
        headers: {
          origin: agent,
          "Content-Type": "application/json",
          Accept: "text/event-stream",
        },
        body: JSON.stringify({ text: "hello there" }),
      }),
    );
    expect(response.headers.get("Content-Type")).toContain("text/event-stream");
    const events = (await response.text())
      .split("\n\n")
      .filter(Boolean)
      .map((block) => {
        const [name, data] = block.split("\n");
        const event = JSON.parse(data!.slice(6)) as { type: string };
        expect(name).toBe(`event: ${event.type}`);
        return event as Record<string, unknown> & { type: string };
      });
    const schema = (
      document.paths["/api/v1/conversations/{id}/messages"] as {
        post: {
          responses: {
            "200": { content: Record<string, { schema: Schema }> };
          };
        };
      }
    ).post.responses["200"].content["text/event-stream"]!.schema;
    for (const event of events) expect(mismatches(event, schema)).toEqual([]);
    // Demo mode's answer is there at once: its sentences, all, then the turn.
    expect(events.at(-1)!.type).toBe("turn");
    const deltas = events.slice(0, -1);
    expect(deltas.length).toBeGreaterThan(0);
    expect(deltas.every((e) => e.type === "message.delta")).toBe(true);
    const result = events.at(-1)!.result as {
      messages: Array<{ from: string; text: string; id?: string }>;
    };
    const answer = result.messages.at(-1)!;
    expect(answer.from).toBe("agent");
    const own = deltas.filter((d) => d.message === answer.id);
    expect(own.map((d) => d.index)).toEqual(own.map((_, i) => i));
    expect(own.map((d) => d.text).join("")).toBe(answer.text);
  });

  it("returns and streams only the current turn's messages across multiple turns", async () => {
    const started = await call("POST", "/conversations", {});
    const id = started.data.id as string;

    const first = await call("POST", `/conversations/${id}/messages`, {
      text: "first turn question",
    });
    expect(first.status).toBe(200);
    fits("sendMessage", first);
    const firstMessages = first.data.messages as Array<{
      from: string;
      text: string;
    }>;
    expect(firstMessages).toHaveLength(2);
    expect(firstMessages[0]).toEqual({
      from: "user",
      text: "first turn question",
    });

    // Second turn over SSE: only the second turn's messages and deltas come back.
    const response = await POST(
      new Request(`${agent}/api/v1/conversations/${id}/messages`, {
        method: "POST",
        headers: {
          origin: agent,
          "Content-Type": "application/json",
          Accept: "text/event-stream",
        },
        body: JSON.stringify({ text: "second turn question" }),
      }),
    );
    expect(response.headers.get("Content-Type")).toContain("text/event-stream");
    const events = (await response.text())
      .split("\n\n")
      .filter(Boolean)
      .map((block) => {
        const [name, data] = block.split("\n");
        const event = JSON.parse(data!.slice(6)) as { type: string };
        expect(name).toBe(`event: ${event.type}`);
        return event as Record<string, unknown> & { type: string };
      });
    const schema = (
      document.paths["/api/v1/conversations/{id}/messages"] as {
        post: {
          responses: {
            "200": { content: Record<string, { schema: Schema }> };
          };
        };
      }
    ).post.responses["200"].content["text/event-stream"]!.schema;
    for (const event of events) expect(mismatches(event, schema)).toEqual([]);

    expect(events.at(-1)!.type).toBe("turn");
    const deltas = events.slice(0, -1);
    const result = events.at(-1)!.result as {
      replaced: boolean;
      messages: Array<{ from: string; text: string; id?: string }>;
      state: { messages: Array<{ from: string; text: string }> };
    };
    expect(result.replaced).toBe(false);
    expect(result.messages).toHaveLength(2);
    expect(result.messages[0]).toEqual({
      from: "user",
      text: "second turn question",
    });
    expect(result.messages.some((m) => m.text === "first turn question")).toBe(
      false,
    );
    expect(result.state.messages).toHaveLength(4);

    const agentMessages = result.messages.filter((m) => m.from === "agent");
    expect(agentMessages).toHaveLength(1);
    expect(new Set(deltas.map((d) => d.message))).toEqual(
      new Set([agentMessages[0]!.id]),
    );
    expect(deltas.map((d) => d.text).join("")).toBe(agentMessages[0]!.text);
  });

  it("returns and streams only the current turn's messages for repeated identical lines, including at front-eviction cap", async () => {
    const started = await call("POST", "/conversations", {});
    const id = started.data.id as string;

    const first = await call("POST", `/conversations/${id}/messages`, {
      text: "yes",
    });
    expect(first.status).toBe(200);
    fits("sendMessage", first);
    const firstMessages = first.data.messages as Array<{
      from: string;
      text: string;
    }>;
    expect(firstMessages).toHaveLength(2);
    const repeatedReply = firstMessages[1]!.text;

    // Immediate identical second turn: returns only the 2 new messages.
    const second = await call("POST", `/conversations/${id}/messages`, {
      text: "yes",
    });
    expect(second.status).toBe(200);
    fits("sendMessage", second);
    const secondMessages = second.data.messages as Array<{
      from: string;
      text: string;
    }>;
    expect(secondMessages.map((m) => [m.from, m.text])).toEqual([
      ["user", "yes"],
      ["agent", repeatedReply],
    ]);
    expect(
      (second.data.state as { messages: unknown[] }).messages,
    ).toHaveLength(4);

    // Fill the transcript to the exact entry limit with identical user/agent pairs,
    // then send the same line again over SSE so front eviction drops the oldest pair.
    const cappedId = "c".repeat(43);
    await seedRun("t".repeat(43), cappedId, {
      protocol: "1.0",
      expires: Date.now() + 60_000,
      calls: 0,
      busy: false,
      connections: [],
      history: [],
      transcript: Array.from({ length: TRANSCRIPT_LIMITS.entries / 2 }, () => [
        {
          role: "user" as const,
          content: "yes",
          signedOut: true as const,
          accounts: [],
        },
        {
          role: "assistant" as const,
          content: repeatedReply,
          signedOut: true as const,
          accounts: [],
        },
      ]).flat(),
    });

    const response = await POST(
      new Request(`${agent}/api/v1/conversations/${cappedId}/messages`, {
        method: "POST",
        headers: {
          origin: agent,
          "Content-Type": "application/json",
          Accept: "text/event-stream",
        },
        body: JSON.stringify({ text: "yes" }),
      }),
    );
    expect(response.status).toBe(200);
    const events = (await response.text())
      .split("\n\n")
      .filter(Boolean)
      .map((block) => {
        const [, data] = block.split("\n");
        return JSON.parse(data!.slice(6)) as Record<string, unknown> & {
          type: string;
        };
      });
    expect(events.at(-1)!.type).toBe("turn");
    const deltas = events.slice(0, -1);
    const result = events.at(-1)!.result as {
      replaced: boolean;
      messages: Array<{ from: string; text: string; id?: string }>;
      state: { messages: Array<{ from: string; text: string }> };
    };
    expect(result.replaced).toBe(false);
    expect(result.state.messages).toHaveLength(TRANSCRIPT_LIMITS.entries);
    expect(result.messages.map((m) => [m.from, m.text])).toEqual([
      ["user", "yes"],
      ["agent", repeatedReply],
    ]);
    expect(new Set(deltas.map((d) => d.message))).toEqual(
      new Set([result.messages[1]!.id]),
    );
    expect(deltas.map((d) => d.text).join("")).toBe(repeatedReply);
  });

  it("returns only the current turn's messages when front eviction drops older turns", async () => {
    const cappedId = "e".repeat(43);
    const pairs = TRANSCRIPT_LIMITS.entries / 2;
    await seedRun("t".repeat(43), cappedId, {
      protocol: "1.0",
      expires: Date.now() + 60_000,
      calls: 0,
      busy: false,
      connections: [],
      history: [],
      // Two identical early pairs at the front: evicting the first leaves an
      // identical entry at index 0, which fools a before/after head comparison.
      transcript: Array.from({ length: pairs }, (_, i) => [
        {
          role: "user" as const,
          content: i < 2 ? "yes" : `older user ${i}`,
          signedOut: true as const,
          accounts: [],
        },
        {
          role: "assistant" as const,
          content: i < 2 ? "Got it." : `older reply ${i}`,
          signedOut: true as const,
          accounts: [],
        },
      ]).flat(),
    });

    const sent = await call("POST", `/conversations/${cappedId}/messages`, {
      text: "fresh turn after cap",
    });
    expect(sent.status).toBe(200);
    fits("sendMessage", sent);
    const messages = sent.data.messages as Array<{
      from: string;
      text: string;
    }>;
    const state = sent.data.state as {
      messages: Array<{ from: string; text: string }>;
    };
    expect(sent.data.replaced).toBe(false);
    expect(state.messages).toHaveLength(TRANSCRIPT_LIMITS.entries);
    expect(state.messages[0]!.text).toBe("yes");
    expect(state.messages[2]!.text).toBe("older user 2");
    expect(messages).toHaveLength(2);
    expect(messages[0]).toEqual({
      from: "user",
      text: "fresh turn after cap",
    });
    expect(messages[1]!.from).toBe("agent");
  });

  it("never counts another tab's concurrent turn finishing before the run lock is taken", async () => {
    const inner = memoryBackend();
    let reads = 0;
    let injected = false;
    let targetKey = "";
    const wrapped: typeof inner = {
      ...inner,
      async get(visitor, key) {
        if (targetKey && key === targetKey) {
          reads++;
          // First read is `api.ts`'s unlocked check; second read is `chatTurn`'s
          // `acquireRun`. Simulate another tab completing a turn in between.
          if (reads === 2 && !injected) {
            injected = true;
            await call("POST", `/conversations/${id}/messages`, {
              text: "other tab turn",
            });
          }
        }
        const current = await inner.get(visitor, key);
        return current ? structuredClone(current) : undefined;
      },
      async put(visitor, key, value, expected, expires) {
        return inner.put(
          visitor,
          key,
          structuredClone(value),
          expected,
          expires,
        );
      },
    };
    configureBackend(wrapped);

    const started = await call("POST", "/conversations", {});
    expect(started.status).toBe(201);
    const id = started.data.id as string;
    targetKey = `run:${id}`;

    const own = await call("POST", `/conversations/${id}/messages`, {
      text: "this tab turn",
    });
    expect(own.status).toBe(200);
    fits("sendMessage", own);
    const ownMessages = own.data.messages as Array<{
      from: string;
      text: string;
    }>;
    const stateMessages = (
      own.data.state as { messages: Array<{ from: string; text: string }> }
    ).messages;
    expect(injected).toBe(true);
    expect(stateMessages).toHaveLength(4);
    expect(ownMessages).toHaveLength(2);
    expect(ownMessages[0]).toEqual({ from: "user", text: "this tab turn" });
    expect(ownMessages.some((m) => m.text === "other tab turn")).toBe(false);
  });

  it("starts none while five are running and none of them can end", async () => {
    const visitor = createHash("sha256")
      .update("t".repeat(43))
      .digest("base64url");
    // Five turns under way, each holding its conversation.
    for (let i = 0; i < 5; i++) await createRun(visitor);
    const refused = await call("POST", "/conversations", {});
    expect(refused.status).toBe(409);
    fits("startConversation", refused);
    expect(refused.data).toEqual({
      code: "too_many_conversations",
      error:
        "You have 5 conversations running or being started, and none of them can end yet, so a new one wasn't started. Try again in a moment.",
    });
  });

  it("leaves nothing of a start whose first Company couldn't be connected", async () => {
    const visitor = createHash("sha256")
      .update("t".repeat(43))
      .digest("base64url");
    papMocks.discoverCompany = async () => {
      throw new Error("unreachable");
    };
    for (let i = 0; i < 5; i++) {
      const failed = await call("POST", "/conversations", {
        company: "https://unreachable.example",
      });
      expect(failed.status).toBe(422);
      fits("startConversation", failed);
      expect(failed.data.code).toBe("discovery_failed");
    }
    // Nor of one the new conversation refuses: documents too large to keep.
    const company = structuredClone(two.run.connections[0]!.company);
    papMocks.discoverCompany = async () => ({
      ...company,
      requestedUrl: "https://large.example",
      padding: "x".repeat(1_000_000),
    });
    const refused = await call("POST", "/conversations", {
      company: "https://large.example",
    });
    expect(refused.status).toBe(409);
    expect(refused.data.code).toBe("conversation_full");
    expect(await listConversations(visitor)).toEqual([]);
    // No place is held for any of them either.
    const starting = (await storage().get(visitor, "starting"))?.value;
    expect(starting ?? []).toEqual([]);
    // The next start is the only conversation.
    const started = await call("POST", "/conversations", {});
    expect(started.status).toBe(201);
    expect((await listConversations(visitor)).map((c) => c.id)).toEqual([
      started.data.id,
    ]);
  });

  it("refuses what isn't the user's own, and what isn't there", async () => {
    expect(
      (
        await call(
          "POST",
          "/conversations",
          {},
          { origin: "https://elsewhere.example" },
        )
      ).status,
    ).toBe(403);
    const bearer = await call(
      "POST",
      "/conversations",
      {},
      { authorization: "Bearer x" },
    );
    expect(bearer).toMatchObject({
      status: 401,
      data: { code: "invalid_token" },
    });
    const missing = await call("GET", `/conversations/${"z".repeat(43)}`);
    expect(missing.status).toBe(404);
    fits("getConversation", missing);
    expect((await call("GET", "/nothing")).status).toBe(404);
  });
});

describe("a conversation stored before the core was a package", () => {
  const seed = async () => {
    vi.useFakeTimers({ now: two.capturedAt, toFake: ["Date"] });
    await seedRun(
      "t".repeat(43),
      two.id,
      structuredClone(two.run) as unknown as Run,
    );
  };

  it("reads as described: two Companies, a proposal at each, a Direct Conversation", async () => {
    await seed();
    const read = await call("GET", `/conversations/${two.id}`);
    expect(read.status).toBe(200);
    fits("getConversation", read);
    const state = read.data as {
      companies: Array<{
        name: string;
        signedIn: boolean;
        direct: { open: boolean };
      }>;
      proposals: Array<{
        company: { name: string };
        state: string;
        terms: object;
      }>;
    };
    expect(
      state.companies.map((c) => [c.name, c.signedIn, c.direct.open]),
    ).toEqual([
      ["Lantern Noodle Bar", true, true],
      ["Harborline Bank", true, false],
    ]);
    expect(state.proposals.map((p) => [p.company.name, p.state])).toEqual([
      ["Lantern Noodle Bar", "proposed"],
      ["Harborline Bank", "proposed"],
    ]);
    expect(state.proposals[1]!.terms).toMatchObject({ amount_cents: 2500 });
  });

  it("shows no empty message of a Company's: the invitation it stands for is the agent's own", async () => {
    await seed();
    // The stored transcript keeps the page's note of Lantern's invitation
    // as a Company entry with no words.
    expect(
      (two.run.transcript as Array<{ role: string; content: string }>).filter(
        (e) => e.role === "company" && !e.content.trim(),
      ),
    ).toHaveLength(1);
    const read = await call("GET", `/conversations/${two.id}`);
    const messages = read.data.messages as Array<{
      from: string;
      text: string;
      data?: string;
    }>;
    expect(messages.filter((m) => m.from === "company").length).toBeGreaterThan(
      0,
    );
    for (const m of messages.filter((m) => m.from === "company"))
      expect(m.text.trim() || m.data).toBeTruthy();
  });

  it("lists what waits for the user, and drops a proposal once it is decided", async () => {
    await seed();
    type Item = {
      conversation: string;
      kind: string;
      text: string;
      company?: { origin: string; name: string };
      proposal?: { id: string; revision: string };
    };
    const listed = await call("GET", "/pending");
    expect(listed.status).toBe(200);
    fits("listPending", listed);
    const items = listed.data.items as Item[];
    const proposals = items.filter((item) => item.kind === "proposal");
    expect(
      proposals.map((item) => [item.conversation, item.company?.name]),
    ).toEqual([
      [two.id, "Lantern Noodle Bar"],
      [two.id, "Harborline Bank"],
    ]);
    // In the agent's words, from the terms: never the Company's summary.
    expect(proposals[1]!.text).toBe("Approve or decline the $25.00 transfer");
    // Nothing secret rides along: no token, code, verifier or OAuth state.
    expect(JSON.stringify(listed.data)).not.toMatch(
      /verifier|access_?token|refresh|"state"|request_uri/i,
    );

    const transfer = proposals[1]!;
    const declined = await call(
      "POST",
      `/conversations/${two.id}/proposals/${transfer.proposal!.id}/decision`,
      {
        company: transfer.company!.origin,
        revision: transfer.proposal!.revision,
        decision: "decline",
      },
    );
    expect(declined.status).toBe(200);
    const after = (await call("GET", "/pending")).data.items as Item[];
    expect(
      after
        .filter((item) => item.kind === "proposal")
        .map((item) => item.company?.name),
    ).toEqual(["Lantern Noodle Bar"]);
  });

  it("asks to sign in again when a Company stops taking the sign-in mid-turn, and lists that ask", async () => {
    await seed();
    const lantern = two.run.connections[0]!.url.replace(/\/$/, "");
    // The User disconnected the agent at Lantern: every request is refused.
    papMocks.protocolRequest = async () => {
      const { ProtocolError } = await import("@poppy-lab/pap-client");
      throw new ProtocolError(401, "invalid_token");
    };
    // Lantern's discovery, as the conversation stored it: the turn reads
    // it again, and nothing here may depend on a Lantern running locally.
    papMocks.discoverCompany = async () =>
      structuredClone(two.run.connections[0]!.company);
    const said = await call("POST", `/conversations/${two.id}/messages`, {
      text: "Show my orders",
      company: lantern,
    });
    // Not an error: an ask like the others, with its choice.
    expect(said.status).toBe(200);
    fits("sendMessage", said);
    const messages = said.data.messages as Array<{
      from: string;
      text: string;
      choices?: Array<{ answer: unknown }>;
    }>;
    expect(messages.map((m) => m.from)).toEqual(["user", "agent"]);
    expect(messages[1]!.text).toMatch(
      /^Lantern Noodle Bar no longer takes your sign-in\. Sign in again on Lantern Noodle Bar's own page to go on with “Show my orders”\?/,
    );
    expect(messages[1]!.choices).toEqual([
      expect.objectContaining({
        answer: { signin: { company: lantern, access: "write" } },
      }),
    ]);
    expect(said.data.replaced).toBe(true);
    const state = said.data.state as {
      companies: Array<{ origin: string; accessLost: boolean }>;
    };
    expect(state.companies.find((c) => c.origin === lantern)).toMatchObject({
      accessLost: true,
    });
    // The inbox lists it once, as the sign-in to do again.
    const listed = await call("GET", "/pending");
    fits("listPending", listed);
    const items = listed.data.items as Array<{
      kind: string;
      company?: { origin: string };
      text: string;
    }>;
    expect(
      items
        .filter((item) => item.company?.origin === lantern)
        .filter((item) => item.kind !== "proposal")
        .map((item) => [item.kind, item.text]),
    ).toEqual([
      ["signin", "Sign in again: the company no longer takes your sign-in"],
    ]);
  });

  it("lists nothing for a visitor with no conversation", async () => {
    const listed = await call("GET", "/pending");
    expect(listed).toEqual({ status: 200, data: { items: [] } });
  });

  describe("an approval whose outcome is unknown", () => {
    /** The stored conversation, with Harborline's transfer approved and its outcome unknown. */
    const seedUnknown = async (
      tracked = true,
      approver: "user" | "agent" = "user",
    ) => {
      vi.useFakeTimers({ now: two.capturedAt, toFake: ["Date"] });
      const run = structuredClone(two.run) as unknown as Run;
      const bank = run.connections[1]!;
      const op = Object.values(bank.operations!)[0]!;
      op.state = "uncertain";
      if (tracked) op.accountWords = "tracked";
      else delete op.accountWords;
      op.approval = {
        approver,
        approved_at: Math.floor(two.capturedAt / 1000),
        reference: "apr_unknown_1",
      };
      await seedRun("t".repeat(43), two.id, run);
      return {
        id: op.operation_id,
        company: new URL(bank.url).origin,
        revision: op.revision,
      };
    };
    const decide = (
      p: Awaited<ReturnType<typeof seedUnknown>>,
      body: Record<string, unknown>,
    ) =>
      call("POST", `/conversations/${two.id}/proposals/${p.id}/decision`, {
        company: p.company,
        revision: p.revision,
        ...body,
      });
    const shown = async (p: { id: string }) =>
      (
        (await call("GET", `/conversations/${two.id}`)).data as {
          proposals: Array<Record<string, unknown>>;
        }
      ).proposals.find((q) => q.id === p.id)!;

    it("answers approve and decline with 409 outcome_unknown, says what can be done, and changes nothing", async () => {
      const p = await seedUnknown();
      for (const decision of ["approve", "decline"]) {
        const answer = await decide(p, { decision });
        expect(answer.status).toBe(409);
        fits("decideProposal", answer);
        expect(answer.data.code).toBe("outcome_unknown");
        // Never "ask for the change again": it may have been made.
        expect(answer.data.error).toBe(
          "An approval of this change may already have reached Harborline Bank, and its outcome is unknown: the change may have been made. Nothing was sent now. Retry the same approval, which Harborline Bank performs at most once, or check with Harborline Bank and say whether the change was done.",
        );
      }
      expect((await shown(p)).state).toBe("uncertain");
    });

    it("settles it with the User's word, and says who approved once it was done", async () => {
      const p = await seedUnknown();
      // `outcome` goes with `settle`, and only with it.
      for (const body of [
        { decision: "settle" },
        { decision: "settle", outcome: "maybe" },
        { decision: "approve", outcome: "done" },
      ]) {
        const refused = await decide(p, body);
        expect(refused.status).toBe(400);
        expect(refused.data.code).toBe("invalid_request");
      }
      const settled = await decide(p, { decision: "settle", outcome: "done" });
      expect(settled.status).toBe(200);
      fits("decideProposal", settled);
      expect(settled.data.proposal).toMatchObject({
        state: "succeeded",
        approvedBy: { approver: "user", reference: "apr_unknown_1" },
        userSaid: { outcome: "done", at: two.capturedAt },
      });
      expect(await shown(p)).toEqual(settled.data.proposal);
      // Settled: nothing more to settle or retry.
      for (const body of [
        { decision: "settle", outcome: "not_done" },
        { decision: "retry" },
      ]) {
        const known = await decide(p, body);
        expect(known.status).toBe(409);
        fits("decideProposal", known);
        expect(known.data.code).toBe("outcome_known");
      }
    });

    it("settles it as not done, which no one approved", async () => {
      const p = await seedUnknown();
      const settled = await decide(p, {
        decision: "settle",
        outcome: "not_done",
      });
      expect(settled.status).toBe(200);
      expect(settled.data.proposal).toMatchObject({
        state: "expired",
        userSaid: { outcome: "not_done", at: two.capturedAt },
      });
      expect(settled.data.proposal).not.toHaveProperty("approvedBy");
    });

    it("acknowledges a legacy retry without disclosing an unattributable result", async () => {
      const p = await seedUnknown(false);
      papMocks.protocolRequest = async () => ({
        operation_id: p.id,
        revision: p.revision,
        approver: "user",
        reference: "apr_unknown_1",
        summary: "Private legacy result",
      });
      const retried = await decide(p, { decision: "retry" });
      expect(retried.status).toBe(200);
      fits("decideProposal", retried);
      expect(retried.data.proposal).toMatchObject({
        state: "succeeded",
        informational: true,
        terms: {},
      });
      expect(JSON.stringify(retried.data)).not.toContain(
        "Private legacy result",
      );
      expect(await shown(p)).toBeUndefined();
    });

    it("returns agent_approval_declined when a Retry reopens the proposal for the User", async () => {
      const p = await seedUnknown(true, "agent");
      const { ProtocolError } = await import("@poppy-lab/pap-client");
      const send = vi.fn(async () => {
        throw new ProtocolError(
          403,
          "approval_declined",
          undefined,
          undefined,
          undefined,
          { operation_id: p.id, revision: p.revision },
        );
      });
      papMocks.protocolRequest = send;
      const retried = await decide(p, { decision: "retry" });
      expect(retried.status).toBe(200);
      fits("decideProposal", retried);
      expect(retried.data).toMatchObject({
        code: "agent_approval_declined",
        proposal: { id: p.id, revision: p.revision, state: "proposed" },
      });
      expect(retried.data.proposal).not.toHaveProperty("result");
      expect((await decide(p, { decision: "decline" })).status).toBe(200);
      expect(send).toHaveBeenCalledOnce();
    });

    it("retries the same approval, as the page does", async () => {
      const p = await seedUnknown();
      const sent: unknown[] = [];
      papMocks.protocolRequest = async (...args: unknown[]) => {
        sent.push(args);
        return {
          operation_id: p.id,
          revision: p.revision,
          approver: "user",
          reference: "apr_unknown_1",
          summary: "Moved $25.00 to Reserve savings.",
        };
      };
      const retried = await decide(p, { decision: "retry" });
      expect(retried.status).toBe(200);
      fits("decideProposal", retried);
      expect(retried.data.proposal).toMatchObject({
        state: "succeeded",
        result: "Moved $25.00 to Reserve savings.",
        approvedBy: { approver: "user", reference: "apr_unknown_1" },
      });
      expect(retried.data.proposal).not.toHaveProperty("userSaid");
      // The approval sent first, with its reference: never a new one.
      expect(JSON.stringify(sent)).toContain("apr_unknown_1");
    });
  });

  describe("a proposal the agent declined", () => {
    it("says so, apart from a decline of the User's own", async () => {
      vi.useFakeTimers({ now: two.capturedAt, toFake: ["Date"] });
      const run = structuredClone(two.run) as unknown as Run;
      const op = Object.values(run.connections[1]!.operations!)[0]!;
      Object.assign(op, {
        state: "declined",
        declinedBy: { decider: "agent" },
      });
      await seedRun("t".repeat(43), two.id, run);
      const answer = await call("GET", `/conversations/${two.id}`);
      fits("getConversation", answer);
      const proposals = (
        answer.data as { proposals: Array<Record<string, unknown>> }
      ).proposals;
      expect(proposals.find((q) => q.id === op.operation_id)).toMatchObject({
        state: "declined",
        declinedBy: { decider: "agent" },
      });
    });
  });

  describe("a decision on a proposal that no longer waits as it was", () => {
    /** Harborline's transfer, waiting, as the stored conversation has it. */
    const transfer = async () => {
      vi.useFakeTimers({ now: two.capturedAt, toFake: ["Date"] });
      const run = structuredClone(two.run) as unknown as Run;
      await seedRun("t".repeat(43), two.id, run);
      const bank = run.connections[1]!;
      const op = Object.values(bank.operations!)[0]!;
      return {
        id: op.operation_id,
        company: new URL(bank.url).origin,
        revision: op.revision,
      };
    };
    it("identifies the account budget refusal before dispatch without changing a pending proposal", async () => {
      const p = await transfer();
      const key = createHash("sha256")
        .update("t".repeat(43))
        .digest("base64url");
      for (let i = 0; i < 20; i++)
        await storage().count(key, "account:m", 60_000);
      const send = vi.fn();
      papMocks.protocolRequest = send;
      const previous = {
        public: process.env.POPPY_PUBLIC,
        origin: process.env.AGENT_PUBLIC_ORIGIN,
      };
      try {
        process.env.POPPY_PUBLIC = "true";
        process.env.AGENT_PUBLIC_ORIGIN = "https://agent.example";
        const response = await POST(
          new Request(
            `https://agent.example/api/v1/conversations/${two.id}/proposals/${p.id}/decision`,
            {
              method: "POST",
              headers: {
                origin: "https://agent.example",
                "Content-Type": "application/json",
              },
              body: JSON.stringify({
                company: p.company,
                revision: p.revision,
                decision: "approve",
              }),
            },
          ),
        );
        expect(response.status).toBe(429);
        expect(response.headers.get("Retry-After")).toBe("60");
        const data = await response.json();
        fits("decideProposal", { status: 429, data });
        expect(data).toMatchObject({ code: "account_rate_limited" });
        expect(data).not.toHaveProperty("operationState");
      } finally {
        if (previous.public === undefined) delete process.env.POPPY_PUBLIC;
        else process.env.POPPY_PUBLIC = previous.public;
        if (previous.origin === undefined)
          delete process.env.AGENT_PUBLIC_ORIGIN;
        else process.env.AGENT_PUBLIC_ORIGIN = previous.origin;
      }
      expect(send).not.toHaveBeenCalled();
      const read = await call("GET", `/conversations/${two.id}`);
      expect(read.data.proposals).toContainEqual(
        expect.objectContaining({ id: p.id, state: "proposed" }),
      );
    });

    const decide = (
      p: { id: string; company: string; revision: string },
      body: Record<string, unknown>,
    ) =>
      call("POST", `/conversations/${two.id}/proposals/${p.id}/decision`, {
        company: p.company,
        revision: p.revision,
        ...body,
      });

    it.each(["approve", "decline"] as const)(
      "proves no dispatch after a failed %s write and leaves the proposal available",
      async (decision) => {
        const p = await transfer();
        const store = storage();
        const put = store.put;
        const send = vi.fn();
        papMocks.protocolRequest = send;
        store.put = async (...args) => {
          const [, key, value] = args;
          if (
            key === `run:${two.id}` &&
            (value as Run).connections[1]?.operations?.[p.id]?.state ===
              (decision === "approve" ? "uncertain" : "declined")
          ) {
            store.put = put;
            throw new Error("Checkpoint unavailable");
          }
          return put(...args);
        };
        try {
          const failed = await decide(p, { decision });
          expect(failed.status).toBe(503);
          fits("decideProposal", failed);
          expect(failed.data).toMatchObject({
            code: "conversation_not_saved",
            dispatchState: "not_dispatched",
          });
          expect(failed.data).not.toHaveProperty("operationState");
          const fresh = await call("GET", `/conversations/${two.id}`);
          expect(fresh.data.proposals).toContainEqual(
            expect.objectContaining({
              id: p.id,
              revision: p.revision,
              state: "proposed",
            }),
          );
          expect((await decide(p, { decision: "decline" })).status).toBe(200);
          expect(send).not.toHaveBeenCalled();
        } finally {
          store.put = put;
        }
      },
    );

    it("says a decided proposal's outcome is known, and never to ask again", async () => {
      const p = await transfer();
      expect((await decide(p, { decision: "decline" })).status).toBe(200);
      // A client whose answer was lost sends it again: nothing more is
      // done, and nothing tells the person to ask for the change again.
      for (const decision of ["approve", "decline"]) {
        const again = await decide(p, { decision });
        expect(again.status).toBe(409);
        fits("decideProposal", again);
        expect(again.data.code).toBe("outcome_known");
        expect(again.data.error).not.toMatch(/ask for the change again/i);
      }
    });

    it("keeps 410 and asking again for terms that ran out", async () => {
      const p = await transfer();
      vi.setSystemTime(two.capturedAt + 660_000);
      const late = await decide(p, { decision: "approve" });
      expect(late.status).toBe(410);
      fits("decideProposal", late);
      expect(late.data.code).toBe("proposal_expired");
      expect(late.data.error).toMatch(/Ask for the change again/);
    });

    it("has nothing to retry when no approval was sent", async () => {
      const p = await transfer();
      const retried = await decide(p, { decision: "retry" });
      expect(retried.status).toBe(409);
      fits("decideProposal", retried);
      expect(retried.data.code).toBe("nothing_to_retry");
    });

    it("answers a stale revision with terms_changed, and an unknown ID with proposal_not_found", async () => {
      const p = await transfer();
      const stale = await decide(
        { ...p, revision: "an-older-revision" },
        { decision: "approve" },
      );
      expect(stale.status).toBe(409);
      fits("decideProposal", stale);
      expect(stale.data.code).toBe("terms_changed");
      const unknown = await decide(
        { ...p, id: "op_no_such_proposal" },
        { decision: "approve" },
      );
      expect(unknown.status).toBe(404);
      fits("decideProposal", unknown);
      expect(unknown.data.code).toBe("proposal_not_found");
    });
  });

  it("declines a proposal, and streams its events from the state they start at", async () => {
    await seed();
    const { proposals } = (await call("GET", `/conversations/${two.id}`))
      .data as {
      proposals: Array<{
        id: string;
        revision: string;
        company: { origin: string };
      }>;
    };
    const transfer = proposals[1]!;
    const declined = await call(
      "POST",
      `/conversations/${two.id}/proposals/${transfer.id}/decision`,
      {
        company: transfer.company.origin,
        revision: transfer.revision,
        decision: "decline",
      },
    );
    expect(declined.status).toBe(200);
    fits("decideProposal", declined);
    expect(declined.data.proposal).toMatchObject({
      id: transfer.id,
      state: "declined",
    });

    const stop = new AbortController();
    const stream = await GET(
      new Request(`${agent}/api/v1/conversations/${two.id}/events`, {
        signal: stop.signal,
      }),
    );
    expect(stream.headers.get("Content-Type")).toContain("text/event-stream");
    const reader = stream.body!.getReader();
    let text = "";
    while (!text.includes("event: state")) {
      const { value } = await reader.read();
      text += new TextDecoder().decode(value);
    }
    stop.abort();
    void reader.cancel();
    const data = JSON.parse(
      text.split("event: state\ndata: ")[1]!.split("\n\n")[0]!,
    );
    expect(mismatches(data, answerOf("conversationEvents", 200))).toEqual([]);
    expect(data.state.id).toBe(two.id);
  });

  it("returns and streams only current-turn messages when a turn adds no user line", async () => {
    vi.useFakeTimers({ now: two.capturedAt, toFake: ["Date"] });
    const run = structuredClone(two.run) as unknown as Run;
    const lantern = run.connections[0]!;
    const company = lantern.company!;
    const origin = "http://noodles.localhost:4200";
    delete lantern.conversation!.direct;
    lantern.conversation!.invitation = {
      event: "evt_invite_1",
      reason: "Check your delivery slot",
    };
    await seedRun("t".repeat(43), two.id, run);

    papMocks.discoverCompany = async () => company;
    papMocks.protocolRequest = async (url) => {
      const target = String(url);
      if (target.endsWith("/poppy/tasks")) return { tasks: [] };
      if (target.endsWith("/openapi.json"))
        return {
          openapi: "3.1.0",
          paths: {
            "/api/menu": {
              get: {
                operationId: "menu",
                summary: "Menu",
                responses: { "200": { description: "OK" } },
              },
            },
          },
        };
      if (target.includes("/poppy/conversations"))
        return {
          conversation_id: "cnv_direct_new",
          working: false,
          handoff: "none",
          responder: "human",
          closed: false,
          cursor: "evt_direct_1",
          events: [
            {
              id: "evt_direct_1",
              type: "message",
              message: {
                id: "msg_direct_1",
                role: "company",
                author: { type: "human", name: "Maya" },
                text: "Hi! I can update your delivery slot directly.",
              },
            },
          ],
        };
      throw new Error(`Unexpected protocolRequest: ${target}`);
    };

    const priorCount = (
      (await call("GET", `/conversations/${two.id}`)).data.messages as unknown[]
    ).length;

    const response = await POST(
      new Request(`${agent}/api/v1/conversations/${two.id}/answers`, {
        method: "POST",
        headers: {
          origin: agent,
          "Content-Type": "application/json",
          Accept: "text/event-stream",
        },
        body: JSON.stringify({
          answer: {
            invitation: {
              company: origin,
              accept: true,
            },
          },
        }),
      }),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toContain("text/event-stream");
    const events = (await response.text())
      .split("\n\n")
      .filter(Boolean)
      .map((block) => {
        const [name, data] = block.split("\n");
        const event = JSON.parse(data!.slice(6)) as { type: string };
        expect(name).toBe(`event: ${event.type}`);
        return event as Record<string, unknown> & { type: string };
      });
    const schema = (
      document.paths["/api/v1/conversations/{id}/answers"] as {
        post: {
          responses: {
            "200": { content: Record<string, { schema: Schema }> };
          };
        };
      }
    ).post.responses["200"].content["text/event-stream"]!.schema;
    for (const event of events) expect(mismatches(event, schema)).toEqual([]);

    expect(events.at(-1)!.type).toBe("turn");
    const deltas = events.slice(0, -1);
    const result = events.at(-1)!.result as {
      replaced: boolean;
      messages: Array<{
        from: string;
        text: string;
        id?: string;
        steps?: unknown[];
      }>;
      state: { messages: Array<{ from: string; text: string }> };
    };
    expect(result.replaced).toBe(false);
    // Accepting an invitation adds no user line: prior turns must not repeat.
    expect(result.messages.map((m) => m.from)).toEqual(["company", "agent"]);
    expect(result.messages[0]!.text).toContain("delivery slot directly");
    expect(result.messages[1]!.text).toContain("Lantern Noodle Bar");
    // Internal event facts must not extend the strict v1 step shape.
    expect(result.messages[1]!.steps).toContainEqual({
      text: "Started a Poppy Session, signed in",
      how: "setup",
      access: null,
      state: "done",
    });
    expect(result.state.messages).toHaveLength(
      priorCount + result.messages.length,
    );
    expect(new Set(deltas.map((d) => d.message))).toEqual(
      new Set([result.messages[1]!.id]),
    );
    expect(deltas.map((d) => d.text).join("")).toBe(result.messages[1]!.text);
  });

  it("returns and streams only current-turn messages when earlier history is replaced", async () => {
    vi.useFakeTimers({ now: two.capturedAt, toFake: ["Date"] });
    const run = structuredClone(two.run) as unknown as Run;
    run.removing = { remove: ["http://noodles.localhost:4200"] };
    await seedRun("t".repeat(43), two.id, run);

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 200 })),
    );

    const response = await POST(
      new Request(`${agent}/api/v1/conversations/${two.id}/answers`, {
        method: "POST",
        headers: {
          origin: agent,
          "Content-Type": "application/json",
          Accept: "text/event-stream",
        },
        body: JSON.stringify({
          answer: { remove: ["http://noodles.localhost:4200"] },
        }),
      }),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toContain("text/event-stream");
    const events = (await response.text())
      .split("\n\n")
      .filter(Boolean)
      .map((block) => {
        const [name, data] = block.split("\n");
        const event = JSON.parse(data!.slice(6)) as { type: string };
        expect(name).toBe(`event: ${event.type}`);
        return event as Record<string, unknown> & { type: string };
      });
    const schema = (
      document.paths["/api/v1/conversations/{id}/answers"] as {
        post: {
          responses: {
            "200": { content: Record<string, { schema: Schema }> };
          };
        };
      }
    ).post.responses["200"].content["text/event-stream"]!.schema;
    for (const event of events) expect(mismatches(event, schema)).toEqual([]);

    expect(events.at(-1)!.type).toBe("turn");
    const deltas = events.slice(0, -1);
    const result = events.at(-1)!.result as {
      replaced: boolean;
      messages: Array<{ from: string; text: string; id?: string }>;
      state: { messages: Array<{ from: string; text: string }> };
    };
    expect(result.replaced).toBe(true);
    // Surviving signed-out messages stay in `state.messages`, never in the turn delta.
    expect(result.state.messages.length).toBeGreaterThan(
      result.messages.length,
    );
    expect(result.messages.map((m) => m.from)).toEqual(["user", "agent"]);
    expect(result.messages.some((m) => m.text === "What's on the menu?")).toBe(
      false,
    );
    expect(deltas.some((d) => String(d.text).includes("Shoyu ramen"))).toBe(
      false,
    );
    expect(new Set(deltas.map((d) => d.message))).toEqual(
      new Set([result.messages[1]!.id]),
    );
    expect(deltas.map((d) => d.text).join("")).toBe(result.messages[1]!.text);
  });
});

describe("the agent account", () => {
  /** A new account's ceremony, from the page (`origin`) or an app (none). */
  async function create(app: boolean) {
    const authenticator = softwareAuthenticator(agent);
    const from = app ? { origin: "" } : {};
    const options = await call(
      "POST",
      "/accounts/options",
      { label: "Home" },
      from,
    );
    fits("accountOptions", options);
    const { ceremony } = options.data as { ceremony: string };
    const created = await call(
      "POST",
      "/accounts",
      {
        ceremony,
        credential: await authenticator.create(
          options.data.options as Parameters<typeof authenticator.create>[0],
        ),
        device: app ? "iPhone" : "Chrome on macOS",
      },
      from,
    );
    fits("createAccount", created);
    return { authenticator, created };
  }

  it("answers the page and an app as described, both ways", async () => {
    const { authenticator, created } = await create(false);
    expect(created.status).toBe(201);
    expect(created.data).not.toHaveProperty("tokens");
    const read = await call("GET", "/account");
    expect(read.status).toBe(200);
    fits("getAccount", read);

    // The same account, signed in from an app.
    const options = await call("POST", "/sessions/options", {}, { origin: "" });
    fits("signInOptions", options);
    const signedIn = await call(
      "POST",
      "/sessions",
      {
        ceremony: options.data.ceremony as string,
        credential: await authenticator.get(
          options.data.options as { challenge: string },
        ),
        device: "iPhone",
      },
      { origin: "" },
    );
    expect(signedIn.status).toBe(201);
    fits("signIn", signedIn);
    const tokens = signedIn.data.tokens as Record<string, string>;
    const bearer = { authorization: `Bearer ${tokens.accessToken}` };
    fits("getAccount", await call("GET", "/account", undefined, bearer));
    const sessions = await call("GET", "/account/sessions", undefined, bearer);
    fits("listSessions", sessions);
    expect((sessions.data.sessions as unknown[]).length).toBe(2);
    const refreshed = await call(
      "POST",
      "/sessions/refresh",
      { refreshToken: tokens.refreshToken },
      { origin: "" },
    );
    fits("refreshSession", refreshed);
    const reused = await call(
      "POST",
      "/sessions/refresh",
      { refreshToken: tokens.refreshToken },
      { origin: "" },
    );
    expect(reused.status).toBe(401);
    fits("refreshSession", reused);

    /** A step-up for `operation`, from the page, answered by its passkey. */
    const stepUp = async (operation: string) => {
      const options = await call("POST", "/account/step-up/options", {
        operation,
      });
      fits("stepUpOptions", options);
      const proved = await call("POST", "/account/step-up", {
        ceremony: options.data.ceremony as string,
        credential: await authenticator.get(
          options.data.options as { challenge: string },
        ),
      });
      expect(proved.status).toBe(200);
      fits("stepUp", proved);
      return { "poppy-step-up": proved.data.stepUp as string };
    };
    const unproved = await call("POST", "/account/link-codes", {});
    expect(unproved.status).toBe(403);
    fits("createLinkCode", unproved);
    const code = await call(
      "POST",
      "/account/link-codes",
      {},
      await stepUp("createLinkCode"),
    );
    expect(code.status).toBe(201);
    fits("createLinkCode", code);
    const passkeyOptions = await call(
      "POST",
      "/account/passkeys/options",
      {},
      await stepUp("addPasskey"),
    );
    expect(passkeyOptions.status).toBe(200);
    fits("passkeyOptions", passkeyOptions);
    const passkeys = (read.data.passkeys as Array<{ id: string }>).map(
      (p) => p.id,
    );
    const last = await call("DELETE", `/account/passkeys/${passkeys[0]}`);
    expect(last.status).toBe(409);
    fits("removePasskey", last);
    const out = await call("POST", "/account/sign-out", {});
    fits("signOut", out);
    expect((await call("GET", "/account")).status).toBe(401);
  });

  it("brings a conversation stored before the core was a package into the account, where an app reads it", async () => {
    vi.useFakeTimers({ now: two.capturedAt, toFake: ["Date"] });
    await seedRun(
      "t".repeat(43),
      two.id,
      structuredClone(two.run) as unknown as Run,
    );
    const { authenticator, created } = await create(false);
    expect(created.data.account).toMatchObject({ unclaimed: 1 });
    const claimed = await call("POST", "/account/claim", {});
    fits("claimConversations", claimed);
    expect(claimed.data).toMatchObject({ moved: 1 });

    const options = await call("POST", "/sessions/options", {}, { origin: "" });
    const signedIn = await call(
      "POST",
      "/sessions",
      {
        ceremony: options.data.ceremony as string,
        credential: await authenticator.get(
          options.data.options as { challenge: string },
        ),
      },
      { origin: "" },
    );
    const token = (signedIn.data.tokens as { accessToken: string }).accessToken;
    const read = await call("GET", `/conversations/${two.id}`, undefined, {
      authorization: `Bearer ${token}`,
    });
    expect(read.status).toBe(200);
    fits("getConversation", read);
    expect(
      (read.data.companies as Array<{ name: string }>).map((c) => c.name),
    ).toEqual(["Lantern Noodle Bar", "Harborline Bank"]);
  });
});
