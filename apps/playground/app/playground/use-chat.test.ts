import { LOCAL_ORIGINS } from "@poppy-lab/pap-core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createElement, type FormEvent } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { companyFromView } from "./company-state";
import { Conversation } from "./conversation";
import { CONVERSATION, type NativeDisclosure } from "./playground-state";
import { ACCOUNT_POST_TIMEOUT } from "./post-deadline";
import type { AccountActions } from "./use-account-actions";
import { useChat } from "./use-chat";
import type { ConversationLifecycle } from "./use-conversation-lifecycle";
import type { PlaygroundStore } from "./use-playground-store";
import type { Playground } from "./use-playground";

const conversation = "c".repeat(20);
const company = LOCAL_ORIGINS.harborline;
const modelConfig = {
  provider: "openai-compatible",
  model: "gpt-test",
  apiKey: "",
} as const;
const disclosure: NativeDisclosure = {
  id: "test-disclosure",
  company,
  operation: "setBudget",
  url: `${company}/poppy/budget/2026-12`,
  body: '{ "note": "<b>Keep exact spacing</b>" }',
};

const signedIn = (origin: string) =>
  companyFromView({ origin, name: "Company", signedIn: true });

function setup() {
  const state = {
    conversation,
    current: { current: conversation },
    named: () => ({ [CONVERSATION]: conversation }),
    modelConfig,
    companies: [signedIn(company)],
    former: [],
    language: "en",
    task: "Set a budget.",
    messages: [],
    setTask: vi.fn(),
    setError: vi.fn(),
    setBarNote: vi.fn(),
    setSending: vi.fn(),
    setAccountBusy: vi.fn((busy) => (state.busy = busy)),
    setForgetMemoryStatus: vi.fn(),
    setMessages: vi.fn(),
    takeLanguage: vi.fn(),
    addAnswerLines: vi.fn(),
    nativeCompany: undefined,
    nativeDisclosure: undefined,
  } as unknown as PlaygroundStore;
  state.setNativeCompany = vi.fn((origin) => {
    state.nativeCompany = origin;
  });
  state.setNativeDisclosure = vi.fn((preview) => {
    if (typeof preview !== "function") state.nativeDisclosure = preview;
  });
  const scope = new AbortController();
  const lifecycle = {
    conversationChange: ({ preservePreview = false } = {}) => {
      if (!preservePreview) state.setNativeDisclosure(undefined);
      return {
        isCurrent: () => !scope.signal.aborted,
        adopt: () => false,
        signal: scope.signal,
      };
    },
    canMutate: () => true,
    takeConversation: vi.fn(),
    showPendingMessages: () => vi.fn(),
    restore: vi.fn(),
  } as unknown as ConversationLifecycle;
  const account = {
    decisionBlocked: () => undefined,
    reconcileDecision: vi.fn(),
    accountAction: vi.fn(),
  } as unknown as AccountActions;
  const chat = (enabled = true) => useChat(state, lifecycle, account, enabled);
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockImplementation(async () => Response.json({ text: "Done." }));
  vi.stubGlobal("fetch", fetch);
  const send = () =>
    chat().send({ preventDefault() {} } as FormEvent<HTMLFormElement>);
  return { state, chat, send, fetch, lifecycle, account, scope };
}

function streamedReply() {
  return new Response(
    'event: message.delta\ndata: {"message":"m1","index":0,"text":"Part."}\n\n' +
      'event: answer\ndata: {"status":200,"headers":{},"body":{"text":"Done."}}\n\n',
    { headers: { "Content-Type": "text/event-stream" } },
  );
}

function truncatedStreamReply() {
  return new Response(
    'event: message.delta\ndata: {"message":"m1","index":0,"text":"Part."}\n\n',
    { headers: { "Content-Type": "text/event-stream" } },
  );
}

function streamedServerError() {
  return new Response(
    'event: answer\ndata: {"status":503,"headers":{},"body":{"error":"Upstream unavailable."}}\n\n',
    { headers: { "Content-Type": "text/event-stream" } },
  );
}

