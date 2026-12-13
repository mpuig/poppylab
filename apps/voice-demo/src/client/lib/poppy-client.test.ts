import { eventsBetween } from "@poppy-lab/pap-agent/api-events";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  AgentEvent,
  AgentMessage,
  CompanyState,
  ConversationState,
  Proposal,
  SessionTokens,
} from "../../shared/types.ts";
import { applyAgentEvent, PoppyExternalClient } from "./poppy-client.ts";
import {
  readVoiceSession,
  removeVoiceSession,
  saveVoiceSession,
  VOICE_SESSION_STORAGE_KEY,
} from "./voice-session.ts";

const company = (name: string): CompanyState => ({
  origin: `https://${name}.example`,
  name,
  url: `https://${name}.example/`,
  signedIn: false,
  signingIn: false,
  consentVersion: 0,
  accessLost: false,
  direct: { open: false, invitation: null },
});
const alpha = company("alpha");
const beta = company("beta");
const ref = ({ origin, name }: CompanyState) => ({ origin, name });
const proposal = (
  id: string,
  owner: CompanyState,
  state: Proposal["state"],
): Proposal => ({
  id,
  company: ref(owner),
  revision: "r1",
  terms: {},
  state,
  expiresAt: "2030-01-01T00:00:00.000Z",
  spoken: id,
});
const state = (fields: Partial<ConversationState> = {}): ConversationState => ({
  id: "conversation",
  active: true,
  companies: [alpha, beta],
  removed: [],
  messages: [],
  proposals: [],
  ...fields,
});

function replay(
  initial: ConversationState,
  ...readings: ConversationState[]
): AgentEvent[] {
  const opening: AgentEvent = { type: "state", state: initial };
  let reduced = applyAgentEvent(null, opening);
  let previous = initial;
  const events: AgentEvent[] = [];
  for (const reading of readings) {
    const emitted = eventsBetween(previous, reading, { since: 0 });
    for (const event of emitted) {
      reduced = applyAgentEvent(
        reduced,
        JSON.parse(JSON.stringify(event)) as AgentEvent,
      );
    }
    expect(reduced).toEqual(reading);
    previous = reading;
    events.push(...emitted);
  }
  return events;
}

// The wire tests use the producer, not separately maintained client fixtures
// for its delta payloads, and assert the producer didn't mask a delta by reset.
describe("applyAgentEvent", () => {
  it("splices a changed question at a nonzero index, then appends identical messages", () => {
    const repeated: AgentMessage = { from: "user", text: "Yes" };
    const question: AgentMessage = { from: "agent", text: "Continue?" };
    const before = state({
      messages: [
        repeated,
        {
          ...question,
          choices: [{ label: "Yes", answer: { message: "Yes" } }],
        },
      ],
    });
    const after = state({ messages: [repeated, question, repeated, repeated] });
    expect(replay(before, after)).toEqual([
      {
        type: "messages.changed",
        start: 1,
        deleteCount: 1,
        messages: [question],
      },
      { type: "message", message: repeated },
      { type: "message", message: repeated },
    ]);
  });

  it("deletes trimmed messages even when the splice inserts nothing", () => {
    const first: AgentMessage = { from: "user", text: "hello" };
    const last: AgentMessage = { from: "agent", text: "welcome" };
    expect(
      replay(state({ messages: [first, last] }), state({ messages: [last] })),
    ).toEqual([
      { type: "messages.changed", start: 0, deleteCount: 1, messages: [] },
    ]);
  });

  it("drops removed company proposals except uncertain approvals and clears removed entries on reconnection when empty", () => {
    const lost = proposal("lost", alpha, "proposed");
    const retained = proposal("retained", alpha, "uncertain");
    const other = proposal("other", beta, "proposed");
    const before = state({ proposals: [lost, retained, other] });
    const removed = state({
      companies: [beta],
      removed: [ref(alpha)],
      proposals: [other, retained],
    });
    const reconnectedWithApproval = state({
      ...removed,
      companies: [beta, alpha],
    });
    expect(replay(before, removed, reconnectedWithApproval)).toEqual([
      { type: "company.removed", company: ref(alpha) },
      { type: "company.added", company: alpha },
    ]);

    const removedWithoutApproval = state({ ...removed, proposals: [other] });
    const reconnected = state({ companies: [beta, alpha], proposals: [other] });
    expect(
      replay(
        state({ proposals: [lost, other] }),
        removedWithoutApproval,
        reconnected,
      ),
    ).toEqual([
      { type: "company.removed", company: ref(alpha) },
      { type: "company.added", company: alpha },
    ]);
  });

  it("inserts a new proposal in company order, before another company's existing proposal", () => {
    const created = proposal("created", alpha, "proposed");
    const other = proposal("other", beta, "proposed");
    expect(
      replay(
        state({ proposals: [other] }),
        state({ proposals: [created, other] }),
      ),
    ).toEqual([{ type: "proposal.created", proposal: created }]);
  });
});

