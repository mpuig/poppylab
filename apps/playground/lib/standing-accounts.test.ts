/**
 * End to end, in process, at the real Harborline app: a standing
 * instruction applies only to the Company account it was set for, even in
 * the same browser, at the same Company. Elena sets one; Robin, signing in
 * at Harborline in that browser, never gets a change approved on it. A
 * later sign-in the earlier Session shows to be Elena's again (§5.4) goes
 * on with it; any other leaves it off until the User confirms it, and Iris
 * says so. Only the network is replaced.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
const net = vi.hoisted(() => {
  vi.stubEnv("NODE_ENV", "development");
  vi.stubEnv("PAP_ALLOW_PRIVATE_NETWORK", "true");
  return {
    app: undefined as
      | {
          request: (
            url: string,
            init?: RequestInit,
          ) => Response | Promise<Response>;
        }
      | undefined,
    cookies: new Map<string, string>(),
  };
});
vi.mock("node:dns/promises", () => ({
  lookup: async () => [{ address: "127.0.0.1", family: 4 }],
}));
// The undici that pap-client's pinned fetch imports (it isn't the
// playground's own dependency).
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
    return net.app!.request(String(url), rest);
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
import {
  lab,
  origin,
  client,
  redirect,
  setup,
} from "../../harborline/src/test-harness";
import { POST as discover } from "../app/api/discover/route";
import { GET as read, POST as act } from "../app/api/account/route";
import { GET as callback } from "../app/api/account/callback/route";
import { POST as chat } from "../app/api/chat/route";
import { POST as conversations } from "../app/api/conversations/route";
import { GET as v1Get, PUT as v1Put } from "../app/api/v1/[...path]/route";
import type { ReviewOperation } from "@poppy-lab/pap-agent/operation-presentation";

const agent = "http://localhost:3000";
const rule = { maxCents: 5000, currency: "USD" };
const OFF =
  "Your standing instruction at Harborline Bank, up to $50.00, is off for now: I can't tell that this sign-in is for the account you set it for. It approves nothing until you confirm it for this account.";

const post = async (
  handler: (r: Request) => Promise<Response>,
  path: string,
  body: unknown,
  conversation?: string,
) =>
  handler(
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

/** A new conversation with Harborline, signed out. */
async function connect() {
  const found = await post(discover, "/api/discover", { url: origin });
  expect(found.status).toBe(200);
  return found.headers.get("X-Poppy-Conversation")!;
}

/** A sign-in at Harborline with change permission, allowed there as `who`. */
async function signIn(conversation: string, who: "elena" | "robin") {
  const started = await post(
    act,
    "/api/account",
    { action: "signin", access: "write" },
    conversation,
  );
  expect(started.status).toBe(200);
  const page = await net.app!.request((await started.json()).url);
  expect(page.status).toBe(200);
  const cookie = page.headers
    .getSetCookie()
    .find((c) => c.includes("pap_consent_"))!
    .split(";")[0]!;
  const approved = await net.app!.request(`${origin}/oauth/authorize`, {
    method: "POST",
    headers: {
      cookie,
      origin,
      "content-type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      nonce: cookie.split("=")[1]!,
      decision: "approve",
      account: who,
      allow_cards_write: "yes",
      allow_transactions_write: "yes",
      allow_budgets_write: "yes",
      allow_payments_request: "yes",
      allow_transfers_request: "yes",
      allow_offline: "yes",
    }).toString(),
  });
  expect(approved.status).toBe(302);
  const back = await callback(new Request(approved.headers.get("location")!));
  expect(back.headers.get("Location")).toBe("/playground/sign-in/done");
}

const signOut = async (conversation: string) =>
  expect(
    (await post(act, "/api/account", { action: "signout" }, conversation))
      .status,
  ).toBe(200);

const instructions = async (conversation: string) =>
  (
    await (
      await v1Get(
        new Request(
          `${agent}/api/v1/conversations/${conversation}/standing-instructions`,
        ),
      )
    ).json()
  ).instructions as Array<{ status: string; maxCents: number }>;

const instruct = (conversation: string, instruction: unknown) =>
  v1Put(
    new Request(
      `${agent}/api/v1/conversations/${conversation}/standing-instructions`,
      {
        method: "PUT",
        headers: { origin: agent, "Content-Type": "application/json" },
        body: JSON.stringify({ company: origin, instruction }),
      },
    ),
  );

/** What the conversation shows: Iris's words, the last ones last. */
const said = async (conversation: string) =>
  (
    (await (
      await read(
        new Request(`${agent}/api/account?conversation=${conversation}`),
      )
    ).json()) as { history: Array<{ role: string; content: string }> }
  ).history
    .filter((entry) => entry.role === "assistant")
    .map((entry) => entry.content);

/** A $25 transfer, proposed: within the $50 rule. */
async function transfer(conversation: string) {
  const reply = await post(
    chat,
    "/api/chat",
    {
      url: origin,
      message: "Transfer $25 from checking to savings.",
      provider: "demo",
    },
    conversation,
  );
  expect(reply.status).toBe(200);
  const { operations } = (await reply.json()) as {
    operations: ReviewOperation[];
  };
  const op = operations.find((o) => o.state === "proposed")!;
  expect(op.terms).toMatchObject({ amount_cents: 2500, currency: "USD" });
  return op;
}

