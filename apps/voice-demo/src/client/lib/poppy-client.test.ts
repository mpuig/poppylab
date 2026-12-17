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

      await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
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
      await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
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
  const request = vi.fn(
    (
      name: string,
      options: LockOptions | (() => unknown),
      callback?: () => unknown,
    ) => {
      const run =
        typeof options === "function"
          ? options
          : () => {
              options.signal?.throwIfAborted();
              return callback!();
            };
      const pending = (queues.get(name) ?? Promise.resolve()).then(run);
      queues.set(
        name,
        pending.catch(() => {}),
      );
      return pending;
    },
  );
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

function eventResponse(...events: AgentEvent[]): Response {
  return new Response(events.map(eventFrame).join(""), {
    headers: { "content-type": "text/event-stream" },
  });
}

function eventFrame(event: AgentEvent): string {
  return `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
}

function openEventResponse(...events: AgentEvent[]) {
  const cancel = vi.fn();
  let enqueueText!: (text: string) => void;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      enqueueText = (text) => {
        controller.enqueue(new TextEncoder().encode(text));
      };
      enqueueText(events.map(eventFrame).join(""));
    },
    cancel,
  });
  return {
    response: new Response(body),
    cancel,
    enqueue: (event: AgentEvent) => enqueueText(eventFrame(event)),
    enqueueText,
  };
}

const opening: AgentEvent = { type: "state", state: state() };
const delta: AgentEvent = {
  type: "message",
  message: { from: "user", text: "Next" },
};

describe("PoppyExternalClient.subscribeConversationEvents", () => {
  function subscribe(fetch: ReturnType<typeof vi.fn>, signal?: AbortSignal) {
    vi.stubGlobal("fetch", fetch);
    const client = new PoppyExternalClient(target);
    client.setTokens(tokens("old"));
    const onEvent = vi.fn();
    const onUnavailable = vi.fn();
    const unsubscribe = client.subscribeConversationEvents(
      "conversation",
      onEvent,
      signal,
      onUnavailable,
    );
    return { client, onEvent, onUnavailable, unsubscribe };
  }

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it.each<AgentEvent>([
    { type: "state", state: state({ active: false }) },
    { type: "conversation.ended", keptUntil: 50_000 },
  ])(
    "delivers $type once and cancels without waiting for EOF",
    async (terminal) => {
      vi.useFakeTimers();
      const prefix = terminal.type === "conversation.ended" ? [opening] : [];
      const { response, cancel } = openEventResponse(
        ...prefix,
        terminal,
        delta,
      );
      const fetch = vi.fn(() => response);
      const { onEvent } = subscribe(fetch);
      await vi.advanceTimersByTimeAsync(120_000);
      expect(fetch).toHaveBeenCalledOnce();
      expect(onEvent.mock.calls).toEqual(
        [...prefix, terminal].map((event) => [event]),
      );
      expect(cancel).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it.each([404, 410])(
    "reports HTTP %i on reconnect without clearing the session or retrying",
    async (status) => {
      vi.useFakeTimers();
      const fetch = vi
        .fn()
        .mockReturnValueOnce(eventResponse(opening))
        .mockReturnValueOnce(new Response(null, { status }));
      const { client, onEvent, onUnavailable } = subscribe(fetch);
      const initialTokens = client.getTokens();
      await vi.advanceTimersByTimeAsync(120_000);
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(onEvent.mock.calls).toEqual([[opening]]);
      expect(onUnavailable).toHaveBeenCalledOnce();
      expect(client.getTokens()).toBe(initialTokens);
    },
  );

  it("ignores a late missing response for an aborted conversation", async () => {
    vi.useFakeTimers();
    const parent = new AbortController();
    const late = deferredResponse();
    const fetch = vi
      .fn()
      .mockReturnValueOnce(eventResponse(opening))
      .mockReturnValueOnce(late.promise);
    const { onUnavailable } = subscribe(fetch, parent.signal);
    await vi.advanceTimersByTimeAsync(2500);
    expect(fetch).toHaveBeenCalledTimes(2);
    parent.abort();
    late.resolve(new Response(null, { status: 404 }));
    await vi.advanceTimersByTimeAsync(120_000);
    expect(onUnavailable).not.toHaveBeenCalled();
  });

  it.each([
    [
      "foreign opening state",
      eventFrame({ type: "state", state: state({ id: "other" }) }),
    ],
    [
      "foreign terminal state",
      eventFrame({
        type: "state",
        state: state({ id: "other", active: false }),
      }),
    ],
    ["invalid JSON", "event: state\ndata: {\n\n"],
    [
      "mismatched terminal payload",
      'event: state\ndata: {"type":"conversation.ended"}\n\n',
    ],
    [
      "explicit message event with a terminal payload",
      'event: message\ndata: {"type":"conversation.ended"}\n\n',
    ],
    [
      "missing messages",
      'data: {"type":"state","state":{"id":"conversation","active":true,"companies":[],"removed":[],"proposals":[]}}\n\n',
    ],
    ["leading delta", eventFrame(delta)],
    ["leading terminal delta", eventFrame({ type: "conversation.ended" })],
    [
      "leading replacement",
      eventFrame({ type: "messages.replaced", state: state() }),
    ],
  ])(
    "rejects a %s on reconnect and resumes only from a new snapshot",
    async (_case, badFrame) => {
      vi.useFakeTimers();
      const recovered = {
        type: "state" as const,
        state: state({ messages: [{ from: "agent", text: "Recovered" }] }),
      };
      const fetch = vi
        .fn()
        .mockReturnValueOnce(eventResponse(opening))
        .mockReturnValueOnce(
          new Response(
            badFrame +
              eventFrame(delta) +
              eventFrame({ type: "conversation.ended" }),
          ),
        )
        .mockReturnValueOnce(openEventResponse(recovered, delta).response);
      const { onEvent, onUnavailable, unsubscribe } = subscribe(fetch);
      await vi.advanceTimersByTimeAsync(2500);
      expect(onEvent.mock.calls).toEqual([[opening]]);
      await vi.advanceTimersByTimeAsync(2500);
      expect(fetch).toHaveBeenCalledTimes(3);
      expect(onEvent.mock.calls).toEqual([[opening], [recovered], [delta]]);
      expect(onUnavailable).not.toHaveBeenCalled();
      unsubscribe();
    },
  );

  it("rejects a foreign replacement and drops the deltas that follow it", async () => {
    vi.useFakeTimers();
    const fetch = vi
      .fn()
      .mockReturnValueOnce(
        eventResponse(
          opening,
          {
            type: "messages.replaced",
            state: state({ id: "other", active: false }),
          },
          delta,
        ),
      )
      .mockReturnValueOnce(openEventResponse(opening).response);
    const { onEvent, unsubscribe } = subscribe(fetch);
    await vi.advanceTimersByTimeAsync(2500);
    expect(onEvent.mock.calls).toEqual([[opening], [opening]]);
    unsubscribe();
  });

  it.each([
    { type: "message" },
    {
      type: "message",
      message: { from: "agent", text: "Bad trace", trace: [null] },
    },
    { type: "messages.changed", start: -1, deleteCount: 0, messages: [] },
    { type: "messages.changed", start: 0.5, deleteCount: 0, messages: [] },
    { type: "messages.changed", start: 2, deleteCount: 0, messages: [] },
    { type: "messages.changed", start: 1, deleteCount: 1, messages: [] },
    { type: "messages.changed", start: 0, deleteCount: 1, messages: [null] },
    {
      type: "proposal.created",
      proposal: { ...proposal("a", alpha, "proposed"), spoken: undefined },
    },
    {
      type: "proposal.updated",
      proposal: { ...proposal("a", alpha, "proposed"), state: "unknown" },
    },
    { type: "proposal.expired" },
    { type: "proposal.replaced" },
    { type: "company.added", company: { ...alpha, direct: null } },
    { type: "company.updated", company: ref(alpha) },
    { type: "company.removed", company: { origin: alpha.origin } },
    {
      type: "signin.completed",
      company: { ...ref(alpha), origin: "not an origin" },
    },
    { type: "signin.failed" },
    { type: "signout", company: null },
    { type: "access.lost" },
    { type: "conversation.ended", keptUntil: "tomorrow" },
    { type: "session.ended", code: "unknown" },
    { type: "unknown" },
  ])("restarts from a fresh base after malformed $type ($#)", async (bad) => {
    vi.useFakeTimers();
    const stream = openEventResponse(opening, delta);
    stream.enqueueText(`data: ${JSON.stringify(bad)}\n\n`);
    stream.enqueue({ type: "conversation.ended" });
    const replacement = openEventResponse(opening, delta);
    const fetch = vi
      .fn()
      .mockReturnValueOnce(stream.response)
      .mockReturnValueOnce(replacement.response);
    const { onEvent, unsubscribe } = subscribe(fetch);
    await vi.advanceTimersByTimeAsync(2500);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(onEvent.mock.calls).toEqual([
      [opening],
      [delta],
      [opening],
      [delta],
    ]);
    expect(stream.cancel).toHaveBeenCalledOnce();
    unsubscribe();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(replacement.cancel).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("uses the latest streamed message count for valid splices and drops an old bound", async () => {
    vi.useFakeTimers();
    const cut: AgentEvent = {
      type: "messages.changed",
      start: 0,
      deleteCount: 1,
      messages: [],
    };
    const stream = openEventResponse(opening, delta, cut, cut);
    const fetch = vi
      .fn()
      .mockReturnValueOnce(stream.response)
      .mockReturnValueOnce(openEventResponse(opening).response);
    const { onEvent, unsubscribe } = subscribe(fetch);
    await vi.advanceTimersByTimeAsync(2500);
    expect(onEvent.mock.calls).toEqual([[opening], [delta], [cut], [opening]]);
    unsubscribe();
  });

  it("counts keepalive comments, then cancels an idle stream and reconnects", async () => {
    vi.useFakeTimers();
    const stream = openEventResponse(opening);
    const replacement = openEventResponse(opening, delta);
    const fetch = vi
      .fn()
      .mockReturnValueOnce(stream.response)
      .mockReturnValueOnce(replacement.response);
    const parent = new AbortController();
    const { onEvent } = subscribe(fetch, parent.signal);
    for (let i = 0; i < 3; i++) {
      await vi.advanceTimersByTimeAsync(10_000);
      stream.enqueueText(": keep-alive\r\n\r\n");
    }
    expect(stream.cancel).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledOnce();
    expect(onEvent.mock.calls).toEqual([[opening]]);
    await vi.advanceTimersByTimeAsync(17_500);
    expect(stream.cancel).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(onEvent.mock.calls).toEqual([[opening], [opening], [delta]]);
    parent.abort();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(replacement.cancel).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("reconnects while headers are stalled and cancels a late old response", async () => {
    vi.useFakeTimers();
    const late = deferredResponse();
    const stale = openEventResponse({
      type: "state",
      state: state({ active: false }),
    });
    const replacement = openEventResponse(opening, delta);
    const fetch = vi
      .fn()
      .mockReturnValueOnce(late.promise)
      .mockReturnValueOnce(replacement.response);
    const { client, onEvent } = subscribe(fetch);
    await vi.advanceTimersByTimeAsync(17_500);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(onEvent.mock.calls).toEqual([[opening], [delta]]);
    late.resolve(stale.response);
    await vi.advanceTimersByTimeAsync(0);
    expect(stale.cancel).toHaveBeenCalledOnce();
    expect(onEvent.mock.calls).toEqual([[opening], [delta]]);
    client.setTokens(tokens("replacement"));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(replacement.cancel).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(["seconds", "HTTP-date"])(
    "honors 429 Retry-After in %s and reconnects with a new state",
    async (format) => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2030-01-01T00:00:00Z"));
      const retryAfter =
        format === "seconds"
          ? "60"
          : new Date(Date.now() + 60_000).toUTCString();
      const fetch = vi
        .fn()
        .mockReturnValueOnce(
          new Response(null, {
            status: 429,
            headers: { "Retry-After": retryAfter },
          }),
        )
        .mockReturnValueOnce(openEventResponse(opening, delta).response);
      const { onEvent, unsubscribe } = subscribe(fetch);
      await vi.advanceTimersByTimeAsync(59_999);
      expect(fetch).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(1);
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(onEvent.mock.calls).toEqual([[opening], [delta]]);
      unsubscribe();
    },
  );

  it("backs off with jitter across transient failures and caps the delay", async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    const fetch = vi
      .fn(() => new Response(null, { status: 503 }))
      .mockRejectedValueOnce(new TypeError("Offline"))
      .mockReturnValueOnce(
        new Response(null, {
          status: 429,
          headers: { "Retry-After": "invalid" },
        }),
      )
      .mockReturnValueOnce(eventResponse())
      .mockReturnValueOnce(
        new Response(
          new ReadableStream({
            pull() {
              throw new TypeError("Stream disconnected");
            },
          }),
        ),
      );
    const { unsubscribe } = subscribe(fetch);
    for (const [i, wait] of [
      1875, 3750, 7500, 15_000, 22_500, 22_500,
    ].entries()) {
      await vi.advanceTimersByTimeAsync(wait - 1);
      expect(fetch).toHaveBeenCalledTimes(i + 1);
      await vi.advanceTimersByTimeAsync(1);
      expect(fetch).toHaveBeenCalledTimes(i + 2);
    }
    unsubscribe();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetch).toHaveBeenCalledTimes(7);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("resets backoff after healthy EOF and reduces the next connection from a fresh state", async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    const restarted: AgentEvent = {
      type: "state",
      state: state({ messages: [{ from: "agent", text: "New snapshot" }] }),
    };
    const fetch = vi
      .fn()
      .mockReturnValueOnce(new Response(null, { status: 503 }))
      .mockReturnValueOnce(new Response(null, { status: 503 }))
      .mockReturnValueOnce(eventResponse(opening, delta))
      .mockReturnValueOnce(new Response(null, { status: 503 }))
      .mockReturnValueOnce(openEventResponse(restarted, delta).response);
    const { onEvent, unsubscribe } = subscribe(fetch);
    await vi.advanceTimersByTimeAsync(1875 + 3750);
    expect(onEvent.mock.calls).toEqual([[opening], [delta]]);
    await vi.advanceTimersByTimeAsync(2499);
    expect(fetch).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetch).toHaveBeenCalledTimes(4);
    await vi.advanceTimersByTimeAsync(1875);
    expect(onEvent.mock.calls).toEqual([
      [opening],
      [delta],
      [restarted],
      [delta],
    ]);
    unsubscribe();
  });

  it.each(["SSE invalid_token", "HTTP invalid_token"])(
    "reconnects with rotated credentials after %s",
    async (mode) => {
      vi.useFakeTimers();
      const next = rotated();
      const fetch = vi
        .fn<(url: string, init: RequestInit) => Response>()
        .mockReturnValueOnce(
          mode.startsWith("SSE")
            ? openEventResponse(
                opening,
                { type: "session.ended", code: "invalid_token" },
                delta,
              ).response
            : Response.json({ code: "invalid_token" }, { status: 401 }),
        )
        .mockReturnValueOnce(Response.json({ ...next, session: "old" }))
        .mockReturnValueOnce(openEventResponse(opening, delta).response);
      const { client, onEvent, unsubscribe } = subscribe(fetch);
      await vi.advanceTimersByTimeAsync(2500);
      expect(fetch.mock.calls.map(([url]) => url.split("/").at(-1))).toEqual([
        "events",
        "refresh",
        "events",
      ]);
      expect(fetch.mock.calls[2]?.[1].headers).toMatchObject({
        authorization: "Bearer new-access",
      });
      expect(client.getTokens()?.accessToken).toBe("new-access");
      expect(onEvent.mock.calls).toEqual(
        (mode.startsWith("SSE")
          ? [opening, opening, delta]
          : [opening, delta]
        ).map((event) => [event]),
      );
      unsubscribe();
    },
  );

  it.each(["SSE", "HTTP"])(
    "clears revoked credentials and does not reconnect after %s revocation",
    async (mode) => {
      vi.useFakeTimers();
      const stream = openEventResponse(
        { type: "session.ended", code: "session_revoked" },
        delta,
      );
      const fetch = vi.fn(() =>
        mode === "SSE"
          ? stream.response
          : Response.json({ code: "session_revoked" }, { status: 401 }),
      );
      const { client, onEvent } = subscribe(fetch);
      await vi.advanceTimersByTimeAsync(120_000);
      expect(client.getTokens()).toBeNull();
      expect(fetch).toHaveBeenCalledOnce();
      expect(onEvent).not.toHaveBeenCalled();
      if (mode === "SSE") expect(stream.cancel).toHaveBeenCalledOnce();
    },
  );

  it.each(["unsubscribe", "credential change"])(
    "aborts a live connection and drops queued events on %s",
    async (stop) => {
      vi.useFakeTimers();
      const stream = openEventResponse(opening);
      const fetch = vi.fn(
        (_url: string, _init: RequestInit) => stream.response,
      );
      const { client, onEvent, unsubscribe } = subscribe(fetch);
      await vi.advanceTimersByTimeAsync(0);
      expect(onEvent.mock.calls).toEqual([[opening]]);
      stream.enqueue(delta);
      if (stop === "unsubscribe") unsubscribe();
      else client.setTokens(tokens("replacement"));
      await vi.advanceTimersByTimeAsync(120_000);
      expect(fetch).toHaveBeenCalledOnce();
      expect(fetch.mock.calls[0]?.[1].signal?.aborted).toBe(true);
      expect(stream.cancel).toHaveBeenCalledOnce();
      expect(onEvent.mock.calls).toEqual([[opening]]);
    },
  );

  it("discards a response that arrives after replacing the credentials", async () => {
    vi.useFakeTimers();
    const late = deferredResponse();
    const fetch = vi.fn(() => late.promise);
    const stream = openEventResponse(opening);
    const { client, onEvent } = subscribe(fetch);
    await vi.advanceTimersByTimeAsync(0);
    client.setTokens(tokens("replacement"));
    late.resolve(stream.response);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(fetch).toHaveBeenCalledOnce();
    expect(stream.cancel).toHaveBeenCalledOnce();
    expect(onEvent).not.toHaveBeenCalled();
  });
});

it("ends a stuck refresh and never replays its possibly spent token", async () => {
  const initial = expiredAccess();
  const { tab, saved, request } = sharedSessionFixture(initial);
  const client = tab();
  const expires = new AbortController();
  const timer = vi
    .spyOn(AbortSignal, "timeout")
    .mockReturnValue(expires.signal);
  const refresh = vi.fn(() => new Promise<Response>(() => {}));
  vi.stubGlobal("fetch", refresh);
  try {
    const restore = client.restoreSession(initial);
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledOnce());
    expires.abort(new DOMException("Timed out", "TimeoutError"));
    await expect(restore).rejects.toBeDefined();
    await request(VOICE_SESSION_STORAGE_KEY, () => {});
    expect(saved()).toBeNull();
    expect(client.getTokens()).toBeNull();
    await expect(client.getConversation("next")).rejects.toBeDefined();
    expect(refresh).toHaveBeenCalledOnce();
  } finally {
    timer.mockRestore();
  }
}, 1500);

it("logs out both tabs before a refresh holding the web lock settles", async () => {
  const initial = expiredAccess();
  const { tab, saved } = sharedSessionFixture(initial);
  const pending = deferredResponse();
  const refresh = vi.fn(() => pending.promise);
  vi.stubGlobal("fetch", (url: string) =>
    url.endsWith("/refresh") ? refresh() : Response.json(account),
  );
  const a = tab();
  const b = tab();
  const restores = Promise.allSettled([
    a.restoreSession(initial),
    b.restoreSession(initial),
  ]);
  await vi.waitFor(() => expect(refresh).toHaveBeenCalledOnce());
  const logout = a.signOut();
  try {
    expect(saved()).toBeNull();
    b.syncSharedSession();
    expect(b.getTokens()).toBeNull();
  } finally {
    pending.resolve(Response.json(rotated()));
    await restores;
    await logout;
  }
  expect(saved()).toBeNull();
  expect(refresh).toHaveBeenCalledOnce();
});

it("commits a final turn frame without waiting for SSE EOF or repeating the POST", async () => {
  const result = {
    conversation: "conv",
    replaced: false,
    state: state({ id: "conv" }),
    messages: [],
  };
  const cancel = vi.fn();
  const response = new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(
          new TextEncoder().encode(
            `data: ${JSON.stringify({ type: "turn", result })}\n\n`,
          ),
        );
      },
      cancel,
    }),
    { headers: { "content-type": "text/event-stream" } },
  );
  const fetch = vi.fn(async () => response);
  vi.stubGlobal("fetch", fetch);
  const client = new PoppyExternalClient(target);
  client.setTokens(tokens("live"));
  const onEvent = vi.fn();
  await expect(
    client.sendMessageStream("conv", { text: "Read" }, onEvent),
  ).resolves.toEqual(result);
  expect(fetch).toHaveBeenCalledOnce();
  expect(onEvent).toHaveBeenCalledOnce();
  expect(cancel).toHaveBeenCalledOnce();
}, 500);

it("bounds best-effort revocation and refuses to restore a late write of the logged-out identity", async () => {
  const initial = tokens("shared");
  const { tab, saved, storage } = sharedSessionFixture(initial);
  const deadline = new AbortController();
  const timeout = vi
    .spyOn(AbortSignal, "timeout")
    .mockReturnValue(deadline.signal);
  const revoke = vi.fn<
    (signal: AbortSignal | null | undefined) => Promise<Response>
  >(() => new Promise<Response>(() => {}));
  vi.stubGlobal("fetch", (url: string, init: RequestInit) =>
    url.endsWith("/sign-out") ? revoke(init.signal) : Response.json(account),
  );
  try {
    const client = tab();
    await client.restoreSession(initial);
    const logout = client.signOut();
    await vi.waitFor(() =>
      expect(revoke).toHaveBeenCalledExactlyOnceWith(deadline.signal),
    );
    expect(timeout).toHaveBeenCalledExactlyOnceWith(10_000);
    // Simulate an older writer that passed its storage guard before logout.
    storage
      .local()
      .setItem(
        VOICE_SESSION_STORAGE_KEY,
        JSON.stringify({ target, tokens: rotated() }),
      );
    expect(saved()).toBeNull();
    await expect(tab().restoreSession(rotated())).rejects.toMatchObject({
      code: "not_signed_in",
    });
    deadline.abort(
      new DOMException("Revocation limit reached", "TimeoutError"),
    );
    await logout;
    expect(client.getTokens()).toBeNull();
  } finally {
    timeout.mockRestore();
  }
});

it.each([
  ["truncated JSON", () => new Response("{")],
  ["missing credential fields", () => Response.json({ session: "shared" })],
  ["wrong session", () => Response.json(tokens("other"))],
  ["reused refresh token", () => Response.json(expiredAccess())],
])(
  "never replays a spent refresh credential after %s",
  async (_case, malformed) => {
    const client = new PoppyExternalClient(target);
    client.setTokens(expiredAccess());
    const refresh = vi.fn(malformed);
    vi.stubGlobal("fetch", refresh);
    await expect(client.refreshTokens()).rejects.toMatchObject({ status: 502 });
    expect(client.getTokens()).toBeNull();
    await expect(client.refreshTokens()).rejects.toMatchObject({ status: 401 });
    expect(refresh).toHaveBeenCalledOnce();
  },
);

it("retires the shared spent credential before another tab acquires the refresh lock", async () => {
  const initial = expiredAccess();
  const { tab, saved } = sharedSessionFixture(initial);
  const response = deferredResponse();
  const refresh = vi.fn(() => response.promise);
  vi.stubGlobal("fetch", refresh);
  const a = tab();
  const b = tab();
  const results = Promise.allSettled([
    a.restoreSession(initial),
    b.restoreSession(initial),
  ]);
  await vi.waitFor(() => expect(refresh).toHaveBeenCalledOnce());
  response.resolve(new Response("{"));
  expect(await results).toEqual([
    { status: "rejected", reason: expect.objectContaining({ status: 502 }) },
    { status: "rejected", reason: expect.objectContaining({ status: 401 }) },
  ]);
  expect(saved()).toBeNull();
  expect(a.getTokens()).toBeNull();
  expect(b.getTokens()).toBeNull();
  expect(refresh).toHaveBeenCalledOnce();
});

it("leaves a newer saved credential intact when an old refresh returns malformed JSON", async () => {
  const initial = expiredAccess();
  const replacement = tokens("replacement");
  const { tab, saved, storage } = sharedSessionFixture(initial);
  const response = deferredResponse();
  const refresh = vi.fn(() => response.promise);
  vi.stubGlobal("fetch", refresh);
  const client = tab();
  const failed = expect(client.restoreSession(initial)).rejects.toMatchObject({
    code: "session_changed",
  });
  await vi.waitFor(() => expect(refresh).toHaveBeenCalledOnce());
  saveVoiceSession(storage, target, replacement);
  response.resolve(new Response("{"));
  await failed;
  expect(saved()).toEqual({ target, tokens: replacement });
  expect(client.getTokens()).toBeNull();
});

describe("conversation responses", () => {
  it.each(["late", "duplicate", "terminal"])(
    "CR15 rejects %s inconsistent deltas",
    async (kind) => {
      const result = {
        conversation: "conv",
        replaced: false,
        messages: [],
        state: state({ id: "conv" }),
      };
      const delta = {
        type: "message.delta",
        message: "msg",
        index: kind === "late" ? 8 : 0,
        text: "Check",
        spoken: "Check",
      };
      const frame = (name: string, event: unknown) =>
        `event: ${name}\ndata: ${JSON.stringify(event)}\n\n`;
      const one = frame("message.delta", delta);
      const wire =
        kind === "terminal"
          ? frame("message.delta", { type: "turn", result })
          : one +
            (kind === "duplicate" ? one : "") +
            frame("turn", { type: "turn", result });
      vi.stubGlobal(
        "fetch",
        vi.fn(
          () =>
            new Response(wire, {
              headers: { "content-type": "text/event-stream" },
            }),
        ),
      );
      const publish = vi.fn();
      const got = await signedInClient()
        .sendMessageStream("conv", { text: "Read" }, publish)
        .catch((e) => e);
      expect(publish).toHaveBeenCalledTimes(kind === "duplicate" ? 1 : 0);
      expect(got.status).toBe(502);
    },
  );
  function signedInClient() {
    const client = new PoppyExternalClient(target);
    client.setTokens(tokens("live"));
    return client;
  }

  it.each([
    ["truncated JSON", () => new Response("{")],
    ["empty ID", () => Response.json(state({ id: " " }))],
    ["missing arrays", () => Response.json({ id: "new", active: true })],
    [
      "malformed contents",
      () => Response.json({ ...state(), proposals: [null] }),
    ],
    ["closed new conversation", () => Response.json(state({ active: false }))],
  ])(
    "rejects creation with %s and accepts a valid retry",
    async (_case, malformed) => {
      vi.stubGlobal(
        "fetch",
        vi
          .fn()
          .mockImplementationOnce(malformed)
          .mockImplementationOnce(() => Response.json(state())),
      );
      const client = signedInClient();
      await expect(client.startConversation()).rejects.toMatchObject({
        status: 502,
      });
      await expect(client.startConversation()).resolves.toEqual(state());
    },
  );

  it("rejects the wrong conversation ID but can load the requested ended snapshot", async () => {
    const ended = state({ active: false });
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockReturnValueOnce(Response.json(state({ id: "other" })))
        .mockReturnValueOnce(Response.json(ended)),
    );
    const client = signedInClient();
    await expect(client.getConversation(ended.id)).rejects.toMatchObject({
      status: 502,
    });
    await expect(client.getConversation(ended.id)).resolves.toEqual(ended);
  });

  it.each(["JSON", "SSE"])(
    "rejects a cross-conversation %s turn before publishing it",
    async (transport) => {
      const result = {
        conversation: "conversation",
        replaced: false,
        messages: [],
        state: state({ id: "other" }),
      };
      vi.stubGlobal(
        "fetch",
        vi.fn(() =>
          transport === "JSON"
            ? Response.json(result)
            : new Response(
                `data: ${JSON.stringify({ type: "turn", result })}\n\n`,
                { headers: { "content-type": "text/event-stream" } },
              ),
        ),
      );
      const publish = vi.fn();
      await expect(
        signedInClient().answerChoiceStream(
          "conversation",
          { answer: { resume: alpha.origin } },
          publish,
        ),
      ).rejects.toMatchObject({ status: 502 });
      expect(publish).not.toHaveBeenCalled();
    },
  );

  it.each([undefined, null, 42])(
    "rejects a non-text delta (%s) before publishing",
    async (text) => {
      const data = JSON.stringify({ type: "message.delta", text });
      vi.stubGlobal(
        "fetch",
        vi.fn(
          () =>
            new Response(`data: ${data}\n\n`, {
              headers: { "content-type": "text/event-stream" },
            }),
        ),
      );
      const publish = vi.fn();
      await expect(
        signedInClient().sendMessageStream(
          "conversation",
          { text: "Read" },
          publish,
        ),
      ).rejects.toMatchObject({ status: 502 });
      expect(publish).not.toHaveBeenCalled();
    },
  );

  it("rejects malformed JSON turn bodies instead of returning an HTTP 200 error", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Response.json(null)),
    );
    await expect(
      signedInClient().sendMessageStream(
        "conversation",
        { text: "Read" },
        vi.fn(),
      ),
    ).rejects.toMatchObject({ status: 502 });
  });
});

it("cancels a named but corrupt final SSE frame without waiting for EOF", async () => {
  const cancel = vi.fn();
  const response = new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(
          new TextEncoder().encode("event: turn\ndata: {\n\n"),
        );
      },
      cancel,
    }),
    { headers: { "content-type": "text/event-stream" } },
  );
  vi.stubGlobal(
    "fetch",
    vi.fn(() => response),
  );
  const client = new PoppyExternalClient(target);
  client.setTokens(tokens("live"));
  const publish = vi.fn();
  await expect(
    client.sendMessageStream("conv", { text: "Read" }, publish),
  ).rejects.toMatchObject({ status: 502 });
  expect(publish).not.toHaveBeenCalled();
  expect(cancel).toHaveBeenCalledOnce();
}, 500);
