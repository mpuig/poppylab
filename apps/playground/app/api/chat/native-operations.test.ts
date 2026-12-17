import "next/dist/server/node-environment-baseline";
import { randomBytes } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { workAsyncStorage } from "next/dist/server/app-render/work-async-storage.external";
import { workUnitAsyncStorage } from "next/dist/server/app-render/work-unit-async-storage.external";
import { createRequestStoreForAPI } from "next/dist/server/async-storage/request-store";
import { createWorkStore } from "next/dist/server/async-storage/work-store";
import {
  createIdentity,
  openApiTools,
  parseApprovalHeader,
  ProtocolError,
  type ApiTool,
  type discoverCompany,
  type protocolRequest,
} from "@poppy-lab/pap-client";
import { seedRun } from "@poppy-lab/pap-agent/runs";
import { chat as ordinaryChat } from "@poppy-lab/pap-agent/chat";
import { withAgentRuntime } from "@/lib/agent";
import { cookies } from "next/headers";
import type { Run } from "@poppy-lab/pap-agent/runtime";
import {
  connected,
  discovered,
  NativeWorkspace,
  type rehearseLocalChat,
} from "@poppy-lab/pap-agent/testing";
import { isChatReply, readAnswer } from "@/app/playground/answer-events";
import { GET as accountGET, POST as accountPOST } from "../account/route";
import { receiptFor } from "../approval-fixture";
import { POST } from "./route";

type Host = [
  selection?: NativeWorkspace["selection"],
  control?: Parameters<typeof rehearseLocalChat>[3],
];

const io = vi.hoisted(() => ({
  model: vi.fn(),
  choose: vi.fn(() => {
    throw Error("Unexpected routing model");
  }),
  discover: vi.fn<typeof discoverCompany>(),
  protocol: vi.fn<typeof protocolRequest>(),
  host: [] as Host,
}));
vi.mock("@/lib/server", async () => {
  const { rehearseLocalChat } = await import("@poppy-lab/pap-agent/testing");
  return {
    ...(await import("@poppy-lab/pap-agent/account")),
    withAgentRuntime: (await import("@/lib/agent")).withAgentRuntime,
    chat: (
      request: Request,
      cookies: Parameters<typeof rehearseLocalChat>[1],
    ) => rehearseLocalChat(request, cookies, ...io.host),
  };
});
vi.mock("@poppy-lab/llm-adapters/server", async (original) => ({
  ...(await original<typeof import("@poppy-lab/llm-adapters/server")>()),
  runModel: io.model,
  askModel: io.choose,
}));
vi.mock("@poppy-lab/pap-client", async (original) => ({
  ...(await original<typeof import("@poppy-lab/pap-client")>()),
  discoverCompany: io.discover,
  protocolRequest: io.protocol,
}));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
  io.host = [];
});

// A direct handler call has no App Router request scope. Supply the scope
// so Next's real cookies() reads the same browser cookie on all three routes.
function handle(
  handler: (request: Request) => Promise<Response>,
  request: NextRequest,
) {
  const { pathname, search } = request.nextUrl;
  const work = createWorkStore({
    page: `${pathname}/route`,
    buildId: "fixture",
    deploymentId: "fixture",
    previouslyRevalidatedTags: [],
    renderOpts: {
      cacheLifeProfiles: {
        default: { stale: 30, revalidate: 60, expire: 120 },
      },
      staticPageGenerationTimeout: 60,
      cacheComponents: false,
      validationLevel: "warning",
      experimental: {
        authInterrupts: false,
        useCacheTimeout: 60,
        durableUseCacheEntries: false,
      },
      waitUntil: undefined,
      onClose: () => {},
      onAfterTaskError: undefined,
    },
  });
  const unit = createRequestStoreForAPI(
    request,
    { pathname, search },
    { tags: [], expirationsByCacheKind: new Map() },
    undefined,
    undefined,
    undefined,
  );
  return workAsyncStorage.run(work, () =>
    workUnitAsyncStorage.run(unit, handler, request),
  );
}

