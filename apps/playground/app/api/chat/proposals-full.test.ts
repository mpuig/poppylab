/**
 * A Company proposes a change while every proposal Iris keeps for it is an
 * approval already sent whose outcome is unknown (Operations v3 §7): none
 * of those may be forgotten, so the new one can't be kept for the User's
 * approval. The real chat route and runtime; only the network and the
 * model are replaced, and the model is a script that calls the tool.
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
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      name.includes("visitor") ? { value: "p".repeat(43) } : undefined,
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
import { connected, discovered } from "@poppy-lab/pap-agent/testing";
import { readConversation, seedRun } from "@poppy-lab/pap-agent/runs";
import type { Operation, Run } from "@poppy-lab/pap-agent/runtime";
import { POST } from "./route";
import { POST as account } from "../account/route";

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
  {
    description?: string;
    execute: (input?: Record<string, unknown>) => Promise<unknown>;
  }
>;
const expires = () => new Date(Date.now() + 600000).toISOString();
/** An approval sent for each of twenty changes, with no word back. */
const unknownOutcomes = () =>
  Object.fromEntries(
    Array.from({ length: 20 }, (_, i): [string, Operation] => [
      `op_sent_${i}`,
      {
        operation_id: `op_sent_${i}`,
        revision: "r1",
        terms: { total_cents: 100 + i, currency: "USD" },
        expires_at: expires(),
        state: "uncertain",
        approval: { approver: "user", approved_at: 1, reference: `a${i}` },
        request: { url: `${shop}/api/account/basket/items`, body: {} },
      },
    ]),
  );

const id = "run_proposals_full_0001";
let visitor = "";
/** The conversation as stored (`seedRun`): what a test sets is stored. */
let seeded: Run;
beforeEach(async () => {
  const run: Run = (seeded = {
    protocol: "1.0",
    visitor: "",
    expires: Date.now() + 3600000,
    calls: 0,
    busy: false,
    history: [],
    connections: [connected(shop, "Juniper Market", "poppy:read poppy:write")],
  });
  run.connections[0]!.dpop = (await createIdentity()).privateKey;
  run.connections[0]!.operations = unknownOutcomes();
  visitor = await seedRun("p".repeat(43), id, run);
  transport.mockReset().mockImplementation(async (url) => {
    const path = new URL(url).pathname;
    if (path === "/poppy/openapi.json") return api;
    if (path === "/api/account/basket/items")
      throw new ProtocolError(403, "approval_required", undefined, undefined, {
        operation_id: "op_oranges",
        revision: "r1",
        summary: "Add a bag of oranges to the basket",
        terms: { total_cents: 450, currency: "USD" },
        expires_at: expires(),
      });
    return { ok: true };
  });
  discover
    .mockReset()
    .mockImplementation(async () => discovered(shop, "Juniper Market"));
  model.mockReset().mockImplementation(async (_p, _m, tools: Tools) => {
    await tools.add_to_basket!.execute({ product: "oranges" });
    return "Juniper Market tiene lista la bolsa de naranjas.";
  });
});

const headers = {
  Origin: "http://localhost:3000",
  "Content-Type": "application/json",
  "X-Poppy-Conversation": id,
};
/** The User's message in the chat. */
const chat = async (message: string) => {
  const response = await POST(
    new Request("http://localhost:3000/api/chat", {
      method: "POST",
      headers,
      body: JSON.stringify({
        provider: "anthropic",
        apiKey: "key",
        url: shop,
        companies: true,
        message,
      }),
    }),
  );
  return {
    status: response.status,
    answer: (await response.json()) as {
      code?: string;
      error?: string;
      text?: string;
    },
  };
};
/** A button on an approval's card whose outcome is unknown. */
const card = async (operation: string, outcome: "done" | "not_done") => {
  const response = await account(
    new Request("http://localhost:3000/api/account", {
      method: "POST",
      headers: { ...headers, "X-PAP-Company": shop },
      body: JSON.stringify({
        action: "settle",
        outcome,
        company: shop,
        id: operation,
        revision: "r1",
      }),
    }),
  );
  return {
    status: response.status,
    answer: (await response.json()) as {
      code?: string;
      operation?: Operation;
    },
  };
};
const stored = async () =>
  (await readConversation(visitor, id))!.connections[0]!.operations!;
