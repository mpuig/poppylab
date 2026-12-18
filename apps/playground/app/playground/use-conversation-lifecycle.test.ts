import { createElement, type EffectCallback } from "react";
import { renderToString } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { initialModel } from "@/lib/model-options";
import { companyFromView } from "./company-state";
import { useAccountActions } from "./use-account-actions";
import { useStandingInstructions } from "./use-standing-instructions";
import { useChat } from "./use-chat";
import { ACCOUNT_POST_TIMEOUT, CHAT_POST_TIMEOUT } from "./post-deadline";
import { useConversationLifecycle } from "./use-conversation-lifecycle";
import type { PlaygroundStore } from "./use-playground-store";

let lifecycleEffects: EffectCallback[] | undefined;
vi.mock("react", async (importOriginal) => {
  const react = await importOriginal<typeof import("react")>();
  return {
    ...react,
    useEffect: (effect: EffectCallback, deps?: readonly unknown[]) => {
      lifecycleEffects?.push(effect);
      react.useEffect(effect, deps);
    },
  };
});

const id = "conversation_0001";
const nextId = "conversation_0002";
const origin = "https://bank.example";
const oldMessage = { role: "Own" as const, text: "Old account answer" };

function page(conversation?: string, waiting = false) {
  const popup = {
    location: { href: "about:blank" },
    sessionStorage: {},
    close: vi.fn(),
  };
  const replaceState = vi.fn();
  const addEventListener = vi.fn();
  vi.stubGlobal("window", {
    location: {
      search: "",
      pathname: conversation ? `/playground/${conversation}` : "/playground",
    },
    history: { replaceState },
    addEventListener,
    open: vi.fn(() => popup),
  });
  vi.stubGlobal("document", {
    visibilityState: "visible",
    addEventListener: vi.fn(),
  });
  // Run the hooks once and expose their setters synchronously so a test
  // can order responses without a DOM, rerenders or effect cleanup.
  const state: Partial<PlaygroundStore> = {
    conversation,
    current: { current: conversation },
    named: (): Record<string, string> =>
      state.current?.current
        ? { "X-Poppy-Conversation": state.current.current }
        : {},
    messages: conversation ? [oldMessage] : [],
    companies: conversation ? [companyFromView({ origin, name: "Bank" })] : [],
    shownCompanies: {
      get current() {
        return state.companies ?? [];
      },
    },
    ended: undefined,
    busy: false,
    missing: false,
    phase: "open",
    sending: false,
    accountBusy: false,
    startingDirect: undefined,
    modelConfig: initialModel,
    language: "en",
    task: "New question",
    decided: { current: new Map() },
    grantRead: { current: new Map() },
  };
  if (waiting)
    state.companies![0]!.signingIn = { baseline: 3, since: Date.now() };
  const store = new Proxy(state, {
    get(target, key: string) {
      if (Reflect.has(target, key)) return Reflect.get(target, key);
      if (!key.startsWith("set")) return () => {};
      const field = `${key[3]!.toLowerCase()}${key.slice(4)}`;
      return (value: unknown) =>
        Reflect.set(
          target,
          field,
          typeof value === "function"
            ? value(Reflect.get(target, field))
            : value,
        );
    },
  }) as PlaygroundStore;
  let hooks!: {
    lifecycle: ReturnType<typeof useConversationLifecycle>;
    chat: ReturnType<typeof useChat>;
    account: ReturnType<typeof useAccountActions>;
    setLimit: ReturnType<typeof useStandingInstructions>["setLimit"];
  };
  const effects: EffectCallback[] = [];
  function Harness() {
    lifecycleEffects = effects;
    const lifecycle = useConversationLifecycle(store, {
      connectTo: async () => {},
      post: (...args) => chat.post(...args),
    });
    const account = useAccountActions(store, lifecycle);
    const chat = useChat(store, lifecycle, account);
    const { setLimit } = useStandingInstructions(store, lifecycle, account);
    lifecycleEffects = undefined;
    hooks = { lifecycle, chat, account, setLimit };
    return null;
  }
  renderToString(createElement(Harness));
  return {
    state,
    popup,
    replaceState,
    addEventListener,
    open: effects[0]!,
    watchForEnd: effects[1]!,
    continueConsent: effects[2]!,
    pollConsent: effects[3]!,
    ...hooks,
  };
}

