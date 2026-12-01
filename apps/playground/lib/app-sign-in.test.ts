/**
 * End to end, in process: a client app signs in to Harborline, the lab's
 * real bank, from its API session. The app is given a link of the
 * agent's own, opens it in a browser of its own (as
 * ASWebAuthenticationSession is on iOS), and the sign-in completes in that
 * browser for the app's account, which the app learns from the
 * conversation's events. As in `two-companies.test.ts`, only the network
 * is replaced: DNS answers loopback and the pinned fetch hands each request
 * to the Company at its origin.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
type App = {
  request: (url: string, init?: RequestInit) => Response | Promise<Response>;
};
type Jar = Map<string, string>;
const net = vi.hoisted(() => {
  vi.stubEnv("NODE_ENV", "development");
  vi.stubEnv("PAP_ALLOW_PRIVATE_NETWORK", "true");
  return {
    apps: {} as Record<string, App>,
    /** The cookies of the browser the request is from. */
    browser: new Map<string, string>() as Jar,
  };
});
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
    return net.apps[new URL(String(url)).origin]!.request(String(url), rest);
  },
}));
/**
 * The model's reading of the app's typed message (`message-reading.ts`),
 * scripted: by default it reads nothing.
 */
const reading = vi.hoisted(() =>
  vi.fn<(question: { prompt: string }) => Promise<string>>(),
);
vi.mock("@poppy-lab/llm-adapters/server", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@poppy-lab/llm-adapters/server")>();
  return {
    ...actual,
    askModel: async (
      provider: string,
      question: { system: string; prompt: string },
      ...rest: unknown[]
    ) =>
      isReading(question)
        ? ((await reading(question)) ?? readingAnswer())
        : // The routing question: the conversation's one Company.
          isRouting(question)
          ? routingAsBefore(question.prompt)
          : (actual.askModel as (...args: unknown[]) => unknown)(
              provider,
              question,
              ...rest,
            ),
  };
});
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      net.browser.has(name) ? { value: net.browser.get(name)! } : undefined,
    set: (name: string, value: string, options?: { maxAge?: number }) => {
      if (value && options?.maxAge !== 0) net.browser.set(name, value);
      else net.browser.delete(name);
    },
    delete: (name: string) => net.browser.delete(name),
  }),
}));
import { createIdentity } from "@poppy-lab/pap-client";
import { loadAccount } from "@poppy-lab/pap-agent/account-store";
import {
  acquireRun,
  readConversation,
  releaseRun,
} from "@poppy-lab/pap-agent/runs";
import { peekAppSignIn } from "@poppy-lab/pap-agent/sign-in-cookie";
import {
  answering,
  companyId,
  isReading,
  isRouting,
  readingAnswer,
  readingSent,
  routingAsBefore,
  softwareAuthenticator,
} from "@poppy-lab/pap-agent/testing";
import * as harborline from "../../harborline/src/test-harness";
import { GET as callback } from "../app/api/account/callback/route";
import { GET, POST } from "../app/api/v1/[...path]/route";

const agent = "http://localhost:3000";
const bank = harborline.origin;
const END = "/playground/sign-in/app";

