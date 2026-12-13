/**
 * The agent account over `/api/v1`, as the playground's page and a
 * client app each use it: a passkey creates the account and signs a
 * device in, a browser keeps a cookie and an app a pair of tokens, each
 * device's session ends on its own, and conversations follow the
 * account from device to device.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.hoisted(() => {
  vi.stubEnv("NODE_ENV", "development");
});
import { loadAccount, loadSession } from "./account-store";
import {
  configureLinkingChannel,
  forgetLinkingChannels,
} from "./agent-account-http";
import {
  conversationEvents,
  MAX_STREAMS,
  MAX_VISITOR_STREAMS,
} from "./api-events";
import { v1 } from "./api-http";
import { clearAgentRuntime, configureAgentRuntime } from "./runtime-config";
import { sessionOfAccessToken } from "./api-sessions";
import { connected } from "./company-fixture";
import { apiSessionCaller } from "./identity";
import { channelUser } from "./link-codes";
import { configureBackend, memoryBackend, type Backend } from "./runs";
import type { Run } from "./runtime";
import { rememberAppSignIn } from "./sign-in-cookie";
import { softwareAuthenticator } from "./webauthn-fixture";

const site = "http://localhost:3991";
let store: ReturnType<typeof memoryBackend>;
beforeEach(() => {
  store = memoryBackend();
  configureBackend(store);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  clearAgentRuntime();
  forgetLinkingChannels();
});
/** On Workers, where Cloudflare sets `cf-connecting-ip` and it is believed. */
const onWorkers = () => {
  vi.stubGlobal("navigator", { userAgent: "Cloudflare-Workers" });
  configureAgentRuntime(() => ({ serving: true, storage: store }));
};

/** A browser's cookies, as Next's `cookies()` keeps them for a request. */
function jar(values: Record<string, string> = {}) {
  const map = new Map(Object.entries(values));
  return {
    map,
    get: (name: string) =>
      map.has(name) ? { value: map.get(name)! } : undefined,
    set: (name: string, value: string, options: { maxAge?: number }) => {
      if (options.maxAge === 0 || !value) map.delete(name);
      else map.set(name, value);
    },
  };
}
type Jar = ReturnType<typeof jar>;
type Data = Record<string, unknown> & {
  code?: string;
  tokens?: Record<string, string | number>;
};

/**
 * A request as a client makes it: the page sends its Origin and its
 * cookies; an app sends neither, and its token when it has one.
 */
async function call(
  method: "GET" | "POST" | "DELETE",
  path: string,
  options: {
    body?: unknown;
    origin?: string | null;
    cookies?: Jar;
    token?: string;
    ip?: string;
    stepUp?: string;
  } = {},
) {
  const headers: Record<string, string> = {};
  if (options.origin) headers.origin = options.origin;
  if (options.token) headers.authorization = `Bearer ${options.token}`;
  if (options.stepUp) headers["poppy-step-up"] = options.stepUp;
  if (options.ip) headers["cf-connecting-ip"] = options.ip;
  if (options.body !== undefined) headers["content-type"] = "application/json";
  const response = await v1(
    new Request(`${site}/api/v1${path}`, {
      method,
      headers,
      ...(options.body !== undefined
        ? { body: JSON.stringify(options.body) }
        : {}),
    }),
    options.cookies ?? jar(),
  );
  return {
    status: response.status,
    headers: response.headers,
    data: (await response.json()) as Data,
  };
}
const page = (cookies: Jar) => ({ origin: site, cookies });
const visitor = () => jar({ poppy_visitor: "v".repeat(43) });

/** Creates an account with a new passkey, from the page or from an app. */
async function create(
  from: { origin?: string; cookies?: Jar },
  authenticator = softwareAuthenticator(site),
  label?: string,
) {
  const started = await call("POST", "/accounts/options", {
    ...from,
    body: label ? { label } : {},
  });
  expect(started.status).toBe(200);
  const { ceremony, options } = started.data as {
    ceremony: string;
    options: Parameters<typeof authenticator.create>[0];
  };
  const created = await call("POST", "/accounts", {
    ...from,
    body: {
      ceremony,
      credential: await authenticator.create(options),
      device: from.origin ? "Chrome on macOS" : "iPhone",
    },
  });
  return { authenticator, ...created };
}
/** Signs in with the authenticator's passkey. */
async function signIn(
  from: { origin?: string; cookies?: Jar; ip?: string },
  authenticator: ReturnType<typeof softwareAuthenticator>,
  device = "iPhone",
) {
  const started = await call("POST", "/sessions/options", {
    ...from,
    body: {},
  });
  if (started.status !== 200) return started;
  const { ceremony, options } = started.data as {
    ceremony: string;
    options: { challenge: string };
  };
  return call("POST", "/sessions", {
    ...from,
    body: {
      ceremony,
      credential: await authenticator.get(options),
      device,
    },
  });
}

type Authenticator = ReturnType<typeof softwareAuthenticator>;
type Device = { origin?: string; cookies?: Jar; token?: string; ip?: string };
type StepUpOperation = "addPasskey" | "removePasskey" | "createLinkCode";

/**
 * A step-up for `operation`, answered with the authenticator's passkey
 * (`pick`, or its last): the answer, and `grant` when it was given one.
 */
async function stepUp(
  from: Device,
  authenticator: Authenticator,
  operation: StepUpOperation,
  passkey?: string,
  answer: Parameters<Authenticator["get"]>[1] = {},
) {
  const started = await call("POST", "/account/step-up/options", {
    ...from,
    body: { operation, ...(passkey ? { passkey } : {}) },
  });
  if (started.status !== 200) return { ...started, grant: undefined };
  const proved = await call("POST", "/account/step-up", {
    ...from,
    body: {
      ceremony: started.data.ceremony,
      credential: await authenticator.get(
        started.data.options as { challenge: string },
        answer,
      ),
    },
  });
  return {
    ...proved,
    grant: proved.status === 200 ? (proved.data.stepUp as string) : undefined,
  };
}
/** The grant of a step-up that must succeed. */
async function grant(
  from: Device,
  authenticator: Authenticator,
  operation: StepUpOperation,
  passkey?: string,
) {
  const proved = await stepUp(from, authenticator, operation, passkey);
  expect(proved.status, JSON.stringify(proved.data)).toBe(200);
  return proved.grant!;
}
/**
 * Adds a new passkey (`added`, a new authenticator) to the account `from`
 * is signed in to, stepping up with `proof`'s passkey first.
 */
async function addPasskeyWith(
  from: Device,
  proof: Authenticator,
  added = softwareAuthenticator(site),
  device = "iPhone",
) {
  const started = await call("POST", "/account/passkeys/options", {
    ...from,
    body: {},
    stepUp: await grant(from, proof, "addPasskey"),
  });
  expect(started.status).toBe(200);
  const done = await call("POST", "/account/passkeys", {
    ...from,
    body: {
      ceremony: started.data.ceremony,
      credential: await added.create(
        started.data.options as Parameters<Authenticator["create"]>[0],
      ),
      device,
    },
  });
  expect(done.status).toBe(201);
  return {
    authenticator: added,
    passkey: (done.data.passkey as { id: string }).id,
    account: done.data.account as { passkeys: Array<{ id: string }> },
  };
}
/** Removes a passkey, stepping up with `proof`'s passkey first. */
async function removePasskeyWith(
  from: Device,
  proof: Authenticator,
  passkey: string,
) {
  return call("DELETE", `/account/passkeys/${passkey}`, {
    ...from,
    stepUp: await grant(from, proof, "removePasskey", passkey),
  });
}

/**
 * From now on, deleting a session fails, after the first `spared` (a
 * store that goes away in the middle of a removal's cleanup).
 */
function failSessionDeletes(spared = 0) {
  let deleted = 0;
  const failing: Backend = {
    ...store,
    remove: async (bucket, key, expected) => {
      if (key.startsWith("session:") && ++deleted > spared)
        throw new Error("The store is unavailable");
      return store.remove(bucket, key, expected);
    },
  };
  configureBackend(failing);
  return () => configureBackend(store);
}
/** The session records the store still holds for the account. */
const sessionRecords = (account: string) =>
  [...(store.data.get(`account:${account}`)?.keys() ?? [])].filter((key) =>
    key.startsWith("session:"),
  );
const accountId = (created: { data: Data }) =>
  (created.data.account as { id: string }).id;
/**
 * The next `count` reads of an account answer `stale(account)`, as if
 * they were made before a write another request is landing; every read
 * after them sees the store as it is.
 */
function staleAccountReads(
  count: number,
  stale: (account: { passkeys: Array<{ id: string }> }) => unknown,
) {
  let reads = 0;
  configureBackend({
    ...store,
    get: async (bucket, key) => {
      const entry = await store.get(bucket, key);
      if (key !== "account" || !entry || ++reads > count) return entry;
      return {
        ...entry,
        value: stale(structuredClone(entry.value) as never),
      };
    },
  });
  return () => configureBackend(store);
}

