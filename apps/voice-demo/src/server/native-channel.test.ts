import { afterEach, describe, expect, it, vi } from "vitest";
import { account, accountView } from "@poppy-lab/pap-agent/account";
import { loadAccount } from "@poppy-lab/pap-agent/account-store";
import { v1 } from "@poppy-lab/pap-agent/api-http";
import { createIdentity } from "@poppy-lab/pap-client";
import * as chat from "@poppy-lab/pap-agent/chat";
import { runWithAgentRuntime } from "@poppy-lab/pap-agent/deployment";
import {
  connected,
  discovered,
  NativeWorkspace,
  voiceRehearsal,
  rehearseChannelTurn,
  rehearseLocalChat,
  softwareAuthenticator,
} from "@poppy-lab/pap-agent/testing";
import { PoppyExternalClient } from "../client/lib/poppy-client.ts";
import { createApp } from "./app.ts";
import {
  canUseVoiceApproval,
  pendingProposals,
} from "../client/lib/voice-approval.ts";
import {
  createRun,
  loadRun,
  memoryBackend,
  saveRun,
} from "@poppy-lab/pap-agent/runs";

const target = "http://localhost:3000";
const origin = "http://localhost:4600";
const registration = vi.hoisted(() => vi.fn());
const companyNetwork = vi.hoisted(() =>
  vi.fn<
    (
      url: string,
      init?: RequestInit,
      allowed?: unknown,
      dpop?: { token?: string },
    ) => Promise<unknown>
  >(async () => {
    throw Error("Unexpected Company contact");
  }),
);
vi.mock("@simplewebauthn/browser", () => ({ startRegistration: registration }));
vi.mock("@poppy-lab/pap-client", async (original) => ({
  ...(await original<typeof import("@poppy-lab/pap-client")>()),
  discoverCompany: companyNetwork,
  protocolRequest: companyNetwork,
}));
let now = Date.now();
afterEach(() => {
  vi.useRealTimers();
  companyNetwork.mockReset();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

async function withVoice(
  test: (
    client: PoppyExternalClient,
    messages: Request[],
    host: Awaited<ReturnType<typeof voiceRehearsal>>,
    passkey: ReturnType<typeof softwareAuthenticator>,
  ) => Promise<void>,
  inference?: (
    body: string,
    signal: AbortSignal | null | undefined,
  ) => Response,
) {
  // Keep the real per-minute admission limit independent across fixtures.
  vi.useFakeTimers({ toFake: ["Date"], now: (now += 61000) });
  const host = await voiceRehearsal();
  vi.stubEnv("NODE_ENV", "development");
  const authenticator = softwareAuthenticator(target);
  registration.mockImplementation(({ optionsJSON }) =>
    authenticator.create(optionsJSON),
  );
  const messages: Request[] = [];
  const app = createApp({
    allowedTargets: [target],
    defaultTarget: target,
    accessSecret: "",
    openAiApiKey: "",
    fetchImpl: async (url, init) => {
      const req = new Request(url, init);
      if (new URL(req.url).pathname.endsWith("/messages"))
        messages.push(req.clone());
      return v1(req, {
        get: () => undefined,
        set: () => {
          throw Error("Unexpected cookie");
        },
      });
    },
  });
  vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
    if (String(path) === "https://api.openai.com/v1/responses" && inference)
      return inference(String(init.body), init.signal);
    if (!path.startsWith("/api/poppy/"))
      throw Error("Unexpected network request");
    const headers = new Headers(init.headers);
    headers.set("origin", origin);
    headers.set("cookie", "visitor=not-an-authority");
    return app.request(origin + path, { ...init, headers });
  });
  await runWithAgentRuntime(
    {
      storage: host.storage,
      serving: true,
      accountOrigins: [
        "https://grocery-demo.poppylab.dev",
        "https://cedar.example",
        "https://aster.example",
      ],
    },
    () => test(new PoppyExternalClient(target), messages, host, authenticator),
  );
}

async function signInBrowser(
  conversation: string,
  passkey: ReturnType<typeof softwareAuthenticator>,
  accountId: string,
) {
  // Start with a fresh cookie jar and use the same passkey, not the Voice bearer.
  const jar = new Map<string, string>();
  const cookies = {
    get: (name: string) =>
      jar.has(name) ? { value: jar.get(name)! } : undefined,
    set: (name: string, value: string) => jar.set(name, value),
  };
  const page = (path: string, body: object, extraHeaders?: HeadersInit) => {
    const headers = new Headers(extraHeaders);
    headers.set("origin", target);
    headers.set("content-type", "application/json");
    headers.set("x-poppy-conversation", conversation);
    return new Request(target + path, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });
  };
  const options = await v1(page("/api/v1/sessions/options", {}), cookies);
  expect(options.status).toBe(200);
  const challenge = await options.json();
  const login = await v1(
    page("/api/v1/sessions", {
      ceremony: challenge.ceremony,
      credential: await passkey.get(challenge.options),
      device: "Browser",
    }),
    cookies,
  );
  expect(login.status).toBe(201);
  const session = await login.json();
  expect(session).toMatchObject({ account: { id: accountId } });
  expect(session).not.toHaveProperty("tokens");
  return { cookies, page };
}