function deferredResponse<T = Response>() {
  let resolve!: (response: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  return { promise, resolve, reject };
}

const reply = (conversation: string, text: string) =>
  Response.json(
    { mode: "own", text },
    { headers: { "X-Poppy-Conversation": conversation } },
  );
const restored = (text: string) =>
  Response.json({
    connections: [],
    history: [{ role: "user", content: text }],
  });

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("does not reattach a conversation when a chat answer arrives after logout", async () => {
  const { state, lifecycle, chat, replaceState } = page(id);
  const oldChat = deferredResponse();
  vi.stubGlobal(
    "fetch",
    vi.fn((url) =>
      url === "/api/chat"
        ? oldChat.promise
        : Promise.resolve(Response.json({ missing: true })),
    ),
  );
  const sent = chat.post({ message: "Read my account" }, []);
  lifecycle.reloadConversation();
  await vi.waitFor(() => expect(state.missing).toBe(true));
  oldChat.resolve(reply(id, "Private answer"));
  await sent;
  expect(state.missing).toBe(true);
  expect(state.current?.current).toBeUndefined();
  expect(state.messages).toEqual([]);
  expect(replaceState).not.toHaveBeenCalled();
});

it("clears before a same-address account restore and ignores older restores when it fails", async () => {
  const { state, lifecycle } = page(id);
  const old = deferredResponse();
  const fresh = deferredResponse();
  vi.stubGlobal(
    "fetch",
    vi.fn().mockReturnValueOnce(old.promise).mockReturnValueOnce(fresh.promise),
  );
  const stale = lifecycle.restore(id);
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
  lifecycle.reloadConversation();
  expect(state.messages).toEqual([]);
  expect(state.companies).toEqual([]);
  expect(state.accountBusy).toBe(true);
  fresh.reject(new Error("offline"));
  await vi.waitFor(() => expect(state.accountBusy).toBe(false));
  old.resolve(restored("Old transcript"));
  await stale;
  expect(state.current?.current).toBe(id);
  expect(state.messages).toEqual([]);
});

it("retires a local disclosure on the next mutation and clears the selection on conversation reset", () => {
  const { state, lifecycle } = page(id);
  const draft = {
    model: initialModel,
    preview: {
      id: "draft",
      company: origin,
      operation: "draft",
      url: origin,
      body: "{}",
    },
  };
  state.nativeCompany = origin;
  state.nativeDisclosure = draft;
  expect(lifecycle.conversationChange()).toBeDefined();
  expect(state.nativeDisclosure).toBeUndefined();
  expect(state.nativeCompany).toBe(origin);

  state.nativeDisclosure = draft;
  lifecycle.demoReset();
  expect(state.nativeDisclosure).toBeUndefined();
  expect(state.nativeCompany).toBeUndefined();
});

it("ignores late streamed sentences, final answers and sending cleanup after an identity change without an id", async () => {
  const { state, chat, lifecycle, replaceState } = page();
  let stream!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start: (controller) => {
      stream = controller;
    },
  });
  const event = (type: string, data: unknown) =>
    stream.enqueue(
      new TextEncoder().encode(
        `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`,
      ),
    );
  const next = deferredResponse();
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(
        new Response(body, {
          headers: { "content-type": "text/event-stream" },
        }),
      )
      .mockReturnValueOnce(next.promise),
  );
  const oldTurn = chat.post({ message: "Old request" }, []);
  event("message.delta", { message: "old", index: 0, text: "Old sentence" });
  await vi.waitFor(() =>
    expect(state.messages?.[0]?.text).toBe("Old sentence"),
  );
  lifecycle.reloadConversation();
  const newTurn = chat.post({ message: "New request" }, []);
  event("message.delta", { message: "old", index: 1, text: "Late sentence" });
  event("answer", {
    headers: { "X-Poppy-Conversation": id },
    body: { mode: "own", text: "Old answer" },
  });
  stream.close();
  await oldTurn;
  expect(state.messages).toEqual([]);
  expect(state.sending).toBe(true);
  expect(replaceState).not.toHaveBeenCalled();
  next.resolve(reply(nextId, "New answer"));
  await newTurn;
  expect(state.current?.current).toBe(nextId);
  expect(state.messages).toEqual([{ role: "Own", text: "New answer" }]);
  expect(state.sending).toBe(false);
});

it("replaces a conversation with a fresh restore and ignores errors from work started before replacement", async () => {
  const { state, chat, replaceState } = page(id);
  const old = deferredResponse();
  const fetcher = vi
    .fn()
    .mockReturnValueOnce(old.promise)
    .mockResolvedValueOnce(reply(nextId, "Restored separately"))
    .mockResolvedValueOnce(restored("New transcript"))
    .mockResolvedValueOnce(reply(nextId, "Continued"));
  vi.stubGlobal("fetch", fetcher);
  const stale = chat.post({ message: "Old request" }, []);
  await chat.post({ message: "Replacement" }, []);
  old.reject(new Error("Old error"));
  await stale;
  expect(state.current?.current).toBe(nextId);
  expect(replaceState).toHaveBeenCalledExactlyOnceWith(
    null,
    "",
    `/playground/${nextId}`,
  );
  expect(state.messages).toEqual([{ role: "You", text: "New transcript" }]);
  await chat.post({ message: "Continue" }, []);
  expect(fetcher).toHaveBeenLastCalledWith(
    "/api/chat",
    expect.objectContaining({
      headers: expect.objectContaining({ "X-Poppy-Conversation": nextId }),
    }),
  );
  expect(state.messages?.at(-1)?.text).toBe("Continued");
});

it("ignores a Company sign-in response after the browser's account changes", async () => {
  const { state, lifecycle, account, popup } = page(id);
  const old = deferredResponse();
  const fresh = deferredResponse();
  const answered = vi.fn();
  vi.stubGlobal(
    "fetch",
    vi.fn().mockReturnValueOnce(old.promise).mockReturnValueOnce(fresh.promise),
  );
  const pending = account.accountAction(
    "signin",
    origin,
    undefined,
    "read",
    undefined,
    answered,
  );
  await Promise.resolve();
  lifecycle.reloadConversation();
  old.resolve(Response.json({ url: `${origin}/consent`, said: "Old sign-in" }));
  await pending;
  expect(state.accountBusy).toBe(true);
  expect(state.messages).toEqual([]);
  expect(popup.location.href).toBe("about:blank");
  expect(answered).not.toHaveBeenCalled();
  fresh.resolve(restored("New account's transcript"));
  await vi.waitFor(() => expect(state.accountBusy).toBe(false));
  expect(state.messages).toEqual([
    { role: "You", text: "New account's transcript" },
  ]);
});

