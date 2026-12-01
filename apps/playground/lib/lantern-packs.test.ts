/**
 * End to end, in process: a count of a dish Lantern sells in packs, as a
 * User's /api/v1 retest had it on 30 November. "añade dos gyozas de cerdo
 * y cambia la entrega al sábado a mediodía" got terms for two portions of
 * six at once, though "dos gyozas" may be two pieces. Lantern's own spec
 * now says the gyoza come in packs of six (`x-poppy-pack`), so the tool
 * asks the model what the User counted, and a count that may be either is
 * never sent. Only the network and the model are replaced: the model is
 * a script that calls Lantern's own tools.
 */
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
type App = {
  request: (url: string, init?: RequestInit) => Response | Promise<Response>;
};
type Tools = Record<
  string,
  {
    description: string;
    schema: Record<string, unknown>;
    execute: (input?: Record<string, unknown>) => Promise<unknown>;
  }
>;
type Script = (
  tools: Tools,
  messages: Array<{ role: string; content: string }>,
) => Promise<string>;
const net = vi.hoisted(() => {
  vi.stubEnv("NODE_ENV", "development");
  vi.stubEnv("PAP_ALLOW_PRIVATE_NETWORK", "true");
  return {
    apps: {} as Record<string, App>,
    cookies: new Map<string, string>(),
    /** Every request that reached a Company, as method and path. */
    sent: [] as string[],
  };
});
/** The model: the next script for each turn, and what each turn was sent. */
const model = vi.hoisted(() => ({
  next: [] as Script[],
  sent: [] as Array<Array<{ role: string; content: string }>>,
}));
/**
 * The reading of the User's message (`message-reading.ts`), scripted: by
 * default it keeps the conversation's language and reads nothing else.
 */
const read = vi.hoisted(() =>
  vi.fn(async (_provider: string, question: { prompt: string }) =>
    JSON.stringify({
      language: (JSON.parse(question.prompt) as { language_so_far: unknown })
        .language_so_far,
    }),
  ),
);
vi.mock("@poppy-lab/llm-adapters/server", async (actual) => ({
  ...(await actual<typeof import("@poppy-lab/llm-adapters/server")>()),
  // The reading is `read`'s; every other question is the real one's.
  askModel: async (
    provider: string,
    question: { system: string; prompt: string },
    ...rest: unknown[]
  ) =>
    question.system.startsWith(READING_INTRO)
      ? read(provider, question)
      : (
          (await actual<typeof import("@poppy-lab/llm-adapters/server")>())
            .askModel as (...args: unknown[]) => unknown
        )(provider, question, ...rest),
  runModel: async (
    _provider: string,
    messages: Array<{ role: string; content: string }>,
    tools: Tools,
  ) => {
    model.sent.push(messages);
    const script = model.next.shift();
    if (!script) throw new Error("The model wasn't expected here");
    return script(tools, messages);
  },
}));
vi.mock("node:dns/promises", () => ({
  lookup: async () => [{ address: "127.0.0.1", family: 4 }],
}));
const undici = await vi.hoisted(async () => {
  const { createRequire } = await import("node:module");
  const { fileURLToPath } = await import("node:url");
  return createRequire(
    fileURLToPath(new URL("../../../packages/pap-client/", import.meta.url)),
  ).resolve("undici");
});
vi.mock(undici, () => ({
  Agent: class {
    destroy() {}
  },
  fetch: async (
    url: URL | string,
    init: RequestInit & { dispatcher?: unknown },
  ) => {
    const { dispatcher, ...rest } = init;
    void dispatcher;
    const target = new URL(String(url));
    net.sent.push(`${rest.method ?? "GET"} ${target.pathname}`);
    return net.apps[target.origin]!.request(String(url), rest);
  },
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      net.cookies.has(name) ? { value: net.cookies.get(name)! } : undefined,
    set: (name: string, value: string, options?: { maxAge?: number }) => {
      if (value && options?.maxAge !== 0) net.cookies.set(name, value);
      else net.cookies.delete(name);
    },
    delete: (name: string) => net.cookies.delete(name),
  }),
}));
import { createIdentity } from "@poppy-lab/pap-client";
import * as lantern from "../../lantern/src/test-harness";
import { POST as discover } from "../app/api/discover/route";
import { POST as act } from "../app/api/account/route";
import { GET as callback } from "../app/api/account/callback/route";
import { POST as chat } from "../app/api/chat/route";
import {
  answering,
  READING_INTRO,
  readingAnswer,
} from "@poppy-lab/pap-agent/testing";
import type { Operation } from "@poppy-lab/pap-agent/runtime";