describe("in a browser", () => {
  it("creates an account with a passkey and keeps its session in a cookie, never in the body", async () => {
    const cookies = visitor();
    const created = await create(page(cookies), undefined, "Home");
    expect(created.status).toBe(201);
    expect(created.data).not.toHaveProperty("tokens");
    expect(created.data.account).toMatchObject({
      label: "Home",
      passkeys: [{ name: "Chrome on macOS", synced: false }],
      unclaimed: 0,
    });
    expect(cookies.map.get("poppy_account")).toMatch(/^poppy_bs\./);
    const read = await call("GET", "/account", { cookies });
    expect(read.status).toBe(200);
    expect(read.data.id).toBe((created.data.account as { id: string }).id);

    const out = await call("POST", "/account/sign-out", {
      ...page(cookies),
      body: {},
    });
    expect(out.status).toBe(200);
    expect(cookies.map.has("poppy_account")).toBe(false);
    expect((await call("GET", "/account", { cookies })).data.code).toBe(
      "not_signed_in",
    );
  });

  it("refuses another origin everything that changes something, before anything is read", async () => {
    const cookies = visitor();
    await create(page(cookies));
    const elsewhere = { origin: "https://evil.example", cookies };
    for (const [method, path] of [
      ["POST", "/accounts/options"],
      ["POST", "/sessions/options"],
      ["POST", "/sessions/refresh"],
      ["POST", "/account/sign-out"],
      ["POST", "/account/claim"],
      ["POST", "/account/link-codes"],
      ["POST", "/account/passkeys/options"],
      ["POST", "/account/step-up/options"],
      ["POST", "/account/step-up"],
      ["DELETE", "/account/sessions"],
    ] as const) {
      const refused = await call(method, path, { ...elsewhere, body: {} });
      expect(refused.status, `${method} ${path}`).toBe(403);
    }
    expect((await call("GET", "/account", { cookies })).status).toBe(200);
  });

  it("brings the browser's conversations into the account in one explicit step, and only then", async () => {
    const cookies = visitor();
    const started = await call("POST", "/conversations", {
      ...page(cookies),
      body: {},
    });
    expect(started.status).toBe(201);
    const id = started.data.id as string;

    const created = await create(page(cookies));
    expect(created.data.account).toMatchObject({ unclaimed: 1 });
    // Signed in, the browser is the account's: the visitor's isn't moved.
    expect(
      (await call("GET", `/conversations/${id}`, { cookies })).status,
    ).toBe(404);
    const claimed = await call("POST", "/account/claim", {
      ...page(cookies),
      body: {},
    });
    expect(claimed.data).toMatchObject({
      moved: 1,
      skipped: 0,
      account: { unclaimed: 0 },
    });
    expect(
      (await call("GET", `/conversations/${id}`, { cookies })).status,
    ).toBe(200);

    // On the phone, signed in to the same account, the same conversation.
    const phone = await signIn({}, created.authenticator);
    const token = phone.data.tokens!.accessToken as string;
    const there = await call("GET", `/conversations/${id}`, { token });
    expect(there.status).toBe(200);
    expect(
      (
        await call("POST", `/conversations/${id}/messages`, {
          token,
          body: { text: "hello from the phone" },
        })
      ).status,
    ).toBe(200);
    const back = await call("GET", `/conversations/${id}`, { cookies });
    expect(JSON.stringify(back.data.messages)).toContain(
      "hello from the phone",
    );

    // Signing out of the browser leaves the phone signed in.
    await call("POST", "/account/sign-out", { ...page(cookies), body: {} });
    expect(
      (await call("GET", `/conversations/${id}`, { cookies })).status,
    ).toBe(404);
    expect((await call("GET", `/conversations/${id}`, { token })).status).toBe(
      200,
    );
  });

  it("starts the account's own conversations, which the visitor doesn't see", async () => {
    const cookies = visitor();
    await create(page(cookies));
    const started = await call("POST", "/conversations", {
      ...page(cookies),
      body: {},
    });
    const id = started.data.id as string;
    cookies.map.delete("poppy_account");
    expect(
      (await call("GET", `/conversations/${id}`, { cookies })).status,
    ).toBe(404);
  });
});

describe("in a client app", () => {
  it("creates an account and is given tokens, which open the API", async () => {
    const created = await create({});
    expect(created.status).toBe(201);
    const tokens = created.data.tokens!;
    expect(tokens).toEqual({
      session: expect.any(String),
      accessToken: expect.stringMatching(/^poppy_at\./),
      accessTokenExpiresAt: expect.any(Number),
      refreshToken: expect.stringMatching(/^poppy_rt\./),
      refreshTokenExpiresAt: expect.any(Number),
    });
    expect(
      Number(tokens.accessTokenExpiresAt) - Date.now(),
    ).toBeLessThanOrEqual(15 * 60000);
    expect(created.data.account).not.toHaveProperty("unclaimed");
    const token = tokens.accessToken as string;
    expect((await call("GET", "/account", { token })).status).toBe(200);
    const started = await call("POST", "/conversations", { token, body: {} });
    expect(started.status).toBe(201);
    // Without the token, the same request is a stranger's.
    expect((await call("POST", "/conversations", { body: {} })).status).toBe(
      403,
    );
    expect((await call("GET", "/account")).data.code).toBe("not_signed_in");
  });

  it("refuses a token that isn't one, saying so in the header too", async () => {
    for (const token of ["x", "poppy_at.a.b.c", "poppy_rt.x"]) {
      const refused = await call("GET", "/account", { token });
      expect(refused.status).toBe(401);
      expect(refused.data.code).toBe("invalid_token");
      expect(refused.headers.get("www-authenticate")).toBe(
        'Bearer error="invalid_token"',
      );
    }
  });

  it("refreshes, rotating the refresh token, and ends the session when an old one comes back", async () => {
    vi.useFakeTimers({ now: Date.now(), toFake: ["Date"] });
    const created = await create({});
    const first = created.data.tokens!;
    vi.setSystemTime(Date.now() + 15 * 60000 + 1);
    expect(
      (await call("GET", "/account", { token: first.accessToken as string }))
        .data.code,
    ).toBe("invalid_token");

    const refreshed = await call("POST", "/sessions/refresh", {
      body: { refreshToken: first.refreshToken },
    });
    expect(refreshed.status).toBe(200);
    const second = refreshed.data as unknown as Record<string, string>;
    expect(second.refreshToken).not.toBe(first.refreshToken);
    expect(second.session).toBe(first.session);
    expect(
      (await call("GET", "/account", { token: second.accessToken! })).status,
    ).toBe(200);

    // The first refresh token, shown again: copied, so the session ends.
    const reused = await call("POST", "/sessions/refresh", {
      body: { refreshToken: first.refreshToken },
    });
    expect(reused).toMatchObject({
      status: 401,
      data: { code: "session_revoked" },
    });
    expect(
      (await call("GET", "/account", { token: second.accessToken! })).status,
    ).toBe(401);
    expect(
      (
        await call("POST", "/sessions/refresh", {
          body: { refreshToken: second.refreshToken },
        })
      ).data.code,
    ).toBe("invalid_token");
  });

  it("can't bring conversations: it has none of its own", async () => {
    const created = await create({});
    const token = created.data.tokens!.accessToken as string;
    expect(
      (await call("POST", "/account/claim", { token, body: {} })).data.code,
    ).toBe("browser_only");
  });
});