it("restores a replacement conversation before showing a Company sign-in", async () => {
  const { state, account, popup } = page(id);
  const url = `${origin}/consent`;
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(
        Response.json(
          { url, consentVersion: 2 },
          { headers: { "X-Poppy-Conversation": nextId } },
        ),
      )
      .mockResolvedValueOnce(
        Response.json({ connections: [{ origin, name: "Bank" }], history: [] }),
      ),
  );
  await account.accountAction("signin", origin);
  expect(state.current?.current).toBe(nextId);
  expect(state.messages).toEqual([]);
  expect(state.companies?.[0]?.signingIn?.baseline).toBe(2);
  expect(popup.location.href).toBe(url);
  expect(state.accountBusy).toBe(false);
});

it("restores the opening transcript without AbortSignal.any", async () => {
  const any = vi.spyOn(AbortSignal, "any").mockImplementation(() => {
    throw new Error("AbortSignal.any is unavailable");
  });
  const { state, open } = page(id);
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(restored("Saved question")));
  open();
  await vi.waitFor(() =>
    expect(state.messages).toEqual([{ role: "You", text: "Saved question" }]),
  );
  expect(any).not.toHaveBeenCalled();
});

it("aborts a stalled opening restore on deadline and clears the retry's timer on success", async () => {
  vi.useFakeTimers();
  const { state, open, lifecycle } = page(id);
  const hung = deferredResponse();
  const signals: AbortSignal[] = [];
  const fetcher = vi.fn((_url: string, { signal }: { signal: AbortSignal }) => {
    signals.push(signal);
    return signals.length === 1
      ? hung.promise
      : Promise.resolve(restored("Saved question"));
  });
  vi.stubGlobal("fetch", fetcher);
  open();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(signals[0]?.aborted).toBe(true);
  expect(state.phase).toBe("restore-failed");
  await lifecycle.retryRestore();
  expect(state.phase).toBe("open");
  expect(vi.getTimerCount()).toBe(0);
  expect(signals[1]?.aborted).toBe(false);
  hung.resolve(restored("Stale transcript"));
  await vi.advanceTimersByTimeAsync(0);
  expect(state.messages).toEqual([{ role: "You", text: "Saved question" }]);
});

it("keeps typed input and mutations behind a complete opening snapshot, including after a failed read", async () => {
  const { state, chat, account, lifecycle, open, setLimit } = page(id);
  const initial = deferredResponse();
  const fetcher = vi.fn().mockReturnValueOnce(initial.promise);
  vi.stubGlobal("fetch", fetcher);
  const event = { preventDefault() {} } as Parameters<typeof chat.send>[0];
  open();
  await chat.send(event);
  await account.accountAction("signin", origin);
  await setLimit(origin, null);
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(state.task).toBe("New question");
  expect(state.messages).toEqual([oldMessage]);

  initial.resolve(Response.json({ connections: [] }));
  await vi.waitFor(() => expect(state.phase).toBe("restore-failed"));
  await chat.send(event);
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(state.task).toBe("New question");

  fetcher
    .mockResolvedValueOnce(
      Response.json({
        connections: [{ origin, name: "Bank" }],
        history: [{ role: "user", content: "Saved question" }],
      }),
    )
    .mockResolvedValueOnce(reply(id, "New answer"));
  await lifecycle.retryRestore();
  await chat.send(event);
  expect(state.messages?.map((m) => m.text)).toEqual([
    "Saved question",
    "New question",
    "New answer",
  ]);
  expect(state.companies?.map((c) => c.origin)).toEqual([origin]);
});

it.each([undefined, id])(
  "invalidates a chat response when the demo resets with address %s",
  async (address) => {
    const { state, lifecycle, chat, replaceState } = page(address);
    const old = deferredResponse();
    vi.stubGlobal("fetch", vi.fn().mockReturnValue(old.promise));
    const sent = chat.post({ message: "An old request" }, []);
    lifecycle.demoReset();
    expect(state.sending).toBe(false);
    old.resolve(reply(id, "Old answer"));
    await sent;
    expect(state.messages?.some((m) => m.text === "Old answer")).toBe(false);
    expect(replaceState).not.toHaveBeenCalled();
  },
);

it("drops a pending send but keeps an identical acknowledged message when the demo ends", async () => {
  const { state, lifecycle, chat } = page(id);
  const old = deferredResponse();
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(reply(id, "Acknowledged"))
    .mockReturnValueOnce(old.promise);
  vi.stubGlobal("fetch", fetcher);
  const event = { preventDefault() {} } as Parameters<typeof chat.send>[0];
  await chat.send(event);
  const saved = [...state.messages!];
  state.task = "New question";
  const sent = chat.send(event);
  expect(state.messages?.at(-1)).toEqual({ role: "You", text: "New question" });
  lifecycle.demoReset();
  expect(state.ended).toEqual({});
  expect(state.sending).toBe(false);
  expect(state.messages).toEqual(saved);
  old.resolve(reply(id, "Late answer"));
  await sent;
  expect(state.messages).toEqual(saved);
});

it("restores only an explicit in-flight Company login, with its own baseline", async () => {
  const { state, open } = page(id);
  const expires = Date.now() + 60_000;
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(
      Response.json({
        history: [],
        connections: [
          {
            origin,
            name: "Bank",
            signedIn: true,
            consentVersion: 3,
            authPending: true,
            signInExpiresAt: expires,
          },
          { origin: "https://busy.example", name: "Busy", authPending: true },
          {
            origin: "https://expired.example",
            name: "Expired",
            authPending: true,
            signInExpiresAt: Date.now() - 1,
          },
        ],
      }),
    ),
  );
  open();
  await vi.waitFor(() => expect(state.companies).toHaveLength(3));
  expect(state.companies?.[0]?.signingIn).toMatchObject({
    baseline: 3,
    expiresAt: expires,
  });
  expect(state.companies?.slice(1).map((c) => c.signingIn)).toEqual([
    undefined,
    undefined,
  ]);
  expect(window.open).not.toHaveBeenCalled();
});

