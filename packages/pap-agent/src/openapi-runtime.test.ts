import { runModel } from "@poppy-lab/llm-adapters/server";
import { recordedTools, type ToolResult } from "./model-conversation";
import { noAnswer } from "./no-answer";
import { pendingItems } from "./pending";
import { agentStep } from "./agent-steps";
import { logEntries } from "./protocol-log";
import { traceEventAt } from "./protocol-event";
import { it, expect, vi, beforeEach } from "vitest";
const transport = vi.hoisted(() =>
  vi
    .fn<(url: string, ...args: unknown[]) => Promise<unknown>>()
    .mockResolvedValue({ state: "succeeded" }),
);
const rediscover = vi.hoisted(() => vi.fn());
vi.mock("@poppy-lab/pap-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@poppy-lab/pap-client")>()),
  protocolRequest: (url: string, ...args: unknown[]) => {
    (args[3] as { beforeSend?: () => void } | undefined)?.beforeSend?.();
    return transport(url, ...args);
  },
  discoverCompany: rediscover,
}));
vi.mock("node:fs/promises", () => ({
  mkdir: vi.fn(async () => {}),
  writeFile: vi.fn(async () => {}),
  readFile: vi.fn(async () => {
    throw Object.assign(new Error("fixture missing"), { code: "ENOENT" });
  }),
}));
import { LOCAL_ORIGINS } from "@poppy-lab/pap-core";
import { takeNeed } from "./account-needs";
import { discovered } from "./company-fixture";
import { withLocalNativeTransport } from "./local-native-transport";
import { openApiConnect, type ReadContracts } from "./openapi-runtime";
import { transitionOperation } from "./operation-transitions";
import { ProtocolError, createIdentity, type JWK } from "@poppy-lab/pap-client";
import { connect, type Connection, type Operation } from "./runtime";
import { example } from "./runtime-fixture";

let dpop: JWK;
beforeEach(async () => {
  transport.mockReset().mockResolvedValue({ ok: true });
  dpop = (await createIdentity()).privateKey;
});

it("tells the model an API operation's terms, and its summary only when the Company sent one (Operations v3 §3)", async () => {
  // Not a sandbox Company: an account Company whose proposals are allowed.
  const r = example("shop", false);
  vi.stubEnv("PAP_ACCOUNT_ORIGINS", "https://shop.papsandbox.com");
  try {
    rediscover.mockResolvedValueOnce(r.company!);
    transport.mockResolvedValueOnce({
      paths: {
        "/orders": {
          post: {
            operationId: "place_order",
            "x-poppy-proposal": true,
            responses: { "403": {} },
          },
        },
      },
    });
    const tools = await connect(r, []);
    const operation = {
      operation_id: "op_1",
      revision: "r1",
      terms: { item: "Tonkotsu ramen", total: "14.00 EUR" },
      expires_at: new Date(Date.now() + 60000).toISOString(),
    };
    const refuse = (op: object) =>
      transport.mockRejectedValueOnce(
        new ProtocolError(403, "approval_required", undefined, undefined, op),
      );
    refuse(operation);
    const bare = await tools.place_order!.execute({});
    expect(bare).toEqual({
      status: "approval_required",
      operation_id: "op_1",
      terms: operation.terms,
      expires_at: operation.expires_at,
      note: expect.stringContaining("Nothing was done"),
    });
    expect(bare).not.toHaveProperty("summary");

    transitionOperation(r.operations!.op_1!, { kind: "declined" });
    refuse(operation);
    const inactive = await tools.place_order!.execute({});
    expect(inactive).toMatchObject({ status: "not_reopened" });
    expect(inactive).not.toHaveProperty("terms");
    refuse({ ...operation, revision: "r2" });
    expect(await tools.place_order!.execute({})).toMatchObject({
      status: "approval_required",
    });
    refuse(operation);
    expect(await tools.place_order!.execute({})).toEqual(inactive);

    refuse({ ...operation, operation_id: "op_2", summary: "One ramen." });
    expect(await tools.place_order!.execute({})).toMatchObject({
      operation_id: "op_2",
      summary: "One ramen.",
      terms: operation.terms,
    });
  } finally {
    vi.unstubAllEnvs();
  }
});