describe("a company's sign-in from a client app", () => {
  const bank = "https://bank.example";
  const conversation = "run_app_signin_0001";
  beforeEach(() => {
    vi.stubEnv("PAP_ACCOUNT_ORIGINS", bank);
  });
  /** An app's account, with a conversation connected to the bank. */
  async function app() {
    const created = await create({});
    const token = created.data.tokens!.accessToken as string;
    const { user } = (await loadAccount(
      (created.data.account as { id: string }).id,
    ))!.account;
    const connection = connected(bank, "Harborline Bank");
    connection.visitor = user;
    const run: Run = {
      protocol: "1.0",
      visitor: user,
      expires: Date.now() + 3600000,
      calls: 0,
      busy: false,
      history: [],
      connections: [connection],
    };
    await store.put(user, `run:${conversation}`, run, null);
    return { ...created, token, user };
  }
  const link = (token: string, body: object = { company: bank }) =>
    call("POST", `/conversations/${conversation}/sign-ins`, { token, body });
  /** The link opened in a browser: where it goes, and the cookies it set. */
  async function open(
    url: string,
    browser: { cookies?: Jar; token?: string } = {},
  ) {
    const cookies = browser.cookies ?? jar();
    const response = await v1(
      new Request(url, {
        headers: browser.token
          ? { authorization: `Bearer ${browser.token}` }
          : {},
      }),
      cookies,
    );
    return {
      status: response.status,
      location: response.headers.get("location"),
      referrer: response.headers.get("referrer-policy"),
      cookies,
    };
  }
  const FAILED = "/playground/sign-in/app?result=failed";
  const signInCookies = (cookies: Jar) =>
    [...cookies.map.keys()].filter((name) => name.startsWith("pap_oauth_"));

  it("is given a one-time link of the agent's own, kept only as a hash", async () => {
    const { token } = await app();
    const given = await link(token);
    expect(given.status).toBe(200);
    const { url, expiresAt, endUrl } = given.data as {
      url: string;
      expiresAt: number;
      endUrl: string;
    };
    expect(url).toMatch(
      new RegExp(`^${site}/api/v1/sign-ins/[A-Za-z0-9_-]{43}$`),
    );
    expect(endUrl).toBe(`${site}/playground/sign-in/app`);
    expect(expiresAt - Date.now()).toBeGreaterThan(170000);
    expect(expiresAt - Date.now()).toBeLessThanOrEqual(180000);
    // Nothing stored holds the ticket itself.
    const ticket = url.split("/").at(-1)!;
    const kept = JSON.stringify([...store.data]);
    expect(kept).toContain("sign-in-ticket:");
    expect(kept).not.toContain(ticket);
  });

  it("uses AGENT_PUBLIC_ORIGIN for url and endUrl in public mode, even when caller.origin differs", async () => {
    const { token } = await app();
    const prevPublic = process.env.POPPY_PUBLIC;
    const prevOrigin = process.env.AGENT_PUBLIC_ORIGIN;
    process.env.POPPY_PUBLIC = "true";
    process.env.AGENT_PUBLIC_ORIGIN = "https://poppylab.dev";
    try {
      const response = await v1(
        new Request(
          `https://other.example/api/v1/conversations/${conversation}/sign-ins`,
          {
            method: "POST",
            headers: {
              authorization: `Bearer ${token}`,
              "content-type": "application/json",
            },
            body: JSON.stringify({ company: bank }),
          },
        ),
        jar(),
      );
      expect(response.status).toBe(200);
      const { url, endUrl } = (await response.json()) as {
        url: string;
        endUrl: string;
      };
      expect(url).toMatch(
        /^https:\/\/poppylab\.dev\/api\/v1\/sign-ins\/[A-Za-z0-9_-]{43}$/,
      );
      expect(endUrl).toBe("https://poppylab.dev/playground/sign-in/app");
    } finally {
      if (prevPublic === undefined) delete process.env.POPPY_PUBLIC;
      else process.env.POPPY_PUBLIC = prevPublic;
      if (prevOrigin === undefined) delete process.env.AGENT_PUBLIC_ORIGIN;
      else process.env.AGENT_PUBLIC_ORIGIN = prevOrigin;
    }
  });

  it("keeps a link and the sign-in it starts only as long as they can be used", async () => {
    const { token, user } = await app();
    const kept: Array<{ bucket: string; expires?: number }> = [];
    configureBackend({
      ...store,
      put: (bucket, key, value, expected, expires) => {
        kept.push({ bucket, ...(expires ? { expires } : {}) });
        return store.put(bucket, key, value, expected, expires);
      },
    });
    expect((await link(token)).status).toBe(200);
    await rememberAppSignIn("state-1", user);
    const oneTime = kept.filter(
      (w) =>
        w.bucket.startsWith("sign-in-ticket:") ||
        w.bucket.startsWith("sign-in-state:"),
    );
    expect(oneTime).toHaveLength(2);
    for (const write of oneTime)
      expect(write.expires).toBeLessThanOrEqual(Date.now() + 5 * 60000);
  });

  it("is given none for a company the conversation isn't connected to, or a conversation that isn't the account's", async () => {
    const { token } = await app();
    expect(
      await link(token, { company: "https://shop.example" }),
    ).toMatchObject({ status: 400, data: { code: "company_not_connected" } });
    const other = await create({});
    expect(await link(other.data.tokens!.accessToken as string)).toMatchObject({
      status: 404,
      data: { code: "conversation_not_found" },
    });
    // Nor from another site's page, whatever it carries.
    expect(
      (
        await call("POST", `/conversations/${conversation}/sign-ins`, {
          token,
          origin: "https://elsewhere.example",
          body: { company: bank },
        })
      ).status,
    ).toBe(403);
  });

  it("opens nothing for a ticket that is unknown, expired, already used, or another account's", async () => {
    const { token } = await app();
    const url = async () => (await link(token)).data.url as string;

    expect(
      await open(`${site}/api/v1/sign-ins/${"x".repeat(43)}`),
    ).toMatchObject({ status: 303, location: FAILED, referrer: "no-referrer" });

    vi.useFakeTimers({ now: Date.now(), toFake: ["Date"] });
    const late = await url();
    vi.setSystemTime(Date.now() + 181000);
    const expired = await open(late);
    expect(expired.location).toBe(FAILED);
    expect(signInCookies(expired.cookies)).toEqual([]);
    vi.useRealTimers();

    // Opened with another account's token, or in a browser signed in to
    // another account: refused, and spent all the same.
    const other = await create({});
    const forwarded = await url();
    expect(
      (
        await open(forwarded, {
          token: other.data.tokens!.accessToken as string,
        })
      ).location,
    ).toBe(FAILED);
    expect((await open(forwarded)).location).toBe(FAILED);
    const cookies = visitor();
    await create(page(cookies));
    const elsewhere = await open(await url(), { cookies });
    expect(elsewhere.location).toBe(FAILED);
    expect(signInCookies(elsewhere.cookies)).toEqual([]);
  });

  it("opens nothing once the device that asked has signed out", async () => {
    const { token } = await app();
    const url = (await link(token)).data.url as string;
    await call("POST", "/account/sign-out", { token, body: {} });
    expect((await open(url)).location).toBe(FAILED);
  });

  it("opens nothing once the passkey the device signed in with was removed, even if its session wasn't deleted", async () => {
    const owner = await app();
    const lost = await addPasskeyWith(
      { token: owner.token },
      owner.authenticator,
    );
    const phone = await signIn({}, lost.authenticator);
    const url = (await link(phone.data.tokens!.accessToken as string)).data
      .url as string;
    const restore = failSessionDeletes();
    expect(
      (
        await removePasskeyWith(
          { token: owner.token },
          owner.authenticator,
          lost.passkey,
        )
      ).status,
    ).toBe(200);
    expect(sessionRecords(accountId(owner))).toHaveLength(2);
    expect((await open(url)).location).toBe(FAILED);
    restore();
  });

  it("counts the links asked for, like the account's other requests", async () => {
    const { token } = await app();
    for (let i = 0; i < 20; i++) expect((await link(token)).status).toBe(200);
    expect(await link(token)).toMatchObject({
      status: 429,
      data: { code: "rate_limited" },
    });
  });
});

describe("devices", () => {
  it("lists each device's session and ends one or all", async () => {
    const cookies = visitor();
    const created = await create(page(cookies));
    const phone = await signIn({}, created.authenticator);
    const token = phone.data.tokens!.accessToken as string;
    const listed = await call("GET", "/account/sessions", { cookies });
    const sessions = listed.data.sessions as Array<{
      id: string;
      kind: string;
      device: string;
      current: boolean;
    }>;
    expect(sessions.map((s) => [s.kind, s.device, s.current]).sort()).toEqual([
      ["app", "iPhone", false],
      ["browser", "Chrome on macOS", true],
    ]);
    const app = sessions.find((s) => s.kind === "app")!;
    expect(
      (
        await call("DELETE", `/account/sessions/${app.id}`, {
          ...page(cookies),
        })
      ).status,
    ).toBe(200);
    expect((await call("GET", "/account", { token })).status).toBe(401);
    expect((await call("GET", "/account", { cookies })).status).toBe(200);
    expect(
      (await call("DELETE", `/account/sessions/${app.id}`, page(cookies))).data
        .code,
    ).toBe("session_not_found");

    const again = await signIn({}, created.authenticator);
    const all = await call("DELETE", "/account/sessions", {
      token: again.data.tokens!.accessToken as string,
    });
    expect(all.data).toEqual({ revoked: 2 });
    // The browser's cookie of an ended session goes with its next request.
    expect(cookies.map.has("poppy_account")).toBe(true);
    expect((await call("GET", "/account", { cookies })).status).toBe(401);
    expect(cookies.map.has("poppy_account")).toBe(false);
  });

  it("adds and removes passkeys, keeping the last one", async () => {
    const cookies = visitor();
    const created = await create(page(cookies));
    const phone = await addPasskeyWith(page(cookies), created.authenticator);
    const passkeys = phone.account.passkeys;
    expect(passkeys).toHaveLength(2);
    const removed = await removePasskeyWith(
      page(cookies),
      created.authenticator,
      passkeys[0]!.id,
    );
    expect(removed.status).toBe(200);
    // This browser had signed in with it, so it signs in again.
    expect(cookies.map.has("poppy_account")).toBe(false);
    expect((await signIn(page(cookies), phone.authenticator)).status).toBe(201);
    // The last one can't be removed, so no passkey is asked for it.
    expect(
      await stepUp(
        page(cookies),
        phone.authenticator,
        "removePasskey",
        passkeys[1]!.id,
      ),
    ).toMatchObject({ status: 409, data: { code: "last_passkey" } });
    const last = await call(
      "DELETE",
      `/account/passkeys/${passkeys[1]!.id}`,
      page(cookies),
    );
    expect(last).toMatchObject({ status: 409, data: { code: "last_passkey" } });
    // The removed passkey signs in no one; the other does.
    expect((await signIn({}, created.authenticator)).data.code).toBe(
      "passkey_not_verified",
    );
    expect((await signIn({}, phone.authenticator)).status).toBe(201);
  });

  it("keeps 25 devices signed in, ending the one used least recently for another", async () => {
    vi.useFakeTimers({ now: Date.now(), toFake: ["Date"] });
    const created = await create({});
    const first = created.data.tokens!.accessToken as string;
    const tokens: string[] = [];
    for (let i = 0; i < 25; i++) {
      // Each a little later, and within the sign-in budget.
      vi.setSystemTime(Date.now() + 5000);
      const phone = await signIn({}, created.authenticator, `Phone ${i}`);
      expect(phone.status).toBe(201);
      tokens.push(phone.data.tokens!.accessToken as string);
    }
    const listed = await call("GET", "/account/sessions", {
      token: tokens.at(-1)!,
    });
    expect((listed.data.sessions as unknown[]).length).toBe(25);
    expect((await call("GET", "/account", { token: first })).status).toBe(401);
    expect((await call("GET", "/account", { token: tokens[0]! })).status).toBe(
      200,
    );
  });

  it("counts only sessions that hold toward the 25: a removed passkey's leftovers take no device's place", async () => {
    vi.useFakeTimers({ now: Date.now(), toFake: ["Date"] });
    const laptop = visitor();
    const created = await create(page(laptop));
    const lost = await addPasskeyWith(page(laptop), created.authenticator);
    for (let i = 0; i < 3; i++) {
      vi.setSystemTime(Date.now() + 5000);
      expect((await signIn({}, lost.authenticator, `Lost ${i}`)).status).toBe(
        201,
      );
    }
    const restore = failSessionDeletes();
    await removePasskeyWith(page(laptop), created.authenticator, lost.passkey);
    restore();
    expect(sessionRecords(accountId(created))).toHaveLength(4);
    // 24 more devices: with the laptop, 25 that hold.
    for (let i = 0; i < 24; i++) {
      vi.setSystemTime(Date.now() + 5000);
      expect(
        (await signIn({}, created.authenticator, `Phone ${i}`)).status,
      ).toBe(201);
    }
    expect((await call("GET", "/account", { cookies: laptop })).status).toBe(
      200,
    );
    expect(sessionRecords(accountId(created))).toHaveLength(25);
  });

  it("ends every session a removed passkey started, this device's too", async () => {
    const laptop = visitor();
    const created = await create(page(laptop));
    const lost = await addPasskeyWith(page(laptop), created.authenticator);
    const [kept, gone] = lost.account.passkeys;
    // The lost phone signed in an app and a browser with its passkey.
    const app = (await signIn({}, lost.authenticator)).data.tokens!;
    const browser = visitor();
    expect((await signIn(page(browser), lost.authenticator)).status).toBe(201);

    const removed = await removePasskeyWith(
      page(laptop),
      created.authenticator,
      gone!.id,
    );
    expect(removed.status).toBe(200);
    const token = app.accessToken as string;
    expect((await call("GET", "/account", { token })).status).toBe(401);
    expect(
      (
        await call("POST", "/sessions/refresh", {
          body: { refreshToken: app.refreshToken },
        })
      ).status,
    ).toBe(401);
    expect((await call("GET", "/account", { cookies: browser })).status).toBe(
      401,
    );
    // The laptop signed in with the passkey it keeps, so it stays.
    expect((await call("GET", "/account", { cookies: laptop })).status).toBe(
      200,
    );

    // Removing the passkey this browser signed in with signs it out.
    const other = visitor();
    expect((await signIn(page(other), created.authenticator)).status).toBe(201);
    await addPasskeyWith(page(other), created.authenticator);
    const self = await removePasskeyWith(
      page(other),
      created.authenticator,
      kept!.id,
    );
    expect(self.status).toBe(200);
    expect(other.map.has("poppy_account")).toBe(false);
    expect((await call("GET", "/account", { cookies: laptop })).status).toBe(
      401,
    );
  });
});