const tokens = (id: string): SessionTokens => ({
  session: id,
  accessToken: `${id}-access`,
  accessTokenExpiresAt: Date.now() + 300_000,
  refreshToken: `${id}-refresh`,
  refreshTokenExpiresAt: Date.now() + 600_000,
});

function deferredResponse() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>((done) => {
    resolve = done;
  });
  return { resolve, promise };
}

afterEach(() => vi.unstubAllGlobals());

describe("PoppyExternalClient.refreshTokens", () => {
  it.each([true, false])(
    "ignores an old refresh (successful: %s) without losing the replacement's single flight",
    async (succeeded) => {
      const oldResponse = deferredResponse();
      const newResponse = deferredResponse();
      const fetch = vi
        .fn()
        .mockReturnValueOnce(oldResponse.promise)
        .mockReturnValueOnce(newResponse.promise);
      vi.stubGlobal("fetch", fetch);
      const onTokens = vi.fn();
      const client = new PoppyExternalClient("https://poppy.example", onTokens);
      client.setTokens(tokens("old"));
      const oldRefresh = client.refreshTokens();
      const rejected = expect(oldRefresh).rejects.toMatchObject({
        code: "session_changed",
      });

      const replacement = tokens("new");
      client.setTokens(replacement);
      const newRefresh = client.refreshTokens();
      oldResponse.resolve(
        succeeded
          ? Response.json(tokens("stale-result"))
          : Response.json({ code: "session_revoked" }, { status: 401 }),
      );
      await rejected;
      expect(client.getTokens()).toBe(replacement);
      expect(onTokens).toHaveBeenCalledTimes(2);

      const sameFlight = client.refreshTokens();
      expect(fetch).toHaveBeenCalledTimes(2);
      const refreshed = { ...replacement, refreshToken: "rotated" };
      newResponse.resolve(Response.json(refreshed));
      await expect(newRefresh).resolves.toEqual(refreshed);
      await expect(sameFlight).resolves.toEqual(refreshed);
      expect(client.getTokens()).toEqual(refreshed);
    },
  );
});

const target = "https://poppy.example";

function sharedSessionFixture(initial: SessionTokens, withLocks = true) {
  const data = new Map<string, string>();
  const local = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
  };
  // Model Web Locks queuing by name and holding the lock until the callback settles.
  const queues = new Map<string, Promise<unknown>>();
  const request = vi.fn((name: string, run: () => unknown) => {
    const pending = (queues.get(name) ?? Promise.resolve()).then(run);
    queues.set(
      name,
      pending.catch(() => {}),
    );
    return pending;
  });
  vi.stubGlobal("navigator", withLocks ? { locks: { request } } : {});
  const storage = { local: () => local, session: () => local };
  saveVoiceSession(storage, target, initial);
  return {
    storage,
    request,
    saved: () => readVoiceSession(storage),
    tab: () => new PoppyExternalClient(target, undefined, { ...storage }),
  };
}

const account = { id: "account", passkeys: [] };
const expiredAccess = () => ({ ...tokens("shared"), accessTokenExpiresAt: 0 });
const rotated = () => ({
  ...tokens("shared"),
  accessToken: "new-access",
  refreshToken: "new-refresh",
});

