import { afterEach, expect, it, vi } from "vitest";
import { v1 } from "@poppy-lab/pap-agent/api-http";
import * as chat from "@poppy-lab/pap-agent/chat";
import { runWithAgentRuntime } from "@poppy-lab/pap-agent/deployment";
import {
  connected,
  voiceRehearsal,
  rehearseChannelTurn,
  softwareAuthenticator,
} from "@poppy-lab/pap-agent/testing";
import { PoppyExternalClient } from "../client/lib/poppy-client.ts";
import { createApp } from "./app.ts";
import { canUseVoiceApproval } from "../client/lib/voice-approval.ts";
import { createRun, loadRun, saveRun } from "@poppy-lab/pap-agent/runs";

const target = "http://localhost:3000";
const origin = "http://localhost:4600";
const registration = vi.hoisted(() => vi.fn());
vi.mock("@simplewebauthn/browser", () => ({ startRegistration: registration }));
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

async function withVoice(
  test: (
    client: PoppyExternalClient,
    messages: Request[],
    host: Awaited<ReturnType<typeof voiceRehearsal>>,
  ) => Promise<void>,
  inference?: (body: string) => Response,
) {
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
      return inference(String(init.body));
    if (!path.startsWith("/api/poppy/"))
      throw Error("Unexpected network request");
    const headers = new Headers(init.headers);
    headers.set("origin", origin);
    headers.set("cookie", "visitor=not-an-authority");
    return app.request(origin + path, { ...init, headers });
  });
  await runWithAgentRuntime({ storage: host.storage, serving: true }, () =>
    test(new PoppyExternalClient(target), messages, host),
  );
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

it("buffers Native typed and restricted Voice replies in the same bearer conversation", async () => {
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
    async (client, messages, host) => {
      await client.createAccountWithPasskey();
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
      const ref = { company, proposal: "op_1", revision: "r1" };
      const connection = connected(
        company,
        "Juniper",
        "poppy:read poppy:write",
      );
      connection.visitor = visitor;
      connection.companyAccount = "juniper-account";
      connection.operations = {
        op_1: {
          state: "proposed",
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
      turn.mockImplementation(rehearseChannelTurn);
      await expect(
        client.sendMessageStream(id, { text: "Hello", model }, vi.fn()),
      ).rejects.toMatchObject({ code: "unsupported_native_turn" });
      expect(await client.getConversation(id)).toEqual(state);
      turn.mockImplementation((await voiceRehearsal()).chatTurn);
      await expect(
        client.sendMessageStream(other.id, { text: "Hello", model }, vi.fn()),
      ).rejects.toMatchObject({ code: "unsupported_native_turn" });
      expect(inputs).toHaveLength(4);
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
          i === 3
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
                      text: answers[i === 4 ? 2 : i - 1],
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