const FULL =
  "Juniper Market ha ofrecido un cambio nuevo, pero aún no puedo guardarlo para que lo apruebes: todas las propuestas que guardo allí son aprobaciones ya enviadas cuyo resultado no se sabe. No se ha hecho nada. Reintenta esas aprobaciones, o dime si se hicieron cuando lo hayas comprobado con Juniper Market. Para algo nuevo, puedes empezar otra conversación.";

it("refuses the new proposal in the User's language, and forgets none of the approvals out", async () => {
  const { status, answer } = await chat(
    "añade una bolsa de naranjas a la cesta, por favor",
  );
  expect(status).toBe(409);
  expect(answer.code).toBe("proposals_full");
  // Iris's own words, never the model's "it's ready".
  expect(answer.error).toBe(FULL);
  expect((await readConversation(visitor, id))?.busy).toBe(false);
  const kept = await stored();
  expect(Object.keys(kept).sort()).toEqual(
    Object.keys(unknownOutcomes()).sort(),
  );
  expect(Object.values(kept).every((op) => op.state === "uncertain")).toBe(
    true,
  );
});

it("takes the User's word from the card that one wasn't done, and then keeps the new proposal", async () => {
  expect(
    (await chat("añade una bolsa de naranjas a la cesta, por favor")).status,
  ).toBe(409);
  const settled = await card("op_sent_3", "not_done");
  expect(settled.status).toBe(200);
  // Their word, recorded as theirs: nothing was sent to the Company.
  expect(settled.answer.operation).toMatchObject({
    state: "expired",
    userSaid: { outcome: "not_done", at: expect.any(Number) },
  });
  expect(settled.answer.operation).not.toHaveProperty("approval");
  expect(settled.answer.operation).not.toHaveProperty("request");
  expect(
    transport.mock.calls.filter(([, init]) =>
      String((init as RequestInit | undefined)?.headers ?? "").includes(
        "Poppy-Approval",
      ),
    ),
  ).toEqual([]);
  // The settled one makes room: the new proposal is kept for approval.
  const again = await chat("añade una bolsa de naranjas a la cesta, por favor");
  expect(again.status).toBe(200);
  const kept = await stored();
  expect(kept.op_oranges).toMatchObject({ state: "proposed" });
  expect(kept).not.toHaveProperty("op_sent_3");
  expect(Object.keys(kept)).toHaveLength(20);
});

it("records that one was done, as the User's word, and refuses to settle it twice", async () => {
  const settled = await card("op_sent_0", "done");
  expect(settled.answer.operation).toMatchObject({
    state: "succeeded",
    userSaid: { outcome: "done" },
    approvedBy: { approver: "user", reference: "a0" },
  });
  const twice = await card("op_sent_0", "not_done");
  expect(twice.status).toBe(409);
  expect(twice.answer.code).toBe("outcome_known");
  expect((await stored()).op_sent_0).toMatchObject({
    state: "succeeded",
    userSaid: { outcome: "done" },
  });
});

it("takes it in words when one approval's outcome is unknown, and names them when several are", async () => {
  // The conversation is in Spanish. The turn that failed leaves Iris's
  // question whether to try it again open.
  await chat("añade una bolsa de naranjas a la cesta, por favor");
  expect(seeded.asking).toHaveProperty("retry");
  // With a question open, words go to it first, and then on as a message:
  // never an outcome, which can't be taken back.
  model.mockReset().mockResolvedValue("Juniper Market says hello.");
  expect((await chat("No, no se hizo")).answer.text).toBe(
    "Juniper Market says hello.",
  );
  expect(
    Object.values(await stored()).every((op) => op.state === "uncertain"),
  ).toBe(true);
  model.mockClear();
  // Several: the words don't say which, so nothing is recorded. The
  // answer names them, and points to no card: an app has none.
  const which = await chat("No, no se hizo");
  expect(which.status).toBe(200);
  expect(which.answer.text).toMatch(
    /^Hay 20 aprobaciones sin resultado conocido: el cambio de .* en Juniper Market, .* y 17 más\. /,
  );
  expect(which.answer.text).not.toMatch(/tarjeta|botón/);
  expect(
    Object.values(await stored()).every((op) => op.state === "uncertain"),
  ).toBe(true);
  // One: its outcome, in the User's words.
  for (let i = 1; i < 20; i++) await card(`op_sent_${i}`, "not_done");
  const said = await chat("Sí, se hizo");
  expect(said.status).toBe(200);
  expect(said.answer.text).toMatch(
    /^Anotado: lo has comprobado y .* se hizo\./,
  );
  expect((await stored()).op_sent_0).toMatchObject({
    state: "succeeded",
    userSaid: { outcome: "done" },
  });
  // No model was asked about any of it.
  expect(model).not.toHaveBeenCalled();
});