/** A request of the app's, with its token and no Origin and no cookies. */
async function api(
  method: "GET" | "POST",
  path: string,
  token: string,
  body?: object,
) {
  net.browser = new Map();
  const response = await (method === "GET" ? GET : POST)(
    new Request(`${agent}/api/v1${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    }),
  );
  return {
    status: response.status,
    data: (await response.json()) as Record<string, unknown>,
  };
}
/** A request in the app's own browser, which keeps its cookies. */
async function inBrowser(
  browser: Jar,
  handler: (request: Request) => Promise<Response>,
  url: string,
) {
  net.browser = browser;
  const response = await handler(new Request(url));
  return response.headers.get("Location");
}
/** The person on Harborline's consent page: Elena allows, or declines. */
async function consent(url: string, decision: "approve" | "deny") {
  const app = net.apps[bank]!;
  const page = await app.request(url);
  expect(page.status).toBe(200);
  const cookie = page.headers
    .getSetCookie()
    .find((c) => c.includes("pap_consent_"))!
    .split(";")[0]!;
  const answered = await app.request(`${bank}/oauth/authorize`, {
    method: "POST",
    headers: {
      cookie,
      origin: bank,
      "content-type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      nonce: cookie.split("=")[1]!,
      decision,
      account: "elena",
    }).toString(),
  });
  expect(answered.status).toBe(302);
  return answered.headers.get("location")!;
}
/**
 * The conversation's event stream, read until an event of `type` comes
 * (or `within` milliseconds pass): the names of the events it sent.
 */
async function eventsUntil(
  token: string,
  conversation: string,
  type: string,
  meanwhile: () => Promise<void>,
  within = 10000,
) {
  net.browser = new Map();
  const abort = new AbortController();
  const response = await GET(
    new Request(`${agent}/api/v1/conversations/${conversation}/events`, {
      headers: { authorization: `Bearer ${token}` },
      signal: abort.signal,
    }),
  );
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  const names: string[] = [];
  let text = "";
  const read = (async () => {
    const until = Date.now() + within;
    while (Date.now() < until && !names.includes(type)) {
      const chunk = await reader.read();
      if (chunk.done) break;
      text += decoder.decode(chunk.value, { stream: true });
      names.splice(
        0,
        names.length,
        ...[...text.matchAll(/^event: (\S+)$/gm)].map((m) => m[1]!),
      );
    }
  })();
  await meanwhile();
  await read;
  abort.abort();
  await reader.cancel().catch(() => {});
  return { names, text };
}

describe("A client app signs in to Harborline from its API session", () => {
  let token = "";
  let user = "";
  let conversation = "";

  beforeAll(async () => {
    const keys = await createIdentity();
    vi.stubEnv("POPPY_IDENTITY", JSON.stringify(keys));
    await harborline.setup({
      fetchJson: async (url: string) =>
        url.endsWith("client.json")
          ? {
              client_id: harborline.client,
              client_name: "Iris",
              jwks_uri: `${agent}/agent/jwks.json`,
              redirect_uris: [harborline.redirect],
            }
          : { keys: [keys.publicKey] },
    });
    net.apps[bank] = harborline.lab.app;
    // An account made on the phone, with a passkey: tokens, no cookie.
    const authenticator = softwareAuthenticator(agent);
    net.browser = new Map();
    const options = (await (
      await POST(
        new Request(`${agent}/api/v1/accounts/options`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: "{}",
        }),
      )
    ).json()) as {
      ceremony: string;
      options: Parameters<typeof authenticator.create>[0];
    };
    const created = (await (
      await POST(
        new Request(`${agent}/api/v1/accounts`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ceremony: options.ceremony,
            credential: await authenticator.create(options.options),
            device: "iPhone",
          }),
        }),
      )
    ).json()) as { account: { id: string }; tokens: { accessToken: string } };
    token = created.tokens.accessToken;
    user = (await loadAccount(created.account.id))!.account.user;
    const started = await api("POST", "/conversations", token, {
      company: bank,
    });
    expect(started.status).toBe(201);
    conversation = started.data.id as string;
  });
  afterAll(() => {
    vi.unstubAllEnvs();
  });

  const harbor = async () =>
    (
      (await api("GET", `/conversations/${conversation}`, token)).data
        .companies as Array<{
        origin: string;
        signedIn: boolean;
        signingIn: boolean;
      }>
    ).find((c) => c.origin === bank)!;

  it("opens the link in its own browser, signs in there, and learns it from the events", async () => {
    const given = await api(
      "POST",
      `/conversations/${conversation}/sign-ins`,
      token,
      { company: bank },
    );
    expect(given.status).toBe(200);
    const { url, endUrl } = given.data as { url: string; endUrl: string };
    expect(new URL(url).origin).toBe(agent);
    expect(endUrl).toBe(`${agent}${END}`);
    // Asking for the link starts nothing: no request to the bank yet.
    expect(await harbor()).toMatchObject({ signedIn: false, signingIn: false });

    // ASWebAuthenticationSession, with no cookies of its own yet.
    const browser: Jar = new Map();
    const toBank = await inBrowser(browser, GET, url);
    // Pushed (PAR): the browser carries only client_id and request_uri.
    const authorize = new URL(toBank!);
    expect(authorize.origin).toBe(bank);
    expect([...authorize.searchParams.keys()].sort()).toEqual([
      "client_id",
      "request_uri",
    ]);
    // Bound to this browser, by the same cookie as the playground's.
    expect([...browser.keys()]).toEqual([expect.stringMatching(/^pap_oauth_/)]);
    expect(await harbor()).toMatchObject({ signedIn: false, signingIn: true });

    const seen = await eventsUntil(
      token,
      conversation,
      "signin.completed",
      async () => {
        const back = await consent(toBank!, "approve");
        expect(await inBrowser(browser, callback, back)).toBe(
          `${END}?result=done&company=harborline`,
        );
      },
    );
    expect(seen.names).toEqual(["state", "signin.completed"]);
    expect(seen.text).toContain('"name":"Harborline Bank"');
    // The cookie is spent, and the conversation is signed in, for the app.
    expect([...browser.keys()]).toEqual([]);
    expect(await harbor()).toMatchObject({ signedIn: true, signingIn: false });

    // The link works once.
    expect(await inBrowser(new Map(), GET, url)).toBe(`${END}?result=failed`);
  }, 20000);

  it("ends at the failed address, and says so on the events, when the person declines", async () => {
    const { url } = (
      await api("POST", `/conversations/${conversation}/sign-ins`, token, {
        company: bank,
        access: "write",
      })
    ).data as { url: string };
    const browser: Jar = new Map();
    const toBank = await inBrowser(browser, GET, url);
    const seen = await eventsUntil(
      token,
      conversation,
      "signin.failed",
      async () => {
        const back = await consent(toBank!, "deny");
        expect(await inBrowser(browser, callback, back)).toBe(
          `${END}?result=failed`,
        );
      },
    );
    expect(seen.names).toEqual(["state", "signin.failed"]);
    // Still signed in with what was allowed before.
    expect(await harbor()).toMatchObject({ signedIn: true, signingIn: false });
  }, 20000);

  it("leaves the playground's own sign-in as it was", async () => {
    // A browser with no app link: the callback for a state it doesn't
    // hold ends at the playground's page, as before.
    expect(
      await inBrowser(
        new Map([["poppy_visitor", "p".repeat(43)]]),
        callback,
        `${agent}/api/account/callback?state=unknown&code=x&iss=${encodeURIComponent(bank)}`,
      ),
    ).toBe("/playground/sign-in/failed");
  });

  it("keeps the sign-in state and cookie when the conversation is busy, so a retry completes sign-in", async () => {
    const started = await api("POST", "/conversations", token, {
      company: bank,
    });
    expect(started.status).toBe(201);
    const id = started.data.id as string;
    const statusOf = async () =>
      (
        (await api("GET", `/conversations/${id}`, token)).data
          .companies as Array<{
          origin: string;
          signedIn: boolean;
          signingIn: boolean;
        }>
      ).find((c) => c.origin === bank)!;

    const { url } = (
      await api("POST", `/conversations/${id}/sign-ins`, token, {
        company: bank,
      })
    ).data as { url: string };
    const browser: Jar = new Map();
    const toBank = await inBrowser(browser, GET, url);
    const cookieName = [...browser.keys()][0]!;
    expect(cookieName).toMatch(/^pap_oauth_/);
    const back = await consent(toBank!, "approve");
    const state = new URL(back).searchParams.get("state")!;
    expect(await peekAppSignIn(state)).toEqual({ user, held: true });

    // Another request holds the conversation lock when the callback lands.
    const held = await acquireRun(user, id);
    if (!held || held === "busy") throw new Error("expected to acquire run");
    try {
      expect(await inBrowser(browser, callback, back)).toBe(
        `${END}?result=failed`,
      );
      expect(await peekAppSignIn(state)).toEqual({ user, held: true });
      expect([...browser.keys()]).toEqual([cookieName]);
      expect(await statusOf()).toMatchObject({
        signedIn: false,
        signingIn: true,
      });
    } finally {
      await releaseRun(user, held);
    }

    // Once the lock clears, retrying the callback completes the sign-in.
    expect(await inBrowser(browser, callback, back)).toBe(
      `${END}?result=done&company=harborline`,
    );
    expect(await peekAppSignIn(state)).toBeUndefined();
    expect([...browser.keys()]).toEqual([]);
    expect(await statusOf()).toMatchObject({
      signedIn: true,
      signingIn: false,
    });
  }, 20000);

  it("gives the same one-time link for a typed yes to the agent's sign-in question", async () => {
    const started = await api("POST", "/conversations", token, {
      company: bank,
    });
    const id = started.data.id as string;
    // A sign-in, as the reading finds it in the User's words: Iris asks.
    reading.mockImplementationOnce(async (question) =>
      readingAnswer({
        command: "sign_in",
        companies: [companyId(readingSent(question), "Harborline")!],
        because: "sign in",
      }),
    );
    const asked = await api("POST", `/conversations/${id}/messages`, token, {
      text: "placeholder sign in words",
      model: { provider: "anthropic", apiKey: "key" },
    });
    expect(asked.status).toBe(200);
    // The yes, typed with a model selected, which reads it as the
    // sign-in's option.
    reading.mockImplementationOnce(async (question) =>
      answering(question, "sign_in", "yes"),
    );
    const yes = await api("POST", `/conversations/${id}/messages`, token, {
      text: "yes",
      model: { provider: "anthropic", apiKey: "key" },
    });
    expect(reading).toHaveBeenCalledTimes(2);
    expect(yes.status).toBe(200);
    const signIn = yes.data.signIn as {
      company: string;
      access: string;
      url: string;
      endUrl: string;
    };
    // The link an app opens, as the sign-ins route gives it: never a
    // Company page bound to a browser the app doesn't have.
    expect(signIn).toMatchObject({ company: bank, access: "read" });
    expect(signIn.url).toMatch(
      new RegExp(`^${agent}/api/v1/sign-ins/[A-Za-z0-9_-]{43}$`),
    );
    expect(signIn.endUrl).toBe(`${agent}${END}`);
    // Opened in the app's browser, it goes to the bank, bound to it.
    const browser: Jar = new Map();
    const toBank = await inBrowser(browser, GET, signIn.url);
    expect(new URL(toBank!).origin).toBe(bank);
    expect([...browser.keys()]).toEqual([expect.stringMatching(/^pap_oauth_/)]);
  }, 20000);

  // Last: it signs the app's session out.
  it("completes no sign-in once the device that asked for the link is signed out", async () => {
    const started = await api("POST", "/conversations", token, {
      company: bank,
    });
    const id = started.data.id as string;
    const { url } = (
      await api("POST", `/conversations/${id}/sign-ins`, token, {
        company: bank,
      })
    ).data as { url: string };
    const browser: Jar = new Map();
    const toBank = await inBrowser(browser, GET, url);
    const back = await consent(toBank!, "approve");
    const state = new URL(back).searchParams.get("state")!;
    // Signed out (or its passkey removed) after the link was opened.
    expect((await api("POST", "/account/sign-out", token, {})).status).toBe(
      200,
    );
    expect(await peekAppSignIn(state)).toEqual({ user, held: false });
    expect(await inBrowser(browser, callback, back)).toBe(
      `${END}?result=failed`,
    );
    const run = (await readConversation(user, id))!;
    const connection = run.connections.find(
      (c) => new URL(c.url).origin === bank,
    )!;
    expect(connection.token).toBeUndefined();
  }, 20000);
});