/** The page's approval on the standing instruction, as it asks for one. */
const onInstruction = (conversation: string, op: ReviewOperation) =>
  post(
    act,
    "/api/account",
    {
      action: "approve",
      id: op.operation_id,
      revision: op.revision,
      instruction: rule,
    },
    conversation,
  );

/** Refused before anything went to Harborline: the transfer still waits. */
async function refused(conversation: string, op: ReviewOperation) {
  const answer = await onInstruction(conversation, op);
  expect(answer.status).toBe(409);
  const body = await answer.json();
  expect(body.code).toBe("not_covered");
  expect(body.operation).toMatchObject({ state: "proposed" });
  expect(body.operation).not.toHaveProperty("agentDeclined");
}

/**
 * Sent to Harborline with approver "agent": it declines an agent's
 * approval of a transfer, which shows the approval went.
 */
async function sentByAgent(conversation: string, op: ReviewOperation) {
  const answer = await onInstruction(conversation, op);
  expect(answer.status).toBe(200);
  expect((await answer.json()).code).toBe("agent_approval_declined");
}

describe("A standing instruction set by one account, in a browser another uses", () => {
  let elena: string, robin: string;
  beforeAll(async () => {
    const keys = await createIdentity();
    vi.stubEnv("POPPY_IDENTITY", JSON.stringify(keys));
    await setup({
      fetchJson: async (url: string) =>
        url.endsWith("client.json")
          ? {
              client_id: client,
              client_name: "Iris",
              jwks_uri: `${agent}/agent/jwks.json`,
              redirect_uris: [redirect],
            }
          : { keys: [keys.publicKey] },
    });
    net.app = lab.app;
    net.cookies.set("poppy_visitor", "b".repeat(43));
  });
  afterAll(() => {
    vi.unstubAllEnvs();
  });

  it("applies Elena's rule to Elena's account", async () => {
    elena = await connect();
    // Set for the account signed in: none before the sign-in.
    expect((await instruct(elena, rule)).status).toBe(409);
    await signIn(elena, "elena");
    const set = await instruct(elena, rule);
    expect(set.status).toBe(200);
    expect((await set.json()).instructions).toEqual([
      {
        company: { origin, name: "Harborline Bank" },
        ...rule,
        status: "on",
      },
    ]);
    await sentByAgent(elena, await transfer(elena));
  });

  it("never applies it to Robin, in the same browser, in another conversation", async () => {
    robin = await connect();
    await signIn(robin, "robin");
    // Elena's Session refused Robin's token: another account.
    expect(await instructions(robin)).toEqual([
      expect.objectContaining({ ...rule, status: "other_account" }),
    ]);
    expect((await said(robin)).at(-1)).toBe(OFF);
    await refused(robin, await transfer(robin));
    // Still Elena's where she is signed in.
    expect(await instructions(elena)).toEqual([
      expect.objectContaining({ status: "on" }),
    ]);
  });

  it("goes on for Elena in a new conversation, shown to be her account", async () => {
    const again = await connect();
    await signIn(again, "elena");
    expect(await instructions(again)).toEqual([
      expect.objectContaining({ ...rule, status: "on" }),
    ]);
    expect(await said(again)).not.toContain(OFF);
    await sentByAgent(again, await transfer(again));
  });

  it("is off after a sign-out and Robin's sign-in in Elena's own conversation", async () => {
    await signOut(elena);
    expect(await instructions(elena)).toEqual([
      expect.objectContaining({ status: "signed_out" }),
    ]);
    await signIn(elena, "robin");
    expect(await instructions(elena)).toEqual([
      expect.objectContaining({ status: "other_account" }),
    ]);
    expect((await said(elena)).at(-1)).toBe(OFF);
    await refused(elena, await transfer(elena));
  });

  it("applies to Robin only once he confirms it, and then not to Elena", async () => {
    const confirmed = await instruct(robin, rule);
    expect(confirmed.status).toBe(200);
    expect((await confirmed.json()).instructions).toEqual([
      expect.objectContaining({ status: "on" }),
    ]);
    await sentByAgent(robin, await transfer(robin));
    // Robin's now: one rule, one account.
    const before = await connect();
    await signIn(before, "elena");
    expect(await instructions(before)).toEqual([
      expect.objectContaining({ status: "other_account" }),
    ]);
    await refused(before, await transfer(before));
  });

  it("is off after the same person signs out and back in, until confirmed: nothing shows it is them", async () => {
    await signOut(robin);
    await signIn(robin, "robin");
    expect(await instructions(robin)).toEqual([
      expect.objectContaining({ status: "other_account" }),
    ]);
    expect((await said(robin)).at(-1)).toBe(OFF);
    await refused(robin, await transfer(robin));
    expect((await instruct(robin, rule)).status).toBe(200);
    expect(await instructions(robin)).toEqual([
      expect.objectContaining({ status: "on" }),
    ]);
  });

  it("goes with a reset of the demo data", async () => {
    const reset = await post(conversations, "/api/conversations", {
      action: "reset-demo",
    });
    expect(reset.status).toBe(200);
    expect(await instructions(robin)).toEqual([]);
  });
});
