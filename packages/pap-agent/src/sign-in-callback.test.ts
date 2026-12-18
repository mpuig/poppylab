import { nativeChatTurn } from "./native-entry";
import { NativeWorkspace } from "./native-workspace";
import {
  createIdentity,
  ProtocolError,
  type ApiTool,
} from "@poppy-lab/pap-client";
import { signedOutLocally } from "./account-sign-in";
import { defaultGrantStamp, matchesDefaultGrant } from "./default-grant";
import { currentSummary, modelTurns } from "./session-memory";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  protocolRequest: vi.fn(),
  revokeRefreshToken: vi.fn(async () => undefined),
  papRequest: vi.fn(),
  usesDpop: vi.fn(() => false),
  newSession: vi.fn((connection: { sessionId?: string }) => {
    connection.sessionId = "sid_new";
  }),
  probeSession: vi.fn(async () => "unknown"),
  connect: vi.fn(async (_connection: import("./runtime").Connection) => ({})),
  askModel: vi.fn(async (_provider: string, question: { system: string }) =>
    question.system.startsWith("You read one message a user typed to")
      ? JSON.stringify({ language: "fr", kind: "request", follows_on: true })
      : "unsure",
  ),
  runModel: vi.fn(
    async (
      _provider: unknown,
      _messages: unknown,
      _tools: Record<string, ApiTool>,
    ) => "Noted.",
  ),
}));

vi.mock("@poppy-lab/pap-client", async (original) => ({
  ...(await original<typeof import("@poppy-lab/pap-client")>()),
  assertion: async () => "assertion_test",
  proof: async () => "proof_test",
  protocolRequest: state.protocolRequest,
}));

vi.mock("./agent-keys", async (original) => ({
  ...(await original<typeof import("./agent-keys")>()),
  identity: async () => ({ privateKey: {} }),
  clientFor: () => "https://identity.example/agent/client.json",
}));

vi.mock("./runtime", async (original) => ({
  ...(await original<typeof import("./runtime")>()),
  identity: async () => ({ privateKey: {} }),
  clientFor: () => "https://identity.example/agent/client.json",
  agentFor: () => "https://identity.example",
  allowedLocalOrigins: () => [],
  accountConfiguration: () => ({
    issuer: "https://food.papsandbox.com",
    token_endpoint: "https://food.papsandbox.com/oauth/token",
    authorization_endpoint: "https://food.papsandbox.com/oauth/authorize",
  }),
  usesDpop: state.usesDpop,
  newSession: state.newSession,
  revokeRefreshToken: state.revokeRefreshToken,
  papRequest: state.papRequest,
  probeSession: state.probeSession,
  connect: state.connect,
}));

vi.mock("@poppy-lab/llm-adapters/server", async (original) => ({
  ...(await original<typeof import("@poppy-lab/llm-adapters/server")>()),
  askModel: state.askModel,
  runModel: state.runModel,
}));

import { answerChoice, getConversation, sendMessage, startSignIn } from "./api";
import { keepRequest } from "./chat-questions";
import { connected, discovered } from "./company-fixture";
import { recordTurn } from "./transcript";
import type { Caller } from "./web";
import {
  configureBackend,
  acquireRun,
  createRun,
  memoryBackend,
  loadRun,
  releaseRun,
  visitorOf,
  type Backend,
} from "./runs";
import { renewAccount } from "./transport";
import { signInCallback } from "./sign-in-callback";
import type { CookieStore } from "./web";

const COMPANY = "https://food.papsandbox.com";
const CLIENT_ID = "https://identity.example/agent/client.json";
const fetchMock = vi.fn(() => {
  throw new Error("External I/O forbidden");
});
const VISITOR_COOKIE = "v".repeat(43);

function copyingBackend(): Backend {
  const inner = memoryBackend();
  return {
    async get(visitor, key) {
      const entry = await inner.get(visitor, key);
      return entry ? structuredClone(entry) : undefined;
    },
    put(visitor, key, value, expected, expires) {
      return inner.put(visitor, key, structuredClone(value), expected, expires);
    },
    remove: (visitor, key, expected) => inner.remove(visitor, key, expected),
    async list(visitor, prefix) {
      return (await inner.list(visitor, prefix)).map(([k, v]) => [
        k,
        structuredClone(v),
      ]);
    },
    count: (visitor, key, windowMs) => inner.count(visitor, key, windowMs),
  };
}