it("does not restore private history after signing out at the same address", async () => {
  const { state, account, lifecycle } = page(id);
  const snapshot = deferredResponse();
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockReturnValueOnce(snapshot.promise)
      .mockResolvedValueOnce(
        Response.json({
          signedIn: false,
          history: [],
          connections: [{ origin, name: "Bank" }],
          log: [],
        }),
      ),
  );
  const stale = lifecycle.restore(id);
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
  await account.accountAction("signout", origin);
  snapshot.resolve(restored("Private history"));
  await stale;
  expect(state.current?.current).toBe(id);
  expect(state.messages).toEqual([]);
});

it("keeps the newer read-only transcript when an end check beats the opening restore", async () => {
  const { state, open, watchForEnd, addEventListener } = page(id);
  const initial = deferredResponse();
  const keptUntil = 42;
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockReturnValueOnce(initial.promise)
      .mockResolvedValueOnce(
        Response.json({
          history: [{ role: "user", content: "Archived transcript" }],
          connections: [],
          readOnly: true,
          keptUntil,
        }),
      ),
  );
  open();
  watchForEnd();
  const focus = addEventListener.mock.calls.find(
    ([type]) => type === "focus",
  )?.[1];
  focus();
  await vi.waitFor(() => expect(state.ended).toEqual({ keptUntil }));
  initial.resolve(restored("Old transcript"));
  await new Promise(setImmediate);
  expect(state.messages).toEqual([
    { role: "You", text: "Archived transcript" },
  ]);
  expect(state.ended).toEqual({ keptUntil });
});

it("ignores instruction writes and sign-in replies after a confirmed end", async () => {
  const { state, account, setLimit, watchForEnd, addEventListener, popup } =
    page(id);
  const instruction = deferredResponse();
  const signin = deferredResponse();
  const fetcher = vi
    .fn()
    .mockReturnValueOnce(instruction.promise)
    .mockReturnValueOnce(signin.promise)
    .mockResolvedValueOnce(
      Response.json({
        readOnly: true,
        history: [],
        connections: [{ origin, name: "Bank" }],
      }),
    );
  vi.stubGlobal("fetch", fetcher);
  watchForEnd();
  const setting = setLimit(origin, { maxCents: 1200, currency: "USD" });
  const signing = account.accountAction("signin", origin);
  const focus = addEventListener.mock.calls.find(
    ([name]) => name === "focus",
  )?.[1];
  focus();
  await vi.waitFor(() => expect(state.ended).toEqual({}));
  expect(state.accountBusy).toBe(false);
  instruction.resolve(
    Response.json({
      instructions: [
        { company: { origin }, maxCents: 1200, currency: "USD", status: "on" },
      ],
    }),
  );
  signin.resolve(Response.json({ url: `${origin}/consent` }));
  await Promise.all([setting, signing]);
  expect(state.instructionsShown).toEqual({});
  expect(state.companies?.[0]?.signingIn).toBeUndefined();
  expect(popup.location.href).toBe("about:blank");
  expect(popup.close).toHaveBeenCalled();
  await account.accountAction("signin", origin);
  expect(fetcher).toHaveBeenCalledTimes(3);
});

it.each([
  ["matching automatic read", origin, true, 4, true],
  ["a different Company's offer", "https://other.example", true, 4, false],
  ["a manual choice", origin, false, 4, false],
  ["old consent", origin, true, 3, false],
] as const)(
  "continues restored consent only for a valid go-on: %s",
  async (_, resume, auto, version, sent) => {
    vi.useFakeTimers();
    const { state, pollConsent, continueConsent } = page(id, true);
    const until = Date.now() + 60_000;
    const fetcher = vi.fn((url: string) =>
      Promise.resolve(
        url === "/api/chat"
          ? reply(id, "Continued")
          : Response.json({
              connections: [
                {
                  origin,
                  name: "Bank",
                  signedIn: true,
                  consentVersion: version,
                },
              ],
              history: [
                {
                  role: "assistant",
                  content: "Can go on.",
                  goOn: { until, auto },
                  choices: [{ label: "Go on", answer: { resume } }],
                },
              ],
            }),
      ),
    );
    vi.stubGlobal("fetch", fetcher);
    const cleanup = pollConsent();
    try {
      await vi.advanceTimersByTimeAsync(4000);
      continueConsent();
      await vi.advanceTimersByTimeAsync(0);
      const calls = fetcher.mock.calls.filter(([url]) => url === "/api/chat");
      expect(calls).toHaveLength(sent ? 1 : 0);
      expect(state.companies?.[0]?.signingIn).toBeUndefined();
      if (sent) expect(state.messages?.at(-1)?.text).toBe("Continued");
    } finally {
      cleanup?.();
    }
  },
);