describe("what is kept and said", () => {
  it("keeps only hashes of tokens and cookies, and logs none of them", async () => {
    const said: string[] = [];
    const spies = (["log", "info", "warn", "error", "debug"] as const).map(
      (level) =>
        vi
          .spyOn(console, level)
          .mockImplementation(
            (...args: unknown[]) => void said.push(args.map(String).join(" ")),
          ),
    );
    try {
      const cookies = visitor();
      const created = await create(page(cookies));
      const phone = await signIn({}, created.authenticator);
      const tokens = phone.data.tokens!;
      const refreshed = await call("POST", "/sessions/refresh", {
        body: { refreshToken: tokens.refreshToken },
      });
      await call("POST", "/sessions/refresh", {
        body: { refreshToken: tokens.refreshToken },
      });
      const secrets = [
        cookies.map.get("poppy_account")!,
        tokens.accessToken as string,
        tokens.refreshToken as string,
        (refreshed.data as unknown as Record<string, string>).refreshToken!,
      ];
      const kept = JSON.stringify([...store.data].map(([k, v]) => [k, [...v]]));
      for (const secret of secrets) {
        expect(kept).not.toContain(secret);
        expect(kept).not.toContain(secret.split(".")[3]!);
        for (const line of said) expect(line).not.toContain(secret);
      }
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });

  it("never returns or logs malformed credentials, tokens or link codes", async () => {
    const said: string[] = [];
    const spies = (["log", "info", "warn", "error", "debug"] as const).map(
      (level) =>
        vi
          .spyOn(console, level)
          .mockImplementation(
            (...args: unknown[]) => void said.push(args.map(String).join(" ")),
          ),
    );
    const sentinels = [
      "sentinel-passkey-credential-4187",
      "sentinel-refresh-token-2901",
      "sentinel-link-code-7734",
    ];
    try {
      const responses = [
        await call("POST", "/accounts", {
          body: {
            ceremony: "c".repeat(22),
            credential: { id: { submitted: sentinels[0] } },
          },
        }),
        await call("POST", "/sessions/refresh", {
          body: { refreshToken: { submitted: sentinels[1] } },
        }),
        await call("POST", "/link-codes/redeem", {
          body: {
            channel: "telegram",
            user: "user-1",
            code: { submitted: sentinels[2] },
          },
        }),
      ];
      for (const response of responses) {
        expect(response.status).toBe(400);
        expect(response.data.code).toBe("invalid_request");
      }
      const shown = JSON.stringify(responses);
      for (const sentinel of sentinels) {
        expect(shown).not.toContain(sentinel);
        for (const line of said) expect(line).not.toContain(sentinel);
      }
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });

  it("counts ceremonies and refreshes per source, and says when to wait", async () => {
    onWorkers();
    let last = 0;
    for (let i = 0; i < 11; i++)
      last = (
        await call("POST", "/accounts/options", { body: {}, ip: "203.0.113.9" })
      ).status;
    expect(last).toBe(429);
    // Another address isn't held to it.
    expect(
      (
        await call("POST", "/accounts/options", {
          body: {},
          ip: "203.0.113.10",
        })
      ).status,
    ).toBe(200);
    const refused: number[] = [];
    for (let i = 0; i < 31; i++)
      refused.push(
        (
          await call("POST", "/sessions/refresh", {
            body: { refreshToken: "poppy_rt.x" },
            ip: "198.51.100.4",
          })
        ).status,
      );
    expect(refused.at(-1)).toBe(429);
    expect(refused[0]).toBe(400);
  });

  it("keeps a ceremony, a step-up or a link code only as long as it can be used", async () => {
    const cookies = visitor();
    const created = await create(page(cookies));
    // Every write from here on, with the time it may be dropped.
    const kept: Array<{ bucket: string; expires?: number }> = [];
    configureBackend({
      ...store,
      put: (bucket, key, value, expected, expires) => {
        kept.push({ bucket, ...(expires ? { expires } : {}) });
        return store.put(bucket, key, value, expected, expires);
      },
    });
    for (let i = 0; i < 5; i++) {
      expect(
        (await call("POST", "/accounts/options", { body: {} })).status,
      ).toBe(200);
      expect(
        (await call("POST", "/sessions/options", { body: {} })).status,
      ).toBe(200);
    }
    // A step-up's ceremony and grant, each written and then taken.
    const stepped = await call("POST", "/account/passkeys/options", {
      ...page(cookies),
      body: {},
      stepUp: await grant(page(cookies), created.authenticator, "addPasskey"),
    });
    expect(stepped.status).toBe(200);
    const linked = await call("POST", "/account/link-codes", {
      ...page(cookies),
      body: {},
      stepUp: await grant(
        page(cookies),
        created.authenticator,
        "createLinkCode",
      ),
    });
    expect(linked.status).toBe(201);
    const oneTime = kept.filter((w) => !w.bucket.startsWith("account:"));
    expect(oneTime).toHaveLength(20);
    for (const write of oneTime)
      expect(write.expires).toBeLessThanOrEqual(Date.now() + 5 * 60000);
  });

  it("starts five new accounts an hour per source and sixty an hour in all", async () => {
    onWorkers();
    const options = (ip: string) =>
      call("POST", "/accounts/options", { body: {}, ip });
    for (let i = 0; i < 5; i++)
      expect((await options("203.0.113.1")).status).toBe(200);
    const refused = await options("203.0.113.1");
    expect(refused.status).toBe(429);
    expect(refused.headers.get("retry-after")).toBe("3600");
    expect(refused.data.error).toBe(
      "Too many attempts. Wait an hour and try again.",
    );
    // Refused tries spend nothing of what everyone shares.
    for (let i = 0; i < 20; i++) await options("203.0.113.1");
    for (let n = 2; n <= 12; n++)
      for (let i = 0; i < 5; i++)
        expect((await options(`203.0.113.${n}`)).status).toBe(200);
    expect((await options("203.0.113.99")).status).toBe(429);
    // Answering options is counted apart, per minute.
    const answer = await call("POST", "/accounts", {
      body: { ceremony: "x", credential: {} },
      ip: "203.0.113.1",
    });
    expect(answer.data.code).toBe("invalid_request");
  });

  it("counts tries at an account per address, so naming it doesn't lock its owner out", async () => {
    onWorkers();
    const created = await create({});
    const account = (created.data.account as { id: string }).id;
    const tokens = created.data.tokens!;
    // Someone who knows the account's ID, from one address: answers that
    // name it, and refresh tokens with its ID in front.
    const stranger = softwareAuthenticator(site);
    await stranger.create({
      challenge: "x",
      rp: { id: "localhost" },
      user: { id: account },
    });
    const tries: number[] = [];
    for (let i = 0; i < 21; i++) {
      const started = await call("POST", "/sessions/options", {
        body: {},
        ip: `203.0.113.${i}`,
      });
      tries.push(
        (
          await call("POST", "/sessions", {
            ip: "198.51.100.7",
            body: {
              ceremony: started.data.ceremony,
              credential: await stranger.get(
                started.data.options as { challenge: string },
              ),
            },
          })
        ).status,
      );
    }
    expect(tries.at(-1)).toBe(429);
    const forged = `poppy_rt.${account}.${account}.${"a".repeat(43)}`;
    for (let i = 0; i < 31; i++)
      await call("POST", "/sessions/refresh", {
        body: { refreshToken: forged },
        ip: "192.0.2.1",
      });
    // The owner, from their own address, signs in and refreshes.
    const owner = { ip: "203.0.113.200" };
    const started = await call("POST", "/sessions/options", {
      ...owner,
      body: {},
    });
    const signedIn = await call("POST", "/sessions", {
      ...owner,
      body: {
        ceremony: started.data.ceremony,
        credential: await created.authenticator.get(
          started.data.options as { challenge: string },
        ),
      },
    });
    expect(signedIn.status).toBe(201);
    expect(
      (
        await call("POST", "/sessions/refresh", {
          ...owner,
          body: { refreshToken: tokens.refreshToken },
        })
      ).status,
    ).toBe(200);
  });

  it("counts sign-ins at an account from one address", async () => {
    onWorkers();
    const created = await create({});
    const statuses: number[] = [];
    for (let i = 0; i < 21; i++)
      statuses.push(
        (await signIn({ ip: "198.51.100.7" }, created.authenticator)).status,
      );
    expect(statuses.slice(0, 5).every((s) => s === 201)).toBe(true);
    expect(statuses).toContain(429);
  });
});

describe("a conversation's event stream", () => {
  /** Opens the stream and keeps what it says in `text`. */
  async function listen(
    id: string,
    from: { token?: string; cookies?: Jar },
    stop = new AbortController(),
  ) {
    const response = await v1(
      new Request(`${site}/api/v1/conversations/${id}/events`, {
        headers: from.token ? { authorization: `Bearer ${from.token}` } : {},
        signal: stop.signal,
      }),
      from.cookies ?? jar(),
    );
    const heard = {
      status: response.status,
      headers: response.headers,
      data: undefined as Data | undefined,
      text: "",
      done: false,
      stop,
    };
    if (response.status !== 200) {
      heard.data = (await response.json()) as Data;
      return heard;
    }
    const reader = response.body!.getReader();
    void (async () => {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        heard.text += new TextDecoder().decode(value);
      }
      heard.done = true;
    })();
    return heard;
  }
  /** Lets the stream read the conversation until it says `what`. */
  async function until(heard: { text: string }, what: string) {
    for (let i = 0; i < 40 && !heard.text.includes(what); i++)
      await vi.advanceTimersByTimeAsync(1000);
    expect(heard.text).toContain(what);
  }
  const fake = () =>
    vi.useFakeTimers({
      now: Date.now(),
      toFake: ["Date", "setTimeout", "clearTimeout"],
    });

  it("ends an app's stream when its device is signed out, saying so", async () => {
    fake();
    const created = await create({});
    const token = created.data.tokens!.accessToken as string;
    const started = await call("POST", "/conversations", { token, body: {} });
    const heard = await listen(started.data.id as string, { token });
    await until(heard, "event: state");
    await call("DELETE", "/account/sessions", { token });
    await until(heard, "event: session.ended");
    expect(heard.text).toContain('"code":"session_revoked"');
    await vi.advanceTimersByTimeAsync(0);
    expect(heard.done).toBe(true);
  });

  it("ends a stream when the passkey its device signed in with is removed, even if its session wasn't deleted", async () => {
    fake();
    const laptop = visitor();
    const created = await create(page(laptop));
    const lost = await addPasskeyWith(page(laptop), created.authenticator);
    const token = (await signIn({}, lost.authenticator)).data.tokens!
      .accessToken as string;
    const started = await call("POST", "/conversations", { token, body: {} });
    const heard = await listen(started.data.id as string, { token });
    await until(heard, "event: state");
    const restore = failSessionDeletes();
    await removePasskeyWith(page(laptop), created.authenticator, lost.passkey);
    await until(heard, "event: session.ended");
    expect(heard.text).toContain('"code":"session_revoked"');
    expect(sessionRecords(accountId(created))).toHaveLength(2);
    restore();
  });

  it("ends an app's stream when its access token is replaced, so it refreshes", async () => {
    fake();
    const created = await create({});
    const tokens = created.data.tokens!;
    const token = tokens.accessToken as string;
    const started = await call("POST", "/conversations", { token, body: {} });
    const heard = await listen(started.data.id as string, { token });
    await until(heard, "event: state");
    await call("POST", "/sessions/refresh", {
      body: { refreshToken: tokens.refreshToken },
    });
    await until(heard, "event: session.ended");
    expect(heard.text).toContain('"code":"invalid_token"');
  });

  it("ends a browser's stream when it is signed out on another device", async () => {
    fake();
    const cookies = visitor();
    const created = await create(page(cookies));
    const started = await call("POST", "/conversations", {
      ...page(cookies),
      body: {},
    });
    const heard = await listen(started.data.id as string, { cookies });
    await until(heard, "event: state");
    const phone = await signIn({}, created.authenticator);
    await call("DELETE", "/account/sessions", {
      token: phone.data.tokens!.accessToken as string,
    });
    await until(heard, "event: session.ended");
    expect(heard.text).toContain('"code":"session_revoked"');
  });

  it("leaves no listener on the signal behind after each reading", async () => {
    fake();
    const created = await create({});
    const token = created.data.tokens!.accessToken as string;
    const started = await call("POST", "/conversations", { token, body: {} });
    const caller = apiSessionCaller(
      new Request(site),
      (await sessionOfAccessToken(token))!,
    );
    const stop = new AbortController();
    const signal = stop.signal;
    let listening = 0;
    const add = signal.addEventListener.bind(signal),
      remove = signal.removeEventListener.bind(signal);
    signal.addEventListener = ((...args: Parameters<typeof add>) => {
      listening++;
      add(...args);
    }) as typeof add;
    signal.removeEventListener = ((...args: Parameters<typeof remove>) => {
      listening--;
      remove(...args);
    }) as typeof remove;
    const events = conversationEvents(caller, started.data.id as string, {
      signal,
      every: 1000,
    });
    expect((await events.next()).value).toMatchObject({ type: "state" });
    const next = events.next();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(listening).toBeLessThanOrEqual(1);
    stop.abort();
    expect((await next).done).toBe(true);
  });

  it("holds an account to ten open streams, and counts how often they are opened", async () => {
    const created = await create({});
    const token = created.data.tokens!.accessToken as string;
    const started = await call("POST", "/conversations", { token, body: {} });
    const id = started.data.id as string;
    const open: Array<Awaited<ReturnType<typeof listen>>> = [];
    for (let i = 0; i < MAX_STREAMS; i++)
      open.push(await listen(id, { token }));
    expect(open.map((s) => s.status)).toEqual(Array(MAX_STREAMS).fill(200));
    const eleventh = await listen(id, { token });
    expect(eleventh.status).toBe(429);
    expect(eleventh.data?.code).toBe("too_many_streams");
    expect(eleventh.headers.get("Retry-After")).toBe("60");
    // One closed frees its place.
    open[0]!.stop.abort();
    await vi.waitFor(() => expect(open[0]!.done).toBe(true));
    const again = await listen(id, { token });
    expect(again.status).toBe(200);
    for (const s of [...open, again]) s.stop.abort();
    await vi.waitFor(() =>
      expect([...open, again].every((s) => s.done)).toBe(true),
    );
    // Thirty opened in a minute is the most.
    const statuses: number[] = [];
    for (let i = 0; i < 20; i++) {
      const s = await listen(id, { token });
      statuses.push(s.status);
      s.stop.abort();
      if (s.status === 200) await vi.waitFor(() => expect(s.done).toBe(true));
    }
    expect(statuses.at(-1)).toBe(429);
    expect(statuses.filter((s) => s === 200)).toHaveLength(18);
  });

  it("holds an anonymous visitor to MAX_VISITOR_STREAMS open streams and releases on abort", async () => {
    const cookies = visitor();
    const started = await call("POST", "/conversations", {
      ...page(cookies),
      body: {},
    });
    expect(started.status).toBe(201);
    const id = started.data.id as string;

    const open: Array<Awaited<ReturnType<typeof listen>>> = [];
    for (let i = 0; i < MAX_VISITOR_STREAMS; i++)
      open.push(await listen(id, { cookies }));
    expect(open.map((s) => s.status)).toEqual(
      Array(MAX_VISITOR_STREAMS).fill(200),
    );

    const overflow = await listen(id, { cookies });
    expect(overflow.status).toBe(429);
    expect(overflow.data?.code).toBe("too_many_streams");
    expect(overflow.headers.get("Retry-After")).toBe("60");

    // Another anonymous visitor has its own independent limit.
    const otherCookies = jar({ poppy_visitor: "w".repeat(43) });
    const otherStarted = await call("POST", "/conversations", {
      ...page(otherCookies),
      body: {},
    });
    const otherStream = await listen(otherStarted.data.id as string, {
      cookies: otherCookies,
    });
    expect(otherStream.status).toBe(200);

    // Closing one stream frees its slot for the first visitor.
    open[0]!.stop.abort();
    await vi.waitFor(() => expect(open[0]!.done).toBe(true));
    const replacement = await listen(id, { cookies });
    expect(replacement.status).toBe(200);

    for (const s of [...open, replacement, otherStream]) s.stop.abort();
    await vi.waitFor(() =>
      expect([...open, replacement, otherStream].every((s) => s.done)).toBe(
        true,
      ),
    );
  });
});

describe("linking a channel with a one-time code", () => {
  it("binds the channel's user to the account once, and only for a channel this deployment knows", async () => {
    vi.useFakeTimers({ now: Date.now(), toFake: ["Date"] });
    const created = await create({});
    const token = created.data.tokens!.accessToken as string;
    const issued = await call("POST", "/account/link-codes", {
      token,
      body: {},
      stepUp: await grant({ token }, created.authenticator, "createLinkCode"),
    });
    expect(issued.status).toBe(201);
    const code = issued.data.code as string;
    expect(code).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/);
    expect(Number(issued.data.expiresAt) - Date.now()).toBe(5 * 60000);

    const redeem = (body: object, secret?: string) =>
      v1(
        new Request(`${site}/api/v1/link-codes/redeem`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            ...(secret ? { "x-channel-secret": secret } : {}),
          },
          body: JSON.stringify(body),
        }),
        jar(),
      );
    const unknown = await redeem({ channel: "telegram", user: "chat-1", code });
    expect(unknown.status).toBe(401);
    configureLinkingChannel({
      name: "telegram",
      authenticate: (request) =>
        request.headers.get("x-channel-secret") === "s3cret",
    });
    expect(
      (await redeem({ channel: "telegram", user: "chat-1", code }, "wrong"))
        .status,
    ).toBe(401);
    const before = await channelUser("telegram", "chat-1");
    const linked = await redeem(
      { channel: "telegram", user: "chat-1", code: code.toLowerCase() },
      "s3cret",
    );
    expect(linked.status).toBe(200);
    const account = (created.data.account as { id: string }).id;
    expect(await linked.json()).toEqual({ account, linked: true });
    const { user } = (await loadAccount(account))!.account;
    expect(before).not.toBe(user);
    expect(await channelUser("telegram", "chat-1")).toBe(user);
    expect((await call("GET", "/account", { token })).data.channels).toEqual([
      { channel: "telegram", linked: expect.any(Number) },
    ]);

    // Once only.
    expect(
      (await redeem({ channel: "telegram", user: "chat-2", code }, "s3cret"))
        .status,
    ).toBe(400);
    // And for five minutes.
    const late = await call("POST", "/account/link-codes", {
      token,
      body: {},
      stepUp: await grant({ token }, created.authenticator, "createLinkCode"),
    });
    vi.setSystemTime(Date.now() + 5 * 60000 + 1);
    expect(
      (
        await redeem(
          { channel: "telegram", user: "chat-3", code: late.data.code },
          "s3cret",
        )
      ).status,
    ).toBe(400);
  });

  it("redeems no code once the session that asked for it is signed out, or its passkey removed", async () => {
    configureLinkingChannel({
      name: "telegram",
      authenticate: (request) =>
        request.headers.get("x-channel-secret") === "s3cret",
    });
    const redeem = (code: unknown, user: string) =>
      v1(
        new Request(`${site}/api/v1/link-codes/redeem`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-channel-secret": "s3cret",
          },
          body: JSON.stringify({ channel: "telegram", user, code }),
        }),
        jar(),
      );
    const laptop = visitor();
    const created = await create(page(laptop));
    const lost = await addPasskeyWith(page(laptop), created.authenticator);
    const phone = { token: "" };
    phone.token = (await signIn({}, lost.authenticator)).data.tokens!
      .accessToken as string;
    // Asked for on the phone, with the phone's own passkey.
    const code = async () =>
      (
        await call("POST", "/account/link-codes", {
          ...phone,
          body: {},
          stepUp: await grant(phone, lost.authenticator, "createLinkCode"),
        })
      ).data.code;
    const before = await code();
    const restore = failSessionDeletes();
    await removePasskeyWith(page(laptop), created.authenticator, lost.passkey);
    restore();
    expect((await redeem(before, "chat-1")).status).toBe(400);

    const signedOut = await call("POST", "/account/link-codes", {
      ...page(laptop),
      body: {},
      stepUp: await grant(
        page(laptop),
        created.authenticator,
        "createLinkCode",
      ),
    });
    await call("POST", "/account/sign-out", { ...page(laptop), body: {} });
    expect((await redeem(signedOut.data.code, "chat-2")).status).toBe(400);
  });

  it("budgets authenticated channel redemptions per channel user and globally, not by shared channel IP", async () => {
    onWorkers();
    const channelIp = "203.0.113.50";
    configureLinkingChannel({
      name: "telegram",
      authenticate: (request) =>
        request.headers.get("x-channel-secret") === "s3cret",
    });
    const redeem = (body: object, secret?: string, ip = channelIp) =>
      v1(
        new Request(`${site}/api/v1/link-codes/redeem`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "cf-connecting-ip": ip,
            ...(secret ? { "x-channel-secret": secret } : {}),
          },
          body: JSON.stringify(body),
        }),
        jar(),
      );

    const created = await create({});
    const token = created.data.tokens!.accessToken as string;
    const issued = await call("POST", "/account/link-codes", {
      token,
      body: {},
      stepUp: await grant({ token }, created.authenticator, "createLinkCode"),
    });
    expect(issued.status).toBe(201);
    const code = issued.data.code as string;

    // Unauthenticated callers are rejected with 401 before spending any budget.
    for (let i = 0; i < 15; i++) {
      expect(
        (
          await redeem(
            { channel: "telegram", user: "chat-victim", code: "AAAA-BBBB" },
            "wrong",
          )
        ).status,
      ).toBe(401);
    }

    // One noisy user exhausts their own 10/min budget and keeps retrying from the same channel IP.
    for (let i = 0; i < 10; i++) {
      expect(
        (
          await redeem(
            { channel: "telegram", user: "chat-noisy", code: "AAAA-BBBB" },
            "s3cret",
          )
        ).status,
      ).toBe(400);
    }
    for (let i = 0; i < 15; i++) {
      expect(
        (
          await redeem(
            { channel: "telegram", user: "chat-noisy", code: "AAAA-BBBB" },
            "s3cret",
          )
        ).status,
      ).toBe(429);
    }

    // Another user on the same channel server IP is unaffected and redeems cleanly.
    const linked = await redeem(
      { channel: "telegram", user: "chat-victim", code },
      "s3cret",
    );
    expect(linked.status).toBe(200);
    expect(await linked.json()).toEqual({
      account: (created.data.account as { id: string }).id,
      linked: true,
    });

    // Global 600/min cap still holds across distinct users on the same channel IP.
    // 11 allowed attempts so far (10 from chat-noisy + 1 from chat-victim).
    for (let i = 0; i < 589; i++) {
      expect(
        (
          await redeem(
            {
              channel: "telegram",
              user: `chat-bulk-${Math.floor(i / 10)}`,
              code: "AAAA-BBBB",
            },
            "s3cret",
          )
        ).status,
      ).toBe(400);
    }
    expect(
      (
        await redeem(
          { channel: "telegram", user: "chat-global-over", code: "AAAA-BBBB" },
          "s3cret",
        )
      ).status,
    ).toBe(429);
  });
});