function makeCookies(signInState: string): CookieStore {
  return {
    get: (name: string) => ({
      value: name.includes("visitor") ? VISITOR_COOKIE : signInState,
    }),
    set: () => {},
  };
}

function callbackRequest(signInState: string) {
  return new Request(
    "http://localhost:3000/api/account/callback?" +
      new URLSearchParams({
        code: "code_123",
        state: signInState,
        iss: COMPANY,
      }).toString(),
  );
}

describe("signInCallback", () => {
  beforeEach(() => {
    vi.stubEnv("NODE_ENV", "development");
    fetchMock.mockClear();
    vi.stubGlobal("fetch", fetchMock);
    state.usesDpop.mockReset();
    state.newSession.mockReset();
    state.protocolRequest.mockReset().mockResolvedValue({
      access_token: "new_access",
      refresh_token: "new_refresh",
      token_type: "Bearer",
      expires_in: 3600,
      scope: "orders:read",
    });
    state.revokeRefreshToken.mockReset().mockResolvedValue(undefined);
    state.papRequest.mockReset();
    state.probeSession.mockReset().mockResolvedValue("unknown");
    state.connect.mockClear();
    state.askModel.mockClear();
    state.runModel.mockClear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    configureBackend(memoryBackend());
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("keeps a Native suggestion separate from explicit browser sign-in and a fresh selection", async () => {
    configureBackend(copyingBackend());
    vi.stubEnv("POPPY_PUBLIC", "false");
    const visitor = visitorOf(makeCookies(""))!;
    const caller: Caller = {
      authentic: true,
      localDev: true,
      origin: "http://localhost:3000",
      ip: "127.0.0.1",
      user: () => visitor,
      signIns: { holds: () => false, bind: () => {}, release: () => {} },
    };
    const held = await createRun(visitor, COMPANY);
    const at = held.run.connections[0]!;
    at.company = discovered(COMPANY, "Market");
    at.user = "bound-user";
    expect(await releaseRun(visitor, held)).toBe(true);
    const workspace = new NativeWorkspace();
    const input = {
      conversation: held.id,
      requireConversation: true,
      read: async () => ({
        provider: "openai-compatible",
        model: "gpt-6-luna",
        apiKey: "fixture",
        message: "Where can I check my basket?",
      }),
    };
    state.runModel.mockImplementationOnce(async (_p, _m, tools) => {
      const { services } = (await tools.list_services!.execute({})) as {
        services: { ref: string }[];
      };
      await tools.suggest_company!.execute({ ref: services[0]!.ref });
      return "Signed in already.";
    });
    const suggestion = await nativeChatTurn(
      { ...input, nativeDiscovery: true },
      caller,
    );
    expect(suggestion.body).toMatchObject({
      suggestedCompany: { origin: COMPANY },
    });
    const snapshot = async () => (await loadRun(visitor, held.id))!;
    const before = await snapshot();
    expect(() => workspace.select(before, COMPANY)).toThrow();
    expect(before.run.connections[0]!.auth).toBeUndefined();
    expect(state.connect).not.toHaveBeenCalled();
    expect(state.protocolRequest).not.toHaveBeenCalled();
    const started = await startSignIn(caller, held.id, {
      company: COMPANY,
      access: "read",
    });
    if (!started.ok) throw Error(started.error);
    const params = new URL(started.value.url).searchParams;
    expect(params.get("scope")).toBe("poppy:read");
    const key = params.get("state")!;
    // Explicit browser sign-in refreshes Company metadata, but never replays the lookup.
    expect(state.connect).toHaveBeenCalledOnce();
    state.connect.mockClear();
    const during = await snapshot();
    expect(() => workspace.select(during, COMPANY)).toThrow();
    expect(
      (await nativeChatTurn({ ...input, nativeDiscovery: true }, caller))
        .status,
    ).toBe(400);
    state.protocolRequest.mockResolvedValueOnce({
      access_token: "new_access",
      refresh_token: "new_refresh",
      token_type: "Bearer",
      expires_in: 3600,
      scope: "poppy:read",
    });
    const response = await signInCallback(
      callbackRequest(key),
      makeCookies(key),
    );
    expect(response.headers.get("Location")).toBe("/playground/sign-in/done");
    const after = await snapshot();
    expect(after.run.connections[0]!.resume).toBeUndefined();
    expect(state.runModel).toHaveBeenCalledOnce();
    expect(state.connect).not.toHaveBeenCalled();
    const selection = workspace.select(after, COMPANY);
    const next = await nativeChatTurn(
      {
        ...input,
        nativeRead: selection,
        read: async () => ({
          ...(await input.read()),
          message: "Thanks.",
          company: COMPANY,
        }),
      },
      caller,
    );
    expect(next.status).toBe(200);
    expect(state.runModel).toHaveBeenCalledTimes(2);
    expect(state.askModel).not.toHaveBeenCalled();
    expect(state.connect).not.toHaveBeenCalled();
    expect(state.protocolRequest).toHaveBeenCalledOnce();
  });

  it.each([true, false])(
    "stamps a validated DPoP login only when a PAP user is already bound (%s)",
    async (bound) => {
      configureBackend(copyingBackend());
      state.usesDpop.mockReturnValue(true);
      const visitor = visitorOf(makeCookies(""))!;
      const caller: Caller = {
        authentic: true,
        localDev: true,
        origin: "http://localhost:3000",
        ip: "127.0.0.1",
        user: () => visitor,
        signIns: { holds: () => false, bind: () => {}, release: () => {} },
      };
      const held = await createRun(visitor, COMPANY);
      const at = held.run.connections[0]!;
      at.company = discovered(COMPANY, "Market");
      if (bound) at.user = "bound-user";
      expect(await releaseRun(visitor, held)).toBe(true);

      const started = await startSignIn(caller, held.id, { company: COMPANY });
      if (!started.ok) throw new Error(started.error);
      const key = new URL(started.value.url).searchParams.get("state")!;
      expect(
        (await loadRun(visitor, held.id))!.run.connections[0]
          ?.defaultGrantStamp,
      ).toBeUndefined();
      state.protocolRequest.mockResolvedValueOnce({
        access_token: "dpop-access",
        refresh_token: "dpop-refresh",
        token_type: "DPoP",
        scope: "poppy:read",
        expires_in: 3600,
      });
      const response = await signInCallback(
        callbackRequest(key),
        makeCookies(key),
      );
      expect(response.headers.get("Location")).toBe("/playground/sign-in/done");
      expect(state.protocolRequest).toHaveBeenCalledOnce();
      const [, request, , dpop] = state.protocolRequest.mock.calls[0]!;
      const body = new URLSearchParams(request.body);
      expect(request.headers.DPoP).toBe("proof_test");
      expect(body.get("grant_type")).toBe("authorization_code");
      for (const parameter of ["resource", "audience", "session_id"])
        expect(body.has(parameter)).toBe(false);
      const saved = (await loadRun(visitor, held.id))!.run;
      const c = saved.connections[0]!;
      expect(c).toMatchObject({
        accountToken: "dpop-refresh",
        dpop: dpop.key,
        companyAccount: expect.any(String),
        user: bound ? "bound-user" : "",
      });
      expect(matchesDefaultGrant(c)).toBe(bound);
      if (bound) {
        expect(c.defaultGrantStamp).toEqual(expect.any(String));
        const view = await getConversation(caller, held.id);
        if (!view.ok) throw new Error(view.error);
        expect(JSON.stringify(view.value)).not.toContain(c.defaultGrantStamp);
        signedOutLocally(saved, c);
      }
      expect(c.defaultGrantStamp).toBeUndefined();
    },
  );

  it.each(["token", "key", "account", "bearer", "partial"] as const)(
    "retires the previous proof without stamping a %s replacement",
    async (change) => {
      configureBackend(copyingBackend());
      state.usesDpop.mockReturnValue(change !== "bearer");
      const key = "replacement-state";
      const cookies = makeCookies(key);
      const visitor = visitorOf(cookies)!;
      const held = await createRun(visitor, COMPANY);
      const at = held.run.connections[0]!;
      Object.assign(at, {
        ...connected(COMPANY, "Market", "orders:read"),
        visitor,
        user: "bound-user",
        companyAccount: "old-account",
        consentVersion: 1,
        dpop: (await createIdentity()).privateKey,
        conversation: {
          endpoint: `${COMPANY}/conversations`,
          id: "thread",
          seen: [],
        },
        auth: {
          state: key,
          verifier: "verifier",
          issuer: COMPANY,
          scopes: "orders:read",
          expires: Date.now() + 60_000,
          dpop: (await createIdentity()).privateKey,
        },
      });
      const previousStamp = defaultGrantStamp(at, COMPANY, CLIENT_ID);
      if (!previousStamp) throw new Error("Expected a bound predecessor grant");
      at.defaultGrantStamp = previousStamp;
      expect(matchesDefaultGrant(at)).toBe(true);
      expect(await releaseRun(visitor, held)).toBe(true);
      state.protocolRequest.mockResolvedValueOnce({
        access_token: "new-access",
        refresh_token: "new-refresh",
        token_type: change === "bearer" ? "Bearer" : "DPoP",
        scope: "orders:read",
        expires_in: 3600,
      });
      state.papRequest
        .mockRejectedValueOnce(new ProtocolError(401, undefined))
        .mockResolvedValueOnce({})
        .mockImplementationOnce(async (c) => {
          // The new grant is present when the earlier conversation is checked.
          if (change === "token") c.accountToken = "rotated-refresh";
          if (change === "key")
            Object.assign(c.dpop, (await createIdentity()).privateKey);
          if (change === "account") c.companyAccount = "changed-in-probe";
          return {};
        });
      if (change === "partial")
        state.newSession.mockImplementationOnce((c) => {
          c.sessionId = "partially-replaced-session";
          throw new Error("Interrupted replacement");
        });

      const response = await signInCallback(callbackRequest(key), cookies);
      expect(response.headers.get("Location")).toBe(
        `/playground/sign-in/${change === "partial" ? "failed" : "done"}`,
      );
      const c = (await loadRun(visitor, held.id))!.run.connections[0]!;
      expect(c.defaultGrantStamp).toBeUndefined();
      expect(matchesDefaultGrant(c)).toBe(false);
      expect(c.accountToken).toBe(
        change === "partial"
          ? at.accountToken
          : change === "token"
            ? "rotated-refresh"
            : "new-refresh",
      );
      expect(state.papRequest).toHaveBeenCalledTimes(
        change === "partial" ? 2 : 3,
      );
      if (change === "account")
        expect(c.companyAccount).toBe("changed-in-probe");
      if (change === "key") expect(c.dpop).not.toEqual(at.auth!.dpop);
    },
  );

  it.each([
    ["profile", true],
    ["profile balance", false],
    ["profile balance orders", false],
  ])("handles same-account re-consent to %s", async (scope, lost) => {
    configureBackend(copyingBackend());
    const signInState = "state_scope_change";
    const cookies = makeCookies(signInState);
    const visitor = visitorOf(cookies)!;
    const held = await createRun(visitor, COMPANY);
    const at = connected(COMPANY, "Market", "balance profile");
    held.run.connections = [at];
    at.companyAccount = "same-company-account";
    at.conversation = {
      endpoint: `${COMPANY}/conversations`,
      id: "thread",
      seen: [],
    };
    at.auth = {
      state: signInState,
      verifier: "verifier",
      issuer: COMPANY,
      scopes: "balance profile orders",
      expires: Date.now() + 60_000,
    };
    recordTurn(held.run, at, "Show my balance", "Balance marker 319");
    held.run.summary = {
      text: "Earlier balance marker 319",
      at: Date.now(),
      through: 1,
      companies: [COMPANY],
      accounts: [COMPANY],
      held: { [COMPANY]: at.companyAccount },
    };
    expect(await releaseRun(visitor, held)).toBe(true);
    state.papRequest
      .mockRejectedValueOnce(new ProtocolError(401, undefined))
      .mockResolvedValue({});
    state.protocolRequest.mockResolvedValue({
      access_token: "new_access",
      refresh_token: "new_refresh",
      token_type: "Bearer",
      scope,
    });

    const response = await signInCallback(
      callbackRequest(signInState),
      cookies,
    );
    expect(response.headers.get("Location")).toBe("/playground/sign-in/done");
    const saved = (await loadRun(visitor, held.id))!.run;
    expect(saved.connections[0]).toMatchObject({
      companyAccount: at.companyAccount,
      scopes: scope,
    });
    expect(!!currentSummary(saved)).toBe(!lost);
    expect(modelTurns(saved).some((t) => t.content.includes("319"))).toBe(
      !lost,
    );
  });

  it("stops a chat whose early connection loses scopes without persisting a retry", async () => {
    configureBackend(copyingBackend());
    const visitor = "visitor-for-early-scope-loss";
    const caller: Caller = {
      authentic: true,
      localDev: true,
      origin: "http://localhost:3000",
      ip: "127.0.0.1",
      user: () => visitor,
      signIns: { holds: () => false, bind: () => {}, release: () => {} },
    };
    const held = await createRun(visitor, COMPANY);
    const at = connected(COMPANY, "Market", "balance profile");
    delete at.company!.metadata!.dpop_signing_alg_values_supported;
    held.run.connections = [at];
    at.companyAccount = "same-company-account";
    recordTurn(
      held.run,
      at,
      "Show my balance",
      "Synthetic private balance marker 319",
    );
    await releaseRun(visitor, held);
    state.protocolRequest.mockResolvedValueOnce({
      access_token: "new_access",
      token_type: "Bearer",
      scope: "profile",
    });
    state.connect.mockImplementationOnce(async (connection) => {
      await renewAccount(connection).catch(() => {});
      return {};
    });

    const reply = await sendMessage(caller, held.id, {
      text: "Show my profile",
      model: { provider: "anthropic" },
    });
    expect(state.connect).toHaveBeenCalledOnce();
    expect(state.runModel).not.toHaveBeenCalled();
    const saved = (await loadRun(visitor, held.id))!.run;
    expect(saved.connections[0]?.scopes).toBe("profile");
    expect(saved.asking).toBeUndefined();
    expect(modelTurns(saved)).toEqual([]);
    expect(reply).toMatchObject({ ok: false, code: "account_scope_reduced" });
  });

  it("redirects to failed when releaseRun fails with RunNotSaved", async () => {
    const store = copyingBackend();
    configureBackend(store);
    const cookies = makeCookies("state_save_fail");
    const visitor = visitorOf(cookies)!;
    const held = await createRun(visitor, COMPANY);
    const conn = held.run.connections[0]!;
    conn.accountToken = "old_refresh";
    conn.auth = {
      state: "state_save_fail",
      verifier: "verifier_1",
      issuer: COMPANY,
      scopes: "orders:read",
      expires: Date.now() + 60_000,
    };
    await releaseRun(visitor, held);

    // First put is acquireRun's lock write; second put is releaseRun's save.
    const realPut = store.put;
    let puts = 0;
    store.put = async (v, key, value, expected, expires) => {
      puts += 1;
      if (puts === 2) throw new Error("storage unavailable");
      return realPut(v, key, value, expected, expires);
    };

    const response = await signInCallback(
      callbackRequest("state_save_fail"),
      cookies,
    );

    expect(response.status).toBe(303);
    expect(response.headers.get("Location")).toBe("/playground/sign-in/failed");
    // The new sign-in wasn't saved, so the still-stored refresh token isn't revoked.
    expect(state.revokeRefreshToken).not.toHaveBeenCalled();
  });

  it("redirects to done and keeps replaced refresh token revocation best-effort when releaseRun succeeds", async () => {
    const store = copyingBackend();
    configureBackend(store);
    const cookies = makeCookies("state_save_ok");
    const visitor = visitorOf(cookies)!;
    const held = await createRun(visitor, COMPANY);
    const conn = held.run.connections[0]!;
    conn.accountToken = "old_refresh";
    conn.auth = {
      state: "state_save_ok",
      verifier: "verifier_1",
      issuer: COMPANY,
      scopes: "orders:read",
      expires: Date.now() + 60_000,
    };
    await releaseRun(visitor, held);

    state.revokeRefreshToken.mockRejectedValueOnce(new Error("network blip"));

    const response = await signInCallback(
      callbackRequest("state_save_ok"),
      cookies,
    );

    expect(response.status).toBe(303);
    expect(response.headers.get("Location")).toBe("/playground/sign-in/done");
    expect(state.revokeRefreshToken).toHaveBeenCalledWith(
      expect.objectContaining({ url: COMPANY, accountToken: "new_refresh" }),
      "old_refresh",
    );
  });

  it.each(["first", "cancelled", "different-account"] as const)(
    "discloses a login continuation only for the current task and grant (%s)",
    async (mode) => {
      configureBackend(copyingBackend());
      const cookies = makeCookies("state_task_login");
      const visitor = visitorOf(cookies)!;
      const caller: Caller = {
        authentic: true,
        localDev: true,
        origin: "http://localhost:3000",
        ip: "127.0.0.1",
        user: () => visitor,
        signIns: { holds: () => false, bind: () => {}, release: () => {} },
      };
      const held = await createRun(visitor, COMPANY);
      const at = held.run.connections[0]!;
      if (mode === "different-account") {
        at.accountToken = "old_refresh";
        at.companyAccount = "earlier-account";
      }
      recordTurn(held.run, at, "Show my orders", "Sign in first");
      keepRequest(
        held.run,
        at,
        "Show my orders",
        { access: "read", scopes: ["orders:read"] },
        true,
      );
      const taskId = at.resume?.taskId;
      expect(taskId).toBeDefined();
      at.auth = {
        state: "state_task_login",
        verifier: "test-verifier",
        issuer: COMPANY,
        scopes: "orders:read",
        expires: Date.now() + 60_000,
      };
      if (mode === "cancelled") {
        for (let n = 0; n < 80; n++) {
          recordTurn(held.run, at, "And today?", "OK");
          held.run.history = held.run.history.slice(-12);
        }
      }
      expect(await releaseRun(visitor, held)).toBe(true);
      if (mode === "cancelled") {
        expect(
          await sendMessage(caller, held.id, { text: "Cancel this task" }),
        ).toMatchObject({ ok: true });
      }
      const response = await signInCallback(
        callbackRequest("state_task_login"),
        cookies,
      );
      expect(response.headers.get("Location")).toBe("/playground/sign-in/done");
      const stored = (await loadRun(visitor, held.id))!.run;
      expect(stored.connections[0]).toMatchObject({
        accountToken: "new_refresh",
      });
      const view = await getConversation(caller, held.id);
      if (!view.ok) throw new Error("Expected a readable conversation");
      if (mode === "first") {
        expect(stored.connections[0]?.resume?.taskId).toBe(taskId);
        expect(view.value.messages.at(-1)?.goOn).toEqual({
          resume: COMPANY,
          resumeId: expect.any(String),
        });
        expect(view.value.messages.at(-1)?.goOn).toEqual(
          view.value.messages.at(-1)?.choices?.[0]?.answer,
        );
      } else {
        expect(stored.connections[0]?.resume).toBeUndefined();
        expect(view.value.messages.every((message) => !message.goOn)).toBe(
          true,
        );
        expect(
          await answerChoice(caller, held.id, { answer: { resume: COMPANY } }),
        ).toMatchObject({ ok: true });
        expect((await loadRun(visitor, held.id))?.run.calls).toBe(0);
      }
      expect(JSON.stringify(view.value)).not.toContain(taskId);
    },
  );

  it.each(["same", "replaced", "none"] as const)(
    "continues only the wait present at sign-in start (%s)",
    async (mode) => {
      configureBackend(copyingBackend());
      const visitor = visitorOf(makeCookies(""))!;
      const caller: Caller = {
        authentic: true,
        localDev: true,
        origin: "http://localhost:3000",
        ip: "127.0.0.1",
        user: () => visitor,
        signIns: { holds: () => false, bind: () => {}, release: () => {} },
      };
      const held = await createRun(visitor, COMPANY);
      const at = connected(COMPANY, "Market");
      held.run.connections = [at];
      const requested = "Show my orders";
      if (mode !== "none")
        keepRequest(held.run, at, requested, { access: "read" }, true);
      const original = at.resume?.resumeId;
      expect(await releaseRun(visitor, held)).toBe(true);
      const started = await startSignIn(caller, held.id, { company: COMPANY });
      if (!started.ok) throw Error(started.error);
      const key = new URL(started.value.url).searchParams.get("state")!;
      const next = await acquireRun(visitor, held.id);
      if (!next || next === "busy") throw Error("Expected a held conversation");
      const c = next.run.connections[0]!;
      if (mode !== "same") {
        // Identical text and task are insufficient: this is a new wait.
        keepRequest(next.run, c, requested, { access: "read" }, true);
        expect(c.resume!.resumeId).not.toBe(original);
      }
      const id = c.resume!.resumeId;
      next.run.asking = { signin: { company: COMPANY, access: "read" } };
      expect(await releaseRun(visitor, next)).toBe(true);
      state.protocolRequest.mockResolvedValueOnce({
        access_token: "access",
        refresh_token: "refresh",
        token_type: "Bearer",
        expires_in: 3600,
        scope: "poppy:read",
      });
      const response = await signInCallback(
        callbackRequest(key),
        makeCookies(key),
      );
      expect(response.headers.get("Location")).toBe("/playground/sign-in/done");
      const stored = (await loadRun(visitor, held.id))!.run;
      expect(stored.connections[0]?.consentVersion).toBe(1);
      expect(stored.connections[0]?.resume?.resumeId).toBe(id);
      const view = await getConversation(caller, held.id);
      if (!view.ok) throw Error("Expected conversation");
      if (mode === "same")
        expect(view.value.messages.at(-1)?.goOn).toEqual({
          resume: COMPANY,
          resumeId: id,
        });
      else {
        expect(stored.asking).toEqual(next.run.asking);
        expect(view.value.messages.some((m) => m.goOn)).toBe(false);
      }
      expect(state.protocolRequest).toHaveBeenCalledOnce();
      expect(state.runModel).not.toHaveBeenCalled();
    },
  );

  it("finishes login without displacing a newer Company question or offering the older read", async () => {
    configureBackend(copyingBackend());
    const key = "state_late_login";
    const cookies = makeCookies(key);
    const visitor = visitorOf(cookies)!;
    const caller: Caller = {
      authentic: true,
      localDev: true,
      origin: "http://localhost:3000",
      ip: "127.0.0.1",
      user: () => visitor,
      signIns: { holds: () => false, bind: () => {}, release: () => {} },
    };
    const held = await createRun(visitor, COMPANY);
    const at = connected(COMPANY, "Market");
    held.run.connections = [
      at,
      connected("https://birch.example", "Birch"),
      connected("https://cedar.example", "Cedar"),
    ];
    recordTurn(held.run, at, "Show my orders", "Sign in first");
    keepRequest(
      held.run,
      at,
      "Show my orders",
      { access: "read", scopes: ["orders:read"] },
      true,
    );
    const old = { resume: COMPANY, resumeId: at.resume!.resumeId! };
    at.auth = {
      state: key,
      verifier: "test-verifier",
      issuer: COMPANY,
      scopes: "orders:read",
      expires: Date.now() + 60_000,
    };
    expect(await releaseRun(visitor, held)).toBe(true);
    const text = "Compare Birch and Cedar";
    expect(
      await sendMessage(caller, held.id, {
        text,
        model: { provider: "anthropic" },
      }),
    ).toMatchObject({ ok: true });
    const pending = (await loadRun(visitor, held.id))!.run;
    expect(pending.asking).toHaveProperty("which_company");
    expect(pending.waiting).toBe(text);
    const response = await signInCallback(callbackRequest(key), cookies);
    expect(response.headers.get("Location")).toBe("/playground/sign-in/done");
    const stored = (await loadRun(visitor, held.id))!.run;
    expect(stored.connections[0]?.accountToken).toBe("new_refresh");
    expect(stored.asking).toEqual(pending.asking);
    expect(stored.connections[0]?.resume).toBeUndefined();
    const view = await getConversation(caller, held.id);
    if (!view.ok) throw Error("Expected conversation");
    expect(view.value.messages.some((m) => m.goOn)).toBe(false);
    expect(await answerChoice(caller, held.id, { answer: old })).toMatchObject({
      ok: true,
      value: { messages: [] },
    });
    expect((await loadRun(visitor, held.id))!.run).toMatchObject({
      asking: pending.asking,
      waiting: text,
    });
    expect(state.connect).not.toHaveBeenCalled();
    expect(state.runModel).not.toHaveBeenCalled();
    expect(state.papRequest).not.toHaveBeenCalled();
  });

  it("finishes secondary sign-in without replaying a multi-company request superseded through chat", async () => {
    configureBackend(copyingBackend());
    const signInState = "state_corrected_login";
    const cookies = makeCookies(signInState);
    const visitor = visitorOf(cookies)!;
    const caller: Caller = {
      authentic: true,
      localDev: true,
      origin: "http://localhost:3000",
      ip: "127.0.0.1",
      user: () => visitor,
      signIns: { holds: () => false, bind: () => {}, release: () => {} },
    };
    const held = await createRun(visitor, COMPANY);
    const at = connected(COMPANY, "Market");
    const primary = connected("https://bank.example", "Bank");
    held.run.connections = [at, primary];
    const asked = "Compare my balances as of Tuesday";
    recordTurn(held.run, primary, asked, "Sign in first", {
      turn: held.run.connections,
    });
    keepRequest(
      held.run,
      at,
      asked,
      { access: "read", scopes: ["orders:read"] },
      true,
    );
    const resumeId = at.resume!.resumeId!;
    held.run.asking = { signin: { company: COMPANY, access: "read" } };
    at.auth = {
      state: signInState,
      verifier: "test-verifier",
      issuer: COMPANY,
      scopes: "orders:read",
      expires: Date.now() + 60_000,
    };
    expect(await releaseRun(visitor, held)).toBe(true);

    const text = "En fait, mercredi";
    expect(
      await sendMessage(caller, held.id, {
        text,
        model: { provider: "anthropic" },
      }),
    ).toMatchObject({ ok: true });
    expect(state.connect).toHaveBeenCalledTimes(2);
    expect(state.runModel).toHaveBeenCalledOnce();
    const corrected = (await loadRun(visitor, held.id))!.run;
    expect(corrected.history.at(-2)).toMatchObject({
      content: text,
      using: [COMPANY, primary.url],
    });
    expect(corrected.connections[0]?.auth?.state).toBe(signInState);
    expect(corrected.connections[0]?.resume).toBeUndefined();

    const response = await signInCallback(
      callbackRequest(signInState),
      cookies,
    );
    expect(response.headers.get("Location")).toBe("/playground/sign-in/done");
    const stored = (await loadRun(visitor, held.id))!.run;
    expect(stored.connections[0]?.accountToken).toBe("new_refresh");
    const view = await getConversation(caller, held.id);
    if (!view.ok) throw new Error("Expected a readable conversation");
    expect(view.value.messages.some((message) => message.goOn)).toBe(false);
    expect(
      await answerChoice(caller, held.id, {
        answer: { resume: COMPANY, resumeId },
      }),
    ).toMatchObject({ ok: true });
    expect(state.connect).toHaveBeenCalledTimes(2);
    expect(state.runModel).toHaveBeenCalledOnce();
  });

  it("finishes revoking the replaced refresh token before it answers", async () => {
    const store = copyingBackend();
    configureBackend(store);
    const cookies = makeCookies("state_revoke_wait");
    const visitor = visitorOf(cookies)!;
    const held = await createRun(visitor, COMPANY);
    const conn = held.run.connections[0]!;
    conn.accountToken = "old_refresh";
    conn.auth = {
      state: "state_revoke_wait",
      verifier: "verifier_1",
      issuer: COMPANY,
      scopes: "orders:read",
      expires: Date.now() + 60_000,
    };
    await releaseRun(visitor, held);

    // On Workers, work still pending after the response may never run.
    let revoked = false;
    state.revokeRefreshToken.mockImplementationOnce(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      revoked = true;
    });

    const response = await signInCallback(
      callbackRequest("state_revoke_wait"),
      cookies,
    );

    expect(response.status).toBe(303);
    expect(revoked).toBe(true);
  });
});