it("PoppyExternalClient publishes one shared rotation before either restore verifies the account", async () => {
  const initial = expiredAccess();
  const next = rotated();
  const { tab, saved, request } = sharedSessionFixture(initial);
  const response = deferredResponse();
  const refresh = vi.fn(() => response.promise);
  const verify = vi.fn((_headers: HeadersInit | undefined) =>
    Response.json(account),
  );
  vi.stubGlobal("fetch", (url: string, init: RequestInit) =>
    url.endsWith("/refresh") ? refresh() : verify(init.headers),
  );
  const a = tab();
  const b = tab();
  const first = a.restoreSession(initial);
  const second = b.restoreSession(initial);
  await vi.waitFor(() => expect(refresh).toHaveBeenCalledOnce());
  expect(verify).not.toHaveBeenCalled();
  response.resolve(Response.json(next));
  await expect(Promise.all([first, second])).resolves.toEqual([
    account,
    account,
  ]);
  expect(refresh).toHaveBeenCalledOnce();
  expect(request.mock.calls.map(([name]) => name)).toEqual([
    VOICE_SESSION_STORAGE_KEY,
    VOICE_SESSION_STORAGE_KEY,
  ]);
  expect(verify.mock.calls).toEqual([
    [expect.objectContaining({ authorization: "Bearer new-access" })],
    [expect.objectContaining({ authorization: "Bearer new-access" })],
  ]);
  expect(saved()).toEqual({ target, tokens: next });
});

it.each([
  "refresh-503",
  "refresh-network",
  "account-503",
  "account-network",
  "account-after-rotation",
  "unexpected-401",
])(
  "PoppyExternalClient leaves credentials available to a later restore after %s",
  async (scenario) => {
    const initial =
      scenario.startsWith("refresh") || scenario === "account-after-rotation"
        ? expiredAccess()
        : tokens("shared");
    const next = rotated();
    const { tab, saved } = sharedSessionFixture(initial);
    let failing = true;
    vi.stubGlobal("fetch", async (url: string) => {
      const refreshing = url.endsWith("/refresh");
      if (failing && refreshing === scenario.startsWith("refresh")) {
        if (scenario.endsWith("network")) throw new TypeError("Offline");
        return new Response(null, {
          status: scenario === "unexpected-401" ? 401 : 503,
        });
      }
      return Response.json(refreshing ? next : account);
    });
    await expect(tab().restoreSession(initial)).rejects.toThrow();
    expect(saved()?.tokens).toEqual(
      scenario === "account-after-rotation" ? next : initial,
    );
    failing = false;
    await expect(tab().restoreSession(initial)).resolves.toEqual(account);
  },
);

it.each(["session_revoked", "invalid_token", "expired"])(
  "PoppyExternalClient clears the bound session on definitive refresh failure: %s",
  async (code) => {
    const initial = {
      ...expiredAccess(),
      ...(code === "expired" ? { refreshTokenExpiresAt: 0 } : {}),
    };
    const { tab, saved } = sharedSessionFixture(initial);
    const fetch = vi.fn(() => Response.json({ code }, { status: 401 }));
    vi.stubGlobal("fetch", fetch);
    await expect(tab().restoreSession(initial)).rejects.toMatchObject({
      status: 401,
    });
    expect(saved()).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(code === "expired" ? 0 : 1);
  },
);

it.each(["logout", "account", "target"])(
  "PoppyExternalClient does not revive or overwrite a shared binding after %s",
  async (change) => {
    const initial = expiredAccess();
    const { tab, saved, storage } = sharedSessionFixture(initial);
    const response = deferredResponse();
    const fetch = vi.fn(() => response.promise);
    vi.stubGlobal("fetch", fetch);
    const first = tab().restoreSession(initial);
    const rejected = expect(first).rejects.toMatchObject({
      code: "session_changed",
    });
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
    const replacement = {
      target: change === "target" ? "https://other.example" : target,
      tokens: change === "target" ? rotated() : tokens("other"),
    };
    if (change === "logout")
      removeVoiceSession(storage, { target, tokens: initial });
    else saveVoiceSession(storage, replacement.target, replacement.tokens);
    response.resolve(Response.json(rotated()));
    await rejected;
    expect(saved()).toEqual(change === "logout" ? null : replacement);
  },
);

