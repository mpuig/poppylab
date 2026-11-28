/**
 * The Juniper basket as a person had it on 28 November, signed in read
 * only, in Spanish: "añade una bolsa de naranjas". The real chat route and
 * runtime; only the network and the model are replaced, and the model is
 * a script that calls Juniper's own tools.
 *
 * Whatever the model says, Iris asks for the change permission in its own
 * question, with the request that waited and its button; "sí" opens the
 * consent; once it is given, Iris asks to go on; and "sí" sends the request
 * that waited, which comes back as a proposal to approve. A request for the
 * permission in so many words, in four languages, does the same, with or
 * without the question open, and is never asked twice.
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
      name.includes("visitor") ? { value: "n".repeat(43) } : undefined,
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
import { connected, discovered } from "@poppy-lab/pap-agent/company-fixture";
import { acquireRun, releaseRun, seedRun } from "@poppy-lab/pap-agent/runs";
import type { Run } from "@poppy-lab/pap-agent/runtime";
import { POST } from "./route";

const shop = "https://shop.papsandbox.com";
const api = {
  servers: [{ url: shop }],
  paths: {
    "/api/account/basket": {
      get: { operationId: "get_basket", "x-poppy-scopes": ["poppy:read"] },
    },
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
                properties: {
                  product: { type: "string" },
                  quantity: { type: "integer" },
                },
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

let count = 0;
let id = "";
let visitor = "";
async function conversation(scopes = "poppy:read") {
  const run: Run = {
    protocol: "1.0",
    visitor: "",
    expires: Date.now() + 3600000,
    calls: 0,
    busy: false,
    history: [],
    connections: [connected(shop, "Juniper Market", scopes)],
  };
  run.connections[0]!.dpop = (await createIdentity()).privateKey;
  id = `run_chat_needs_${String(++count).padStart(4, "0")}`;
  visitor = await seedRun("n".repeat(43), id, run);
}
type Answer = {
  text?: string;
  error?: string;
  question?: {
    text: string;
    choices: Array<{ label: string; answer: Record<string, unknown> }>;
  };
};
const post = async (body: Record<string, unknown>) => {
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
        url: shop,
        companies: true,
        ...body,
      }),
    }),
  );
  return {
    status: response.status,
    answer: (await response.json()) as Answer,
  };
};
const say = (message: string) => post({ message });
/** The model's next turn: it reads the basket and adds the oranges. */
const addsOranges = (answer: string) =>
  model.mockImplementationOnce(async (_p, _m, tools: Tools) => {
    await tools.get_basket!.execute({});
    await tools.add_to_basket!.execute({ product: "oranges", quantity: 1 });
    return answer;
  });
/**
 * The person gives the change permission on Juniper's page. The callback
 * then asks to go on (`askToResume`, with Lantern's real consent page in
 * `lib/later-consent.test.ts`); here the grant and that question's state
 * stand in for it. What the request waited for is kept with Juniper.
 */
async function consentGiven() {
  const held = await acquireRun(visitor, id);
  if (!held || held === "busy") throw new Error("No conversation");
  const c = held.run.connections[0]!;
  const waited = c.resume;
  c.scopes = "poppy:read poppy:write";
  held.run.asking = { resume: shop };
  await releaseRun(visitor, held);
  return waited;
}
const transcript = async () => {
  const held = await acquireRun(visitor, id);
  if (!held || held === "busy") throw new Error("No conversation");
  const shown = held.run.transcript ?? [];
  await releaseRun(visitor, held);
  return shown;
};

const operation = {
  operation_id: "op_oranges",
  revision: "r1",
  summary: "Add a bag of oranges to the basket",
  terms: {
    item: "Cara cara oranges, 1 bag",
    total_cents: 450,
    currency: "USD",
  },
  expires_at: new Date(Date.now() + 600000).toISOString(),
};

let now = Date.now();
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: (now += 61_000) });
  transport.mockReset().mockImplementation(async (url) => {
    const path = new URL(url).pathname;
    if (path === "/poppy/openapi.json") return api;
    if (path === "/api/account/basket")
      return { items: [{ product: "Cara cara oranges", quantity: 1 }] };
    if (path === "/api/account/basket/items")
      throw new ProtocolError(403, "approval_required", undefined, undefined, {
        ...operation,
        expires_at: new Date(Date.now() + 600000).toISOString(),
      });
    return { ok: true };
  });
  discover
    .mockReset()
    .mockImplementation(async () => discovered(shop, "Juniper Market"));
  model.mockReset();
});

const WRITE_ASK =
  "¿Pido a Juniper Market permiso para hacer cambios y seguir con «añade una bolsa de naranjas»? Se vuelve a abrir la página de Juniper Market, y nada cambia hasta que apruebes el cambio en sí.";

