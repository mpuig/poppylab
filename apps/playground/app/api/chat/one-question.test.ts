/**
 * One question after an answer: when the turn brought new terms for the
 * User to approve, that approval is the question, though the model also
 * asked Iris to ask about a sign-out (`ask_account`) or a removal
 * (`connect_company`). Nothing the other question was about is left open
 * for the User's next words to answer.
 *
 * The real chat route and runtime; only the network and the models are
 * replaced. The turn's model is a script that proposes a change and asks
 * for the other question in the same turn. The messages are placeholders.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
const transport = vi.hoisted(() =>
  vi.fn<(url: string, init?: RequestInit) => Promise<unknown>>(),
);
const discover = vi.hoisted(() => vi.fn());
const model = vi.hoisted(() => vi.fn());
vi.mock("@poppy-lab/pap-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@poppy-lab/pap-client")>()),
  protocolRequest: transport,
  discoverCompany: discover,
}));
vi.mock("@poppy-lab/llm-adapters/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@poppy-lab/llm-adapters/server")>()),
  runModel: model,
  askModel: async (
    _provider: string,
    question: { system: string; prompt: string },
  ) =>
    question.system.startsWith(READING_INTRO)
      ? readingAnswer({ language: "en", kind: "request" })
      : routingAsBefore(question.prompt),
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      name.includes("visitor") ? { value: "q".repeat(43) } : undefined,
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
import { createIdentity, ProtocolError } from "@poppy-lab/pap-client";
import {
  connected,
  discovered,
  READING_INTRO,
  readingAnswer,
  routingAsBefore,
} from "@poppy-lab/pap-agent/testing";
import { readConversation, seedRun } from "@poppy-lab/pap-agent/runs";
import type { Run } from "@poppy-lab/pap-agent/runtime";
import { POST } from "./route";

const shop = "https://shop.papsandbox.com";
const api = {
  servers: [{ url: shop }],
  paths: {
    "/api/account/basket/items": {
      post: {
        operationId: "add_to_basket",
        "x-poppy-proposal": true,
        "x-poppy-scopes": ["poppy:read", "poppy:write"],
        responses: { "403": { description: "approval_required" } },
        requestBody: {
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: { product: { type: "string" } },
                required: ["product"],
              },
            },
          },
        },
      },
    },
  },
};
type Tools = Record<
  string,
  { execute: (input?: Record<string, unknown>) => Promise<unknown> }
>;
const id = "run_one_question_0001";
let run: Run;
let visitor = "";

beforeEach(async () => {
  run = {
    protocol: "1.0",
    visitor: "",
    expires: Date.now() + 3600000,
    calls: 0,
    busy: false,
    history: [],
    connections: [connected(shop, "Juniper Market", "poppy:read poppy:write")],
  };
  run.connections[0]!.dpop = (await createIdentity()).privateKey;
  visitor = await seedRun("q".repeat(43), id, run);
  transport.mockReset().mockImplementation(async (url) => {
    const path = new URL(url).pathname;
    if (path === "/poppy/openapi.json") return api;
    if (path === "/api/account/basket/items")
      throw new ProtocolError(403, "approval_required", undefined, undefined, {
        operation_id: "op_placeholder",
        revision: "r1",
        summary: "A placeholder change",
        terms: {
          kind: "basket",
          product_id: "placeholder",
          product_name: "Placeholder product",
          from_quantity: 0,
          quantity: 1,
          unit: "bag",
          unit_price_cents: 450,
          currency: "USD",
          basket_version: 1,
        },
        expires_at: new Date(Date.now() + 600000).toISOString(),
      });
    return { ok: true };
  });
  discover
    .mockReset()
    .mockImplementation(async () => discovered(shop, "Juniper Market"));
});
const chat = async () => {
  const response = await POST(
    new Request("http://localhost:3000/api/chat", {
      method: "POST",
      headers: {
        Origin: "http://localhost:3000",
        "Content-Type": "application/json",
        "X-Poppy-Conversation": id,
      },
      body: JSON.stringify({
        provider: "anthropic",
        apiKey: "key",
        companies: true,
        message: "placeholder words of a request",
      }),
    }),
  );
  return (await response.json()) as {
    question?: { choices: Array<{ answer: Record<string, unknown> }> };
  };
};

describe("new terms and another question in one turn", () => {
  it.each([
    [
      "a sign-out the model asked about",
      ["ask_account", { action: "sign_out" }],
    ],
    [
      "a removal the model asked for",
      ["connect_company", { action: "remove", company: "Juniper Market" }],
    ],
  ] as const)(
    "asks about the terms, not %s, and leaves that one unasked",
    async (_case, [tool, input]) => {
      model.mockReset().mockImplementation(async (_p, _m, tools: Tools) => {
        await tools[tool]!.execute(input);
        await tools.add_to_basket!.execute({ product: "placeholder" });
        return "The model's answer.";
      });
      const answer = await chat();
      const answers = answer.question?.choices.map((c) => c.answer) ?? [];
      expect(answers.map((a) => Object.keys(a)[0])).toEqual([
        "approve",
        "decline",
      ]);
      // The approval is the question the User's next words answer, and
      // no removal waits for them.
      const stored = (await readConversation(visitor, id))!;
      expect(Object.keys(stored.asking ?? {})).toEqual(["approve"]);
      expect(stored.removing).toBeUndefined();
    },
  );
});