it("does not replace the transcript or resume from a consent snapshot overtaken by a turn", async () => {
  vi.useFakeTimers();
  const { state, pollConsent, chat } = page(id, true);
  const stale = deferredResponse();
  const fetcher = vi
    .fn()
    .mockReturnValueOnce(stale.promise)
    .mockResolvedValueOnce(reply(id, "New turn"));
  vi.stubGlobal("fetch", fetcher);
  const cleanup = pollConsent();
  try {
    await vi.advanceTimersByTimeAsync(2000);
    await chat.post({ message: "Different task" }, []);
    stale.resolve(
      Response.json({
        connections: [
          { origin, name: "Bank", signedIn: true, consentVersion: 4 },
        ],
        history: [
          {
            role: "assistant",
            content: "Old snapshot",
            goOn: { auto: true, until: Date.now() + 60_000 },
            choices: [{ label: "Go on", answer: { resume: origin } }],
          },
        ],
      }),
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(state.messages?.at(-1)?.text).toBe("New turn");
    expect(fetcher).toHaveBeenCalledTimes(2);
  } finally {
    cleanup?.();
  }
});

const resumeAnswer = {
  resume: origin,
  resumeId: "62ed0184-b46c-4e12-9b22-bb6726472662",
};
const ready = (until: number, auto = true) => ({
  connections: [{ origin, name: "Bank", signedIn: true, consentVersion: 4 }],
  history: [
    {
      role: "assistant",
      content: "Can go on.",
      goOn: { until, auto },
      choices: [{ label: "Go on", answer: resumeAnswer }],
    },
  ],
});

it("refreshes stored conversation state without resuming after forgetting", async () => {
  const { lifecycle, state, continueConsent } = page(id, true);
  const fetcher = vi.fn(async () => Response.json(ready(Date.now() + 60_000)));
  vi.stubGlobal("fetch", fetcher);
  await lifecycle.restore(id, true, { resumeConsent: false });
  expect(state.messages?.at(-1)?.text).toBe("Can go on.");
  expect(state.companies?.[0]?.signingIn).toBeUndefined();
  continueConsent();
  await Promise.resolve();
  expect(fetcher.mock.calls).toHaveLength(1);
});

it.each(["auto", "manual", "expired", "pending proposal"])(
  "still shows the server's choice after a Companies-only restore: %s",
  async (kind) => {
    const { lifecycle, state, continueConsent } = page(id, true);
    const data = ready(
      Date.now() + (kind === "expired" ? -1 : 60_000),
      kind !== "manual",
    );
    const snapshot =
      kind === "pending proposal"
        ? {
            ...data,
            connections: [
              ...data.connections,
              {
                origin: "https://other.example",
                name: "Other",
                signedIn: true,
                consentVersion: 1,
                operations: [
                  {
                    operation_id: "op",
                    revision: "1",
                    state: "proposed",
                    expires_at: new Date(Date.now() + 60_000).toISOString(),
                  },
                ],
              },
            ],
          }
        : data;
    const fetcher = vi.fn(async (url: string, _options?: RequestInit) =>
      url === "/api/chat" ? reply(id, "Continued") : Response.json(snapshot),
    );
    vi.stubGlobal("fetch", fetcher);
    await lifecycle.restore(id, false);
    expect(state.companies?.[0]).toMatchObject({
      signedIn: true,
      consentVersion: 4,
    });
    expect(state.companies?.[0]?.signingIn).toBeUndefined();
    expect(state.messages?.at(-1)?.choices?.[0]?.answer).toEqual(resumeAnswer);
    continueConsent();
    continueConsent();
    await Promise.resolve();
    const sent = fetcher.mock.calls.filter(([url]) => url === "/api/chat");
    expect(sent).toHaveLength(kind === "auto" ? 1 : 0);
    if (kind === "auto") {
      expect(JSON.parse(sent[0]![1]!.body as string).answer).toEqual(
        resumeAnswer,
      );
      await vi.waitFor(() =>
        expect(state.messages?.at(-1)?.text).toBe("Continued"),
      );

      // Even another observation of the offer must not dispatch its resumeId again.
      state.companies![0]!.signingIn = { baseline: 4, since: Date.now() };
      const repeated = ready(Date.now() + 90_000);
      repeated.connections[0]!.consentVersion = 5;
      lifecycle.takeConversation(repeated);
      continueConsent();
      expect(
        fetcher.mock.calls.filter(([url]) => url === "/api/chat"),
      ).toHaveLength(1);
    }
  },
);

it("does not dispatch a completed wait from before changing conversations", async () => {
  const { lifecycle, continueConsent } = page(id, true);
  const fetcher = vi
    .fn()
    .mockResolvedValue(Response.json(ready(Date.now() + 60_000)));
  vi.stubGlobal("fetch", fetcher);
  await lifecycle.restore(id, false);
  lifecycle.conversationWork().adopt(reply(nextId, "Moved"));
  continueConsent();
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it("keeps tracking completion from a company view that did not carry the transcript", async () => {
  const { state, lifecycle, pollConsent, continueConsent } = page(id, true);
  const data = ready(Date.now() + 60_000);
  lifecycle.takeConversation({ connections: data.connections });
  expect(state.companies?.[0]?.signingIn?.baseline).toBe(3);
  vi.useFakeTimers();
  const fetcher = vi.fn(async (url: string) =>
    url === "/api/chat" ? reply(id, "Continued") : Response.json(data),
  );
  vi.stubGlobal("fetch", fetcher);
  const cleanup = pollConsent();
  try {
    await vi.advanceTimersByTimeAsync(2000);
    continueConsent();
    await vi.advanceTimersByTimeAsync(0);
    expect(state.messages?.at(-1)?.text).toBe("Continued");
    expect(state.companies?.[0]?.signingIn).toBeUndefined();
  } finally {
    cleanup?.();
  }
});

it("keeps the newer sign-in deadline through an unanswered poll", async () => {
  vi.useFakeTimers();
  const { state, pollConsent } = page(id, true);
  const started = Date.now();
  state.companies![0]!.signingIn!.expiresAt = started + 1000;
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({
          history: [],
          connections: [
            {
              origin,
              name: "Bank",
              signedIn: true,
              consentVersion: 3,
              signInExpiresAt: started + 9000,
            },
          ],
        }),
      )
      .mockRejectedValue(new TypeError("offline")),
  );
  const cleanup = pollConsent();
  try {
    await vi.advanceTimersByTimeAsync(4000);
    expect(state.companies?.[0]?.signingIn?.expiresAt).toBe(started + 9000);
    await vi.advanceTimersByTimeAsync(6000);
    expect(state.companies?.[0]?.signingIn).toBeUndefined();
  } finally {
    cleanup?.();
  }
});

const decisionOp = {
  operation_id: "operation_1",
  revision: "r1",
  state: "proposed",
  terms: { note: "Account terms" },
  expires_at: "2099-01-01T00:00:00Z",
};

const decisionView = (op = decisionOp) =>
  Response.json({
    conversation: id,
    connections: [{ origin, name: "Bank", signedIn: true, operations: [op] }],
    history: [],
  });

it.each([
  () => new Response("{"),
  () => Response.json({ trace: [] }),
  () => Response.json({ url: "javascript:void(0)" }),
])(
  "closes a blank sign-in tab without reporting success for an invalid response",
  async (reply) => {
    const { account, popup, state } = page(id);
    const answered = vi.fn();
    vi.stubGlobal("fetch", vi.fn().mockImplementation(reply));
    await account.accountAction(
      "signin",
      origin,
      undefined,
      "read",
      undefined,
      answered,
    );
    expect(popup.location.href).toBe("about:blank");
    expect(popup.close).toHaveBeenCalledOnce();
    expect(state.companies?.[0]?.signingIn).toBeUndefined();
    expect(state.error).toBe("Account action failed.");
    expect(answered).toHaveBeenCalledExactlyOnceWith("lost");
  },
);

it.each([
  ["truncated success", () => new Response("{")],
  [
    "wrong operation",
    () =>
      Response.json({
        operation: {
          ...decisionOp,
          operation_id: "foreign",
          state: "succeeded",
        },
      }),
  ],
  [
    "unsaved success",
    () =>
      Response.json(
        {
          operationState: "succeeded",
          trace: ["not authoritative"],
          code: "conversation_not_saved",
        },
        { status: 503 },
      ),
  ],
  [
    "unsaved uncertainty",
    () =>
      Response.json(
        { operationState: "uncertain", code: "conversation_not_saved" },
        { status: 503 },
      ),
  ],
] as const)(
  "reconciles %s without inventing a receipt or repeating approval",
  async (kind, reply) => {
    const { account, lifecycle, state } = page(id);
    const answered = vi.fn();
    const fetcher = vi
      .fn()
      .mockImplementationOnce(() => decisionView())
      .mockImplementationOnce(reply)
      .mockImplementationOnce(() => decisionView());
    vi.stubGlobal("fetch", fetcher);
    await lifecycle.restore(id);
    await account.accountAction(
      "approve",
      origin,
      decisionOp,
      "read",
      undefined,
      answered,
    );
    expect(state.companies?.[0]?.operations).toEqual([decisionOp]);
    expect(state.cardError?.text).toMatch(
      kind === "unsaved success"
        ? /reported success.*could not confirm/
        : /could not confirm the decision/,
    );
    expect(state.decided?.current.get(origin)?.has("operation_1:r1")).toBe(
      true,
    );
    expect(answered).toHaveBeenCalledTimes(1);
    await account.accountAction("approve", origin, decisionOp);
    await account.accountAction("decline", origin, decisionOp);
    await account.accountAction("retry", origin, decisionOp);
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
      `/api/account?conversation=${id}`,
      "/api/account",
      `/api/account?conversation=${id}`,
    ]);
  },
);