function messageUpdates(state: PlaygroundStore) {
  return vi
    .mocked(state.setMessages)
    .mock.calls.flatMap(([update]) =>
      typeof update === "function" ? update([]) : update,
    );
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("useChat local Native sessions", () => {
  it("offers local demo companies without recovery in an eligible conversation", () => {
    const { state, chat } = setup();
    state.companies.push(signedIn("https://other.example"));
    state.companies.push({
      ...signedIn(LOCAL_ORIGINS.juniper),
      signedIn: false,
    });
    state.companies.push({
      ...signedIn(LOCAL_ORIGINS.lantern),
      signedIn: false,
      recovery: "Sign in again.",
    });
    expect(chat().native?.companies.map((c) => c.origin)).toEqual([
      company,
      LOCAL_ORIGINS.juniper,
    ]);
    expect(chat().native?.selected).toBeUndefined();
    expect(chat(false).native).toBeUndefined();
    state.conversation = undefined;
    expect(chat().native).toBeUndefined();
    state.conversation = conversation;
    state.startingDirect = company;
    expect(chat().native).toBeUndefined();
    state.startingDirect = undefined;
    state.modelConfig = { ...modelConfig, provider: "anthropic" };
    expect(chat().native).toBeUndefined();
  });

  it("shows the sole eligible Company and distinguishes contextual, explicit and cleared sends", async () => {
    const { state, chat, send, fetch } = setup();
    const body = (turn: number) =>
      JSON.parse(String(fetch.mock.calls[turn]?.[1]?.body));
    expect(chat().native).toMatchObject({
      selected: { origin: company },
      automatic: true,
    });
    expect(state.nativeCompany).toBeUndefined();
    await send();
    expect(fetch.mock.calls[0]?.[0]).toBe("/api/chat?action=context");
    expect(body(0)).toMatchObject({ company, message: state.task });

    chat().native!.selectNativeCompany(company);
    expect(chat().native?.automatic).toBe(false);
    await send();
    expect(fetch.mock.calls[1]?.[0]).toBe("/api/chat?action=selected");
    expect(body(1)).toEqual(body(0));

    chat().native!.selectNativeCompany("");
    expect(chat().native?.selected).toBeUndefined();
    await send();
    expect(fetch.mock.calls[2]?.[0]).toBe("/api/chat?action=local");
    expect(body(2)).toMatchObject({ message: state.task, noDecisions: true });
    expect(body(2)).not.toHaveProperty("company");
    state.startingDirect = LOCAL_ORIGINS.juniper;
    await send();
    expect(fetch.mock.calls[3]?.[0]).toBe("/api/chat");
    expect(body(3)).toMatchObject({
      message: state.task,
      company: LOCAL_ORIGINS.juniper,
      direct: "start",
    });
    expect(body(3)).not.toHaveProperty("noDecisions");
    state.startingDirect = undefined;
    expect(chat().native?.selected).toBeUndefined();
  });

  it("sends unselected text as local SSE with several local Companies and leaves a suggested Company unselected", async () => {
    const { state, chat, send, fetch } = setup();
    const origin = LOCAL_ORIGINS.juniper;
    state.companies.push(signedIn(origin));
    fetch.mockResolvedValueOnce(
      Response.json({
        text: "Try Company.",
        suggestedCompany: { origin, name: "Company" },
      }),
    );
    expect(chat().native?.selected).toBeUndefined();
    await send();
    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      "/api/chat?action=local",
      expect.objectContaining({
        method: "POST",
        headers: {
          [CONVERSATION]: conversation,
          "Content-Type": "application/json",
          Accept: "text/event-stream, application/json",
        },
      }),
    );
    const body = JSON.parse(String(fetch.mock.calls[0]?.[1]?.body));
    expect(body).toMatchObject({
      ...modelConfig,
      message: state.task,
      noDecisions: true,
    });
    expect(body).not.toHaveProperty("company");
    const [update] = vi.mocked(state.setMessages).mock.lastCall!;
    const messages = typeof update === "function" ? update([]) : update;
    expect(messages.map((message) => message.text)).toContain("Try Company.");
    expect(state.setNativeCompany).not.toHaveBeenCalled();
    expect(chat().native?.selected).toBeUndefined();
  });

  it.each<[string, (state: PlaygroundStore) => void]>([
    [
      "a non-local connection",
      (s) => s.companies.push(signedIn("https://other.example")),
    ],
    [
      "a local Company in recovery",
      (s) => {
        s.companies[0]!.signedIn = false;
        s.companies[0]!.recovery = "Sign in again.";
      },
    ],
    ["no named conversation", (s) => (s.conversation = undefined)],
    [
      "another provider",
      (s) => (s.modelConfig = { ...modelConfig, provider: "anthropic" }),
    ],
    [
      "a parallel Company conversation",
      (s) => (s.companies[0]!.direct.canTalkDirectly = true),
    ],
    [
      "an active Direct Conversation",
      (s) => (s.companies[0]!.direct.direct = true),
    ],
    ["a Direct invitation", (s) => (s.companies[0]!.direct.invitation = "")],
    ["pending sign-in", (s) => (s.companies[0]!.authPending = true)],
    [
      "an unresolved operation",
      (s) =>
        s.companies[0]!.operations.push({
          operation_id: "op",
          revision: "r1",
          state: "uncertain",
          expires_at: new Date(Date.now() + 60_000).toISOString(),
        }),
    ],
  ])("keeps unselected text on normal chat with %s", async (_, change) => {
    const { state, chat, send, fetch } = setup();
    chat().native!.selectNativeCompany("");
    change(state);
    await send();
    const [path, request] = fetch.mock.calls[0]!;
    expect(path).toBe("/api/chat");
    expect(request?.headers).toMatchObject({
      Accept: "text/event-stream, application/json",
    });
    expect(JSON.parse(String(request?.body))).not.toHaveProperty("noDecisions");
  });

  it("keeps scripted suggestions on normal chat without changing the selection", async () => {
    const { state, chat, fetch } = setup();
    chat().native!.selectNativeCompany("");
    await chat().suggest("What's my balance?", company);
    expect(fetch.mock.calls[0]?.[0]).toBe("/api/chat");
    expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body))).toMatchObject({
      company,
      answer: { message: "What's my balance?" },
    });
    expect(state.nativeCompany).toBeNull();
  });

  it("shows the automatic Company, with both explicit selection and deselection available", () => {
    const { state, chat } = setup();
    const html = renderToStaticMarkup(
      createElement(Conversation, {
        p: {
          ...state,
          native: chat().native,
          canWrite: () => false,
          moreAccess: () => false,
          extensionSignIn: () => false,
          offersSignIn: () => false,
        } as unknown as Playground,
        transcript: { current: null },
        taskInput: { current: null },
      }),
    );
    expect(html).toContain(
      '<option value="context" disabled="" selected="">Company (automatic)</option>',
    );
    expect(html).toContain('<option value="">No company selected</option>');
    expect(html).toContain(`<option value="${company}">Company</option>`);
    expect(html).toContain("Draft locally");
  });

  it("uses automatic context for a sole signed-out local demo, hides Draft locally, and blocks draft and disclose", async () => {
    const { state, chat, send, fetch } = setup();
    state.companies = [
      companyFromView({ origin: company, name: "Company", signedIn: false }),
    ];
    state.nativeDisclosure = { preview: disclosure, model: modelConfig };

    expect(chat().native).toMatchObject({
      selected: { origin: company, signedIn: false },
      automatic: true,
      disclosure: undefined,
    });

    const html = renderToStaticMarkup(
      createElement(Conversation, {
        p: {
          ...state,
          native: chat().native,
          canWrite: () => false,
          moreAccess: () => false,
          extensionSignIn: () => false,
          offersSignIn: () => false,
        } as unknown as Playground,
        transcript: { current: null },
        taskInput: { current: null },
      }),
    );
    expect(html).toContain(
      '<option value="context" disabled="" selected="">Company (automatic)</option>',
    );
    expect(html).not.toContain("Draft locally");

    await chat().native!.draft();
    await chat().native!.disclose();
    expect(fetch).not.toHaveBeenCalled();

    await send();
    expect(fetch).toHaveBeenCalledOnce();
    expect(fetch.mock.calls[0]?.[0]).toBe("/api/chat?action=context");
    expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body))).toMatchObject({
      company,
      message: state.task,
      noDecisions: true,
    });
  });

  it("routes multi signed-out local demos via local or explicit selected and blocks draft and disclose", async () => {
    const { state, chat, send, fetch } = setup();
    const second = LOCAL_ORIGINS.juniper;
    state.companies = [
      companyFromView({ origin: company, name: "Company", signedIn: false }),
      companyFromView({ origin: second, name: "Juniper", signedIn: false }),
    ];

    expect(chat().native?.companies.map((c) => c.origin)).toEqual([
      company,
      second,
    ]);
    expect(chat().native?.selected).toBeUndefined();

    await send();
    expect(fetch.mock.calls[0]?.[0]).toBe("/api/chat?action=local");
    const localBody = JSON.parse(String(fetch.mock.calls[0]?.[1]?.body));
    expect(localBody).toMatchObject({
      message: state.task,
      noDecisions: true,
    });
    expect(localBody).not.toHaveProperty("company");

    chat().native!.selectNativeCompany(second);
    expect(chat().native?.selected).toMatchObject({
      origin: second,
      signedIn: false,
    });
    expect(chat().native?.automatic).toBe(false);

    state.nativeDisclosure = {
      preview: { ...disclosure, company: second },
      model: modelConfig,
    };
    await chat().native!.draft();
    await chat().native!.disclose();
    expect(fetch).toHaveBeenCalledTimes(1);

    await send();
    expect(fetch.mock.calls[1]?.[0]).toBe("/api/chat?action=selected");
    expect(JSON.parse(String(fetch.mock.calls[1]?.[1]?.body))).toMatchObject({
      company: second,
      message: state.task,
      noDecisions: true,
    });
  });

  it("keeps signed-out canTalkDirectly in Native while direct and invitation still exit Native", async () => {
    const { state, chat, send, fetch } = setup();
    state.companies = [
      companyFromView({
        origin: company,
        name: "Company",
        signedIn: false,
        directConversation: { conversation: true },
      }),
    ];
    expect(chat().native).toMatchObject({
      selected: { origin: company },
      automatic: true,
    });
    expect(chat().forgetMemory).toBeDefined();
    await send();
    expect(fetch.mock.calls[0]?.[0]).toBe("/api/chat?action=context");

    state.companies = [
      companyFromView({
        origin: company,
        name: "Company",
        signedIn: false,
        directConversation: { invitation: "" },
      }),
    ];
    expect(chat().native?.selected).toBeUndefined();
    expect(chat().forgetMemory).toBeUndefined();
    await send();
    expect(fetch.mock.calls[1]?.[0]).toBe("/api/chat");

    state.companies = [
      companyFromView({
        origin: company,
        name: "Company",
        signedIn: false,
        directConversation: { direct: true },
      }),
    ];
    expect(chat().native).toBeUndefined();
    expect(chat().forgetMemory).toBeUndefined();
    await send();
    expect(fetch.mock.calls[2]?.[0]).toBe("/api/chat");
  });

  it("stays in Native on typed Send during a sign-in-only question while clicking Sign in still uses accountAction", async () => {
    const { state, chat, send, fetch, account } = setup();
    const signInChoice = {
      label: "Sign in to Company",
      answer: { signin: { company, access: "read" as const } },
    };
    state.companies = [
      companyFromView({ origin: company, name: "Company", signedIn: false }),
    ];
    state.messages = [
      {
        role: "Own",
        text: "Sign in to view your account.",
        choices: [signInChoice],
      },
    ];

    expect(chat().native).toMatchObject({
      selected: { origin: company },
      automatic: true,
    });
    expect(chat().forgetMemory).toBeDefined();

    await send();
    expect(fetch).toHaveBeenCalledOnce();
    expect(fetch.mock.calls[0]?.[0]).toBe("/api/chat?action=context");
    expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body))).toMatchObject({
      company,
      message: state.task,
      noDecisions: true,
    });

    await chat().choose(signInChoice);
    expect(fetch).toHaveBeenCalledOnce();
    expect(account.accountAction).toHaveBeenCalledWith(
      "signin",
      company,
      undefined,
      "read",
      undefined,
      expect.any(Function),
      true,
    );

    // Mixed choices (non-signInOnly) still exit Native and block forgetMemory.
    state.messages = [
      {
        role: "Own",
        text: "Sign in or pick?",
        choices: [signInChoice, { label: "Company", answer: { company } }],
      },
    ];
    expect(chat().native?.selected).toBeUndefined();
    expect(chat().forgetMemory).toBeUndefined();
    await send();
    expect(fetch.mock.calls[1]?.[0]).toBe("/api/chat");
  });

  it("does not replace an explicit selection when only another Company remains", () => {
    const { state, chat } = setup();
    chat().native!.selectNativeCompany(company);
    state.companies = [signedIn(LOCAL_ORIGINS.juniper)];
    expect(chat().native?.selected).toBeUndefined();
    state.companies = [signedIn(company), signedIn(LOCAL_ORIGINS.juniper)];
    expect(chat().native?.selected?.origin).toBe(company);
    expect(chat().native?.automatic).toBe(false);
  });

  it.each([
    ["Company agent conversation", { conversation: true }],
    ["Direct Conversation", { direct: true }],
    ["Direct invitation", { invitation: "" }],
  ])("does not default during a %s", (_, directConversation) => {
    const { state, chat } = setup();
    state.companies = [
      companyFromView({
        origin: company,
        name: "Company",
        signedIn: true,
        directConversation,
      }),
    ];
    expect(chat().native?.selected).toBeUndefined();
  });

  it("only restores an automatic manual review with a server precondition", async () => {
    const { state, chat, send, fetch } = setup();
    const op = {
      operation_id: "op",
      revision: "r1",
      state: "proposed" as const,
      expires_at: new Date(Date.now() + 60000).toISOString(),
      tapOnly: true as const,
      requiresHumanApproval: true as const,
    };
    const c = signedIn(company);
    state.companies = [{ ...c, operations: [op] }];
    expect(chat().native?.selected).toBeUndefined();
    state.companies = [
      { ...c, operations: [{ ...op, reviewTag: "review-tag" }] },
    ];
    expect(chat().native).toMatchObject({ automatic: true, reviewing: true });
    await chat().native!.draft();
    expect(fetch).not.toHaveBeenCalled();
    await send();
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe("/api/chat?action=context");
    expect(new Headers(init?.headers).get("Accept")).toBe("application/json");
    expect(new Headers(init?.headers).get("X-Poppy-Review")).toBe("review-tag");
    const body = JSON.parse(String(init?.body));
    expect(body.noDecisions).toBe(true);
    expect(body).not.toHaveProperty("answer");
    expect(body).not.toHaveProperty("nativeReview");
    chat().native!.selectNativeCompany("");
    expect(chat().native?.selected).toBeUndefined();
  });

  it("continues only the exact server-confirmed residual prompt, without decision authority", async () => {
    const { state, chat, send, fetch } = setup();
    const ref = { company, proposal: "op", revision: "r1" };
    const op = {
      operation_id: "op",
      revision: "r1",
      state: "declined" as const,
      expires_at: new Date(Date.now() + 60000).toISOString(),
    };
    const c = signedIn(company);
    state.messages = [
      {
        role: "Own",
        text: "Approve?",
        choices: [
          { label: "Approve", answer: { approve: ref } },
          { label: "Decline", answer: { decline: ref } },
        ],
      },
    ];
    state.companies = [{ ...c, operations: [op] }];
    expect(chat().native?.selected).toBeUndefined();
    state.companies = [
      { ...c, operations: [{ ...op, revision: "r2", answeredPrompt: true }] },
    ];
    expect(chat().native?.selected).toBeUndefined();
    state.companies = [{ ...c, operations: [{ ...op, answeredPrompt: true }] }];
    expect(chat().native?.automatic).toBe(true);
    expect(chat().forgetMemory).toBeUndefined();
    await send();
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe("/api/chat?action=context");
    expect(new Headers(init?.headers).has("X-Poppy-Review")).toBe(false);
    expect(JSON.parse(String(init?.body))).toMatchObject({
      company,
      noDecisions: true,
    });
  });

  it("does not infer idle from a proposed card past its display deadline", () => {
    const { state, chat } = setup();
    state.companies = [
      {
        ...signedIn(company),
        operations: [
          {
            operation_id: "op",
            revision: "r1",
            state: "proposed",
            expires_at: new Date(0).toISOString(),
          },
        ],
      },
    ];
    expect(chat().native?.selected).toBeUndefined();
  });

  it("defers contextual selection to pending sign-in, operations, and questions", async () => {
    const { state, chat, send, fetch } = setup();
    const connection = { origin: company, name: "Company", signedIn: true };
    state.companies = [companyFromView({ ...connection, authPending: true })];
    expect(chat().native?.selected).toBeUndefined();
    const operation = {
      operation_id: "op",
      revision: "r1",
      state: "proposed" as const,
      expires_at: new Date(Date.now() + 60_000).toISOString(),
    };
    state.companies = [
      companyFromView({ ...connection, operations: [operation] }),
    ];
    expect(chat().native?.selected).toBeUndefined();
    state.companies = [signedIn(company)];
    state.former = [
      {
        origin: LOCAL_ORIGINS.juniper,
        name: "Former",
        url: LOCAL_ORIGINS.juniper,
        operations: [{ ...operation, state: "uncertain" }],
      },
    ];
    expect(chat().native?.selected).toBeUndefined();
    state.former = [];
    state.messages = [
      {
        role: "Own",
        text: "Which Company?",
        choices: [{ label: "Company", answer: { company } }],
      },
    ];
    expect(chat().native?.selected).toBeUndefined();
    await send();
    expect(fetch.mock.calls[0]?.[0]).toBe("/api/chat");
    expect(state.nativeCompany).toBeUndefined();
    state.messages = [];
    expect(chat().native?.automatic).toBe(true);
  });

  it.each(["local", "context", "selected"] as const)(
    "uses SSE transport for %s, restores on stream/network failure, and attaches non-mutating retry",
    async (action) => {
      const { state, chat, send, fetch, lifecycle, account } = setup();
      if (action === "local") chat().native!.selectNativeCompany("");
      if (action === "selected") chat().native!.selectNativeCompany(company);

      fetch.mockResolvedValueOnce(streamedReply());
      await send();
      fetch.mockResolvedValueOnce(
        Response.json(
          { error: "Not eligible.", operationState: "uncertain" },
          { status: 409 },
        ),
      );
      await send();
      fetch.mockRejectedValueOnce(new Error("Connection lost"));
      await send();
      fetch.mockResolvedValueOnce(truncatedStreamReply());
      await send();

      expect(fetch.mock.calls.map(([path]) => path)).toEqual(
        Array(4).fill(`/api/chat?action=${action}`),
      );
      for (const [, request] of fetch.mock.calls) {
        expect(request?.headers).toMatchObject({
          Accept: "text/event-stream, application/json",
        });
        expect(JSON.parse(String(request?.body)).noDecisions).toBe(true);
      }
      // Network drop and malformed/truncated SSE stream both read back via restore().
      expect(vi.mocked(lifecycle.restore).mock.calls).toEqual([
        [conversation],
        [conversation],
      ]);
      expect(account.reconcileDecision).not.toHaveBeenCalled();
      const expectedRetry = {
        retry: expect.objectContaining({
          native: expect.objectContaining({
            native: { action },
          }),
        }),
      };
      expect(messageUpdates(state)).toEqual([
        { role: "Agent", text: "Part.", streaming: "m1" },
        { role: "Agent", text: "Done.", steps: [] },
        { role: "Error", text: "Not eligible." },
        { role: "Error", text: "Connection lost", ...expectedRetry },
        { role: "Agent", text: "Part.", streaming: "m1" },
        { role: "Error", text: expect.any(String), ...expectedRetry },
      ]);
    },
  );

  it.each(["draft", "disclose", "review"] as const)(
    "keeps %s buffered JSON without SSE parsing or reconciliation and never attaches retry to disclose",
    async (kind) => {
      const { state, chat, send, fetch, lifecycle, account } = setup();
      if (kind === "review") {
        state.companies = [
          {
            ...signedIn(company),
            operations: [
              {
                operation_id: "op",
                revision: "r1",
                state: "proposed",
                expires_at: new Date(Date.now() + 60_000).toISOString(),
                tapOnly: true,
                requiresHumanApproval: true,
                reviewTag: "review-tag",
              },
            ],
          },
        ];
      }
      const action = kind === "review" ? "context" : kind;
      async function submit() {
        if (kind === "draft") await chat().native!.draft();
        else if (kind === "disclose") {
          state.nativeDisclosure = { preview: disclosure, model: modelConfig };
          await chat().native!.disclose();
        } else await send();
      }

      fetch.mockResolvedValueOnce(
        Response.json(
          { error: "Not eligible.", operationState: "uncertain" },
          { status: 409 },
        ),
      );
      await submit();
      expect(fetch).toHaveBeenCalledOnce();
      fetch.mockRejectedValueOnce(new Error("Connection lost"));
      await submit();
      fetch.mockResolvedValueOnce(streamedReply());
      await submit();
      expect(fetch.mock.calls.map(([path]) => path)).toEqual(
        Array(3).fill(`/api/chat?action=${action}`),
      );
      for (const [, request] of fetch.mock.calls) {
        expect(request?.headers).toMatchObject({ Accept: "application/json" });
        const body = JSON.parse(String(request?.body));
        if (kind === "draft" || kind === "disclose")
          expect(body).not.toHaveProperty("noDecisions");
        else expect(body.noDecisions).toBe(true);
      }
      if (kind === "disclose") {
        expect(vi.mocked(lifecycle.restore).mock.calls).toEqual([
          [conversation],
          [conversation],
        ]);
      } else expect(lifecycle.restore).not.toHaveBeenCalled();
      expect(account.reconcileDecision).not.toHaveBeenCalled();
      const updated = messageUpdates(state);
      expect(updated.some((message) => message.streaming)).toBe(false);
      const expectedNative =
        kind === "review"
          ? { action: "context", tag: "review-tag" }
          : { action };
      const expectedRetry =
        kind === "disclose"
          ? {}
          : {
              retry: expect.objectContaining({
                native: expect.objectContaining({
                  native: expectedNative,
                }),
              }),
            };
      expect(updated).toEqual([
        { role: "Error", text: "Not eligible." },
        {
          role: "Error",
          text:
            kind === "disclose"
              ? expect.stringContaining("pending proposal")
              : "Connection lost",
          ...expectedRetry,
        },
        { role: "Error", text: expect.any(String), ...expectedRetry },
      ]);
      if (kind === "disclose") {
        for (const message of updated) expect(message.retry).toBeUndefined();
      }
    },
  );

  it.each(["local", "context", "selected"] as const)(
    "retries %s cleanly after malformed SSE stream and SSE-wrapped 5xx failures",
    async (action) => {
      const { state, chat, send, fetch, lifecycle } = setup();
      state.setMessages = vi.fn((update) => {
        state.messages =
          typeof update === "function" ? update(state.messages) : update;
      });
      lifecycle.showPendingMessages = (said) => {
        if (said.length) state.messages = [...state.messages, ...said];
        return vi.fn();
      };
      if (action === "local") chat().native!.selectNativeCompany("");
      if (action === "selected") chat().native!.selectNativeCompany(company);

      // 1. Truncated SSE stream triggers restore, strips streaming bubble, and retries cleanly.
      fetch.mockResolvedValueOnce(truncatedStreamReply());
      await send();
      expect(lifecycle.restore).toHaveBeenCalledExactlyOnceWith(conversation);
      expect(state.messages.some((m) => m.streaming)).toBe(false);
      const streamErrIndex = state.messages.findIndex(
        (m) => m.role === "Error",
      );
      expect(streamErrIndex).toBeGreaterThan(-1);
      expect(state.messages[streamErrIndex]?.retry?.native?.native).toEqual({
        action,
      });

      fetch.mockResolvedValueOnce(streamedReply());
      await chat().retryMessage(streamErrIndex);
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(fetch.mock.calls[1]?.[0]).toBe(`/api/chat?action=${action}`);
      expect(fetch.mock.calls[1]?.[1]?.headers).toMatchObject({
        Accept: "text/event-stream, application/json",
      });
      expect(state.messages.some((m) => m.role === "Error")).toBe(false);
      expect(state.messages.some((m) => m.streaming)).toBe(false);
      expect(state.messages.at(-1)).toMatchObject({
        role: "Agent",
        text: "Done.",
      });

      // 2. SSE-wrapped 5xx reply sets retry and retryMessage re-sends the exact action.
      state.task = "Second streamed attempt.";
      fetch.mockResolvedValueOnce(streamedServerError());
      await send();
      const sse5xxIndex = state.messages.findIndex((m) => m.role === "Error");
      expect(sse5xxIndex).toBeGreaterThan(-1);
      expect(state.messages[sse5xxIndex]?.text).toBe("Upstream unavailable.");
      expect(state.messages[sse5xxIndex]?.retry?.native?.native).toEqual({
        action,
      });

      fetch.mockResolvedValueOnce(streamedReply());
      await chat().retryMessage(sse5xxIndex);
      expect(fetch).toHaveBeenCalledTimes(4);
      expect(fetch.mock.calls[3]?.[0]).toBe(`/api/chat?action=${action}`);
      expect(state.messages.some((m) => m.role === "Error")).toBe(false);
      expect(state.messages.at(-1)).toMatchObject({
        role: "Agent",
        text: "Done.",
      });
    },
  );

  it.each(["local", "context", "selected", "draft"] as const)(
    "retries %s with the exact native action after a network error or 5xx reply",
    async (action) => {
      const { state, chat, send, fetch, lifecycle } = setup();
      state.setMessages = vi.fn((update) => {
        state.messages =
          typeof update === "function" ? update(state.messages) : update;
      });
      lifecycle.showPendingMessages = (said) => {
        if (said.length) state.messages = [...state.messages, ...said];
        return vi.fn();
      };
      if (action === "local") chat().native!.selectNativeCompany("");
      if (action === "selected") chat().native!.selectNativeCompany(company);
      const submit = () =>
        action === "draft" ? chat().native!.draft() : send();

      // 1. Network error sets retry and retryMessage re-sends the exact action.
      fetch.mockRejectedValueOnce(new Error("Connection lost"));
      await submit();
      const netErrIndex = state.messages.findIndex((m) => m.role === "Error");
      expect(netErrIndex).toBeGreaterThan(-1);
      expect(state.messages[netErrIndex]?.retry?.native?.native).toEqual({
        action,
      });

      fetch.mockResolvedValueOnce(
        Response.json(
          action === "draft"
            ? { text: "Drafted.", disclosure }
            : { text: "Recovered." },
        ),
      );
      await chat().retryMessage(netErrIndex);
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(fetch.mock.calls[1]?.[0]).toBe(fetch.mock.calls[0]?.[0]);
      expect(fetch.mock.calls[1]?.[1]?.headers).toEqual(
        fetch.mock.calls[0]?.[1]?.headers,
      );
      expect(fetch.mock.calls[1]?.[1]?.body).toEqual(
        fetch.mock.calls[0]?.[1]?.body,
      );
      expect(state.messages.some((m) => m.role === "Error")).toBe(false);
      expect(state.messages.filter((m) => m.role === "You")).toHaveLength(1);
      if (action === "draft") {
        expect(chat().native!.disclosure).toEqual(disclosure);
      }

      // 2. 5xx reply sets retry and retryMessage re-sends the exact action.
      state.task = "Second attempt.";
      fetch.mockResolvedValueOnce(
        Response.json({ error: "Upstream unavailable." }, { status: 503 }),
      );
      await submit();
      const serverErrIndex = state.messages.findIndex(
        (m) => m.role === "Error",
      );
      expect(serverErrIndex).toBeGreaterThan(-1);
      expect(state.messages[serverErrIndex]?.retry?.native?.native).toEqual({
        action,
      });

      fetch.mockResolvedValueOnce(Response.json({ text: "Recovered again." }));
      await chat().retryMessage(serverErrIndex);
      expect(fetch).toHaveBeenCalledTimes(4);
      expect(fetch.mock.calls[3]?.[0]).toBe(`/api/chat?action=${action}`);
      expect(fetch.mock.calls[3]?.[1]?.body).toEqual(
        fetch.mock.calls[2]?.[1]?.body,
      );

      // 3. 4xx reply does not set retry and never replays.
      state.task = "Third attempt.";
      fetch.mockResolvedValueOnce(
        Response.json({ error: "Not eligible." }, { status: 409 }),
      );
      await submit();
      const clientErrIndex = state.messages.findIndex(
        (m) => m.role === "Error",
      );
      expect(clientErrIndex).toBeGreaterThan(-1);
      expect(state.messages[clientErrIndex]?.retry).toBeUndefined();
      await chat().retryMessage(clientErrIndex);
      expect(fetch).toHaveBeenCalledTimes(5);
    },
  );

  it("preserves X-Poppy-Review on context retry and respects canMutate, busy, and conversationChange", async () => {
    const { state, chat, send, fetch, lifecycle } = setup();
    state.setMessages = vi.fn((update) => {
      state.messages =
        typeof update === "function" ? update(state.messages) : update;
    });
    lifecycle.showPendingMessages = (said) => {
      if (said.length) state.messages = [...state.messages, ...said];
      return vi.fn();
    };
    state.companies = [
      {
        ...signedIn(company),
        operations: [
          {
            operation_id: "op",
            revision: "r1",
            state: "proposed",
            expires_at: new Date(Date.now() + 60_000).toISOString(),
            tapOnly: true,
            requiresHumanApproval: true,
            reviewTag: "review-tag",
          },
        ],
      },
    ];
    fetch.mockRejectedValueOnce(new Error("Connection lost"));
    await send();
    const errIndex = state.messages.findIndex((m) => m.role === "Error");
    expect(errIndex).toBeGreaterThan(-1);
    const snapshot = [...state.messages];

    // Guard 1: canMutate() === false
    lifecycle.canMutate = () => false;
    await chat().retryMessage(errIndex);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(state.messages).toEqual(snapshot);
    lifecycle.canMutate = () => true;

    // Guard 2: busy === true
    state.busy = true;
    await chat().retryMessage(errIndex);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(state.messages).toEqual(snapshot);
    state.busy = false;

    // Guard 3: conversationChange() returns undefined
    const origChange = lifecycle.conversationChange;
    lifecycle.conversationChange = () => undefined;
    await chat().retryMessage(errIndex);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(state.messages).toEqual(snapshot);
    lifecycle.conversationChange = origChange;

    // Allowed retry preserves X-Poppy-Review header
    fetch.mockResolvedValueOnce(Response.json({ text: "Reviewed." }));
    await chat().retryMessage(errIndex);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls[1]?.[0]).toBe("/api/chat?action=context");
    expect(
      new Headers(fetch.mock.calls[1]?.[1]?.headers).get("X-Poppy-Review"),
    ).toBe("review-tag");
  });

  it("never sets retry or replays disclose on 5xx, network error, or truncated JSON", async () => {
    const { state, chat, fetch, lifecycle } = setup();
    state.setMessages = vi.fn((update) => {
      state.messages =
        typeof update === "function" ? update(state.messages) : update;
    });
    lifecycle.showPendingMessages = (said) => {
      if (said.length) state.messages = [...state.messages, ...said];
      return vi.fn();
    };

    const failures: Array<() => void> = [
      () =>
        fetch.mockResolvedValueOnce(
          Response.json({ error: "Server error." }, { status: 502 }),
        ),
      () => fetch.mockRejectedValueOnce(new Error("Connection lost")),
      () =>
        fetch.mockResolvedValueOnce(
          new Response('{"text":"truncated', {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
        ),
    ];

    for (const [attempt, fail] of failures.entries()) {
      state.nativeDisclosure = { preview: disclosure, model: modelConfig };
      fail();
      await chat().native!.disclose();
      const errIndex = state.messages.findIndex((m) => m.role === "Error");
      expect(errIndex).toBeGreaterThan(-1);
      expect(state.messages[errIndex]?.retry).toBeUndefined();
      await chat().retryMessage(errIndex);
      expect(fetch).toHaveBeenCalledTimes(attempt + 1);
    }

    // Single restore() readback on network error and truncated JSON (not 5xx JSON reply).
    expect(vi.mocked(lifecycle.restore).mock.calls).toEqual([
      [conversation],
      [conversation],
    ]);
  });

  it("keeps ordinary posts streaming, even when they name the visible Native Company", async () => {
    const { state, chat, fetch } = setup();
    fetch.mockResolvedValueOnce(streamedReply());
    await chat().post({ message: state.task, company }, []);
    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      "/api/chat",
      expect.objectContaining({
        headers: expect.objectContaining({
          Accept: "text/event-stream, application/json",
        }),
      }),
    );
    expect(messageUpdates(state)).toEqual([
      { role: "Agent", text: "Part.", streaming: "m1" },
      { role: "Agent", text: "Done.", steps: [] },
    ]);
  });

  it("keeps a pending decision blocked for ordinary text and buttons", async () => {
    const { state, chat, send, fetch, account } = setup();
    const choice = {
      label: "Approve",
      answer: { approve: { company, proposal: "op", revision: "r1" } },
    };
    account.decisionBlocked = () => "Approval pending.";
    state.messages = [{ role: "Own", text: "Approve?", choices: [choice] }];
    await chat().choose(choice);
    expect(fetch).not.toHaveBeenCalled();
    expect(state.setError).toHaveBeenCalledWith("Approval pending.");

    await send();
    expect(fetch).toHaveBeenCalledOnce();
    const [path, request] = fetch.mock.calls[0]!;
    expect(path).toBe("/api/chat");
    expect(JSON.parse(String(request?.body))).toMatchObject({
      message: state.task,
      noDecisions: true,
    });
  });

  it("previews draft wire text without sharing until a separate click", async () => {
    const { chat, fetch, lifecycle } = setup();
    chat().native!.selectNativeCompany(company);
    fetch.mockResolvedValueOnce(
      Response.json({ text: "Drafted.", disclosure }),
    );
    expect(chat().native!.disclosure).toBeUndefined();
    await chat().native!.draft();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(chat().native!.disclosure).toEqual(disclosure);
    expect(lifecycle.takeConversation).toHaveBeenCalledOnce();
    const [path, draft] = fetch.mock.calls[0]!;
    expect(path).toBe("/api/chat?action=draft");
    expect(draft).toMatchObject({
      method: "POST",
      headers: { [CONVERSATION]: conversation, Accept: "application/json" },
    });
    expect(draft?.headers).not.toHaveProperty("X-Poppy-Disclosure");
    const draftBody = JSON.parse(String(draft?.body));
    expect(draftBody).toMatchObject({
      ...modelConfig,
      company,
      message: "Set a budget.",
    });

    fetch.mockResolvedValueOnce(
      Response.json({ text: "Stale." }, { status: 409 }),
    );
    await chat().native!.disclose();
    const [disclosePath, request] = fetch.mock.calls[1]!;
    expect(disclosePath).toBe("/api/chat?action=disclose");
    expect(request).toMatchObject({
      method: "POST",
      headers: {
        [CONVERSATION]: conversation,
        "X-Poppy-Disclosure": disclosure.id,
      },
    });
    expect(JSON.parse(String(request?.body))).toEqual({
      ...draftBody,
      message: "Share these details.",
    });
    expect(chat().native!.disclosure).toBeUndefined();
    await chat().native!.disclose();
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("drops stale previews on a company switch or subsequent turn and rejects the wrong company", async () => {
    const { state, chat, send, fetch } = setup();
    const second = LOCAL_ORIGINS.juniper;
    state.companies.push(signedIn(second));
    chat().native!.selectNativeCompany(company);
    fetch.mockResolvedValueOnce(
      Response.json({ text: "Drafted.", disclosure }),
    );
    await chat().native!.draft();
    chat().native!.selectNativeCompany(second);
    chat().native!.selectNativeCompany(company);
    expect(chat().native!.disclosure).toBeUndefined();

    fetch.mockResolvedValueOnce(
      Response.json({
        text: "Drafted.",
        disclosure: { ...disclosure, company: second },
      }),
    );
    await chat().native!.draft();
    expect(chat().native!.disclosure).toBeUndefined();

    fetch.mockResolvedValueOnce(
      Response.json({ text: "Drafted.", disclosure }),
    );
    await chat().native!.draft();
    await send();
    expect(chat().native!.disclosure).toBeUndefined();
  });
});

describe("useChat forget agent memory", () => {
  const prepareReply = () => Response.json({ challenge: "opaque", turns: 2 });
  function forgetSetup(confirmed = true) {
    const result = setup();
    const confirm = vi.fn(() => confirmed);
    vi.stubGlobal("window", { confirm });
    result.state.nativeCompany = company;
    result.state.nativeDisclosure = { preview: disclosure, model: modelConfig };
    result.fetch.mockResolvedValueOnce(prepareReply());
    return { ...result, confirm };
  }

  it("confirms an exact count before sending only the challenge and reading back", async () => {
    const { state, chat, fetch, confirm, lifecycle, account } = forgetSetup();
    const atConfirmation = vi.fn();
    confirm.mockImplementationOnce(() => {
      atConfirmation(fetch.mock.calls.length, state.busy);
      return true;
    });
    fetch.mockResolvedValueOnce(Response.json({ forgotten: true }));
    await chat().forgetMemory!();
    expect(atConfirmation).toHaveBeenCalledExactlyOnceWith(1, true);
    expect(confirm).toHaveBeenCalledExactlyOnceWith(
      expect.stringMatching(
        /2 model dialogue entries.*transcript, permissions, proposals and standing rules.*saved draft will become invalid/i,
      ),
    );
    expect(fetch.mock.calls).toEqual(
      [{ prepare: true }, { confirm: "opaque" }].map((body) => [
        "/api/chat?action=forget",
        {
          method: "POST",
          redirect: "error",
          signal: expect.any(AbortSignal),
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
            [CONVERSATION]: conversation,
          },
          body: JSON.stringify(body),
        },
      ]),
    );
    expect(lifecycle.restore).toHaveBeenCalledExactlyOnceWith(
      conversation,
      true,
      { resumeConsent: false },
    );
    expect(state.nativeDisclosure).toBeUndefined();
    expect(state.nativeCompany).toBeUndefined();
    expect(state.busy).toBe(false);
    expect(state.setForgetMemoryStatus).toHaveBeenLastCalledWith(
      "Agent memory forgotten.",
    );
    expect(state.setMessages).not.toHaveBeenCalled();
    expect(state.setTask).not.toHaveBeenCalled();
    expect(account.reconcileDecision).not.toHaveBeenCalled();
  });

  it("leaves the draft and manual selection alone when the person cancels", async () => {
    const { state, chat, fetch, confirm, lifecycle } = forgetSetup(false);
    await chat().forgetMemory!();
    expect(confirm).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledOnce();
    expect(state.nativeDisclosure?.preview).toEqual(disclosure);
    expect(state.nativeCompany).toBe(company);
    expect(lifecycle.restore).not.toHaveBeenCalled();
    expect(state.setForgetMemoryStatus).toHaveBeenLastCalledWith(
      "Memory reset cancelled.",
    );
  });

  it("does not confirm after a conversation change or abandoned scope", async () => {
    const { state, chat, fetch, confirm, scope, lifecycle } = forgetSetup();
    const forget = chat().forgetMemory!();
    await Promise.resolve();
    state.current.current = "another_conversation";
    scope.abort();
    await forget;
    expect(confirm).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledOnce();
    expect(lifecycle.restore).not.toHaveBeenCalled();
  });

  it("invalidates the local draft and refreshes without retry when confirmation times out", async () => {
    vi.useFakeTimers();
    const { state, chat, fetch, lifecycle } = forgetSetup();
    fetch.mockImplementationOnce(() => new Promise(() => {}));
    const forget = chat().forgetMemory!();
    await vi.advanceTimersByTimeAsync(ACCOUNT_POST_TIMEOUT);
    await forget;
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls[1]?.[1]?.signal?.aborted).toBe(true);
    expect(state.nativeDisclosure).toBeUndefined();
    expect(state.nativeCompany).toBeUndefined();
    expect(lifecycle.restore).toHaveBeenCalledExactlyOnceWith(
      conversation,
      true,
      { resumeConsent: false },
    );
    expect(state.setForgetMemoryStatus).toHaveBeenLastCalledWith(
      "Could not confirm whether agent memory was forgotten.",
    );
    expect(state.busy).toBe(false);
  });

  it("offers forgetting for signed-out local demo connections but not outside the local idle workspace", async () => {
    const { state, chat, fetch } = setup();
    state.companies[0]!.signedIn = false;
    state.modelConfig = { ...modelConfig, provider: "demo" };
    expect(chat().native).toBeUndefined();
    const html = renderToStaticMarkup(
      createElement(Conversation, {
        p: {
          ...state,
          forgetMemory: chat().forgetMemory,
          forgetMemoryStatus: "Agent memory forgotten.",
          canWrite: () => false,
          moreAccess: () => false,
          extensionSignIn: () => false,
          offersSignIn: () => false,
        } as unknown as Playground,
        transcript: { current: null },
        taskInput: { current: null },
      }),
    );
    expect(html).toContain('class="native-controls"');
    expect(html).toContain(
      '<button type="button" class="ghost-button">Forget agent memory</button>',
    );
    expect(html).toContain(
      '<span role="status">Agent memory forgotten.</span>',
    );
    expect(chat(false).forgetMemory).toBeUndefined();
    state.busy = true;
    await chat().forgetMemory!();
    expect(fetch).not.toHaveBeenCalled();
    state.busy = false;
    state.companies[0]!.authPending = true;
    expect(chat().forgetMemory).toBeUndefined();
    state.companies = [signedIn("https://other.example")];
    expect(chat().forgetMemory).toBeUndefined();
  });
});
