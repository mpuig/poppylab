import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  protocolRequest: vi.fn(),
  revokeRefreshToken: vi.fn(async () => undefined),
  papRequest: vi.fn(),
  probeSession: vi.fn(async () => "unknown"),
  connect: vi.fn(async () => ({})),
  askModel: vi.fn(async (_provider: string, question: { system: string }) =>
    question.system.startsWith("You read one message a user typed to")
      ? JSON.stringify({ language: "fr", kind: "request", follows_on: true })
      : "unsure",
  ),
  runModel: vi.fn(async () => "Noted."),
}));

vi.mock("@poppy-lab/pap-client", async (original) => ({
  ...(await original<typeof import("@poppy-lab/pap-client")>()),
  assertion: async () => "assertion_test",
  proof: async () => "proof_test",
  protocolRequest: state.protocolRequest,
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
  }),
  usesDpop: () => false,
  newSession: (connection: { sessionId?: string }) => {
    connection.sessionId = "sid_new";
  },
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

import { answerChoice, getConversation, sendMessage } from "./api";
import { keepRequest } from "./chat-questions";
import { connected } from "./company-fixture";
import { recordTurn } from "./transcript";
import type { Caller } from "./web";
import {
  configureBackend,
  createRun,
  memoryBackend,
  loadRun,
  releaseRun,
  visitorOf,
  type Backend,
} from "./runs";
import { signInCallback } from "./sign-in-callback";
import type { CookieStore } from "./web";

const COMPANY = "https://food.papsandbox.com";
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

describe("signInCallback persistence failure handling", () => {
  beforeEach(() => {
    vi.stubEnv("NODE_ENV", "development");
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
    vi.unstubAllEnvs();
    configureBackend(memoryBackend());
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