it("reads back uncertainty on rate limiting and allows only explicit, compatible recovery", async () => {
  const { account, lifecycle, state } = page(id);
  const uncertain = { ...decisionOp, state: "uncertain" };
  const settled = {
    ...decisionOp,
    state: "expired",
    userSaid: { outcome: "not_done", at: 123 },
  };
  const fetcher = vi
    .fn()
    .mockImplementationOnce(() => decisionView())
    .mockResolvedValueOnce(
      Response.json(
        { error: "Wait before trying again" },
        { status: 429, headers: { "Retry-After": "60" } },
      ),
    )
    .mockImplementationOnce(() => decisionView(uncertain))
    .mockResolvedValueOnce(Response.json({ operation: settled }));
  vi.stubGlobal("fetch", fetcher);
  await lifecycle.restore(id);
  await account.accountAction("approve", origin, decisionOp);
  expect(state.companies?.[0]?.operations).toEqual([uncertain]);
  await account.accountAction("approve", origin, decisionOp);
  await account.accountAction("decline", origin, uncertain);
  await account.accountAction("retry", origin, uncertain);
  expect(fetcher).toHaveBeenCalledTimes(3);
  await account.accountAction("not_done", origin, uncertain);
  expect(fetcher).toHaveBeenCalledTimes(4);
  expect(JSON.parse(fetcher.mock.calls[3]?.[1].body)).toMatchObject({
    action: "settle",
    outcome: "not_done",
  });
  expect(state.companies?.[0]?.operations).toEqual([settled]);
});