const home = "http://localhost:3000";
const company = "https://cedar.example";
const scopes = "poppy:read poppy:write";
const specUrl = `${company}/poppy/openapi.json`;
const listPath = "/api/deliveries";
const postUrl = `${company}${listPath}/delivery-1/change`;
const operation = "change_delivery";
const args = { delivery: "delivery-1", day: "Saturday" };
const payload = { day: args.day };
const document = {
  servers: [{ url: company }],
  paths: {
    [listPath]: {
      get: { operationId: "list_deliveries", "x-poppy-scopes": ["poppy:read"] },
    },
    [`${listPath}/{delivery}/change`]: {
      post: {
        operationId: operation,
        "x-poppy-proposal": true,
        "x-poppy-scopes": ["poppy:write"],
        parameters: [
          {
            name: "delivery",
            in: "path",
            required: true,
            schema: { type: "string" },
          },
        ],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: { day: { type: "string" } },
                required: ["day"],
              },
            },
          },
        },
        responses: { "403": { description: "approval_required" } },
      },
    },
  },
};

it.each(["approve", "decline"] as const)(
  "keeps a Native delivery proposal tap-only through manual %s and a reload",
  async (decision) => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("POPPY_PUBLIC", "false");
    vi.stubEnv("AGENT_PUBLIC_ORIGIN", "");
    vi.stubEnv("PAP_ACCOUNT_ORIGINS", company);
    const key = await createIdentity();
    vi.stubEnv("POPPY_IDENTITY", JSON.stringify(key));
    const unexpectedFetch = vi.fn(() => {
      throw Error("Unexpected fetch");
    });
    vi.stubGlobal("fetch", unexpectedFetch);
    const cookie = randomBytes(32).toString("base64url");
    const id = crypto.randomUUID();
    const connection = {
      ...connected(company, "Cedar", scopes),
      incarnation: crypto.randomUUID(),
      companyAccount: crypto.randomUUID(),
      consentVersion: 1,
      dpop: key.privateKey,
    };
    const run: Run = {
      protocol: "1.0",
      expires: Date.now() + 3600000,
      calls: 0,
      busy: false,
      connections: [connection],
      history: [],
    };
    await seedRun(cookie, id, run);
    const workspace = new NativeWorkspace("direct");
    const selection = workspace.select({ id, run }, company);
    const first = {
      operation_id: "delivery-change-1",
      revision: "r1",
      expires_at: new Date(Date.now() + 300000).toISOString(),
      summary: "Move delivery to Saturday",
      terms: { delivery_day: "Saturday" },
    };
    const remote = {
      ...first,
      revision: "r2",
      summary: "Move delivery to Friday",
      terms: { delivery_day: "Friday" },
    };
    const ref = {
      company,
      proposal: remote.operation_id,
      revision: remote.revision,
    };
    let day = "Thursday";
    const reads: string[] = [];
    const posts: { url: string; body: string; approved: boolean }[] = [];
    io.discover.mockImplementation(async (url) => {
      expect(url).toBe(company);
      return discovered(company, "Cedar");
    });
    io.protocol.mockImplementation(
      async (url, init, _allowed, dpop, options) => {
        options?.beforeSend?.();
        const method = init?.method ?? "GET";
        if (method === "GET" && url === specUrl) return document;
        if (
          method === "GET" &&
          url === `${company}/.well-known/oauth-protected-resource`
        )
          return { resource: company, authorization_servers: [company] };
        const headers = new Headers(init?.headers);
        expect(headers.get("Authorization")).toBe("DPoP access-cedar.example");
        expect(dpop?.token).toBe("access-cedar.example");
        if (method === "GET" && url === company + listPath) {
          reads.push(day);
          return { deliveries: [{ id: args.delivery, day }] };
        }
        if (method !== "POST" || url !== postUrl)
          throw Error(`Unexpected ${method} ${url}`);
        const header = headers.get("Poppy-Approval");
        posts.push({ url, body: String(init?.body), approved: !!header });
        if (!header) {
          expect(options?.beforeSend).toBeTypeOf("function");
          throw new ProtocolError(
            403,
            "approval_required",
            undefined,
            undefined,
            posts.length === 1 ? first : remote,
          );
        }
        expect(parseApprovalHeader(header)).toMatchObject({
          operation_id: ref.proposal,
          revision: ref.revision,
          approver: "user",
          input_type: "tap",
        });
        day = JSON.parse(String(init?.body)).day;
        return {
          ...receiptFor(init),
          operation_id: ref.proposal,
          summary: "Delivery moved to Friday",
        };
      },
    );
    const contactCount = () =>
      io.discover.mock.calls.length + io.protocol.mock.calls.length;
    const request = (path: string, body?: object, headers?: HeadersInit) => {
      const fields = new Headers(headers);
      fields.set("origin", home);
      fields.set("cookie", `poppy_visitor=${cookie}`);
      fields.set("x-poppy-conversation", id);
      if (body) fields.set("content-type", "application/json");
      return new NextRequest(home + path, {
        method: body ? "POST" : "GET",
        headers: fields,
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    };
    const chat = async (message: string, ...host: typeof io.host) => {
      io.host = host;
      const delta = vi.fn();
      const reply = await readAnswer(
        await handle(
          POST,
          request(
            "/api/chat",
            {
              message,
              provider: "openai-compatible",
              model: "gpt-6-luna",
              apiKey: "fixture",
            },
            { accept: "text/event-stream" },
          ),
        ),
        delta,
      );
      expect(reply).toBeDefined();
      const body: unknown = await reply!.json();
      expect(reply!.status, JSON.stringify(body)).toBe(200);
      expect(reply!.headers.get("x-poppy-conversation")).toBe(id);
      expect(delta).not.toHaveBeenCalled();
      if (!isChatReply(body)) throw Error("Expected a chat reply");
      return body;
    };
    const reload = async () => {
      const response = await handle(
        accountGET,
        request(`/api/account?conversation=${id}`),
      );
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body).toMatchObject({
        conversation: id,
        missing: false,
        signedIn: true,
      });
      return body;
    };
    const decide = (revision: string, input?: "typed") =>
      handle(
        accountPOST,
        request(
          "/api/account",
          {
            action: decision,
            id: ref.proposal,
            revision,
            ...(input ? { input } : {}),
          },
          { "x-pap-company": company },
        ),
      );
    io.model.mockImplementationOnce(
      async (_provider, _messages, tools: Record<string, ApiTool>) => {
        expect(Object.keys(tools).sort()).toEqual([
          "calculate",
          "call_read",
          "list_reads",
        ]);
        const list = (await tools.list_reads!.execute({})) as {
          reads: { ref: string; name: string }[];
        };
        expect(list.reads.map((r) => r.name)).toEqual(["list_deliveries"]);
        await tools.call_read!.execute({ ref: list.reads[0]!.ref, args: "{}" });
        return "Checked your deliveries.";
      },
    );
    await chat("List my deliveries.", selection);
    expect(reads).toEqual(["Thursday"]);
    expect(posts).toEqual([]);
    const warmContacts = contactCount();
    const tools = openApiTools(document, specUrl, {
      allowProposals: true,
      blockedPaths: [],
      trace: () => {},
      request: async () => {
        throw Error("Schema only");
      },
    });
    const draftMessage = "Draft a change of delivery-1 to Saturday.";
    io.model.mockImplementationOnce(
      async (_provider, _messages, draftTools: Record<string, ApiTool>) => {
        expect(Object.keys(draftTools)).toEqual(["draft_terms"]);
        expect(await draftTools.draft_terms!.execute(args)).toEqual({
          staged: true,
          sent: false,
        });
        return "Draft only.";
      },
    );
    await chat(draftMessage, undefined, {
      prepare: workspace.draft(
        operation,
        tools[operation]!.schema,
        draftMessage,
      ),
    });
    const card = workspace.disclosure!;
    expect(card).toMatchObject({
      company,
      operation,
      payload: JSON.stringify(args),
    });
    const preview = await workspace.previewPost(card, specUrl, document);
    const wire = { url: postUrl, body: JSON.stringify(payload) };
    expect(preview.post).toEqual(wire);
    const share = "Share these exact details.";
    expect(() => workspace.disclose(card, share)).toThrow();
    const local = await reload();
    expect(local.operations).toEqual([]);
    expect(JSON.stringify(local)).not.toContain("/delivery-1/change");
    expect(contactCount()).toBe(warmContacts);

    const official = {
      ...remote,
      state: "proposed",
      tapOnly: true,
      requiresHumanApproval: true,
    };
    const disclosure = await chat(share, undefined, {
      prepare: workspace.disclose(preview, share),
    });
    const original = { ...official, ...first };
    expect(disclosure.operations).toMatchObject([original]);
    expect(posts).toEqual([{ ...wire, approved: false }]);
    const originalContacts = contactCount();
    const change = "Actually, make it Friday.";
    const updated = { ...args, day: "Friday" };
    io.model.mockImplementationOnce(
      async (_p, _m, t: Record<string, ApiTool>) => {
        expect(await t.operation_terms!.execute({})).toMatchObject({
          proposal: { revision: first.revision, terms: first.terms },
        });
        await t.revise_terms!.execute(updated);
        return "Draft only.";
      },
    );
    const oldRef = { ...ref, revision: first.revision };
    await chat(change, undefined, {
      prepare: workspace.draftRevision(oldRef, change),
    });
    const next = await workspace.previewPost(
      workspace.disclosure!,
      specUrl,
      document,
    );
    const revisedWire = {
      url: postUrl,
      body: JSON.stringify({ day: updated.day }),
    };
    expect(next.replaces).toEqual(oldRef);
    expect(next.post).toEqual(revisedWire);
    expect((await reload()).operations).toMatchObject([original]);
    expect(contactCount()).toBe(originalContacts);
    const revised = await chat(share, undefined, {
      prepare: workspace.disclose(next, share),
    });
    expect(revised.operations).toMatchObject([official]);
    const unsigned = [
      { ...wire, approved: false },
      { ...revisedWire, approved: false },
    ];
    expect(posts).toEqual(unsigned);
    const pendingContacts = contactCount();
    const restored = await reload();
    expect(restored.operations).toMatchObject([official]);
    // After disclosure the Inspector records the path, not the replay body.
    expect(JSON.stringify(restored)).not.toMatch(
      /access-cedar|refresh-cedar|Poppy-Approval/,
    );
    expect(JSON.stringify(restored.operations)).not.toContain(
      "/delivery-1/change",
    );
    expect(restored.operations[0]).not.toHaveProperty("request");

    io.model.mockImplementationOnce(
      async (_provider, _messages, reviewTools: Record<string, ApiTool>) => {
        expect(Object.keys(reviewTools).sort()).toEqual([
          "calculate",
          "operation_terms",
        ]);
        expect(await reviewTools.operation_terms!.execute({})).toMatchObject({
          proposal: {
            operation_id: ref.proposal,
            revision: ref.revision,
            terms: remote.terms,
          },
        });
        return "The Company proposes Friday.";
      },
    );
    await chat("Review the pending delivery change.", selection, {
      review: ref,
    });
    const stale = await decide("r1");
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({
      code: "terms_changed",
      operation: official,
    });
    const typed = await decide(ref.revision, "typed");
    expect(typed.status).toBe(409);
    expect(await typed.json()).toMatchObject({
      code: "manual_review_required",
    });
    expect(contactCount()).toBe(pendingContacts);
    expect(day).toBe("Thursday");

    // A structured chat answer is not the account card action. No such
    // button was offered for these terms, even if a client constructs one.
    const pressed = await handle(
      (req) => withAgentRuntime(async () => ordinaryChat(req, await cookies())),
      request("/api/chat", { answer: { approve: ref }, provider: "demo" }),
    );
    expect(pressed.status).toBe(200);
    expect(posts).toEqual(unsigned);
    expect((await reload()).operations).toMatchObject([official]);
    const decided = await decide(ref.revision);
    const terminal = {
      ...official,
      state: decision === "approve" ? "succeeded" : "declined",
    };
    expect(decided.status).toBe(200);
    expect(await decided.json()).toMatchObject({ operation: terminal });
    const finalPosts =
      decision === "approve"
        ? [...unsigned, { ...revisedWire, approved: true }]
        : unsigned;
    expect(posts).toEqual(finalPosts);
    if (decision === "decline") expect(contactCount()).toBe(pendingContacts);
    const decidedContacts = contactCount();
    const duplicate = await decide(ref.revision);
    expect(duplicate.status).toBe(409);
    expect((await reload()).operations).toMatchObject([terminal]);
    expect(contactCount()).toBe(decidedContacts);

    io.model.mockImplementationOnce(
      async (_provider, _messages, tools: Record<string, ApiTool>) => {
        expect(Object.keys(tools).sort()).toEqual(["calculate", "lookup_1"]);
        await tools.lookup_1!.execute({});
        return "Checked your deliveries again.";
      },
    );
    await chat("List my deliveries again.", selection);
    expect(reads).toEqual([
      "Thursday",
      decision === "approve" ? "Friday" : "Thursday",
    ]);
    expect(posts).toEqual(finalPosts);
    expect((await reload()).operations).toMatchObject([terminal]);
    expect(io.model).toHaveBeenCalledTimes(5);
    expect(io.choose).not.toHaveBeenCalled();
    expect(unexpectedFetch).not.toHaveBeenCalled();
  },
);
