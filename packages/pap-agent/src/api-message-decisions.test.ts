import { afterEach, expect, it, vi } from "vitest";
import { v1 } from "./api-http";
import { connected } from "./company-fixture";
import { answering } from "./reading-fixture";
import { runWithAgentRuntime } from "./runtime-config";
import {
  createRun,
  loadRun,
  memoryBackend,
  releaseRun,
  visitorCookie,
  visitorOf,
} from "./runs";
import type { Operation } from "./runtime";

const { askModel, sendApproval } = vi.hoisted(() => ({
  askModel: vi.fn(),
  sendApproval: vi.fn(),
}));
vi.mock("@poppy-lab/llm-adapters/server", async (original) => ({
  ...(await original<typeof import("@poppy-lab/llm-adapters/server")>()),
  askModel,
}));
vi.mock("./runtime", async (original) => ({
  ...(await original<typeof import("./runtime")>()),
  sendApproval,
}));

afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const company = "https://food.example";
const ref = { company, proposal: "op_1", revision: "r1" };
const words = "Yes, approve it";

async function withPendingApproval(
  test: (ports: {
    post: (path: string, body: object, stream?: boolean) => Promise<Response>;
    operation: () => Promise<Operation | undefined>;
  }) => Promise<void>,
) {
  vi.stubEnv("NODE_ENV", "development");
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      throw new Error("Unexpected network request");
    }),
  );
  askModel.mockImplementation(async (_provider, question: { prompt: string }) =>
    answering(question, "approve", words),
  );
  sendApproval.mockResolvedValue({
    operation_id: ref.proposal,
    summary: "Order changed",
  });
  const cookies = {
    get: (name: string) =>
      name === visitorCookie() ? { value: "a".repeat(43) } : undefined,
    set: () => {},
  };
  const visitor = visitorOf(cookies)!;
  await runWithAgentRuntime(
    { storage: memoryBackend(), serving: true, accountOrigins: [company] },
    async () => {
      const held = await createRun(visitor);
      const connection = connected(
        company,
        "Corner Shop",
        "poppy:read poppy:write",
      );
      connection.companyAccount = "shop-account";
      connection.operations = {
        [ref.proposal]: {
          operation_id: ref.proposal,
          revision: ref.revision,
          state: "proposed",
          expires_at: new Date(Date.now() + 60_000).toISOString(),
          terms: {
            order_id: "ord_1",
            order_version: 1,
            from_slot: "fri-1830",
            to_slot: "sat-1830",
            before_total_cents: 600,
            new_total_cents: 1200,
            currency: "USD",
          },
          request: { url: `${company}/api/order`, body: {} },
        },
      };
      held.run.connections.push(connection);
      held.run.asking = { approve: [ref] };
      expect(await releaseRun(visitor, held)).toBe(true);
      await test({
        post: (path, body, stream) =>
          v1(
            new Request(
              `http://localhost:3000/api/v1/conversations/${held.id}/${path}`,
              {
                method: "POST",
                headers: {
                  origin: "http://localhost:3000",
                  "content-type": "application/json",
                  "poppy-voice": "1",
                  ...(stream ? { accept: "text/event-stream" } : {}),
                },
                body: JSON.stringify(body),
              },
            ),
            cookies,
          ),
        operation: async () =>
          (await loadRun(visitor, held.id))?.run.connections[0]?.operations?.[
            ref.proposal
          ],
      });
    },
  );
}

const message = {
  text: words,
  model: { provider: "anthropic", apiKey: "unused-test-key" },
};

it("does not dispatch from an ask_poppy_agent request when only the server knows about the proposal", async () => {
  await withPendingApproval(async ({ post, operation }) => {
    const reply = await post(
      "messages",
      { ...message, noDecisions: true },
      true,
    );
    const events = await reply.text();
    expect(reply.status, events).toBe(200);
    expect(reply.headers.get("content-type")).toContain("text/event-stream");
    expect(events).toContain('"type":"turn"');
    expect(askModel).toHaveBeenCalled();
    expect(sendApproval).not.toHaveBeenCalled();
    expect(await operation()).toMatchObject({
      state: "proposed",
      revision: ref.revision,
    });

    const card = await post(`proposals/${ref.proposal}/decision`, {
      company,
      revision: ref.revision,
      decision: "approve",
    });
    expect(card.status, await card.text()).toBe(200);
    expect(sendApproval).toHaveBeenCalledTimes(1);
    expect(await operation()).toMatchObject({ state: "succeeded" });
  });
});

it("keeps an exact pending proposal when the model reads a restricted Voice message as a decline", async () => {
  await withPendingApproval(async ({ post, operation }) => {
    const text = "No, decline it";
    askModel.mockImplementation(
      async (_provider, question: { prompt: string }) =>
        answering(question, "decline", text),
    );
    const before = await operation();
    const response = await post(
      "messages",
      { ...message, text, noDecisions: true },
      true,
    );
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('"type":"turn"');
    expect(askModel).toHaveBeenCalled();
    expect(await operation()).toEqual(before);
    expect(sendApproval).not.toHaveBeenCalled();
  });
});

it("still dispatches an authorized typed approval from an ordinary message", async () => {
  await withPendingApproval(async ({ post, operation }) => {
    const reply = await post("messages", message);
    expect(reply.status, await reply.text()).toBe(200);
    expect(sendApproval).toHaveBeenCalledTimes(1);
    expect(await operation()).toMatchObject({
      state: "succeeded",
      approval: { input_type: "typed" },
    });
  });
});