it("drops a decision readback after the conversation scope changes", async () => {
  const { account, lifecycle, state } = page(id);
  const oldRead = deferredResponse();
  const fetcher = vi
    .fn()
    .mockImplementationOnce(() => decisionView())
    .mockResolvedValueOnce(
      Response.json({ operationState: "uncertain" }, { status: 503 }),
    )
    .mockReturnValueOnce(oldRead.promise)
    .mockImplementationOnce(() => restored("New session"));
  vi.stubGlobal("fetch", fetcher);
  await lifecycle.restore(id);
  const approving = account.accountAction("approve", origin, decisionOp);
  await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(3));
  lifecycle.reloadConversation();
  oldRead.resolve(decisionView({ ...decisionOp, state: "uncertain" }));
  await approving;
  await vi.waitFor(() =>
    expect(state.messages).toEqual([{ role: "You", text: "New session" }]),
  );
  expect(state.companies).toEqual([]);
  expect(state.cardError).toBeUndefined();
});

it("does not let a standing instruction reapprove a revision found during recovery", async () => {
  const { account, lifecycle, state } = page(id);
  const revised = { ...decisionOp, revision: "r2" };
  const confirmed = { ...revised, state: "declined" };
  const fetcher = vi
    .fn()
    .mockImplementationOnce(() => decisionView())
    .mockResolvedValueOnce(
      Response.json({ code: "conversation_save_conflict" }, { status: 409 }),
    )
    .mockImplementationOnce(() => decisionView(revised))
    .mockResolvedValueOnce(Response.json({ operation: confirmed }));
  vi.stubGlobal("fetch", fetcher);
  await lifecycle.restore(id);
  await account.accountAction("approve", origin, decisionOp);
  expect(state.companies?.[0]?.operations).toEqual([revised]);
  await account.accountAction("approve", origin, revised, "read", {
    maxCents: 500,
    currency: "USD",
  });
  expect(fetcher).toHaveBeenCalledTimes(3);
  await account.accountAction("decline", origin, revised);
  expect(fetcher).toHaveBeenCalledTimes(4);
  expect(state.companies?.[0]?.operations).toEqual([confirmed]);
});

it("waits out a pre-dispatch limit without replaying the decision", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const { account, lifecycle, state } = page(id);
  const declined = { ...decisionOp, state: "declined" };
  const fetcher = vi
    .fn()
    .mockImplementationOnce(() => decisionView())
    .mockResolvedValueOnce(
      Response.json(
        { code: "account_rate_limited", error: "Wait and try again." },
        { status: 429, headers: { "Retry-After": "60" } },
      ),
    )
    .mockImplementationOnce(() => decisionView())
    .mockResolvedValueOnce(Response.json({ operation: declined }));
  vi.stubGlobal("fetch", fetcher);
  await lifecycle.restore(id);
  await account.accountAction("approve", origin, decisionOp);
  await account.accountAction("decline", origin, decisionOp);
  expect(fetcher).toHaveBeenCalledTimes(3);
  vi.setSystemTime(Date.now() + 60_000);
  expect(fetcher).toHaveBeenCalledTimes(3);
  await account.accountAction("decline", origin, decisionOp);
  expect(state.companies?.[0]?.operations).toEqual([declined]);
});

it("recovers a durable uncertain approval despite an unsaved refusal hint", async () => {
  const { account, lifecycle, state } = page(id);
  const uncertain = { ...decisionOp, state: "uncertain" };
  const settled = {
    ...decisionOp,
    state: "expired",
    userSaid: { outcome: "not_done", at: 123 },
  };
  const fetcher = vi
    .fn()
    .mockImplementationOnce(() => decisionView())
    .mockResolvedValueOnce(
      Response.json(
        { operationState: "refused", code: "conversation_not_saved" },
        { status: 503 },
      ),
    )
    .mockImplementationOnce(() => decisionView(uncertain))
    .mockResolvedValueOnce(Response.json({ operation: settled }));
  vi.stubGlobal("fetch", fetcher);
  await lifecycle.restore(id);
  await account.accountAction("approve", origin, decisionOp);
  await account.accountAction("approve", origin, decisionOp);
  expect(fetcher).toHaveBeenCalledTimes(3);
  await account.accountAction("not_done", origin, uncertain);
  expect(state.companies?.[0]?.operations).toEqual([settled]);
});

it("leaves a retried agent refusal to a manual decision without fencing it", async () => {
  const { account, lifecycle, state } = page(id);
  const uncertain = { ...decisionOp, state: "uncertain" };
  const declined = { ...decisionOp, state: "declined" };
  const fetcher = vi
    .fn()
    .mockImplementationOnce(() => decisionView(uncertain))
    .mockResolvedValueOnce(
      Response.json({ code: "agent_approval_declined", operation: decisionOp }),
    )
    .mockResolvedValueOnce(Response.json({ operation: declined }));
  vi.stubGlobal("fetch", fetcher);
  await lifecycle.restore(id);
  await account.accountAction("retry", origin, uncertain);
  expect(state.companies?.[0]?.operations).toEqual([decisionOp]);
  expect(state.cardError).toBeUndefined();
  expect(state.decided?.current.get(origin)?.has("operation_1:r1")).toBe(true);
  expect(fetcher).toHaveBeenCalledTimes(2);
  await account.accountAction("decline", origin, decisionOp);
  expect(state.companies?.[0]?.operations).toEqual([declined]);
});

const approveChoice = {
  label: "Approve",
  answer: {
    approve: {
      company: origin,
      proposal: decisionOp.operation_id,
      revision: decisionOp.revision,
    },
  },
};