describe("removing a passkey (a lost device)", () => {
  /**
   * An account made on a laptop, with a second passkey on a phone that is
   * then lost, signed in on the phone as two apps and a browser.
   */
  async function lostPhone() {
    const laptop = visitor();
    const created = await create(page(laptop));
    const lost = await addPasskeyWith(page(laptop), created.authenticator);
    const apps = [
      (await signIn({}, lost.authenticator)).data.tokens!,
      (await signIn({}, lost.authenticator, "iPad")).data.tokens!,
    ];
    const browser = visitor();
    expect((await signIn(page(browser), lost.authenticator)).status).toBe(201);
    return {
      laptop,
      created,
      lost,
      apps,
      browser,
      account: accountId(created),
    };
  }
  /** Whether any of the lost phone's credentials still opens or renews anything. */
  async function stillWorks(phone: Awaited<ReturnType<typeof lostPhone>>) {
    const answers = [];
    for (const tokens of phone.apps) {
      answers.push(
        await call("GET", "/account", { token: tokens.accessToken as string }),
        await call("POST", "/conversations", {
          token: tokens.accessToken as string,
          body: {},
        }),
        await call("POST", "/sessions/refresh", {
          body: { refreshToken: tokens.refreshToken },
        }),
      );
    }
    answers.push(await call("GET", "/account", { cookies: phone.browser }));
    return answers.map((a) => [a.status, a.data.code]);
  }

  it("ends its sessions at once, even when deleting them fails halfway, and asking again finishes it", async () => {
    const phone = await lostPhone();
    expect(sessionRecords(phone.account)).toHaveLength(4);
    // The store fails after the first of the phone's sessions is deleted.
    const restore = failSessionDeletes(1);
    const removed = await removePasskeyWith(
      page(phone.laptop),
      phone.created.authenticator,
      phone.lost.passkey,
    );
    expect(removed.status).toBe(200);
    expect(removed.data.passkeys).toHaveLength(1);
    // Two of the phone's three sessions are still stored, and hold nothing.
    expect(sessionRecords(phone.account)).toHaveLength(3);
    // A refresh is `session_revoked` while the record is left, and
    // `invalid_token` once it is gone: either way, sign in again.
    const refused = expect.stringMatching(/^(session_revoked|invalid_token)$/);
    expect(await stillWorks(phone)).toEqual([
      [401, "invalid_token"],
      [401, "invalid_token"],
      [401, refused],
      [401, "invalid_token"],
      [401, "invalid_token"],
      [401, refused],
      [401, "not_signed_in"],
    ]);
    // The devices list shows the laptop alone.
    const listed = await call("GET", "/account/sessions", page(phone.laptop));
    expect(
      (listed.data.sessions as Array<{ device: string }>).map((s) => s.device),
    ).toEqual(["Chrome on macOS"]);
    expect(sessionRecords(phone.account)).toHaveLength(3);

    // With the store back, asking again finishes the cleanup, and needs no
    // step-up: it takes nothing more away. The passkey is gone, so the
    // answer says so, as for any ID that isn't on the account.
    restore();
    const again = await call(
      "DELETE",
      `/account/passkeys/${phone.lost.passkey}`,
      page(phone.laptop),
    );
    expect(again).toMatchObject({
      status: 404,
      data: { code: "passkey_not_found" },
    });
    expect(sessionRecords(phone.account)).toHaveLength(1);
    expect(
      (await call("GET", "/account", { cookies: phone.laptop })).status,
    ).toBe(200);
  });

  it("deletes a session that was left behind the next time it is used", async () => {
    const phone = await lostPhone();
    const restore = failSessionDeletes();
    await removePasskeyWith(
      page(phone.laptop),
      phone.created.authenticator,
      phone.lost.passkey,
    );
    expect(sessionRecords(phone.account)).toHaveLength(4);
    restore();
    expect(
      (
        await call("GET", "/account", {
          token: phone.apps[0]!.accessToken as string,
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await call("POST", "/sessions/refresh", {
          body: { refreshToken: phone.apps[1]!.refreshToken },
        })
      ).data.code,
    ).toBe("session_revoked");
    expect(sessionRecords(phone.account)).toHaveLength(2);
    // Reading the devices deletes the rest.
    await call("GET", "/account/sessions", page(phone.laptop));
    expect(sessionRecords(phone.account)).toHaveLength(1);
  });

  it("ends them when two devices remove it at once", async () => {
    const phone = await lostPhone();
    const tablet = (await signIn({}, phone.created.authenticator, "Tablet"))
      .data.tokens!.accessToken as string;
    const grants = [
      await grant(
        page(phone.laptop),
        phone.created.authenticator,
        "removePasskey",
        phone.lost.passkey,
      ),
      await grant(
        { token: tablet },
        phone.created.authenticator,
        "removePasskey",
        phone.lost.passkey,
      ),
    ];
    const both = await Promise.all([
      call("DELETE", `/account/passkeys/${phone.lost.passkey}`, {
        ...page(phone.laptop),
        stepUp: grants[0]!,
      }),
      call("DELETE", `/account/passkeys/${phone.lost.passkey}`, {
        token: tablet,
        stepUp: grants[1]!,
      }),
    ]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 404]);
    expect((await stillWorks(phone)).every(([status]) => status === 401)).toBe(
      true,
    );
    expect(
      (await loadAccount(phone.account))!.account.passkeys.map((p) => p.id),
    ).toEqual([(phone.lost.account.passkeys[0] as { id: string }).id]);
    expect(sessionRecords(phone.account)).toHaveLength(2);
  });

  it("removes two passkeys at once and keeps the third, ending only their sessions", async () => {
    const phone = await lostPhone();
    const watch = await addPasskeyWith(
      page(phone.laptop),
      phone.created.authenticator,
      undefined,
      "Watch",
    );
    const worn = (await signIn({}, watch.authenticator, "Watch")).data.tokens!;
    const kept = (phone.lost.account.passkeys[0] as { id: string }).id;
    const grants = [
      await grant(
        page(phone.laptop),
        phone.created.authenticator,
        "removePasskey",
        phone.lost.passkey,
      ),
      await grant(
        page(phone.laptop),
        phone.created.authenticator,
        "removePasskey",
        watch.passkey,
      ),
    ];
    const both = await Promise.all([
      call("DELETE", `/account/passkeys/${phone.lost.passkey}`, {
        ...page(phone.laptop),
        stepUp: grants[0]!,
      }),
      call("DELETE", `/account/passkeys/${watch.passkey}`, {
        ...page(phone.laptop),
        stepUp: grants[1]!,
      }),
    ]);
    expect(both.map((r) => r.status)).toEqual([200, 200]);
    expect(
      (await loadAccount(phone.account))!.account.passkeys.map((p) => p.id),
    ).toEqual([kept]);
    expect(
      (await call("GET", "/account", { token: worn.accessToken as string }))
        .status,
    ).toBe(401);
    expect((await stillWorks(phone)).every(([status]) => status === 401)).toBe(
      true,
    );
    expect(
      (await call("GET", "/account", { cookies: phone.laptop })).status,
    ).toBe(200);
  });
});

describe("a step-up before the account's passkeys change", () => {
  it("is asked for adding or removing a passkey and for a link code, and not for anything else", async () => {
    const cookies = visitor();
    const created = await create(page(cookies));
    const phone = await addPasskeyWith(page(cookies), created.authenticator);
    for (const [method, path] of [
      ["POST", "/account/passkeys/options"],
      ["DELETE", `/account/passkeys/${phone.passkey}`],
      ["POST", "/account/link-codes"],
    ] as const)
      expect(
        await call(method, path, {
          ...page(cookies),
          ...(method === "POST" ? { body: {} } : {}),
        }),
        path,
      ).toMatchObject({ status: 403, data: { code: "step_up_required" } });
    expect(
      (await loadAccount(accountId(created)))!.account.passkeys,
    ).toHaveLength(2);
    // Ending sessions takes access away, so it needs none.
    const app = await signIn({}, phone.authenticator);
    expect(
      (
        await call(
          "DELETE",
          `/account/sessions/${app.data.tokens!.session}`,
          page(cookies),
        )
      ).status,
    ).toBe(200);
  });

  it("can't be answered by a session alone: a copied cookie can't add its own passkey", async () => {
    const cookies = visitor();
    const created = await create(page(cookies));
    const account = accountId(created);
    // Someone with a copy of the cookie and a passkey of their own (one
    // made for their own account, and one claiming this account's ID).
    const copy = jar({ poppy_account: cookies.map.get("poppy_account")! });
    const theirs = await create({});
    const impostor = softwareAuthenticator(site);
    await impostor.create({ challenge: "x", rp: {}, user: { id: account } });
    for (const authenticator of [theirs.authenticator, impostor])
      expect(
        await stepUp(page(copy), authenticator, "addPasskey"),
      ).toMatchObject({ status: 400, data: { code: "passkey_not_verified" } });
    // Without user verification, the account's own passkey proves nothing.
    expect(
      await stepUp(page(copy), created.authenticator, "addPasskey", undefined, {
        uv: false,
      }),
    ).toMatchObject({ status: 400, data: { code: "passkey_not_verified" } });
    expect(
      await call("POST", "/account/passkeys/options", {
        ...page(copy),
        body: {},
      }),
    ).toMatchObject({ status: 403, data: { code: "step_up_required" } });
    expect((await loadAccount(account))!.account.passkeys).toHaveLength(1);
  });

  it("offers only the account's passkeys, with user verification, and takes each challenge once", async () => {
    const cookies = visitor();
    const created = await create(page(cookies));
    const started = await call("POST", "/account/step-up/options", {
      ...page(cookies),
      body: { operation: "addPasskey" },
    });
    const options = started.data.options as {
      challenge: string;
      userVerification: string;
      rpId: string;
      allowCredentials: Array<{ id: string }>;
    };
    expect(options).toMatchObject({
      userVerification: "required",
      rpId: "localhost",
    });
    const { account } = (await loadAccount(accountId(created)))!;
    expect(options.allowCredentials.map((c) => c.id)).toEqual(
      account.passkeys.map((p) => p.credentialId),
    );
    const answer = {
      ceremony: started.data.ceremony,
      credential: await created.authenticator.get(options, { counts: true }),
    };
    expect(
      (
        await call("POST", "/account/step-up", {
          ...page(cookies),
          body: answer,
        })
      ).status,
    ).toBe(200);
    expect(
      await call("POST", "/account/step-up", {
        ...page(cookies),
        body: answer,
      }),
    ).toMatchObject({ status: 400, data: { code: "ceremony_expired" } });
    // The passkey's use is written, and the session notes the proof.
    const after = (await loadAccount(account.id))!.account.passkeys[0]!;
    expect(after.counter).toBe(1);
    const current = (await call("GET", "/account", { cookies })).data
      .session as string;
    const stored = (await loadSession(account.id, current))!.session;
    expect(Date.now() - stored.verified).toBeLessThan(5000);
  });

  it("gives a grant that works once, for two minutes", async () => {
    vi.useFakeTimers({ now: Date.now(), toFake: ["Date"] });
    const cookies = visitor();
    const created = await create(page(cookies));
    const given = await stepUp(
      page(cookies),
      created.authenticator,
      "addPasskey",
    );
    expect(given.data).toEqual({
      stepUp: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
      operation: "addPasskey",
      expiresAt: Date.now() + 2 * 60000,
    });
    const options = (stepUp: string) =>
      call("POST", "/account/passkeys/options", {
        ...page(cookies),
        body: {},
        stepUp,
      });
    expect((await options(given.grant!)).status).toBe(200);
    expect(await options(given.grant!)).toMatchObject({
      status: 403,
      data: { code: "step_up_invalid" },
    });
    const late = await grant(
      page(cookies),
      created.authenticator,
      "addPasskey",
    );
    vi.setSystemTime(Date.now() + 2 * 60000 + 1);
    expect(await options(late)).toMatchObject({
      status: 403,
      data: { code: "step_up_invalid" },
    });
    expect(await options("x".repeat(43))).toMatchObject({
      status: 403,
      data: { code: "step_up_invalid" },
    });
  });

  it("is bound to the session that asked, and to its operation and passkey", async () => {
    const laptop = visitor();
    const created = await create(page(laptop));
    const phone = await addPasskeyWith(page(laptop), created.authenticator);
    const tablet = await addPasskeyWith(page(laptop), created.authenticator);
    const app = {
      token: (await signIn({}, phone.authenticator)).data.tokens!
        .accessToken as string,
    };
    const refused = { status: 403, data: { code: "step_up_invalid" } };

    // Another session of the same account can't use the laptop's grant.
    const laptops = await grant(
      page(laptop),
      created.authenticator,
      "createLinkCode",
    );
    expect(
      await call("POST", "/account/link-codes", {
        ...app,
        body: {},
        stepUp: laptops,
      }),
    ).toMatchObject(refused);
    // A grant to add a passkey doesn't make a link code.
    expect(
      await call("POST", "/account/link-codes", {
        ...page(laptop),
        body: {},
        stepUp: await grant(page(laptop), created.authenticator, "addPasskey"),
      }),
    ).toMatchObject(refused);
    // A grant to remove the phone's passkey doesn't remove the tablet's.
    expect(
      await call("DELETE", `/account/passkeys/${tablet.passkey}`, {
        ...page(laptop),
        stepUp: await grant(
          page(laptop),
          created.authenticator,
          "removePasskey",
          phone.passkey,
        ),
      }),
    ).toMatchObject(refused);
    expect(
      (await loadAccount(accountId(created)))!.account.passkeys,
    ).toHaveLength(3);

    // A step-up the laptop started can't be answered by the app.
    const started = await call("POST", "/account/step-up/options", {
      ...page(laptop),
      body: { operation: "addPasskey" },
    });
    expect(
      await call("POST", "/account/step-up", {
        ...app,
        body: {
          ceremony: started.data.ceremony,
          credential: await phone.authenticator.get(
            started.data.options as { challenge: string },
          ),
        },
      }),
    ).toMatchObject({ status: 400, data: { code: "ceremony_expired" } });
    // Nor a new passkey's ceremony.
    const adding = await call("POST", "/account/passkeys/options", {
      ...page(laptop),
      body: {},
      stepUp: await grant(page(laptop), created.authenticator, "addPasskey"),
    });
    expect(
      await call("POST", "/account/passkeys", {
        ...app,
        body: {
          ceremony: adding.data.ceremony,
          credential: await softwareAuthenticator(site).create(
            adding.data.options as Parameters<Authenticator["create"]>[0],
          ),
        },
      }),
    ).toMatchObject({ status: 400, data: { code: "ceremony_expired" } });
  });

  it("is asked for when a passkey is added while a removal is under way, so a session alone removes nothing", async () => {
    const laptop = visitor();
    const created = await create(page(laptop));
    const account = accountId(created);
    const x = (await loadAccount(account))!.account.passkeys[0]!.id;
    // The owner adds a second passkey (with a step-up of their own).
    await addPasskeyWith(page(laptop), created.authenticator);
    // A copied cookie, with no passkey, asks to remove the first while the
    // add is landing: the reads that check it still see X alone, the
    // last passkey, for which no step-up is asked.
    const copy = jar({ poppy_account: laptop.map.get("poppy_account")! });
    const restore = staleAccountReads(2, (a) => ({
      ...a,
      passkeys: a.passkeys.filter((p) => p.id === x),
    }));
    const removed = await call("DELETE", `/account/passkeys/${x}`, page(copy));
    restore();
    expect(removed).toMatchObject({
      status: 403,
      data: { code: "step_up_required" },
    });
    expect(
      (await loadAccount(account))!.account.passkeys.map((p) => p.id),
    ).toContain(x);
  });

  it("changes nothing for a session whose passkey is removed while its request is under way", async () => {
    const laptop = visitor();
    const created = await create(page(laptop));
    const account = accountId(created);
    const phone = await addPasskeyWith(page(laptop), created.authenticator);
    const x = (await loadAccount(account))!.account.passkeys[0]!;
    // Someone holding the laptop steps up and asks for a new passkey's
    // options; meanwhile the owner removes the laptop's passkey.
    const started = await call("POST", "/account/passkeys/options", {
      ...page(laptop),
      body: {},
      stepUp: await grant(page(laptop), created.authenticator, "addPasskey"),
    });
    expect(started.status).toBe(200);
    const owner = {
      token: (await signIn({}, phone.authenticator)).data.tokens!
        .accessToken as string,
    };
    const restoreDeletes = failSessionDeletes();
    expect(
      (await removePasskeyWith(owner, phone.authenticator, x.id)).status,
    ).toBe(200);
    restoreDeletes();
    // The laptop's request was checked before the removal landed: every
    // read it makes before its write still sees X.
    const restore = staleAccountReads(3, (a) => ({
      ...a,
      passkeys: [x, ...a.passkeys.filter((p) => p.id !== x.id)],
    }));
    const added = await call("POST", "/account/passkeys", {
      ...page(laptop),
      body: {
        ceremony: started.data.ceremony,
        credential: await softwareAuthenticator(site).create(
          started.data.options as Parameters<Authenticator["create"]>[0],
        ),
        device: "Someone else's",
      },
    });
    restore();
    expect(added).toMatchObject({
      status: 401,
      data: { code: "session_revoked" },
    });
    expect(
      (await loadAccount(account))!.account.passkeys.map((p) => p.name),
    ).toEqual(["iPhone"]);

    // The same for a removal: a session whose passkey just went removes
    // nothing, with a step-up it took before.
    const tablet = await addPasskeyWith(owner, phone.authenticator);
    const tablets = {
      token: (await signIn({}, tablet.authenticator, "Tablet")).data.tokens!
        .accessToken as string,
    };
    const removal = await grant(
      tablets,
      tablet.authenticator,
      "removePasskey",
      phone.passkey,
    );
    const tabletKey = (await loadAccount(account))!.account.passkeys.find(
      (p) => p.id === tablet.passkey,
    )!;
    const restoreAgain = failSessionDeletes();
    await removePasskeyWith(owner, phone.authenticator, tablet.passkey);
    restoreAgain();
    const back = staleAccountReads(3, (a) => ({
      ...a,
      passkeys: [...a.passkeys, tabletKey],
    }));
    const gone = await call("DELETE", `/account/passkeys/${phone.passkey}`, {
      ...tablets,
      stepUp: removal,
    });
    back();
    expect(gone).toMatchObject({
      status: 401,
      data: { code: "session_revoked" },
    });
    expect(
      (await loadAccount(account))!.account.passkeys.map((p) => p.id),
    ).toEqual([phone.passkey]);
  });

  it("isn't started for a change that couldn't be made", async () => {
    const cookies = visitor();
    const created = await create(page(cookies));
    const only = (await loadAccount(accountId(created)))!.account.passkeys[0]!;
    const options = (body: object) =>
      call("POST", "/account/step-up/options", { ...page(cookies), body });
    expect(await options({ operation: "removePasskey" })).toMatchObject({
      status: 400,
      data: { code: "invalid_request" },
    });
    expect(
      await options({ operation: "addPasskey", passkey: only.id }),
    ).toMatchObject({ status: 400, data: { code: "invalid_request" } });
    expect(await options({ operation: "signOut" })).toMatchObject({
      status: 400,
      data: { code: "invalid_request" },
    });
    expect(
      await options({ operation: "removePasskey", passkey: "p".repeat(22) }),
    ).toMatchObject({ status: 404, data: { code: "passkey_not_found" } });
    expect(
      await options({ operation: "removePasskey", passkey: only.id }),
    ).toMatchObject({ status: 409, data: { code: "last_passkey" } });
    // And not for a browser that isn't signed in.
    expect(
      await call("POST", "/account/step-up/options", {
        ...page(visitor()),
        body: { operation: "addPasskey" },
      }),
    ).toMatchObject({ status: 401, data: { code: "not_signed_in" } });
  });

  it("can't be asked for by a session whose passkey was removed", async () => {
    const laptop = visitor();
    const created = await create(page(laptop));
    const lost = await addPasskeyWith(page(laptop), created.authenticator);
    const phone = {
      token: (await signIn({}, lost.authenticator)).data.tokens!
        .accessToken as string,
    };
    const restore = failSessionDeletes();
    await removePasskeyWith(page(laptop), created.authenticator, lost.passkey);
    restore();
    expect(
      await call("POST", "/account/step-up/options", {
        ...phone,
        body: { operation: "addPasskey" },
      }),
    ).toMatchObject({ status: 401, data: { code: "invalid_token" } });
  });

  it("keeps the grant only as a hash, and logs no grant, challenge or credential", async () => {
    const said: string[] = [];
    const spies = (["log", "info", "warn", "error", "debug"] as const).map(
      (level) =>
        vi
          .spyOn(console, level)
          .mockImplementation(
            (...args: unknown[]) => void said.push(args.map(String).join(" ")),
          ),
    );
    try {
      const cookies = visitor();
      const created = await create(page(cookies));
      const started = await call("POST", "/account/step-up/options", {
        ...page(cookies),
        body: { operation: "createLinkCode" },
      });
      const credential = await created.authenticator.get(
        started.data.options as { challenge: string },
      );
      const proved = await call("POST", "/account/step-up", {
        ...page(cookies),
        body: { ceremony: started.data.ceremony, credential },
      });
      const stepUp = proved.data.stepUp as string;
      const kept = JSON.stringify([...store.data].map(([k, v]) => [k, [...v]]));
      expect(kept).toContain("step-up:");
      expect(kept).not.toContain(stepUp);
      const linked = await call("POST", "/account/link-codes", {
        ...page(cookies),
        body: {},
        stepUp,
      });
      expect(linked.status).toBe(201);
      // What the step-up answers says nothing of the credential.
      expect(JSON.stringify(proved.data)).not.toContain(
        credential.response.signature as string,
      );
      expect(JSON.stringify(linked.data)).not.toContain(stepUp);
      const challenge = (started.data.options as { challenge: string })
        .challenge;
      for (const line of said)
        for (const secret of [
          stepUp,
          challenge,
          credential.response.signature as string,
        ])
          expect(line).not.toContain(secret);

      // A malformed answer or grant is refused without being repeated.
      const sentinels = [
        "sentinel-step-up-credential-5521",
        "sentinel-step-up-grant-6630",
      ];
      const responses = [
        await call("POST", "/account/step-up", {
          ...page(cookies),
          body: {
            ceremony: started.data.ceremony,
            credential: { id: { submitted: sentinels[0] } },
          },
        }),
        await call("POST", "/account/passkeys/options", {
          ...page(cookies),
          body: {},
          stepUp: sentinels[1]!,
        }),
      ];
      expect(responses.map((r) => [r.status, r.data.code])).toEqual([
        [400, "invalid_request"],
        [403, "step_up_invalid"],
      ]);
      const shown = JSON.stringify(responses);
      for (const sentinel of sentinels) {
        expect(shown).not.toContain(sentinel);
        for (const line of said) expect(line).not.toContain(sentinel);
      }
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });
});