describe("words for an outcome while another question of Iris's is open", () => {
  /** One approval at Juniper whose outcome is unknown, and nothing else. */
  const oneUnknown = () => {
    seeded.connections[0]!.operations = {
      op_sent_0: unknownOutcomes().op_sent_0!,
    };
  };
  // Whatever the model makes of the words, it proposes nothing here.
  const answersInWords = () =>
    model.mockReset().mockResolvedValue("Juniper Market says hello.");

  it.each(["done", "ya está hecho", "c'est fait"])(
    "takes %j as a reply to the sign-in question, never as the outcome",
    async (words) => {
      oneUnknown();
      answersInWords();
      seeded.asking = { signin: { company: shop, access: "write" } };
      const reply = await chat(words);
      expect(reply.status).toBe(200);
      expect(reply.answer.text ?? "").not.toMatch(
        /Noted|Anotado|C'est noté|Anotat/,
      );
      // Still unknown: Retry stays the way to find out.
      expect((await stored()).op_sent_0).toMatchObject({
        state: "uncertain",
        approval: { reference: "a0" },
      });
      expect((await stored()).op_sent_0).not.toHaveProperty("userSaid");
    },
  );

  it("takes it as a reply to the question whether to go on, never as the outcome", async () => {
    oneUnknown();
    answersInWords();
    seeded.connections[0]!.resume = {
      asked: "add a bag of oranges",
      access: "write",
      at: Date.now(),
    } as NonNullable<Run["connections"][0]["resume"]>;
    seeded.asking = { resume: shop };
    const reply = await chat("done");
    expect(reply.status).toBe(200);
    expect(reply.answer.text ?? "").not.toMatch(/Noted/);
    expect((await stored()).op_sent_0).toMatchObject({ state: "uncertain" });
    expect((await stored()).op_sent_0).not.toHaveProperty("userSaid");
  });

  it("takes the same words as the outcome once no question is open", async () => {
    oneUnknown();
    answersInWords();
    const reply = await chat("done");
    expect(reply.answer.text).toMatch(/^Noted: you checked and .* was done\./);
    expect((await stored()).op_sent_0).toMatchObject({
      state: "succeeded",
      userSaid: { outcome: "done" },
    });
    expect(model).not.toHaveBeenCalled();
  });
});