describe("the Juniper basket, signed in read only", () => {
  it("asks for the change permission itself, opens the consent on a yes, then goes on and proposes", async () => {
    await conversation();
    addsOranges(
      "Ya tienes una bolsa de naranjas en la cesta. Te falta el permiso para proponer cambios.",
    );
    const asked = await say("añade una bolsa de naranjas");
    expect(asked.status).toBe(200);
    // Nothing was sent to Juniper for the change.
    expect(transport.mock.calls.map(([url]) => url)).not.toContain(
      `${shop}/api/account/basket/items`,
    );
    // Iris's own question, in Spanish, with the request and its button.
    expect(asked.answer.question).toEqual({
      text: WRITE_ASK,
      spoken: expect.any(String),
      choices: [
        {
          label: "Pedir permiso de cambios en Juniper Market",
          answer: { signin: { company: shop, access: "write" } },
        },
      ],
    });
    // Where the turn ended: after the model's answer, last in time.
    const shown = await transcript();
    expect(shown.at(-1)).toMatchObject({ content: WRITE_ASK });
    expect(shown.at(-2)!.content).toContain("Ya tienes una bolsa");

    // "sí": the consent page's button, with the change permission.
    const yes = await say("sí");
    expect(model).toHaveBeenCalledTimes(1);
    expect(yes.answer.text).toBe(
      "Usa el botón de abajo para abrir la página de Juniper Market y dar el permiso para hacer cambios. Nunca veo tu contraseña.",
    );
    expect((yes.answer as { choices?: unknown }).choices).toEqual([
      {
        label: "Pedir permiso de cambios en Juniper Market",
        answer: { signin: { company: shop, access: "write" } },
      },
    ]);

    // The person allows it on Juniper's page: Iris asks to go on.
    expect(await consentGiven()).toMatchObject({
      asked: "añade una bolsa de naranjas",
      access: "write",
      scopes: ["poppy:write"],
    });
    // "sí": the request that waited, and Juniper's proposal to approve.
    addsOranges("Juniper Market tiene lista la bolsa de naranjas.");
    const proposed = await say("sí");
    expect(proposed.status).toBe(200);
    expect(model).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(model.mock.calls.at(-1)![1])).toContain(
      "añade una bolsa de naranjas",
    );
    expect(
      proposed.answer.question?.choices.map((c) => Object.keys(c.answer)[0]),
    ).toEqual(["approve", "decline"]);
  });

  it("asks once per request: the same request stopped again replaces the question", async () => {
    await conversation();
    addsOranges("Te falta el permiso.");
    await say("añade una bolsa de naranjas");
    addsOranges("Te falta el permiso.");
    await say("añade una bolsa de naranjas");
    const shown = await transcript();
    // The newest one answers; there is one open question.
    expect(shown.filter((e) => e.content === WRITE_ASK).at(-1)).toBe(
      shown.at(-1),
    );
    expect(shown.at(-1)!.choices).toHaveLength(1);
  });

  for (const [language, words, label] of [
    [
      "en",
      "request change permissions",
      "Request change permission at Juniper Market",
    ],
    [
      "es",
      "pide permiso para hacer cambios",
      "Pedir permiso de cambios en Juniper Market",
    ],
    [
      "ca",
      "demana permís per fer canvis",
      "Demanar permís de canvis a Juniper Market",
    ],
    [
      "fr",
      "demande l'autorisation de faire des modifications",
      "Demander l'autorisation de modifier chez Juniper Market",
    ],
  ] as const)
    it(`takes "${words}" (${language}), with no question open, and with Iris's question open`, async () => {
      await conversation();
      // No question open: Iris asks, with no model.
      const typed = await say(words);
      expect(model).not.toHaveBeenCalled();
      expect((typed.answer as { choices?: unknown }).choices).toEqual([
        { label, answer: { signin: { company: shop, access: "write" } } },
      ]);
      // With the question open, the same words answer it: the button to
      // Juniper's page, as a yes would.
      const again = await say(words);
      expect(model).not.toHaveBeenCalled();
      expect((again.answer as { choices?: unknown }).choices).toEqual([
        { label, answer: { signin: { company: shop, access: "write" } } },
      ]);
    });

  it("asks the same when Juniper itself refuses, naming the scope, and when the model asks with its tool", async () => {
    await conversation();
    // The API declared no change scope: the request goes, and Juniper
    // answers 403 insufficient_scope with scope="poppy:write".
    transport.mockImplementation(async (url) => {
      const path = new URL(url).pathname;
      if (path === "/poppy/openapi.json")
        return {
          ...api,
          paths: {
            ...api.paths,
            "/api/account/basket/items": {
              post: {
                ...api.paths["/api/account/basket/items"].post,
                "x-poppy-scopes": ["poppy:read"],
              },
            },
          },
        };
      if (path === "/api/account/basket/items")
        throw Object.assign(new ProtocolError(403, "insufficient_scope"), {
          scopes: ["poppy:write"],
        });
      return { items: [] };
    });
    addsOranges("Juniper Market says this needs another permission.");
    const refused = await say("añade una bolsa de naranjas");
    expect(refused.status).toBe(200);
    expect(transport.mock.calls.map(([url]) => url)).toContain(
      `${shop}/api/account/basket/items`,
    );
    expect(refused.answer.question?.text).toBe(WRITE_ASK);
    // The model, with no tool of Juniper's to say so: its own tool.
    model.mockImplementationOnce(async (_p, _m, tools: Tools) => {
      await tools.ask_user_for_access!.execute({ need: "permission" });
      return "Te falta el permiso para hacer cambios.";
    });
    const toolAsked = await say("quita las naranjas de la cesta");
    expect(toolAsked.answer.question?.text).toBe(
      "¿Pido a Juniper Market permiso para hacer cambios y seguir con «quita las naranjas de la cesta»? Se vuelve a abrir la página de Juniper Market, y nada cambia hasta que apruebes el cambio en sí.",
    );
  });

  it("says the permission is there already when it is", async () => {
    await conversation("poppy:read poppy:write");
    const typed = await say("request change permission");
    expect(typed.answer.text).toBe(
      "Your sign-in at Juniper Market already includes change permission. Each change still waits for your approval.",
    );
  });
});