it("PoppyExternalClient does not clear a newer verified login when a stale sign-out finishes", async () => {
  const initial = tokens("shared");
  const { tab, saved } = sharedSessionFixture(initial);
  const response = deferredResponse();
  const signOut = vi.fn(() => response.promise);
  vi.stubGlobal("fetch", (url: string) =>
    url.endsWith("/sign-out") ? signOut() : Response.json(account),
  );
  const a = tab();
  const other = tab();
  await Promise.all([a.restoreSession(initial), other.restoreSession(initial)]);
  const logout = a.signOut();
  await vi.waitFor(() => expect(signOut).toHaveBeenCalledOnce());
  expect(saved()).toBeNull();
  other.syncSharedSession();
  expect(other.getTokens()).toBeNull();
  const b = tab();
  const replacement = tokens("replacement");
  await b.connectTokens(replacement);
  await b.rememberVerifiedSession(null, () => true);
  response.resolve(Response.json({ code: "session_revoked" }, { status: 401 }));
  await logout;
  expect(saved()).toEqual({ target, tokens: replacement });
});

it("PoppyExternalClient refuses to replay a shared refresh token without Web Locks", async () => {
  const initial = expiredAccess();
  const { tab, saved } = sharedSessionFixture(initial, false);
  const fetch = vi.fn(() => Response.json(account));
  vi.stubGlobal("fetch", fetch);
  await expect(tab().restoreSession(initial)).rejects.toMatchObject({
    code: "refresh_coordination_unavailable",
  });
  expect(fetch).not.toHaveBeenCalled();
  const fresh = tab();
  await expect(fresh.connectTokens(tokens("private"))).resolves.toEqual(
    account,
  );
  await fresh.rememberVerifiedSession(saved(), () => true);
  expect(saved()).toEqual({ target, tokens: initial });
});

it("PoppyExternalClient discards the spent shared record if publishing its replacement fails", async () => {
  const initial = expiredAccess();
  const next = rotated();
  const { tab, saved, storage } = sharedSessionFixture(initial);
  vi.spyOn(storage.local(), "setItem").mockImplementation(() => {
    throw new Error("Storage quota exceeded");
  });
  const refresh = vi.fn(() => Response.json(next));
  vi.stubGlobal("fetch", (url: string) =>
    url.endsWith("/refresh") ? refresh() : Response.json(account),
  );
  const a = tab();
  await expect(a.restoreSession(initial)).resolves.toEqual(account);
  expect(a.getTokens()).toEqual(next);
  expect(saved()).toBeNull();
  await expect(tab().restoreSession(initial)).rejects.toMatchObject({
    code: "not_signed_in",
  });
  expect(refresh).toHaveBeenCalledOnce();
});

it("PoppyExternalClient retains the session when an SSE invalid_token refresh gets a 503", async () => {
  const initial = tokens("shared");
  const { tab, saved } = sharedSessionFixture(initial);
  const refresh = vi.fn(() => new Response(null, { status: 503 }));
  vi.stubGlobal("fetch", (url: string) => {
    if (url.endsWith("/refresh")) return refresh();
    if (url.endsWith("/events")) {
      return new Response(
        'data: {"type":"session.ended","code":"invalid_token"}\n\n',
        {
          headers: { "content-type": "text/event-stream" },
        },
      );
    }
    return Response.json(account);
  });
  const client = tab();
  await client.restoreSession(initial);
  const unsubscribe = client.subscribeConversationEvents(
    "conversation",
    vi.fn(),
  );
  try {
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledOnce());
    expect(client.getTokens()).toEqual(initial);
    expect(saved()).toEqual({ target, tokens: initial });
  } finally {
    unsubscribe();
  }
});