describe("the User's word on one of several unknown outcomes, through the model", () => {
  /** Two approvals at Juniper whose outcome is unknown, and nothing else. */
  const twoUnknown = () => {
    const all = unknownOutcomes();
    seeded.connections[0]!.operations = {
      op_sent_0: all.op_sent_0!,
      op_sent_1: all.op_sent_1!,
    };
  };
  /** What the model's tool answered, and the tools it was offered. */
  const recording = (input?: Record<string, unknown>) => {
    const seen: { tools?: string[]; told?: unknown } = {};
    model.mockReset().mockImplementation(async (_p, _m, tools: Tools) => {
      seen.tools = Object.keys(tools);
      if (input && tools.record_outcome)
        seen.told = await tools.record_outcome.execute(input);
      return "Noted.";
    });
    return seen;
  };

  it("names the changes and asks which one, then records the one the User names", async () => {
    twoUnknown();
    // A bare "it wasn't done": the words don't say which, so nothing yet.
    const which = await chat("it wasn't done");
    expect(which.answer.text).toMatch(
      /^2 approvals have no known outcome yet: the .* at Juniper Market and the .* at Juniper Market\. .* Which change did you check, and was it done\?$/,
    );
    expect(which.answer.text).not.toMatch(/card|button|shown|below/i);
    // "The second one": the model names it, and the code records it.
    const seen = recording({ operation_id: "op_sent_1", outcome: "not_done" });
    const said = await chat("the $1.01 one");
    expect(said.status).toBe(200);
    expect(seen.tools).toContain("record_outcome");
    expect(seen.told).toMatchObject({ recorded: true, outcome: "not_done" });
    const kept = await stored();
    expect(kept.op_sent_1).toMatchObject({
      state: "expired",
      userSaid: { outcome: "not_done" },
    });
    expect(kept.op_sent_0).toMatchObject({ state: "uncertain" });
    expect(kept.op_sent_0).not.toHaveProperty("userSaid");
  });

  it("refuses an operation whose outcome is known, as the card's button does", async () => {
    twoUnknown();
    Object.assign(seeded.connections[0]!.operations!.op_sent_0!, {
      state: "succeeded",
      result: { summary: "Done." },
    });
    const seen = recording({ operation_id: "op_sent_0", outcome: "not_done" });
    await chat("the first one wasn't done after all");
    expect(seen.told).toMatchObject({
      recorded: false,
      reason: "outcome_known",
    });
    expect((await stored()).op_sent_0).toMatchObject({ state: "succeeded" });
    expect((await stored()).op_sent_0).not.toHaveProperty("userSaid");
  });

  it("finds an operation only in this conversation", async () => {
    twoUnknown();
    // Another conversation of the same User, with its own unknown outcome.
    const other: Run = structuredClone(seeded);
    other.connections[0]!.operations = {
      op_elsewhere: {
        ...unknownOutcomes().op_sent_2!,
        operation_id: "op_elsewhere",
      },
    };
    await seedRun("p".repeat(43), "run_proposals_full_0002", other);
    const seen = recording({ operation_id: "op_elsewhere", outcome: "done" });
    await chat("the other conversation's change was done");
    expect(seen.told).toMatchObject({ recorded: false, reason: "not_found" });
    const there = await readConversation(visitor, "run_proposals_full_0002");
    expect(there!.connections[0]!.operations!.op_elsewhere).toMatchObject({
      state: "uncertain",
    });
    expect(
      Object.values(await stored()).every((op) => op.state === "uncertain"),
    ).toBe(true);
  });

  it("never lists or settles a Direct Conversation's approval, and names only terms it may be told", async () => {
    twoUnknown();
    // Proposed in the User's Direct Conversation (§8.10).
    seeded.connections[0]!.operations!.op_sent_1!.direct = true;
    const seen: { description?: string | undefined; told?: unknown } = {};
    model.mockReset().mockImplementation(async (_p, _m, tools: Tools) => {
      seen.description = tools.record_outcome?.description;
      seen.told = await tools.record_outcome?.execute({
        operation_id: "op_sent_1",
        outcome: "done",
      });
      return "Noted.";
    });
    await chat("the second one went through");
    expect(seen.description).toContain("op_sent_0");
    expect(seen.description).not.toContain("op_sent_1");
    // No account signed in there now proposed it: no words from its terms.
    expect(seen.description).not.toMatch(/op_sent_0 at Juniper Market: /);
    expect(seen.told).toMatchObject({ recorded: false, reason: "not_found" });
    expect((await stored()).op_sent_1).toMatchObject({ state: "uncertain" });
  });

  it("is never offered while a question of Iris's is open, or with no unknown outcome", async () => {
    twoUnknown();
    seeded.asking = { signin: { company: shop, access: "write" } };
    const asked = recording();
    await chat("the first change went through");
    expect(asked.tools ?? []).not.toContain("record_outcome");
    seeded.connections[0]!.operations = {};
    delete seeded.asking;
    const none = recording();
    await chat("what can you do?");
    expect(none.tools).toBeDefined();
    expect(none.tools).not.toContain("record_outcome");
  });
});