it.each(["chat", "card"] as const)(
  "allows only local settlement on the exact uncertain reread after unsaved %s success",
  async (path) => {
    const { account, chat, lifecycle, state } = page(id);
    const uncertain = { ...decisionOp, state: "uncertain" };
    const settled = {
      ...decisionOp,
      state: "succeeded",
      userSaid: { outcome: "done", at: 123 },
    };
    const fetcher = vi
      .fn()
      .mockImplementationOnce(() => decisionView())
      .mockResolvedValueOnce(
        Response.json(
          {
            code: "conversation_not_saved",
            operationState: "succeeded",
            text: "Not a receipt",
          },
          { status: 503 },
        ),
      )
      .mockImplementationOnce(() => decisionView(uncertain))
      .mockResolvedValueOnce(Response.json({ operation: settled }));
    vi.stubGlobal("fetch", fetcher);
    await lifecycle.restore(id);
    if (path === "chat") await chat.choose(approveChoice);
    else await account.accountAction("approve", origin, decisionOp);
    expect(state.companies?.[0]?.operations).toEqual([uncertain]);
    expect(state.messages).toEqual([]);
    expect(state.error || state.cardError?.text).toMatch(/reported success/);
    await chat.choose(approveChoice);
    await account.accountAction("retry", origin, uncertain);
    expect(fetcher).toHaveBeenCalledTimes(3);
    await account.accountAction("done", origin, uncertain);
    expect(JSON.parse(fetcher.mock.calls[3]![1].body)).toMatchObject({
      action: "settle",
      outcome: "done",
    });
    expect(state.companies?.[0]?.operations).toEqual([settled]);
  },
);

it.each([true, false])(
  "permits a fresh manual decision only with explicit pre-dispatch proof (%s)",
  async (proof) => {
    const { account, chat, lifecycle, state } = page(id);
    const fetcher = vi
      .fn()
      .mockImplementationOnce(() => decisionView())
      .mockResolvedValueOnce(
        Response.json(
          {
            code: "conversation_not_saved",
            operationState: "proposed",
            ...(proof ? { dispatchState: "not_dispatched" } : {}),
          },
          { status: 503 },
        ),
      )
      .mockImplementationOnce(() => decisionView())
      .mockResolvedValueOnce(
        Response.json({ operation: { ...decisionOp, state: "declined" } }),
      );
    vi.stubGlobal("fetch", fetcher);
    await lifecycle.restore(id);
    await chat.choose(approveChoice);
    expect(state.decided?.current.get(origin)?.has("operation_1:r1")).toBe(
      true,
    );
    await account.accountAction("approve", origin, decisionOp, "read", {
      maxCents: 500,
      currency: "USD",
    });
    expect(fetcher).toHaveBeenCalledTimes(3);
    await account.accountAction("decline", origin, decisionOp);
    expect(fetcher).toHaveBeenCalledTimes(proof ? 4 : 3);
  },
);

it.each([
  ["chat", "headers"],
  ["chat", "stream"],
  ["chat", "json"],
  ["card", "headers"],
  ["card", "json"],
] as const)(
  "bounds %s %s and reads back without replay",
  async (path, stage) => {
    vi.useFakeTimers();
    const { chat, account, lifecycle, state } = page(id);
    const canceled = vi.fn();
    let signal: AbortSignal | undefined;
    const fetcher = vi
      .fn()
      .mockImplementationOnce(() => decisionView())
      .mockImplementationOnce((_url, init: RequestInit) => {
        signal = init.signal ?? undefined;
        if (stage === "headers") return new Promise(() => {});
        return new Response(new ReadableStream({ cancel: canceled }), {
          headers: {
            "Content-Type":
              stage === "stream" ? "text/event-stream" : "application/json",
          },
        });
      })
      .mockImplementationOnce(() =>
        decisionView({ ...decisionOp, state: "uncertain" }),
      );
    vi.stubGlobal("fetch", fetcher);
    await lifecycle.restore(id);
    const pending =
      path === "chat"
        ? chat.choose(approveChoice)
        : account.accountAction("approve", origin, decisionOp);
    await vi.advanceTimersByTimeAsync(
      path === "chat" ? CHAT_POST_TIMEOUT : ACCOUNT_POST_TIMEOUT,
    );
    await pending;
    expect(signal?.aborted).toBe(true);
    if (stage === "stream") expect(canceled).toHaveBeenCalledOnce();
    expect(state.companies?.[0]?.operations[0]?.state).toBe("uncertain");
    expect(state.sending).toBe(false);
    expect(state.accountBusy).toBe(false);
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
      `/api/account?conversation=${id}`,
      path === "chat" ? "/api/chat" : "/api/account",
      `/api/account?conversation=${id}`,
    ]);
  },
);

it.each(["proposed", "different revision", "unreadable"])(
  "does not settle an unsaved success without exact authoritative uncertainty (%s)",
  async (view) => {
    const { account, lifecycle, state } = page(id);
    const uncertain = { ...decisionOp, state: "uncertain" };
    const fetcher = vi
      .fn()
      .mockImplementationOnce(() => decisionView())
      .mockResolvedValueOnce(
        Response.json(
          { code: "conversation_not_saved", operationState: "succeeded" },
          { status: 503 },
        ),
      )
      .mockImplementationOnce(() =>
        view === "proposed"
          ? decisionView()
          : view === "different revision"
            ? decisionView({ ...uncertain, revision: "r2" })
            : new Response("Unavailable", { status: 503 }),
      );
    vi.stubGlobal("fetch", fetcher);
    await lifecycle.restore(id);
    await account.accountAction("approve", origin, decisionOp);
    // A stale caller cannot substitute an uncertain object for the durable read.
    await account.accountAction("done", origin, uncertain);
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(state.cardError?.text).toMatch(/reported success/);
  },
);