it("keeps the Company's names for a proposal's terms, as its description of the operation gives them", async () => {
  const r = example("shop", false);
  vi.stubEnv("PAP_ACCOUNT_ORIGINS", "https://shop.papsandbox.com");
  try {
    rediscover.mockResolvedValueOnce(r.company!);
    transport.mockResolvedValueOnce({
      servers: [{ url: "https://shop.papsandbox.com/api" }],
      components: {
        schemas: {
          OrderTerms: {
            type: "object",
            properties: {
              slot_code: { type: "string", title: "Delivery slot" },
              // Not one short line: no label.
              total_cents: { type: "integer", title: "Total\nnow" },
              // A sentence about the field is no name for it.
              note: { type: "string", description: "What the shop says." },
              to: {
                type: "object",
                properties: {
                  cabin: { type: "string", title: "Cabin class" },
                  // A field of the terms' own is named by them or not at all.
                  slot_code: { type: "string", title: "Other slot" },
                  total_cents: { type: "integer", title: "Other total" },
                },
              },
            },
          },
        },
      },
      paths: {
        "/orders/{order}": {
          post: {
            operationId: "change_order",
            "x-poppy-proposal": true,
            parameters: [
              { name: "order", in: "path", schema: { type: "string" } },
            ],
            responses: {
              "403": {
                description: "approval_required",
                content: {
                  "application/json": {
                    schema: {
                      type: "object",
                      properties: {
                        operation: {
                          type: "object",
                          properties: {
                            terms: { $ref: "#/components/schemas/OrderTerms" },
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    });
    const tools = await connect(r, []);
    transport.mockRejectedValueOnce(
      new ProtocolError(403, "approval_required", undefined, undefined, {
        operation_id: "op_1",
        revision: "r1",
        terms: { slot_code: "sun-1300", total_cents: 1400, currency: "EUR" },
        expires_at: new Date(Date.now() + 60000).toISOString(),
      }),
    );
    await tools.change_order!.execute({ order: "L-1" });
    expect(r.operations!.op_1!.labels).toEqual({
      slot_code: "Delivery slot",
      cabin: "Cabin class",
    });
  } finally {
    vi.unstubAllEnvs();
  }
});

it("shows no card for terms that change nothing, and tells the model so", async () => {
  const r = example("shop", false);
  vi.stubEnv("PAP_ACCOUNT_ORIGINS", "https://shop.papsandbox.com");
  try {
    rediscover.mockResolvedValueOnce(r.company!);
    transport.mockResolvedValueOnce({
      paths: {
        "/delivery-change": {
          post: {
            operationId: "propose_delivery_change",
            "x-poppy-proposal": true,
            responses: { "403": {} },
          },
        },
      },
    });
    const trace: string[] = [];
    const tools = await connect(r, trace);
    transport.mockRejectedValueOnce(
      new ProtocolError(403, "approval_required", undefined, undefined, {
        operation_id: "op_day",
        revision: "r1",
        terms: { kind: "delivery", from: "Thursday", to: "Thursday" },
        expires_at: new Date(Date.now() + 60000).toISOString(),
      }),
    );
    expect(await tools.propose_delivery_change!.execute({})).toMatchObject({
      status: "no_change",
    });
    expect(r.operations ?? {}).toEqual({});
    expect(trace).toContain("Proposal changes nothing · not shown");
  } finally {
    vi.unstubAllEnvs();
  }
});

it("tells the model the outcome is unknown, not that a proposal waits, when it asks again for an operation whose approval was sent (Operations v3 §7)", async () => {
  const r = example("shop");
  r.companyAccount = "account_test";
  r.dpop = dpop;
  vi.stubEnv("PAP_ACCOUNT_ORIGINS", "https://shop.papsandbox.com");
  try {
    rediscover.mockResolvedValueOnce(r.company!);
    transport.mockResolvedValueOnce({
      paths: {
        "/orders": {
          post: {
            operationId: "place_order",
            "x-poppy-proposal": true,
            responses: { "403": {} },
          },
        },
      },
    });
    const trace: string[] = [];
    const tools = await connect(r, trace);
    const operation = {
      operation_id: "op_1",
      revision: "r1",
      summary: "One ramen.",
      terms: { item: "Tonkotsu ramen", total: "14.00 EUR" },
      expires_at: new Date(Date.now() + 60000).toISOString(),
    };
    const refuse = (op: object) =>
      transport.mockImplementation(async (url) => {
        if (new URL(url).pathname === "/orders")
          throw new ProtocolError(
            403,
            "approval_required",
            undefined,
            undefined,
            op,
          );
        return { resource: r.url };
      });
    refuse(operation);
    expect(await tools.place_order!.execute({})).toMatchObject({
      status: "approval_required",
    });
    // The User approved, and the Company's answer was lost.
    const stored: Operation = {
      ...r.operations!.op_1!,
      state: "uncertain",
      approval: { approver: "user", approved_at: 1, reference: "a" },
    };
    r.operations!.op_1 = stored;
    for (const again of [
      operation,
      { ...operation, revision: "r2", terms: { total: "15.00 EUR" } },
    ]) {
      refuse(again);
      const told = (await tools.place_order!.execute({})) as { note: string };
      expect(told).toEqual({
        status: "outcome_unknown",
        operation_id: "op_1",
        summary: "One ramen.",
        terms: operation.terms,
        note: expect.stringContaining("outcome is unknown"),
      });
      expect(told.note).toContain("Nothing new was proposed");
      // The card keeps the one action it had: Retry, with the same approval.
      expect(r.operations).toEqual({ op_1: stored });
    }
    for (const protection of [{ direct: true }, { accountWords: "withheld" }]) {
      Object.assign(stored, protection);
      refuse(operation);
      expect(await tools.place_order!.execute({})).toEqual({
        status: "outcome_unknown",
        operation_id: "op_1",
        note: expect.stringContaining("outcome is unknown"),
      });
      delete stored.direct;
    }
    // Once resolved, a repeat of the same response must not reopen approval.
    stored.state = "succeeded";
    stored.result = { summary: "Private Company detail" };
    delete stored.request;
    const before = structuredClone(stored);
    refuse(operation);
    expect(await tools.place_order!.execute({})).toEqual({
      status: "outcome_known",
      operation_id: "op_1",
      note: expect.stringContaining("Nothing new was proposed or approved"),
    });
    expect(r.operations!.op_1).toBe(stored);
    expect(stored).toEqual(before);
    expect(trace.at(-1)).toContain("already completed");
    expect(trace.filter((line) => line.includes("Approval"))).toEqual([
      "Approval required · nothing performed",
      "Approval recorded · outcome not known yet · nothing new proposed",
      "Approval recorded · outcome not known yet · nothing new proposed",
      "Approval recorded · outcome not known yet · nothing new proposed",
      "Approval recorded · outcome not known yet · nothing new proposed",
    ]);
  } finally {
    transport.mockReset();
    vi.unstubAllEnvs();
  }
});

it.each([
  ["top-level read marker", false],
  ["top-level read marker", true],
  ["nested read marker", false],
  ["nested read marker", true],
  ["proposal", false],
  ["proposal", true],
  ["uncertain", false],
  ["uncertain", true],
] as const)(
  "projects oversized OpenAPI results through Workers AI: %s (empty: %s)",
  async (kind, empty) => {
    const r = example("shop");
    r.companyAccount = "account_test";
    r.dpop = dpop;
    vi.stubEnv("PAP_ACCOUNT_ORIGINS", r.url);
    try {
      rediscover.mockResolvedValueOnce(r.company!);
      transport.mockResolvedValueOnce({
        paths: {
          "/orders": {
            get: { operationId: "my_orders" },
            post: {
              operationId: "place_order",
              "x-poppy-proposal": true,
              responses: { "403": {} },
            },
          },
        },
      });
      const tools = await connect(r, []);
      const detail = "界".repeat(6_000);
      const operation = {
        operation_id: "op_oversized",
        revision: "r1",
        terms: { detail },
        expires_at: new Date(Date.now() + 60_000).toISOString(),
      };
      const read = kind.endsWith("read marker");
      const name = read ? "my_orders" : "place_order";
      const marker = { status: "approval_required" };
      transport.mockImplementation(async (url) => {
        if (new URL(url).pathname !== "/orders") return { resource: r.url };
        if (read)
          return {
            detail,
            ...(kind === "top-level read marker" ? marker : { nested: marker }),
          };
        throw new ProtocolError(
          403,
          "approval_required",
          undefined,
          undefined,
          operation,
        );
      });
      if (kind === "uncertain") {
        await tools.place_order!.execute({});
        const stored = r.operations!.op_oversized!;
        stored.approval = { approver: "user", approved_at: 1, reference: "a" };
        transitionOperation(stored, { kind: "unknown" });
      }
      transport.mockClear();

      const modelAnswer = read
        ? "I couldn't see the result of the lookup."
        : kind === "proposal"
          ? "The change waits below for your approval."
          : "The change may have been made. Nothing new was proposed; don't ask again. Retry the same approval, or check with the company and confirm on that same approval whether it was done or not done.";
      const inputs: string[] = [];
      const binding = {
        run: vi.fn(async (_model: string, input: Record<string, unknown>) => {
          const messages = input.messages as Array<{
            role: string;
            content: string;
          }>;
          const payload = messages.find((m) => m.role === "tool")?.content;
          if (payload !== undefined) inputs.push(payload);
          const toolCall = {
            id: "call_1",
            type: "function",
            function: { name, arguments: "{}" },
          };
          const called = payload === undefined;
          const answer = empty ? "" : modelAnswer;
          const finish = called ? "tool_calls" : "stop";
          if (!input.stream)
            return {
              choices: [
                {
                  index: 0,
                  finish_reason: finish,
                  message: {
                    role: "assistant",
                    ...(called
                      ? { content: null, tool_calls: [toolCall] }
                      : { content: answer }),
                  },
                },
              ],
            };
          const chunk = (delta: object, finish_reason: string | null = null) =>
            `data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
          const sse =
            chunk({ role: "assistant", content: "" }) +
            chunk(
              called
                ? { tool_calls: [{ index: 0, ...toolCall }] }
                : { content: answer },
            ) +
            chunk({}, finish) +
            "data: [DONE]\n\n";
          return new Response(sse).body;
        }),
      };
      const calls: ToolResult[] = [];
      const pieces: string[] = [];
      const answer = await runModel(
        "workers-ai",
        [{ role: "user", content: "Check my order." }],
        recordedTools({ [name]: tools[name]! }, calls),
        {
          workersAi: { binding },
          unanswered: () =>
            noAnswer(
              "en",
              calls.map((c) => ({ ...c, company: "Shop" })),
            ),
          ...(kind === "uncertain"
            ? { onText: (text: string) => pieces.push(text) }
            : {}),
        },
      );
      expect(inputs).toHaveLength(empty ? 2 : 1);
      for (const payload of inputs) {
        expect(payload).toContain(
          "Tool result omitted: it exceeded the size limit.",
        );
        expect(payload).not.toContain("界");
        expect(
          new TextEncoder().encode(payload).byteLength,
        ).toBeLessThanOrEqual(16_000);
        if (read) {
          expect(payload).not.toMatch(
            /Agent-recorded operation|approval_required/,
          );
        } else if (kind === "proposal") {
          expect(payload).toMatch(
            /^Agent-recorded operation: approval_required\. Nothing was done/,
          );
        } else {
          expect(payload).toMatch(
            /^Agent-recorded operation: outcome_unknown\./,
          );
          expect(payload).toContain("Nothing new was proposed");
          expect(payload).toContain("Don't ask for the change again");
          expect(payload).toContain("retry the same approval");
          expect(payload).toContain(
            "check with the Company and confirm the outcome on that exact approval",
          );
          expect(payload).toContain("say what they found (done or not done)");
        }
      }
      expect(
        transport.mock.calls.filter(
          ([url]) => new URL(url).pathname === "/orders",
        ),
      ).toHaveLength(1);
      expect(calls).toHaveLength(1);
      expect(JSON.stringify(calls[0]!.output)).toContain(detail);
      const cards = pendingItems(
        "test",
        [
          {
            company: { origin: r.url, name: "Shop" },
            operations: Object.values(r.operations ?? {}),
          },
        ],
        undefined,
      );
      if (read) {
        expect(cards).toEqual([]);
        expect(answer).not.toMatch(
          /change ready|approve or decline|same approval/,
        );
        if (empty) expect(answer).toMatch(/^I looked this up at Shop/);
      } else {
        expect(cards).toMatchObject([
          {
            proposal: {
              id: operation.operation_id,
              revision: operation.revision,
            },
          },
        ]);
        expect(r.operations!.op_oversized!.state).toBe(
          kind === "proposal" ? "proposed" : "uncertain",
        );
        if (empty && kind === "proposal")
          expect(answer).toContain(
            "exact terms wait for you to approve or decline",
          );
        if (kind === "uncertain") {
          expect(answer).toContain("may have been made");
          expect(answer).toMatch(/don't ask/i);
          expect(answer).toMatch(/retry the same approval/i);
          expect(answer).toContain("confirm on that same approval whether");
          expect(answer).not.toContain("approve or decline");
          expect(pieces.join("").trim()).toBe(answer);
        }
      }
      if (!empty) expect(answer).toBe(modelAnswer);
    } finally {
      vi.unstubAllEnvs();
    }
  },
);

it("writes no request line for a request Iris stops before asking, signed out or without the permission", async () => {
  const spec = {
    paths: {
      "/account/orders": {
        get: { operationId: "my_orders", "x-poppy-scopes": ["orders:read"] },
      },
      "/account/delivery-change": {
        post: {
          operationId: "propose_delivery_change",
          "x-poppy-proposal": true,
          "x-poppy-scopes": ["orders:write"],
          responses: { "403": {} },
        },
      },
    },
  };
  vi.stubEnv("PAP_ACCOUNT_ORIGINS", "https://shop.papsandbox.com");
  try {
    // Signed out: an account read is never sent.
    const out = example("shop", false);
    rediscover.mockResolvedValueOnce(out.company!);
    transport.mockResolvedValueOnce(spec);
    const signedOutTrace: string[] = [];
    let tools = await connect(out, signedOutTrace);
    transport.mockClear();
    expect(await tools.my_orders!.execute({})).toEqual({
      error: "sign_in_required",
      sent: false,
      instruction: expect.stringContaining("asks the user for this itself"),
    });
    expect(takeNeed(out)).toEqual({ kind: "signin", read: true });
    expect(transport).not.toHaveBeenCalled();
    expect(signedOutTrace.at(-1)).toBe(
      "Not sent · GET /account/orders · sign-in needed",
    );
    expect(signedOutTrace.filter((line) => /^(GET|POST) /.test(line))).toEqual(
      [],
    );

    // Signed in to read only: the read is sent, the change is not.
    const reader = example("shop");
    reader.scopes = "orders:read";
    reader.dpop = dpop;
    rediscover.mockResolvedValueOnce(reader.company!);
    transport.mockResolvedValueOnce(spec);
    const trace: string[] = [];
    tools = await connect(reader, trace);
    transport.mockClear();
    expect(await tools.propose_delivery_change!.execute({})).toEqual({
      error: "insufficient_scope",
      sent: false,
      missing: ["orders:write"],
      instruction: expect.stringContaining("asks the user for this itself"),
    });
    expect(takeNeed(reader)).toEqual({
      kind: "scopes",
      scopes: ["orders:write"],
    });
    expect(transport).not.toHaveBeenCalled();
    expect(trace.at(-1)).toBe(
      "Not sent · POST /account/delivery-change · permission not granted",
    );
    await tools.my_orders!.execute({});
    expect(transport.mock.calls.map(([url]) => url)).toContain(
      "https://shop.papsandbox.com/account/orders",
    );
    expect(trace.filter((line) => /^(GET|POST) /.test(line))).toEqual([
      "GET /account/orders · Poppy Session",
    ]);
  } finally {
    vi.unstubAllEnvs();
  }
});

it("resolves relative OpenAPI servers[].url in apiBase and tool requests", async () => {
  const r = example("shop", false);
  rediscover.mockResolvedValueOnce(r.company!);
  transport.mockResolvedValueOnce({
    servers: [{ url: "/api/v1" }],
    paths: {
      "/products": { get: { operationId: "list_products" } },
    },
  });
  const tools = await connect(r, []);
  expect(r.apiBase).toBe("https://shop.papsandbox.com/api/v1");
  transport.mockClear();
  await tools.list_products!.execute({});
  expect(transport.mock.calls[0]?.[0]).toBe(
    "https://shop.papsandbox.com/api/v1/products",
  );

  // An unsafe protocol-relative server is rejected without mutating apiBase.
  const bad = example("shop", false);
  bad.apiBase = "https://shop.papsandbox.com/existing";
  rediscover.mockResolvedValueOnce(bad.company!);
  transport.mockResolvedValueOnce({
    servers: [{ url: "//evil.example/api" }],
    paths: {
      "/products": { get: { operationId: "list_products" } },
    },
  });
  await expect(connect(bad, [])).rejects.toThrow("Unsafe OpenAPI server");
  expect(bad.apiBase).toBe("https://shop.papsandbox.com/existing");
});

it("traces dispatch and failure at the actual OpenAPI path without the query", async () => {
  const r = example("shop", false);
  rediscover.mockResolvedValueOnce(r.company!);
  transport.mockResolvedValueOnce({
    servers: [{ url: "/api" }],
    paths: {
      "/statements": {
        get: {
          operationId: "list_statements",
          parameters: [
            { name: "cursor", in: "query", schema: { type: "string" } },
          ],
        },
      },
    },
  });
  const trace: string[] = [];
  const tools = await connect(r, trace);
  transport.mockRejectedValueOnce(new ProtocolError(503, undefined));
  await expect(
    tools.list_statements!.execute({ cursor: "fictional" }),
  ).rejects.toThrow();
  expect(transport.mock.calls.at(-1)?.[0]).toBe(
    `${r.url}/api/statements?cursor=fictional`,
  );
  expect(trace.slice(-2)).toEqual([
    "GET /api/statements · Poppy Session",
    "GET /api/statements · request failed · HTTP 503",
  ]);
  const steps = logEntries(trace).slice(-2).map(agentStep);
  expect(steps).toMatchObject([
    {
      text: "Sent a read request to /api/statements",
      event: { kind: "request", method: "GET", url: "/api/statements" },
    },
    {
      text: "Request to /api/statements failed (HTTP 503)",
      state: "failed",
      event: {
        kind: "http-error",
        method: "GET",
        url: "/api/statements",
        status: 503,
      },
    },
  ]);
});

it("logs a request the Company refused with its status and error code, never its words", async () => {
  const r = example("shop", false);
  vi.stubEnv("PAP_ACCOUNT_ORIGINS", "https://shop.papsandbox.com");
  try {
    rediscover.mockResolvedValueOnce(r.company!);
    transport.mockResolvedValueOnce({
      paths: {
        "/products": { get: { operationId: "list_products" } },
        "/payments": {
          post: {
            operationId: "request_payment",
            "x-poppy-proposal": true,
            responses: { "403": {} },
          },
        },
      },
    });
    const trace: string[] = [];
    const tools = await connect(r, trace);
    const body = {
      error: "insufficient_funds",
      available_cents: 321055,
      message: "Words of the Company's own.",
    };
    const refused = new ProtocolError(
      409,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      body,
      "insufficient_funds",
    );
    transport.mockRejectedValueOnce(refused);
    await expect(tools.request_payment!.execute({})).rejects.toBe(refused);
    // The body is asked for, so a number in it can be shown (chat route).
    expect(transport.mock.calls.at(-1)![4]).toEqual({
      errorBody: true,
      beforeSend: expect.any(Function),
    });
    // A code of the protocol's own, and no code at all.
    transport.mockRejectedValueOnce(new ProtocolError(400, "invalid_request"));
    await expect(tools.list_products!.execute({})).rejects.toThrow();
    transport.mockRejectedValueOnce(new ProtocolError(404, undefined));
    await expect(tools.list_products!.execute({})).rejects.toThrow();
    // Not a refusal: the Company failed to answer the request.
    transport.mockRejectedValueOnce(new ProtocolError(503, undefined));
    await expect(tools.list_products!.execute({})).rejects.toThrow();
    expect(trace.slice(-8)).toEqual([
      "POST /payments · Poppy Session",
      "POST /payments · refused by the Company · HTTP 409 insufficient_funds",
      "GET /products · Poppy Session",
      "GET /products · refused by the Company · HTTP 400 invalid_request",
      "GET /products · Poppy Session",
      "GET /products · refused by the Company · HTTP 404",
      "GET /products · Poppy Session",
      "GET /products · request failed · HTTP 503",
    ]);
    expect(trace.join("\n")).not.toContain("Words of the Company");
    expect(trace.join("\n")).not.toContain("321055");
    expect(
      trace.slice(-8).flatMap((_, index) => {
        const event = traceEventAt(trace, index - 8);
        return event?.kind === "http-error" ? [event] : [];
      }),
    ).toEqual([
      {
        kind: "http-error",
        method: "POST",
        url: "/payments",
        status: 409,
        code: "insufficient_funds",
      },
      {
        kind: "http-error",
        method: "GET",
        url: "/products",
        status: 400,
        code: "invalid_request",
      },
      { kind: "http-error", method: "GET", url: "/products", status: 404 },
      { kind: "http-error", method: "GET", url: "/products", status: 503 },
    ]);
  } finally {
    vi.unstubAllEnvs();
  }
});

function signedOutLocalDemo(
  origin: string,
  name: string,
  { conversation = false }: { conversation?: boolean } = {},
): Connection {
  const company = discovered(origin, name);
  if (conversation) {
    company.document.agent = {
      protocols: [
        {
          type: "poppy",
          endpoint: `${origin}/agent/conversations`,
          description: `${name} conversations`,
        },
      ],
    };
  }
  return {
    url: origin,
    visitor: "fixture-visitor",
    user: "fixture-user",
    company,
  };
}

it("loads read-only company_agent_send/read for signed-out Harborline when OpenAPI has 0 public GETs", async () => {
  const harborline = LOCAL_ORIGINS.harborline;
  vi.stubEnv("NODE_ENV", "development");
  vi.stubEnv("POPPY_PUBLIC", "false");
  vi.stubEnv("PAP_ALLOW_PRIVATE_NETWORK", "true");
  try {
    const connection = signedOutLocalDemo(harborline, "Harborline", {
      conversation: true,
    });
    rediscover.mockResolvedValueOnce(connection.company!);
    transport.mockResolvedValueOnce({
      paths: {
        "/accounts": {
          get: {
            operationId: "list_accounts",
            "x-poppy-scopes": ["poppy:read"],
            security: [{ dpop: ["poppy:read"] }],
          },
        },
        "/transfers": {
          post: {
            operationId: "create_transfer",
            "x-poppy-proposal": true,
            "x-poppy-scopes": ["poppy:write"],
            security: [{ dpop: ["poppy:write"] }],
            responses: { "403": {} },
          },
        },
      },
    });
    const readContracts: ReadContracts = new Map();
    const tools = await withLocalNativeTransport(harborline, () =>
      connect(
        connection,
        [],
        [],
        {
          asked: "Ask Harborline about checking accounts.",
          companies: () => [{ url: harborline, name: "Harborline" }],
          chosen: [harborline],
        },
        readContracts,
      ),
    );
    expect(Object.keys(tools).sort()).toEqual([
      "company_agent_read",
      "company_agent_send",
    ]);
    expect(tools.company_agent_send!.readOnly).toBe(true);
    expect(tools.company_agent_read!.readOnly).toBe(true);
    expect(readContracts.size).toBe(0);
    expect(readContracts.proposals).toBeUndefined();
  } finally {
    vi.unstubAllEnvs();
  }
});

it("openApiConnect publicOnly keeps only public GETs, omits proposals, and turns 401 into sign_in_required without throwing", async () => {
  const juniper = LOCAL_ORIGINS.juniper;
  const connection = signedOutLocalDemo(juniper, "Juniper");
  const spec = {
    paths: {
      "/menu": {
        get: { operationId: "get_menu", "x-poppy-scopes": [] },
      },
      "/orders": {
        get: { operationId: "get_orders", "x-poppy-scopes": ["poppy:read"] },
        post: {
          operationId: "place_order",
          "x-poppy-proposal": true,
          "x-poppy-scopes": ["poppy:write"],
          responses: { "403": {} },
        },
      },
      "/legacy-secured": {
        get: { operationId: "legacy_secured", "x-poppy-scope": "poppy:read" },
      },
      "/header-secured": {
        get: {
          operationId: "header_secured",
          security: [{ dpop: [] }],
        },
      },
    },
  };
  const readContracts: ReadContracts = new Map();
  const tools = await openApiConnect(
    connection,
    `${juniper}/poppy/openapi.json`,
    [],
    false,
    spec,
    readContracts,
    undefined,
    undefined,
    { publicOnly: true },
  );
  expect(Object.keys(tools)).toEqual(["get_menu"]);
  expect(readContracts.has("get_menu")).toBe(true);
  expect(readContracts.proposals).toBeUndefined();

  transport.mockRejectedValueOnce(new ProtocolError(401, "sign_in_required"));
  const result = await tools.get_menu!.execute({});
  expect(result).toMatchObject({
    error: "sign_in_required",
    sent: true,
  });
  expect(takeNeed(connection)).toEqual({ kind: "signin", read: true });
});

it("throws when a signed-out local demo has neither public OpenAPI GETs nor a conversation endpoint", async () => {
  const harborline = LOCAL_ORIGINS.harborline;
  vi.stubEnv("NODE_ENV", "development");
  vi.stubEnv("POPPY_PUBLIC", "false");
  vi.stubEnv("PAP_ALLOW_PRIVATE_NETWORK", "true");
  try {
    const connection = signedOutLocalDemo(harborline, "Harborline", {
      conversation: false,
    });
    rediscover.mockResolvedValueOnce(connection.company!);
    transport.mockResolvedValueOnce({
      paths: {
        "/accounts": {
          get: {
            operationId: "list_accounts",
            "x-poppy-scopes": ["poppy:read"],
          },
        },
      },
    });
    await expect(
      withLocalNativeTransport(harborline, () =>
        connect(connection, [], [], {
          asked: "Check Harborline.",
          companies: () => [{ url: harborline, name: "Harborline" }],
          chosen: [harborline],
        }),
      ),
    ).rejects.toThrow("No supported OpenAPI operations were found.");
  } finally {
    vi.unstubAllEnvs();
  }
});