it("keeps a Voice bearer external and refuses unsupported Native turns without ordinary fallback", async () => {
  await withVoice(async (client, messages) => {
    const { tokens } = await client.createAccountWithPasskey();
    const { id } = await client.startConversation();
    const baseline = await client.sendMessageStream(
      id,
      {
        text: "Hello",
        model: { provider: "demo" },
        language: "en",
        noDecisions: true,
      },
      vi.fn(),
    );
    expect(baseline.messages.length).toBeGreaterThan(0);
    const state = await client.getConversation(id);
    expect(state.messages).toEqual(baseline.state.messages);
    messages.length = 0;
    const turn = vi
      .spyOn(chat, "chatTurn")
      .mockImplementation(rehearseChannelTurn);
    const payload = {
      text: "Yes, approve it",
      model: { provider: "demo" as const },
      language: "en" as const,
    };
    for (const body of [payload, { ...payload, noDecisions: true as const }]) {
      const event = vi.fn();
      await expect(
        client.sendMessageStream(state.id, body, event),
      ).rejects.toMatchObject({
        status: 400,
        code: "unsupported_native_turn",
      });
      expect(event).not.toHaveBeenCalled();
      const sent = messages.at(-1)!;
      expect(sent.headers.has("cookie")).toBe(false);
      expect(sent.headers.has("origin")).toBe(false);
      expect(
        sent.headers.get("authorization") === `Bearer ${tokens.accessToken}`,
      ).toBe(true);
      expect(sent.headers.get("poppy-voice")).toBe("1");
      expect(sent.headers.get("accept")).toContain("text/event-stream");
      expect(await sent.json()).toEqual(body);
    }
    expect(messages).toHaveLength(2);
    const invalid = await fetch(`/api/poppy/conversations/${id}/messages`, {
      method: "POST",
      headers: {
        "x-poppy-target": target,
        "poppy-voice": "1",
        authorization: `Bearer ${tokens.accessToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ ...payload, noDecisions: false }),
    });
    expect(invalid.status).toBe(400);
    expect(turn).toHaveBeenCalledTimes(2);
    for (const [input, caller] of turn.mock.calls) {
      expect(input).toMatchObject({
        conversation: state.id,
        requireConversation: true,
        voice: true,
      });
      expect(caller).toMatchObject({
        localDev: false,
        account: { via: "bearer", session: tokens.session },
      });
    }
    expect(await client.getConversation(state.id)).toEqual(state);
  });
});

it("buffers Native Voice replies and hands the exact pending proposal off to the browser for decline", async () => {
  const inputs: string[] = [];
  const answers = [
    "I will remember the blue notebook.",
    "The notebook was blue.",
    "2 + 3 = 5. Calculation only.",
  ];
  const model = {
    provider: "openai-compatible" as const,
    model: "gpt-6-luna",
    apiKey: "offline-fixture",
  };
  await withVoice(
    async (client, messages, host, passkey) => {
      const { account: voiceAccount } = await client.createAccountWithPasskey();
      const other = await client.startConversation();
      const sibling = await client.sendMessageStream(
        other.id,
        { text: "SIBLING_MARKER", model: { provider: "demo" } },
        vi.fn(),
      );
      expect(
        sibling.state.messages.some((m) => m.text === "SIBLING_MARKER"),
      ).toBe(true);
      messages.length = 0;
      const { id } = await client.startConversation();
      let saved = 0;
      const turn = vi
        .spyOn(chat, "chatTurn")
        .mockImplementation(async (input, caller) => {
          const result = await host.chatTurn(input, caller);
          if (result.status === 200) saved++;
          return result;
        });
      const texts = [
        "Remember my blue notebook.",
        "What colour was the notebook?",
        "Calculate 2 + 3.",
      ];
      for (const [i, text] of texts.entries()) {
        const event = vi.fn(
          (_value: import("../shared/types.ts").TurnEvent) => saved,
        );
        const answer = await client.sendMessageStream(
          id,
          {
            text,
            model,
            language: "en",
            ...(i ? { noDecisions: true as const } : {}),
          },
          event,
        );
        expect(answer.messages.map((m) => m.text)).toEqual([text, answers[i]]);
        expect(answer.replaced).toBe(false);
        expect(answer.state.messages).toEqual(
          (await client.getConversation(id)).messages,
        );
        expect(answer.state.proposals).toEqual([]);
        // v1 emits sentence deltas and a final turn after the guarded save.
        const events = event.mock.calls.map(([e]) => e);
        expect(events.at(-1)?.type).toBe("turn");
        expect(
          events
            .slice(0, -1)
            .map((e) => (e.type === "message.delta" ? e.text : "unexpected"))
            .join(""),
        ).toBe(answers[i]);
        expect(new Set(event.mock.results.map((r) => r.value))).toEqual(
          new Set([i + 1]),
        );
        expect(turn.mock.calls[i]![1]).toMatchObject({
          localDev: false,
          account: { via: "bearer" },
        });
      }
      expect(inputs).toHaveLength(4);
      expect(inputs[1]).toContain(texts[0]);
      expect(inputs.join("")).not.toContain("SIBLING_MARKER");
      expect((await client.getConversation(other.id)).messages).toEqual(
        sibling.state.messages,
      );
      for (const req of inputs)
        expect(
          JSON.parse(req).tools.map((t: { name: string }) => t.name),
        ).toEqual(["calculate"]);
      expect(JSON.parse(inputs[3]!).input).toContainEqual(
        expect.objectContaining({
          type: "function_call_output",
          call_id: "calc_1",
          output: expect.stringContaining("5"),
        }),
      );
      expect((await messages[1]!.json()).noDecisions).toBe(true);
      const state = await client.getConversation(id);
      expect(state.messages.map((m) => m.text)).toEqual([
        texts[0],
        answers[0],
        texts[1],
        answers[1],
        texts[2],
        answers[2],
      ]);
      // A pending card known only to the server must not become authority
      // for either kind of message. Use the same authenticated account.
      const visitor = turn.mock.calls[0]![1].user(true);
      const pending = await createRun(visitor);
      const company = "https://grocery-demo.poppylab.dev";
      vi.stubEnv("POPPY_IDENTITY", JSON.stringify(await createIdentity()));
      const ref = { company, proposal: "op_1", revision: "r1" };
      const connection = connected(
        company,
        "Juniper",
        "poppy:read poppy:write",
      );
      connection.visitor = visitor;
      connection.companyAccount = "juniper-account";
      connection.incarnation = crypto.randomUUID();
      connection.consentVersion = 1;
      connection.operations = {
        op_1: {
          state: "proposed",
          account: connection.companyAccount,
          operation_id: ref.proposal,
          revision: ref.revision,
          expires_at: new Date(Date.now() + 60000).toISOString(),
          terms: {
            kind: "delivery",
            delivery_id: "delivery_001",
            from: "Tuesday",
            to: "Saturday",
            delivery_version: 1,
            fee_cents: 0,
            currency: "USD",
          },
          tapOnly: true,
          requiresHumanApproval: true,
          request: {
            url: company + "/api/delivery",
            body: { day: "Saturday" },
          },
        },
      };
      pending.run.connections.push(connection);
      pending.run.asking = { approve: [ref] };
      await saveRun(visitor, pending);
      const before = (await loadRun(visitor, pending.id))!.run;
      const cards = (await client.getConversation(pending.id)).proposals;
      expect(canUseVoiceApproval(cards[0]!)).toBe(false);
      expect(cards).toMatchObject([
        { id: ref.proposal, revision: ref.revision, tapOnly: true },
      ]);
      for (const request of [
        { text: "Approve it", model },
        { text: "Decline it", model, noDecisions: true as const },
      ]) {
        await expect(
          client.sendMessageStream(pending.id, request, vi.fn()),
        ).rejects.toMatchObject({ code: "unsupported_native_turn" });
        const after = (await loadRun(visitor, pending.id))!.run;
        expect(after.asking).toEqual(before.asking);
        expect(after.connections[0]?.operations).toEqual(
          before.connections[0]?.operations,
        );
        expect(after.history).toEqual(before.history);
      }
      const workspace = new NativeWorkspace();
      const selected = workspace.select(
        { id: pending.id, run: before },
        company,
      );
      const review = {
        text: "What would change?",
        model,
        language: "en" as const,
        noDecisions: true as const,
      };
      turn.mockImplementation(
        host.bind(selected, { ...ref, revision: "stale" }),
      );
      await expect(
        client.sendMessageStream(pending.id, review, vi.fn()),
      ).rejects.toMatchObject({ code: "unsupported_native_turn" });
      turn.mockImplementation(host.bind(selected, ref));
      await expect(
        client.sendMessageStream(
          pending.id,
          { text: "Approve", model },
          vi.fn(),
        ),
      ).rejects.toMatchObject({ code: "unsupported_native_turn" });
      expect(inputs).toHaveLength(4);
      const reviewEvent = vi.fn();
      const reviewed = await client.sendMessageStream(
        pending.id,
        review,
        reviewEvent,
      );
      expect(reviewEvent).toHaveBeenLastCalledWith(
        expect.objectContaining({ type: "turn" }),
      );
      expect(reviewed.messages.map((message) => message.text)).toEqual([
        review.text,
        expect.stringContaining(
          "waits for your approval: nothing has been done yet",
        ),
        expect.stringContaining("delivery day from Tuesday to Saturday"),
      ]);
      expect(reviewed.state.proposals).toEqual(cards);
      expect(JSON.stringify(reviewed)).not.toContain("FORGED");
      expect(inputs).toHaveLength(6);
      expect(
        JSON.parse(inputs[4]!)
          .tools.map((t: { name: string }) => t.name)
          .sort(),
      ).toEqual(["calculate", "operation_terms"]);
      const terms = JSON.parse(inputs[5]!).input.find(
        (i: { type: string }) => i.type === "function_call_output",
      );
      expect(JSON.parse(terms.output)).toMatchObject({
        proposal: {
          operation_id: ref.proposal,
          revision: ref.revision,
          terms: cards[0]!.terms,
        },
      });
      const sent = messages.length;
      const turns = turn.mock.calls.length;
      const { cookies, page } = await signInBrowser(
        pending.id,
        passkey,
        voiceAccount.id,
      );
      const shown = await accountView(
        new Request(`${target}/api/account?conversation=${pending.id}`),
        cookies,
      );
      expect(shown.status).toBe(200);
      const operation = {
        operation_id: cards[0]!.id,
        revision: cards[0]!.revision,
        terms: cards[0]!.terms,
      };
      expect(await shown.json()).toMatchObject({
        missing: false,
        conversation: pending.id,
        connections: [
          {
            origin: cards[0]!.company.origin,
            operations: [{ ...operation, state: "proposed" }],
          },
        ],
      });
      const decision = await account(
        page(
          "/api/account",
          {
            company: cards[0]!.company.origin,
            id: operation.operation_id,
            revision: operation.revision,
            action: "decline",
          },
          { "x-pap-company": company },
        ),
        cookies,
      );
      expect(decision.status).toBe(200);
      expect(decision.headers.get("x-poppy-conversation")).toBe(pending.id);
      expect(await decision.json()).toMatchObject({
        operation: { ...operation, state: "declined" },
      });

      // Refresh the original Voice conversation without resending the review.
      const refreshed = await client.getConversation(pending.id);
      expect(refreshed.id).toBe(pending.id);
      expect(refreshed.proposals).toMatchObject([
        { ...cards[0]!, state: "declined" },
      ]);
      expect(pendingProposals(refreshed)).toEqual([]);
      expect(refreshed.messages).toEqual(reviewed.state.messages);
      expect(messages).toHaveLength(sent);
      expect(turn).toHaveBeenCalledTimes(turns);
      expect(inputs).toHaveLength(6);

      // A stale review binding cannot replay the finished proposal either.
      const replay = vi.fn();
      await expect(
        client.sendMessageStream(pending.id, review, replay),
      ).rejects.toMatchObject({ code: "unsupported_native_turn" });
      expect(replay).not.toHaveBeenCalled();
      expect(await client.getConversation(pending.id)).toEqual(refreshed);
      expect(companyNetwork).not.toHaveBeenCalled();
      turn.mockImplementation(rehearseChannelTurn);
      await expect(
        client.sendMessageStream(id, { text: "Hello", model }, vi.fn()),
      ).rejects.toMatchObject({ code: "unsupported_native_turn" });
      expect(await client.getConversation(id)).toEqual(state);
      turn.mockImplementation((await voiceRehearsal()).chatTurn);
      await expect(
        client.sendMessageStream(other.id, { text: "Hello", model }, vi.fn()),
      ).rejects.toMatchObject({ code: "unsupported_native_turn" });
      expect(inputs).toHaveLength(6);
    },
    (body) => {
      inputs.push(body);
      const i = inputs.length;
      return Response.json({
        id: `resp_${i}`,
        object: "response",
        created_at: 1,
        status: "completed",
        model: model.model,
        output:
          i === 5
            ? [
                {
                  type: "function_call",
                  id: "fc_review",
                  call_id: "review_1",
                  name: "operation_terms",
                  arguments: "{}",
                },
              ]
            : i === 3
              ? [
                  {
                    type: "function_call",
                    id: "fc_1",
                    call_id: "calc_1",
                    name: "calculate",
                    arguments: JSON.stringify({ expression: "2 + 3" }),
                  },
                ]
              : [
                  {
                    id: `msg_${i}`,
                    type: "message",
                    role: "assistant",
                    status: "completed",
                    content: [
                      {
                        type: "output_text",
                        text:
                          i === 6
                            ? "FORGED approval was sent."
                            : answers[i === 4 ? 2 : i - 1],
                        annotations: [],
                      },
                    ],
                  },
                ],
        usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
      });
    },
  );
});

it("discards an interrupted Voice answer, releases its lease and accepts the next turn", async () => {
  const controller = new AbortController();
  const signals: (AbortSignal | null | undefined)[] = [];
  const model = {
    provider: "openai-compatible" as const,
    model: "gpt-6-luna",
    apiKey: "offline-fixture",
  };
  await withVoice(
    async (client, _messages, host) => {
      await client.createAccountWithPasskey();
      const original = await client.startConversation();
      const turn = vi.spyOn(chat, "chatTurn").mockImplementation(host.chatTurn);
      const event = vi.fn();
      const message = {
        text: "First question",
        model,
        noDecisions: true as const,
      };
      await expect(
        client.sendMessageStream(
          original.id,
          message,
          event,
          controller.signal,
        ),
      ).rejects.toBeDefined();
      const settled = await turn.mock.results[0]!.value;
      expect(settled).toMatchObject({
        status: 409,
        body: { code: "turn_interrupted" },
      });
      expect(signals[0]?.aborted).toBe(true);
      expect(event).not.toHaveBeenCalled();
      expect(await client.getConversation(original.id)).toEqual(original);
      const next = await client.sendMessageStream(
        original.id,
        { ...message, text: "Next question" },
        vi.fn(),
      );
      expect(next.state.messages.map((m) => m.text)).toEqual([
        "Next question",
        "Next answer.",
      ]);
      expect(signals).toHaveLength(2);
      expect(companyNetwork).not.toHaveBeenCalled();
    },
    (_body, signal) => {
      signals.push(signal);
      const first = signals.length === 1;
      if (first) controller.abort();
      // The provider double deliberately ignores cancellation and returns late.
      return Response.json({
        id: "resp_interrupt",
        object: "response",
        created_at: 1,
        status: "completed",
        model: model.model,
        output: [
          {
            id: "msg_interrupt",
            type: "message",
            role: "assistant",
            status: "completed",
            content: [
              {
                type: "output_text",
                text: first ? "Discarded answer." : "Next answer.",
                annotations: [],
              },
            ],
          },
        ],
        usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
      });
    },
  );
});

const balancePath = "/api/balance";

function mockCedarBalance(
  readBalance: (signal: AbortSignal | null | undefined) => Promise<unknown>,
) {
  const company = "https://cedar.example";
  companyNetwork.mockImplementation(async (url, init, _allowed, dpop) => {
    const { origin, pathname } = new URL(url);
    if (origin !== company || (init?.method ?? "GET") !== "GET")
      throw Error(`Unexpected Company contact: ${url}`);
    if (url === company) return discovered(company, "Cedar");
    if (pathname === "/.well-known/oauth-protected-resource")
      return { resource: company, authorization_servers: [company] };
    if (pathname === "/poppy/openapi.json")
      return {
        servers: [{ url: company }],
        paths: {
          [balancePath]: {
            get: {
              operationId: "read_balance",
              "x-poppy-scopes": ["poppy:read"],
            },
          },
        },
      };
    if (pathname !== balancePath)
      throw Error(`Unexpected Company path: ${url}`);
    const headers = new Headers(init?.headers);
    expect(headers.get("authorization")).toBe("DPoP access-cedar.example");
    expect(headers.get("dpop")).toBeTruthy();
    expect(dpop?.token).toBe("access-cedar.example");
    return readBalance(init?.signal);
  });
}

it("reads only a selected Company and recalls the observation in the Voice bearer conversation", async () => {
  const company = "https://cedar.example";
  const other = "https://aster.example";
  const fresh = "Check my balance.";
  const browserRecall = "Repeat the earlier balance on this page.";
  const recall = "What balance did you see earlier?";
  const reported =
    "Reported by cedar.example (read_balance): balance: 319 EUR.";
  const model = {
    provider: "openai-compatible" as const,
    model: "gpt-6-luna",
    apiKey: "offline-fixture",
  };
  const inference = vi.fn((wire: string) => {
    const step = inference.mock.calls.length;
    const { input, tools } = JSON.parse(wire) as {
      input: { type: string; call_id?: string; output?: string }[];
      tools: { name: string }[];
    };
    expect(wire).not.toMatch(/access-|refresh-/);
    expect(tools.map(({ name }) => name).sort()).toEqual([
      "calculate",
      "call_read",
      "list_reads",
      "suggest_company",
    ]);
    const toolOutput = (callId: string) =>
      JSON.parse(
        input.find(
          (item) =>
            item.call_id === callId && item.type === "function_call_output",
        )!.output!,
      );
    const call = (name: string, args: object) => ({
      type: "function_call",
      id: `fc_${step}`,
      call_id: `read_${step}`,
      name,
      arguments: JSON.stringify(args),
    });
    let output: object;
    if (step === 1) {
      expect(wire).toContain(fresh);
      output = call("list_reads", {});
    } else if (step === 2) {
      const { reads } = toolOutput("read_1");
      expect(reads).toEqual([
        expect.objectContaining({
          name: "read_balance",
          ref: expect.any(String),
        }),
      ]);
      output = call("call_read", { ref: reads[0].ref, args: "{}" });
    } else {
      if (step === 3) {
        expect(toolOutput("read_2")).toEqual({ balance: 319, currency: "EUR" });
      } else if (step === 4 || step === 5) {
        expect(wire).toContain(browserRecall);
        if (step === 5) expect(wire).toContain(recall);
        expect(wire).toContain(reported);
      } else {
        throw Error("Unexpected inference request");
      }
      output = {
        id: `msg_${step}`,
        type: "message",
        role: "assistant",
        status: "completed",
        content: [{ type: "output_text", text: "319 EUR.", annotations: [] }],
      };
    }
    return Response.json({
      id: `resp_${step}`,
      object: "response",
      created_at: 1,
      status: "completed",
      model: model.model,
      output: [output],
      usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
    });
  });

  await withVoice(async (client, messages, host, passkey) => {
    vi.stubEnv("POPPY_PUBLIC", "false");
    vi.stubEnv("AGENT_PUBLIC_ORIGIN", "");
    const identity = await createIdentity();
    vi.stubEnv("POPPY_IDENTITY", JSON.stringify(identity));
    vi.stubEnv("PAP_ACCOUNT_ORIGINS", `${company} ${other}`);
    const workspace = new NativeWorkspace();
    const turn = vi.spyOn(chat, "chatTurn");
    const { account: voiceAccount, tokens } =
      await client.createAccountWithPasskey();
    const local = await client.startConversation();
    await client.sendMessageStream(
      local.id,
      { text: "Hello", model: { provider: "demo" } },
      vi.fn(),
    );
    turn.mockImplementation(host.chatTurn);
    const caller = turn.mock.calls[0]![1];
    expect(caller).toMatchObject({
      localDev: false,
      account: { via: "bearer", session: tokens.session },
    });
    const visitor = caller.user(true);
    const seeded = await createRun(visitor);
    seeded.run.connections = (
      [
        [company, "Cedar"],
        [other, "Aster"],
      ] as const
    ).map(([origin, name]) => ({
      ...connected(origin, name, "poppy:read"),
      visitor,
      incarnation: crypto.randomUUID(),
      companyAccount: crypto.randomUUID(),
      consentVersion: 1,
      dpop: identity.privateKey,
    }));
    await saveRun(visitor, seeded);
    const send = (text: string) =>
      client.sendMessageStream(
        seeded.id,
        {
          text,
          model,
          language: "en",
          ...(text === fresh ? { noDecisions: true as const, company } : {}),
        },
        vi.fn(),
      );
    const blocked = async () => {
      const before = await client.getConversation(seeded.id);
      await expect(send(fresh)).rejects.toMatchObject({
        status: 400,
        code: "unsupported_native_turn",
      });
      expect(await client.getConversation(seeded.id)).toEqual(before);
    };
    await blocked();
    expect(inference).not.toHaveBeenCalled();
    expect(companyNetwork).not.toHaveBeenCalled();

    mockCedarBalance(async () => ({ balance: 319, currency: "EUR" }));
    turn.mockImplementation(host.bind(workspace.select(seeded, company)));
    const read = await send(fresh);
    expect(read.messages.map((message) => message.text)).toEqual([
      fresh,
      reported,
    ]);
    const request = messages.at(-1)!;
    expect(request.headers.has("cookie")).toBe(false);
    expect(
      request.headers.get("authorization") === `Bearer ${tokens.accessToken}`,
    ).toBe(true);
    expect(await request.json()).toEqual({
      text: fresh,
      noDecisions: true,
      company,
      model,
      language: "en",
    });
    const contacts = companyNetwork.mock.calls.map(([url]) => url);
    expect(
      contacts.filter((url) => url === company + balancePath),
    ).toHaveLength(1);
    expect(contacts.every((url) => new URL(url).origin === company)).toBe(true);
    expect(inference).toHaveBeenCalledTimes(3);

    // Sharing history never transfers the host's selection.
    const { cookies, page } = await signInBrowser(
      seeded.id,
      passkey,
      voiceAccount.id,
    );
    const browserRequest = () =>
      page("/api/chat", {
        message: browserRecall,
        company,
        provider: model.provider,
        model: model.model,
        apiKey: model.apiKey,
      });
    expect((await rehearseLocalChat(browserRequest(), cookies)).status).toBe(
      400,
    );
    expect(inference).toHaveBeenCalledTimes(3);
    const browserWorkspace = new NativeWorkspace();
    const selected = browserWorkspace.select(
      (await loadRun(visitor, seeded.id))!,
      company,
    );
    const answer = await rehearseLocalChat(browserRequest(), cookies, selected);
    expect(answer.status).toBe(200);
    expect((await answer.json()).text).toContain("319 EUR");
    browserWorkspace.clear();
    expect(
      (await client.getConversation(seeded.id)).messages.slice(-2),
    ).toMatchObject([
      { from: "user", text: browserRecall },
      { from: "agent", text: expect.stringContaining("319 EUR") },
    ]);
    const recalled = await send(recall);
    expect(recalled.messages.map((message) => message.text)).toEqual([
      recall,
      "Earlier observation from cedar.example (read_balance): balance: 319 EUR.",
    ]);
    expect(await client.getConversation(seeded.id)).toEqual(recalled.state);
    expect(inference).toHaveBeenCalledTimes(5);
    expect(companyNetwork).toHaveBeenCalledTimes(contacts.length);

    // Keep using the captured selection after the workspace revokes it.
    workspace.clear();
    await blocked();
    expect(inference).toHaveBeenCalledTimes(5);
    expect(companyNetwork).toHaveBeenCalledTimes(contacts.length);
  }, inference);
});

it.each([false, true])(
  "interrupts an in-flight selected Native Voice read without disclosure (transport honors abort: %s)",
  async (cooperative) => {
    const company = "https://cedar.example";
    const lateResult = { balance: 847291, currency: "EUR" };
    const followUp = "Can you still help?";
    const answer = "Yes, I can still help.";
    const model = {
      provider: "openai-compatible" as const,
      model: "gpt-6-luna",
      apiKey: "offline-fixture",
    };
    const inference = vi.fn((wire: string) => {
      const step = inference.mock.calls.length;
      const call = (name: string, args: object) => ({
        type: "function_call",
        id: `fc_${step}`,
        call_id: `read_${step}`,
        name,
        arguments: JSON.stringify(args),
      });
      let output: object;
      if (step === 1) {
        output = call("list_reads", {});
      } else if (step === 2) {
        const { input } = JSON.parse(wire) as {
          input: { type: string; call_id?: string; output?: string }[];
        };
        const { reads } = JSON.parse(
          input.find(
            (item) =>
              item.type === "function_call_output" && item.call_id === "read_1",
          )!.output!,
        );
        expect(reads).toEqual([
          expect.objectContaining({
            name: "read_balance",
            ref: expect.any(String),
          }),
        ]);
        output = call("call_read", { ref: reads[0].ref, args: "{}" });
      } else {
        output = {
          id: `msg_${step}`,
          type: "message",
          role: "assistant",
          status: "completed",
          content: [{ type: "output_text", text: answer, annotations: [] }],
        };
      }
      return Response.json({
        id: `resp_${step}`,
        object: "response",
        created_at: 1,
        status: "completed",
        model: model.model,
        output: [output],
        usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
      });
    });

    await withVoice(async (client, _messages, host) => {
      vi.stubEnv("POPPY_PUBLIC", "false");
      vi.stubEnv("AGENT_PUBLIC_ORIGIN", "");
      const identity = await createIdentity();
      vi.stubEnv("POPPY_IDENTITY", JSON.stringify(identity));
      vi.stubEnv("PAP_ACCOUNT_ORIGINS", company);
      await client.createAccountWithPasskey();
      const turn = vi.spyOn(chat, "chatTurn");
      const local = await client.startConversation();
      await client.sendMessageStream(
        local.id,
        { text: "Hello", model: { provider: "demo" } },
        vi.fn(),
      );
      const visitor = turn.mock.calls[0]![1].user(true);
      const seeded = await createRun(visitor);
      seeded.run.connections = [
        {
          ...connected(company, "Cedar", "poppy:read"),
          visitor,
          incarnation: crypto.randomUUID(),
          companyAccount: crypto.randomUUID(),
          consentVersion: 1,
          dpop: identity.privateKey,
        },
      ];
      await saveRun(visitor, seeded);
      const original = await client.getConversation(seeded.id);
      const workspace = new NativeWorkspace();
      turn
        .mockClear()
        .mockImplementation(host.bind(workspace.select(seeded, company)));

      let dispatched!: (signal: AbortSignal | null | undefined) => void;
      const dispatch = new Promise<AbortSignal | null | undefined>(
        (resolve) => {
          dispatched = resolve;
        },
      );
      let releaseRead!: () => void;
      const pendingRead = new Promise<void>((resolve) => {
        releaseRead = resolve;
      });
      mockCedarBalance(async (signal) => {
        dispatched(signal);
        if (cooperative && signal) {
          await new Promise<void>((resolve) =>
            signal.addEventListener("abort", () => resolve(), { once: true }),
          );
          signal.throwIfAborted();
        }
        // Even an uncooperative Company may return late.
        await pendingRead;
        return lateResult;
      });
      const controller = new AbortController();
      const event = vi.fn();
      const message = {
        text: "Check my balance.",
        model,
        company,
        noDecisions: true as const,
      };
      const interrupted = client.sendMessageStream(
        seeded.id,
        message,
        event,
        controller.signal,
      );
      try {
        const companySignal = await Promise.race([
          dispatch,
          interrupted.then(() => {
            throw Error(
              "Voice turn completed before the Company read dispatched",
            );
          }),
        ]);
        expect(inference).toHaveBeenCalledTimes(2);
        const abortedAtDispatch = companySignal?.aborted;
        controller.abort();
        await expect(interrupted).rejects.toMatchObject({ name: "AbortError" });
        // Still check disclosure, persistence and lease reuse if transport
        // cancellation is missing.
        expect
          .soft(
            [abortedAtDispatch, companySignal?.aborted],
            "Company read signal before and after Voice interruption",
          )
          .toEqual([false, true]);
      } finally {
        controller.abort();
        releaseRead();
      }

      expect(await turn.mock.results[0]!.value).toMatchObject({
        status: 409,
        body: { code: "turn_interrupted" },
      });
      expect(event).not.toHaveBeenCalled();
      expect(inference).toHaveBeenCalledTimes(2);
      expect(await client.getConversation(seeded.id)).toEqual(original);
      const persisted = await loadRun(visitor, seeded.id);
      expect(persisted).toBeDefined();
      expect(JSON.stringify(persisted!.run)).not.toContain(
        String(lateResult.balance),
      );

      const next = await client.sendMessageStream(
        seeded.id,
        { ...message, text: followUp },
        vi.fn(),
      );
      expect(next.state.messages.map((entry) => entry.text)).toEqual([
        followUp,
        answer,
      ]);
      expect(inference).toHaveBeenCalledTimes(3);
      expect(inference.mock.calls.at(-1)![0]).toContain(followUp);
      for (const [wire] of inference.mock.calls)
        expect(wire).not.toContain(String(lateResult.balance));
      const contacts = companyNetwork.mock.calls.map(([url]) => url);
      expect(
        contacts.filter((url) => url === company + balancePath),
      ).toHaveLength(1);
      expect(contacts.every((url) => new URL(url).origin === company)).toBe(
        true,
      );
    }, inference);
  },
);

describe("local-dev Voice convergence (unmocked)", () => {
  const localCompany = "http://juniper.localhost:4100";
  const localVoiceAccessSecret = "local-dev-voice-access-secret-32bytes";
  const injectedOpenAiKey = "injected-local-dev-openai-key";
  const modelWithoutKey = {
    provider: "openai-compatible" as const,
    model: "gpt-6-luna",
  };

  async function withLocalDevVoice(
    test: (ctx: {
      client: PoppyExternalClient;
      messages: Request[];
      passkey: ReturnType<typeof softwareAuthenticator>;
      setAccessHeader: (enabled: boolean) => void;
      persistedTexts: string[];
    }) => Promise<void>,
    inference?: (
      body: string,
      signal: AbortSignal | null | undefined,
      headers: Headers,
    ) => Response | Promise<Response>,
  ) {
    vi.useFakeTimers({ toFake: ["Date"], now: (now += 61000) });
    const storage = memoryBackend();
    const persistedTexts: string[] = [];
    const realPut = storage.put.bind(storage);
    storage.put = async (user, name, value, expected) => {
      const ok = await realPut(user, name, value, expected);
      if (ok && name.startsWith("run:") && value && typeof value === "object") {
        const history = (value as { history?: Array<{ content?: string }> })
          .history;
        if (Array.isArray(history)) {
          for (const entry of history) {
            if (typeof entry?.content === "string")
              persistedTexts.push(entry.content);
          }
        }
      }
      return ok;
    };
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("PAP_ALLOW_PRIVATE_NETWORK", "true");
    vi.stubEnv("POPPY_PUBLIC", "false");
    vi.stubEnv("AGENT_PUBLIC_ORIGIN", "");
    vi.stubEnv("OPENAI_API_KEY", "");
    const authenticator = softwareAuthenticator(target);
    registration.mockImplementation(({ optionsJSON }) =>
      authenticator.create(optionsJSON),
    );
    const messages: Request[] = [];
    let includeAccessHeader = true;
    const app = createApp({
      allowedTargets: [target],
      defaultTarget: target,
      accessSecret: localVoiceAccessSecret,
      openAiApiKey: injectedOpenAiKey,
      fetchImpl: async (url, init) => {
        const req = new Request(url, init);
        if (new URL(req.url).pathname.endsWith("/messages"))
          messages.push(req.clone());
        return v1(req, {
          get: () => undefined,
          set: () => {
            throw Error("Unexpected cookie");
          },
        });
      },
    });
    vi.stubGlobal("fetch", async (path: string, init: RequestInit = {}) => {
      if (String(path) === "https://api.openai.com/v1/responses") {
        if (!inference) throw Error("Unexpected OpenAI inference request");
        return inference(
          String(init.body),
          init.signal,
          new Headers(init.headers),
        );
      }
      if (!path.startsWith("/api/poppy/"))
        throw Error(`Unexpected network request: ${path}`);
      const headers = new Headers(init.headers);
      headers.set("origin", origin);
      headers.set("cookie", "visitor=not-an-authority");
      if (includeAccessHeader)
        headers.set("x-voice-access", localVoiceAccessSecret);
      return app.request(origin + path, { ...init, headers });
    });
    await runWithAgentRuntime(
      {
        storage,
        serving: true,
        localOrigins: [localCompany],
        accountOrigins: [localCompany],
      },
      () =>
        test({
          client: new PoppyExternalClient(target),
          messages,
          passkey: authenticator,
          setAccessHeader: (enabled: boolean) => {
            includeAccessHeader = enabled;
          },
          persistedTexts,
        }),
    );
  }

  it("injects openAiApiKey via proxy, strips browser headers, and emits post-save SSE deltas on a local-only turn", async () => {
    const prompt = "Tell me something brief.";
    const answer = "First sentence. Second sentence.";
    const openAiCalls: Array<{ wire: string; auth: string | null }> = [];
    await withLocalDevVoice(
      async ({ client, messages, persistedTexts }) => {
        const { tokens } = await client.createAccountWithPasskey();
        const { id } = await client.startConversation();
        const events: import("../shared/types.ts").TurnEvent[] = [];
        const persistedAtEvent: boolean[] = [];

        const result = await client.sendMessageStream(
          id,
          {
            text: prompt,
            model: modelWithoutKey,
            language: "en",
            noDecisions: true,
          },
          (ev) => {
            events.push(ev);
            persistedAtEvent.push(persistedTexts.includes(answer));
          },
        );

        expect(messages).toHaveLength(1);
        const sent = messages[0]!;
        expect(sent.headers.get("poppy-voice")).toBe("1");
        expect(sent.headers.get("accept")).toContain("text/event-stream");
        expect(sent.headers.get("authorization")).toBe(
          `Bearer ${tokens.accessToken}`,
        );
        expect(sent.headers.has("cookie")).toBe(false);
        expect(sent.headers.has("origin")).toBe(false);
        expect(sent.headers.has("x-voice-access")).toBe(false);
        expect(await sent.json()).toEqual({
          text: prompt,
          model: { ...modelWithoutKey, apiKey: injectedOpenAiKey },
          language: "en",
          noDecisions: true,
        });

        expect(openAiCalls).toHaveLength(1);
        expect(openAiCalls[0]!.auth).toBe(`Bearer ${injectedOpenAiKey}`);
        expect(
          JSON.parse(openAiCalls[0]!.wire).tools.map(
            (t: { name: string }) => t.name,
          ),
        ).toEqual(["calculate"]);

        expect(events.length).toBeGreaterThanOrEqual(2);
        expect(events.at(-1)?.type).toBe("turn");
        const deltas = events.slice(0, -1);
        expect(deltas.every((e) => e.type === "message.delta")).toBe(true);
        expect(
          deltas
            .map((e) => (e.type === "message.delta" ? e.text : ""))
            .join(""),
        ).toBe(answer);
        expect(persistedAtEvent.every(Boolean)).toBe(true);

        expect(result.messages.map((m) => m.text)).toEqual([prompt, answer]);
        expect(result.replaced).toBe(false);
        expect(await client.getConversation(id)).toEqual(result.state);
        expect(companyNetwork).not.toHaveBeenCalled();
      },
      (wire, _signal, headers) => {
        openAiCalls.push({ wire, auth: headers.get("authorization") });
        return Response.json({
          id: "resp_local_1",
          object: "response",
          created_at: 1,
          status: "completed",
          model: modelWithoutKey.model,
          output: [
            {
              id: "msg_local_1",
              type: "message",
              role: "assistant",
              status: "completed",
              content: [{ type: "output_text", text: answer, annotations: [] }],
            },
          ],
          usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
        });
      },
    );
  });

  it("cancels mid-inference via AbortController without SSE or transcript mutation and releases the lease", async () => {
    const controller = new AbortController();
    const signals: (AbortSignal | null | undefined)[] = [];
    await withLocalDevVoice(
      async ({ client }) => {
        await client.createAccountWithPasskey();
        const original = await client.startConversation();
        const event = vi.fn();

        await expect(
          client.sendMessageStream(
            original.id,
            {
              text: "First question",
              model: modelWithoutKey,
              language: "en",
              noDecisions: true,
            },
            event,
            controller.signal,
          ),
        ).rejects.toMatchObject({ name: "AbortError" });

        expect(signals[0]?.aborted).toBe(true);
        expect(event).not.toHaveBeenCalled();
        expect(await client.getConversation(original.id)).toEqual(original);

        const next = await client.sendMessageStream(
          original.id,
          {
            text: "Follow-up question",
            model: modelWithoutKey,
            language: "en",
            noDecisions: true,
          },
          vi.fn(),
        );
        expect(next.messages.map((m) => m.text)).toEqual([
          "Follow-up question",
          "Follow-up answer.",
        ]);
        expect(await client.getConversation(original.id)).toEqual(next.state);
        expect(signals).toHaveLength(2);
        expect(companyNetwork).not.toHaveBeenCalled();
      },
      (_wire, signal) => {
        signals.push(signal);
        const first = signals.length === 1;
        if (first) controller.abort();
        return Response.json({
          id: `resp_abort_${signals.length}`,
          object: "response",
          created_at: 1,
          status: "completed",
          model: modelWithoutKey.model,
          output: [
            {
              id: `msg_abort_${signals.length}`,
              type: "message",
              role: "assistant",
              status: "completed",
              content: [
                {
                  type: "output_text",
                  text: first ? "Discarded answer." : "Follow-up answer.",
                  annotations: [],
                },
              ],
            },
          ],
          usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
        });
      },
    );
  });

  it("reviews a pending local tapOnly card read-only, reflects browser decline on refresh, and blocks stale decision replay", async () => {
    const inputs: string[] = [];
    await withLocalDevVoice(
      async ({ client, passkey }) => {
        vi.stubEnv("POPPY_IDENTITY", JSON.stringify(await createIdentity()));
        const { account: voiceAccount } =
          await client.createAccountWithPasskey();
        const visitor = (await loadAccount(voiceAccount.id))!.account.user;
        const pending = await createRun(visitor);
        const ref = {
          company: localCompany,
          proposal: "op_local_1",
          revision: "r1",
        };
        const connection = connected(
          localCompany,
          "Juniper",
          "poppy:read poppy:write",
        );
        connection.visitor = visitor;
        connection.companyAccount = "juniper-account";
        connection.incarnation = crypto.randomUUID();
        connection.consentVersion = 1;
        connection.operations = {
          [ref.proposal]: {
            state: "proposed",
            account: connection.companyAccount,
            operation_id: ref.proposal,
            revision: ref.revision,
            expires_at: new Date(Date.now() + 60_000).toISOString(),
            terms: {
              kind: "delivery",
              delivery_id: "delivery_001",
              from: "Tuesday",
              to: "Saturday",
              delivery_version: 1,
              fee_cents: 0,
              currency: "USD",
            },
            tapOnly: true,
            requiresHumanApproval: true,
            request: {
              url: `${localCompany}/api/delivery`,
              body: { day: "Saturday" },
            },
          },
        };
        pending.run.connections.push(connection);
        pending.run.asking = { approve: [ref] };
        await saveRun(visitor, pending);

        const cards = (await client.getConversation(pending.id)).proposals;
        expect(canUseVoiceApproval(cards[0]!)).toBe(false);
        expect(cards).toMatchObject([
          { id: ref.proposal, revision: ref.revision, tapOnly: true },
        ]);

        const review = {
          text: "What would change?",
          company: localCompany,
          model: modelWithoutKey,
          language: "en" as const,
          noDecisions: true as const,
        };
        const reviewEvent = vi.fn();
        const reviewed = await client.sendMessageStream(
          pending.id,
          review,
          reviewEvent,
        );
        expect(reviewEvent).toHaveBeenLastCalledWith(
          expect.objectContaining({ type: "turn" }),
        );
        expect(reviewed.messages.map((m) => m.text)).toEqual([
          review.text,
          expect.stringContaining(
            "waits for your approval: nothing has been done yet",
          ),
          expect.stringContaining("delivery day from Tuesday to Saturday"),
        ]);
        expect(JSON.stringify(reviewed)).not.toContain("FORGED");
        expect(reviewed.state.proposals).toEqual(cards);
        expect(inputs).toHaveLength(2);
        expect(
          JSON.parse(inputs[0]!)
            .tools.map((t: { name: string }) => t.name)
            .sort(),
        ).toEqual(["calculate", "operation_terms"]);
        const termsOutput = JSON.parse(inputs[1]!).input.find(
          (item: { type: string }) => item.type === "function_call_output",
        );
        expect(JSON.parse(termsOutput.output)).toMatchObject({
          proposal: {
            operation_id: ref.proposal,
            revision: ref.revision,
            terms: cards[0]!.terms,
          },
        });

        const { cookies, page } = await signInBrowser(
          pending.id,
          passkey,
          voiceAccount.id,
        );
        const shown = await accountView(
          new Request(`${target}/api/account?conversation=${pending.id}`),
          cookies,
        );
        expect(shown.status).toBe(200);
        const decision = await account(
          page(
            "/api/account",
            {
              company: localCompany,
              id: ref.proposal,
              revision: ref.revision,
              action: "decline",
            },
            { "x-pap-company": localCompany },
          ),
          cookies,
        );
        expect(decision.status).toBe(200);
        expect(await decision.json()).toMatchObject({
          operation: {
            operation_id: ref.proposal,
            revision: ref.revision,
            state: "declined",
          },
        });

        const refreshed = await client.getConversation(pending.id);
        expect(refreshed.proposals).toMatchObject([
          { ...cards[0]!, state: "declined" },
        ]);
        expect(pendingProposals(refreshed)).toEqual([]);
        expect(refreshed.messages).toEqual(reviewed.state.messages);

        // A follow-up message after decline runs as a normal read turn without
        // exposing operation_terms and without reopening the declined proposal.
        const followUp = await client.sendMessageStream(
          pending.id,
          review,
          vi.fn(),
        );
        expect(inputs).toHaveLength(3);
        const followUpTools = JSON.parse(inputs[2]!)
          .tools.map((t: { name: string }) => t.name)
          .sort();
        expect(followUpTools).not.toContain("operation_terms");
        expect(followUpTools).toEqual(["calculate", "call_read", "list_reads"]);
        expect(pendingProposals(followUp.state)).toEqual([]);
        expect(followUp.state.proposals).toMatchObject([
          { ...cards[0]!, state: "declined" },
        ]);

        // A stale decision on the declined revision is refused without reopening.
        await expect(
          client.decideProposal(pending.id, ref.proposal, {
            company: localCompany,
            revision: ref.revision,
            decision: "approve",
          }),
        ).rejects.toMatchObject({ status: 409 });
        const finalState = await client.getConversation(pending.id);
        expect(pendingProposals(finalState)).toEqual([]);
        expect(finalState.proposals).toMatchObject([
          { ...cards[0]!, state: "declined" },
        ]);
        expect(companyNetwork).not.toHaveBeenCalled();
      },
      (wire) => {
        inputs.push(wire);
        const step = inputs.length;
        return Response.json({
          id: `resp_review_${step}`,
          object: "response",
          created_at: 1,
          status: "completed",
          model: modelWithoutKey.model,
          output:
            step === 1
              ? [
                  {
                    type: "function_call",
                    id: "fc_review_local",
                    call_id: "review_local_1",
                    name: "operation_terms",
                    arguments: "{}",
                  },
                ]
              : [
                  {
                    id: `msg_review_${step}`,
                    type: "message",
                    role: "assistant",
                    status: "completed",
                    content: [
                      {
                        type: "output_text",
                        text:
                          step === 2
                            ? "FORGED approval was sent."
                            : "No pending change remains.",
                        annotations: [],
                      },
                    ],
                  },
                ],
          usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
        });
      },
    );
  });

  it("does not inject openAiApiKey when x-voice-access is missing and rejects noDecisions: false with 400", async () => {
    const openAiSpy = vi.fn(() => {
      throw Error("Unexpected OpenAI inference request");
    });
    await withLocalDevVoice(async ({ client, messages, setAccessHeader }) => {
      const { tokens } = await client.createAccountWithPasskey();
      const { id } = await client.startConversation();

      setAccessHeader(false);
      await expect(
        client.sendMessageStream(
          id,
          {
            text: "Hello without access secret",
            model: modelWithoutKey,
            language: "en",
            noDecisions: true,
          },
          vi.fn(),
        ),
      ).rejects.toMatchObject({ status: 400 });
      expect(messages).toHaveLength(1);
      expect(messages[0]!.headers.has("x-voice-access")).toBe(false);
      const sentBody = (await messages[0]!.json()) as {
        model?: { provider?: string; model?: string; apiKey?: string };
      };
      expect(sentBody.model).toEqual(modelWithoutKey);
      expect(sentBody.model?.apiKey).toBeUndefined();

      setAccessHeader(true);
      const invalid = await fetch(`/api/poppy/conversations/${id}/messages`, {
        method: "POST",
        headers: {
          "x-poppy-target": target,
          "poppy-voice": "1",
          authorization: `Bearer ${tokens.accessToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          text: "Hello with noDecisions false",
          model: modelWithoutKey,
          language: "en",
          noDecisions: false,
        }),
      });
      expect(invalid.status).toBe(400);
      expect(openAiSpy).not.toHaveBeenCalled();
      expect(companyNetwork).not.toHaveBeenCalled();
    }, openAiSpy);
  });
});
