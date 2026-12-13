import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { initialModel } from "@/lib/model-options";
import { companyFromView } from "./company-state";
import { useAccountActions } from "./use-account-actions";
import { useChat } from "./use-chat";
import { useConversationLifecycle } from "./use-conversation-lifecycle";
import type { PlaygroundStore } from "./use-playground-store";

const id = "conversation_0001";
const nextId = "conversation_0002";
const origin = "https://bank.example";
const oldMessage = { role: "Own" as const, text: "Old account answer" };

function page(conversation?: string) {
  const popup = { location: { href: "about:blank" }, sessionStorage: {} };
  const replaceState = vi.fn();
  vi.stubGlobal("window", {
    location: {
      pathname: conversation ? `/playground/${conversation}` : "/playground",
    },
    history: { replaceState },
    open: vi.fn(() => popup),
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
    ended: undefined,
    busy: false,
    missing: false,
    sending: false,
    accountBusy: false,
    modelConfig: initialModel,
    language: "en",
    decided: { current: new Map() },
    grantRead: { current: new Map() },
  };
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
  };
  function Harness() {
    const lifecycle = useConversationLifecycle(store, {
      connectTo: async () => {},
    });
    const account = useAccountActions(store, lifecycle, {
      post: (...args) => chat.post(...args),
    });
    const chat = useChat(store, lifecycle, account);
    hooks = { lifecycle, chat, account };
    return null;
  }
  renderToString(createElement(Harness));
  return { state, popup, replaceState, ...hooks };
}

function deferredResponse() {
  let resolve!: (response: Response) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<Response>((ok, fail) => {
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

afterEach(() => vi.unstubAllGlobals());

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