const agent = "http://localhost:3000";
const food = lantern.origin;
let conversation = "";

const post = async (
  handler: (r: Request) => Promise<Response>,
  path: string,
  body: unknown,
) => {
  const response = await handler(
    new Request(`${agent}${path}`, {
      method: "POST",
      headers: {
        origin: agent,
        "Content-Type": "application/json",
        ...(conversation ? { "X-Poppy-Conversation": conversation } : {}),
      },
      body: JSON.stringify(body),
    }),
  );
  return {
    status: response.status,
    conversation: response.headers.get("X-Poppy-Conversation"),
    data: await response.json(),
  };
};
/** What the User types, with a model answering. */
const say = (message: string, script: Script) => {
  model.next.push(script);
  return post(chat, "/api/chat", {
    message,
    provider: "ollama",
    companies: true,
  });
};

/** Elena on Lantern's consent page, allowing the change permission. */
async function consent(url: string) {
  const app = net.apps[food]!;
  const page = await app.request(url);
  expect(page.status).toBe(200);
  const cookie = page.headers
    .getSetCookie()
    .find((c) => c.includes("pap_consent_"))!
    .split(";")[0]!;
  const allowed = await app.request(`${food}/oauth/authorize`, {
    method: "POST",
    headers: {
      cookie,
      origin: food,
      "content-type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      nonce: cookie.split("=")[1]!,
      decision: "approve",
      account: "elena",
      write: "yes",
    }).toString(),
  });
  expect(allowed.status).toBe(302);
  const back = await callback(new Request(allowed.headers.get("location")!));
  expect(back.headers.get("Location")).toBe("/playground/sign-in/done");
}

const asked =
  "añade dos gyozas de cerdo y cambia la entrega al sábado a mediodía";
/** What the model was told by Lantern's change tool, turn by turn. */
const told: unknown[] = [];
/** The change as a model asks for it: read the order, then propose. */
const change = async (tools: Tools, input: Record<string, unknown>) => {
  await tools.my_orders!.execute({});
  const result = await tools.change_order!.execute({
    order_id: "ord_LNB1001",
    ...input,
  });
  told.push(result);
  return result;
};
const proposed = (data: { operations?: Operation[] }) =>
  (data.operations ?? []).filter((o) => o.state === "proposed");
/** "no", typed, read as the decline option of Iris's question. */
const declines = () => {
  read.mockImplementationOnce(async (_provider, question) =>
    answering(question, "decline", "no"),
  );
  return post(chat, "/api/chat", {
    message: "no",
    provider: "ollama",
    companies: true,
  });
};

describe("a count of a dish sold in packs", () => {
  // The User writes in Spanish, as the reading of each message finds.
  beforeEach(() => {
    read.mockResolvedValue(readingAnswer({ language: "es" }));
  });
  beforeAll(async () => {
    const keys = await createIdentity();
    vi.stubEnv("POPPY_IDENTITY", JSON.stringify(keys));
    const fetchJson = async (url: string) =>
      url.endsWith("client.json")
        ? {
            client_id: lantern.client,
            client_name: "Iris",
            jwks_uri: `${agent}/agent/jwks.json`,
            redirect_uris: [lantern.redirect],
          }
        : { keys: [keys.publicKey] };
    await lantern.setup({ fetchJson });
    net.apps[food] = lantern.lab.app;
    net.cookies.set("poppy_visitor", "k".repeat(43));
    const found = await post(discover, "/api/discover", { url: food });
    conversation = found.conversation!;
    const started = await post(act, "/api/account", {
      action: "signin",
      company: food,
      access: "write",
    });
    expect(started.status).toBe(200);
    await consent(started.data.url);
  });
  afterAll(() => {
    vi.unstubAllEnvs();
  });

  it("is asked about, with nothing sent, when it may be pieces or packs", async () => {
    let tool: Tools[string] | undefined;
    net.sent.length = 0;
    const turn = await say(asked, async (tools) => {
      tool = tools.change_order;
      await change(tools, {
        slot_id: "sat-1230",
        add: [{ dish_id: "pork-gyoza", quantity: 2 }],
        user_counted: "unclear",
      });
      return "¿Quieres dos raciones de 6 gyozas o dos gyozas sueltas?";
    });
    expect(turn.status).toBe(200);
    // Lantern's spec says which dishes come in packs, and the tool says so.
    expect(tool!.description).toContain("pork-gyoza: 6 per pack");
    expect(tool!.description).toContain("veg-gyoza: 6 per pack");
    expect(tool!.description).not.toContain("edamame");
    expect(told.at(-1)).toMatchObject({
      status: "not_sent",
      reason: "unit_unclear",
      packs: [{ item: "pork-gyoza", pack_size: 6, unit: "piece" }],
    });
    // Nothing went to Lantern's change endpoint, and nothing waits.
    expect(net.sent.some((line) => line.endsWith("/changes"))).toBe(false);
    expect(proposed(turn.data)).toEqual([]);
    expect(turn.data.question).toBeUndefined();
  });

  it("goes on with the whole request once the User answers, the delivery slot too", async () => {
    let sent: Array<{ role: string; content: string }> = [];
    const turn = await say("dos raciones", async (tools, messages) => {
      sent = messages;
      await change(tools, {
        slot_id: "sat-1230",
        add: [{ dish_id: "pork-gyoza", quantity: 2 }],
        user_counted: "packs",
      });
      return "Lantern Noodle Bar tiene listo el cambio.";
    });
    // The request that waited is in the model's turns, word for word.
    expect(sent.some((m) => m.role === "user" && m.content === asked)).toBe(
      true,
    );
    expect(turn.data.question.text).toMatch(
      /^Lantern Noodle Bar quiere cambiar tu pedido: añadir 2 × Pork gyoza \(6\), y la franja de entrega del viernes a las 18:30 al sábado a las 12:30\./,
    );
    expect(proposed(turn.data)).toHaveLength(1);
    // "no", read as the decline option, declines it before the next
    // request.
    const no = await declines();
    expect(no.data.text).toMatch(/^Rechazado\./);
    expect(proposed(no.data)).toEqual([]);
  });

  it("turns pieces that make whole packs into packs, and asks about pieces that don't", async () => {
    const pieces = await say("añade 12 gyozas de verduras", async (tools) => {
      await change(tools, {
        add: [{ dish_id: "veg-gyoza", quantity: 12 }],
        user_counted: "pieces",
      });
      return "Lantern Noodle Bar tiene listo el cambio.";
    });
    expect(pieces.data.question.text).toMatch(
      /^Lantern Noodle Bar quiere cambiar tu pedido: añadir 2 × Vegetable gyoza \(6\)\./,
    );
    expect((await declines()).data.text).toMatch(/^Rechazado\./);
    net.sent.length = 0;
    const odd = await say("solo dos piezas de cerdo", async (tools) => {
      await change(tools, {
        add: [{ dish_id: "pork-gyoza", quantity: 2 }],
        user_counted: "pieces",
      });
      return "Lantern Noodle Bar vende las gyozas en raciones de 6. ¿Cuántas raciones quieres?";
    });
    expect(told.at(-1)).toMatchObject({
      reason: "unit_unclear",
      packs: [{ item: "pork-gyoza", pack_size: 6, counted: 2 }],
    });
    expect(net.sent.some((line) => line.endsWith("/changes"))).toBe(false);
    expect(proposed(odd.data)).toEqual([]);
  });
});
