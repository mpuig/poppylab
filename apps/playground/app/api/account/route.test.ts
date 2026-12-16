import type * as OperationStore from "@poppy-lab/pap-agent/operation-store";
import type * as Runtime from "@poppy-lab/pap-agent/runtime";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  it,
  expect,
  vi,
} from "vitest";
const state = vi.hoisted(() => {
  /** The conversation's one Company: its sign-in and its proposals. */
  const connection = {
    url: "http://juniper.localhost:4100",
    accountToken: "secret",
    token: "general-token",
    tokenExpires: Date.now() + 60000,
    scopes: "poppy:read poppy:write",
    accountUnavailable: false,
    operations: {
      op_test: {
        operation_id: "op_test",
        revision: "r1",
        state: "proposed",
        summary: "Move fictional delivery",
        terms: { to: "Saturday" },
        expires_at: new Date(Date.now() + 60000).toISOString(),
        request: {
          url: "http://juniper.localhost:4100/api/account/delivery-change",
          body: { day: "Saturday" },
        },
      } as Record<string, unknown>,
    },
    company: {
      document: { organization: { name: "Juniper" } },
      profile: {
        version: "1.0",
        identifier: "http://juniper.localhost:4100",
        issuer: "http://juniper.localhost:4100",
        signIn: { direct: true, device: false },
        scopes: ["poppy:read", "poppy:write"],
        scopeDescriptions: {},
        scopeHints: {
          "poppy:read": { changes: "none", personal_data: true },
          "poppy:write": { changes: "irreversible", personal_data: true },
        },
      },
    } as unknown,
  };
  return {
    /** The network under the real runtime's FDX consent calls. */
    transport: vi.fn<(url: string, ...args: unknown[]) => Promise<unknown>>(
      async () => {
        throw new Error("Unexpected request");
      },
    ),
    connection,
    /** The conversation, as the routes find it stored. */
    run: {
      expires: Date.now() + 60000,
      busy: false,
      history: [] as unknown[],
      connections: [connection],
    },
    request: vi.fn(),
    revoke: vi.fn(),
    push: vi.fn(async () => "urn:ietf:params:oauth:request_uri:pushed-1"),
    config: {
      issuer: "http://juniper.localhost:4100",
      authorization_endpoint: "http://juniper.localhost:4100/oauth/authorize",
    } as Record<string, string>,
    connect: vi.fn(
      async (connection: Record<string, unknown>): Promise<unknown> =>
        Object.assign(connection, {
          company: {
            document: {
              protocol_version: "1.0",
              organization: { name: "Juniper", domain: "juniper.localhost" },
            },
            profile: {
              version: "1.0",
              identifier: "http://juniper.localhost:4100",
              issuer: "http://juniper.localhost:4100",
              signIn: { direct: true, device: false },
              scopes: ["poppy:read", "poppy:write"],
              scopeDescriptions: {},
              scopeHints: {
                "poppy:read": { changes: "none", personal_data: true },
                "poppy:write": { changes: "irreversible", personal_data: true },
              },
            },
          },
        }),
    ),
  };
});
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => ({
      value: name.includes("visitor") ? "v".repeat(43) : "run_fixture_0001",
    }),
    set: vi.fn(),
  }),
}));
vi.mock("@poppy-lab/pap-agent/deployment", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@poppy-lab/pap-agent/deployment")>()),
  serving: () => process.env.NODE_ENV === "development",
  publicMode: () => false,
  isAccountCompany: (origin: string) =>
    ["http://juniper.localhost:4100", "https://food.papsandbox.com"].includes(
      origin,
    ),
  proposalsAllowed: () => true,
  allowedLocalOrigins: () => ["http://juniper.localhost:4100"],
}));

vi.mock("@poppy-lab/pap-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@poppy-lab/pap-client")>()),
  protocolRequest: state.transport,
}));

vi.mock("@poppy-lab/pap-agent/runtime", async () => ({
  allowedLocalOrigins: () => ["http://juniper.localhost:4100"],
  // The checkpoint, not the mock transport, now creates the reference.
  approvalFor: (
    await vi.importActual<typeof Runtime>("@poppy-lab/pap-agent/runtime")
  ).approvalFor,
  sendApproval: async (
    ...[connection, op, approver, input]: Parameters<
      typeof Runtime.sendApproval
    >
  ) => ({
    operation_id: op.operation_id,
    ...(await state.request(connection, op, approver, input)),
  }),
  recordOperation: (
    await vi.importActual<typeof OperationStore>(
      "@poppy-lab/pap-agent/operation-store",
    )
  ).recordOperation,
  connect: state.connect,
  clientFor: () => "http://localhost:3000/agent/client.json",
  agentFor: () => "http://localhost:3000",
  accountConfiguration: () => state.config,
  usesDpop: () => true,
  revokeRefreshToken: state.revoke,
  pushAuthorizationRequest: state.push,
  identity: vi.fn(async () => ({ privateKey: {} })),
  configuredAgentOrigin: () => "http://localhost:3000",
  // Use FDX (poppylab.dev/fdx v1): the runtime's own rules.
  fdxEntry: (
    await vi.importActual<typeof Runtime>("@poppy-lab/pap-agent/runtime")
  ).fdxEntry,
  setFdx: (
    await vi.importActual<typeof Runtime>("@poppy-lab/pap-agent/runtime")
  ).setFdx,
  setExtension: (
    await vi.importActual<typeof Runtime>("@poppy-lab/pap-agent/runtime")
  ).setExtension,
  // Use ESPI (poppylab.dev/espi v1): the runtime's own rules and calls.
  espiAuthorizationTarget: (
    await vi.importActual<typeof Runtime>("@poppy-lab/pap-agent/runtime")
  ).espiAuthorizationTarget,
  espiAuthorizationRecord: (
    await vi.importActual<typeof Runtime>("@poppy-lab/pap-agent/runtime")
  ).espiAuthorizationRecord,
  revokeEspiAuthorization: (
    await vi.importActual<typeof Runtime>("@poppy-lab/pap-agent/runtime")
  ).revokeEspiAuthorization,
  // The consent calls are the runtime's own, down to the request it sends.
  fdxConsentRecord: (
    await vi.importActual<typeof Runtime>("@poppy-lab/pap-agent/runtime")
  ).fdxConsentRecord,
  revokeFdxConsent: (
    await vi.importActual<typeof Runtime>("@poppy-lab/pap-agent/runtime")
  ).revokeFdxConsent,
  fdxUserTools: (
    await vi.importActual<typeof Runtime>("@poppy-lab/pap-agent/runtime")
  ).fdxUserTools,
  fdxStatementDownload: (
    await vi.importActual<typeof Runtime>("@poppy-lab/pap-agent/runtime")
  ).fdxStatementDownload,
}));

import { POST as route, GET } from "./route";
import { recordOperation } from "@poppy-lab/pap-agent/operation-store";
import { listConversations, seedRun, storage } from "@poppy-lab/pap-agent/runs";
import { parseInstruction } from "@poppy-lab/pap-agent/standing-instructions";
import {
  recentAgentApprovals,
  recordAgentApproval,
  saveStandingInstruction,
} from "@poppy-lab/pap-agent/testing";
/** The Company account signed in here, as the agent names it. */
const ELENA = "acct-elena-0000000000000";
let visitor = "";
/**
 * The User's standing instruction, kept as they set it for the account
 * signed in here: the server reads it from there, never from a request.
 * A malformed one is never kept, so none applies.
 */
async function stand(instruction: unknown) {
  const kept = parseInstruction(instruction);
  await saveStandingInstruction(
    visitor,
    "http://juniper.localhost:4100",
    kept ? { ...kept, companyAccount: ELENA, at: 0 } : null,
  );
}
/**
 * The account route. A request on a standing instruction names the one
 * the page holds; here that is the one the User set, kept first (`stand`),
 * as the page only ever holds what the agent keeps.
 */
async function POST(request: Request) {
  const body = (await request
    .clone()
    .json()
    .catch(() => ({}))) as Record<string, unknown>;
  if (body && typeof body === "object" && "instruction" in body)
    await stand(body.instruction);
  return route(request);
}
import {
  nextAutoApproval,
  usesAllowance,
} from "@poppy-lab/pap-agent/auto-approval";
import { createIdentity, ProtocolError } from "@poppy-lab/pap-client";
function request(body: unknown, origin = "http://localhost:3000") {
  return new Request("http://localhost:3000/api/account", {
    method: "POST",
    headers: {
      origin,
      "Content-Type": "application/json",
      "X-Poppy-Conversation": "run_fixture_0001",
    },
    body: JSON.stringify(body),
  });
}
let sentReference: string | undefined;
/** Capture the first actual reference before the simulated failure. */
function sendThenFail(error: () => unknown) {
  state.request.mockImplementationOnce(
    async (_run: unknown, op: Runtime.Operation) => {
      sentReference ??= op.approval?.reference;
      throw error();
    },
  );
}
function firstReference() {
  expect(sentReference).toMatch(/^apr_/);
  return sentReference;
}
const lost = () => new Error("socket hang up");
beforeEach(async () => {
  sentReference = undefined;
  vi.stubEnv("NODE_ENV", "development");
  Object.assign(state.run, { protocol: "1.0", busy: false });
  // seedRun reuses this fixture. Do not carry a task or a decision about
  // the same fixture revision into an unrelated conversation.
  delete (state.run as { taskMemory?: unknown }).taskMemory;
  delete (state.connection as { closedRevisions?: string[] }).closedRevisions;
  delete (state.connection as { operationEvidence?: unknown })
    .operationEvidence;
  (state.connection as { companyAccount?: string }).companyAccount = ELENA;
  visitor = await seedRun(
    "v".repeat(43),
    "run_fixture_0001",
    state.run as never,
  );
  // The same account and action IDs are minted anew by every test. Reset
  // both the shared guard and the sibling conversation used for races.
  await storage().remove(
    visitor,
    "operation-authority:http://juniper.localhost:4100",
  );
  await storage().remove(visitor, "run:run_fixture_0002");
  await stand(null);
  state.connection.operations.op_test = {
    operation_id: "op_test",
    account: ELENA,
    accountWords: "tracked",
    revision: "r1",
    state: "proposed",
    summary: "Move fictional delivery",
    terms: { to: "Saturday" },
    expires_at: new Date(Date.now() + 60000).toISOString(),
    request: {
      url: "http://juniper.localhost:4100/api/account/delivery-change",
      body: { day: "Saturday" },
    },
  };
  state.run.busy = false;
  state.connection.url = "http://juniper.localhost:4100";
  state.connection.accountToken = "secret";
  state.connection.scopes = "poppy:read poppy:write";
  state.connection.accountUnavailable = false;
  state.request.mockReset();
  state.revoke.mockReset();
  state.connection.token = "general-token";
  state.connection.tokenExpires = Date.now() + 60000;
  // Each test starts with no Inspector lines kept.
  delete (state.run as { log?: unknown }).log;
});
describe("The Inspector's lines, kept with the conversation", () => {
  type Line = { at: number; text: string; signedOut?: true };
  const run = state.run as typeof state.run & { log?: Line[] };
  const act = (action = "approve") =>
    POST(request({ action, id: "op_test", revision: "r1" }));
  /** What a reload, or History, is answered. */
  const reloaded = async () =>
    (
      (await (
        await GET(
          new Request(
            "http://localhost:3000/api/account?conversation=run_fixture_0001",
          ),
        )
      ).json()) as { log: Line[] }
    ).log;

  it("answers a reload with every line the page was sent, oldest first", async () => {
    expect(await reloaded()).toEqual([]);
    sendThenFail(() =>
      Object.assign(new ProtocolError(409, undefined), {
        companyCode: "insufficient_funds",
        body: { message: "Call us on 555-0100", authorization: "Bearer x" },
      }),
    );
    const refused = (await (await act()).json()).trace as string[];
    state.request.mockResolvedValueOnce({ summary: "Done" });
    const performed = (await (await act()).json()).trace as string[];
    expect((await reloaded()).map((line) => line.text)).toEqual([
      "POST /api/account/delivery-change · refused by the Company · HTTP 409 insufficient_funds",
      "Operation succeeded · revision r1",
    ]);
    expect([...refused, ...performed]).toEqual(
      run.log!.map((line) => line.text),
    );
    // A time and the line's words: nothing of the request or its answer.
    expect(JSON.stringify(run.log)).not.toMatch(
      /secret|general-token|555-0100|Bearer|Saturday/,
    );
    // A time, the line's words and the Company it was written for.
    for (const line of run.log!)
      expect(Object.keys(line).sort()).toEqual(["at", "company", "text"]);
  });

  it("answers a reload with the tasks the current Session read, and none of an earlier Session's (§9)", async () => {
    const session = state.connection as typeof state.connection & {
      sessionId?: string;
      tasks?: unknown;
    };
    const tasks = async () =>
      (
        await (
          await GET(
            new Request(
              "http://localhost:3000/api/account?conversation=run_fixture_0001",
            ),
          )
        ).json()
      ).excludedTasks;
    session.sessionId = "sid_1";
    session.tasks = {
      sid: "sid_1",
      value: { excludedTasks: [{ task: "Cancel by phone" }], skills: [] },
    };
    try {
      expect(await tasks()).toEqual([{ task: "Cancel by phone" }]);
      session.sessionId = "sid_2";
      expect(await tasks()).toEqual([]);
    } finally {
      delete session.tasks;
      delete session.sessionId;
    }
  });

  it("lists nothing of the conversation sign-out emptied, signed-out turns included", async () => {
    state.revoke.mockResolvedValue(undefined);
    run.log = [
      { at: 1000, text: "GET /api/products · Poppy Session", signedOut: true },
      { at: 2000, text: "GET /api/account/orders · Poppy Session" },
    ];
    const r = await POST(request({ action: "signout" }));
    expect((await r.json()).trace).toEqual([
      "Account grant revoked · Session signed out",
    ]);
    // What the answer carries is all a reload, or History, lists.
    expect((await reloaded()).map((line) => line.text)).toEqual([
      "Account grant revoked · Session signed out",
    ]);
  });

  it("says the account was signed out, as a line of the account it was", async () => {
    state.revoke.mockResolvedValue(undefined);
    const r = await POST(request({ action: "signout" }));
    expect((await r.json()).trace).toEqual([
      "Account grant revoked · Session signed out",
    ]);
    // Written with the account: a later sign-in drops it.
    expect(run.log).toEqual([
      {
        at: expect.any(Number),
        text: "Account grant revoked · Session signed out",
        company: "http://juniper.localhost:4100",
      },
    ]);
  });

  it("marks what a signed-out request wrote, which a sign-in keeps", async () => {
    delete (state.connection as { accountToken?: string }).accountToken;
    await act("decline");
    expect(run.log).toEqual([
      {
        at: expect.any(Number),
        text: "Operation declined · revision r1",
        signedOut: true,
        company: "http://juniper.localhost:4100",
      },
    ]);
  });
});
describe("Human-controlled account boundary", () => {
  it("keeps the active access if revocation has an uncertain failure", async () => {
    state.revoke.mockRejectedValue(new Error("lost response"));
    expect((await POST(request({ action: "signout" }))).status).toBe(400);
    expect(state.connection.accountToken).toBe("secret");
    expect(state.connection.token).toBe("general-token");
    expect(state.revoke).toHaveBeenCalledTimes(1);
  });
  it("signs out by revoking the refresh token; the Session continues signed out", async () => {
    state.revoke.mockResolvedValue(undefined);
    const run = state.run as { title?: string };
    run.title = "Show my orders";
    expect((await POST(request({ action: "signout" }))).status).toBe(200);
    expect(state.revoke).toHaveBeenCalledWith(state.connection, "secret");
    expect(state.connection.accountToken).toBeUndefined();
    expect(state.connection.token).toBeUndefined();
    // Sign-out empties the conversation, so History no longer lists it
    // under words that aren't in it.
    expect(run.title).toBeUndefined();
  });
  it("signs out of every service: no per-service token is kept (§4.5)", async () => {
    const connection = state.connection as { resourceTokens?: unknown };
    connection.resourceTokens = {
      "http://juniper.localhost:4100/api": {
        value: "service-token",
        type: "DPoP",
        expires: Date.now() + 3600000,
      },
    };
    try {
      state.revoke.mockResolvedValue(undefined);
      expect((await POST(request({ action: "signout" }))).status).toBe(200);
      expect(connection.resourceTokens).toBeUndefined();
    } finally {
      delete connection.resourceTokens;
    }
  });
  it("asks for the Company's read-only scopes by default, with PKCE and a DPoP key", async () => {
    const r = await POST(request({ action: "signin" }));
    expect(r.status).toBe(200);
    const url = new URL((await r.json()).url);
    expect(url.searchParams.get("scope")).toBe("poppy:read");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.has("session_id")).toBe(false);
    // §4.2: consent is shown even for scopes granted before.
    expect(url.searchParams.get("prompt")).toBe("consent");
    expect(state.connection).toHaveProperty("auth.dpop");
  });
  it("pushes the request when the Company offers PAR, opening only client_id and request_uri (§4.2)", async () => {
    state.config = {
      ...state.config,
      pushed_authorization_request_endpoint:
        "http://juniper.localhost:4100/oauth/par",
    };
    try {
      const r = await POST(request({ action: "signin" }));
      expect(r.status).toBe(200);
      const url = new URL((await r.json()).url);
      expect([...url.searchParams.keys()].sort()).toEqual([
        "client_id",
        "request_uri",
      ]);
      expect(url.searchParams.get("request_uri")).toBe(
        "urn:ietf:params:oauth:request_uri:pushed-1",
      );
      const [, params, dpop] = state.push.mock.calls.at(-1)! as unknown as [
        unknown,
        Record<string, string>,
        unknown,
      ];
      expect(params).toMatchObject({
        scope: "poppy:read",
        prompt: "consent",
        code_challenge_method: "S256",
      });
      // The code is bound to the sign-in's DPoP key.
      expect(dpop).toEqual(
        (state.connection as { auth?: { dpop?: unknown } }).auth?.dpop,
      );
    } finally {
      delete state.config.pushed_authorization_request_endpoint;
    }
  });
  it("starts consent with a separate candidate without destroying the current account", async () => {
    const history = state.run.history,
      operations = state.connection.operations;
    const r = await POST(request({ action: "signin" }));
    expect(r.status).toBe(200);
    expect(new URL((await r.json()).url).searchParams.get("scope")).toBe(
      "poppy:read",
    );
    expect(state.connect.mock.calls.at(-1)![0]).not.toBe(state.connection);
    expect(state.connection.accountToken).toBe("secret");
    expect(state.run.history).toBe(history);
    expect(state.connection.operations).toBe(operations);
  });
  it("requests write only through the explicit permission choice", async () => {
    const r = await POST(request({ action: "signin", access: "write" }));
    expect(r.status).toBe(200);
    expect(new URL((await r.json()).url).searchParams.get("scope")).toBe(
      "poppy:read poppy:write",
    );
  });
  it("refuses write consent when the Company only advertises read", async () => {
    state.connect.mockImplementationOnce(async (connection) =>
      Object.assign(connection, {
        company: {
          document: {},
          profile: {
            version: "1.0",
            identifier: "http://juniper.localhost:4100",
            signIn: { direct: true, device: false },
            scopes: ["poppy:read"],
            scopeDescriptions: {},
            scopeHints: {
              "poppy:read": { changes: "none", personal_data: true },
            },
          },
        },
      }),
    );
    expect(
      (await POST(request({ action: "signin", access: "write" }))).status,
    ).toBe(400);
  });
  it("asks for the exact scopes a waiting request needs, as the Company named them, and only ones it lists", async () => {
    state.connect.mockImplementationOnce(async (connection) =>
      Object.assign(connection, {
        company: {
          document: {},
          profile: {
            version: "1.0",
            identifier: "http://juniper.localhost:4100",
            signIn: { direct: true, device: false },
            scopes: ["poppy:read", "fdx:TRANSACTIONS", "poppy:write"],
            scopeDescriptions: {},
            scopeHints: {
              "poppy:read": { changes: "none", personal_data: true },
              "fdx:TRANSACTIONS": { changes: "none", personal_data: true },
              "poppy:write": { changes: "reversible", personal_data: true },
            },
          },
        },
      }),
    );
    const waiting = state.connection as { resume?: unknown; company?: unknown };
    const company = structuredClone(waiting.company);
    waiting.resume = {
      asked: "my transactions",
      access: "read",
      at: Date.now(),
      scopes: ["fdx:TRANSACTIONS", "not:listed"],
    };
    try {
      const r = await POST(request({ action: "signin" }));
      expect(r.status).toBe(200);
      // An FDX cluster is asked for only with Use FDX on, or when a
      // request waits for it; a scope the Company doesn't list, never.
      expect(new URL((await r.json()).url).searchParams.get("scope")).toBe(
        "poppy:read fdx:TRANSACTIONS",
      );
    } finally {
      delete waiting.resume;
      // A started sign-in keeps the Company it read: put back the usual one.
      waiting.company = company;
    }
  });
  it("rejects arbitrary scope requests", async () => {
    expect(
      (await POST(request({ action: "signin", access: "admin" }))).status,
    ).toBe(400);
  });
  it("blocks approval under read-only access before any remote request", async () => {
    state.connection.scopes = "poppy:read";
    const r = await POST(
      request({ action: "approve", id: "op_test", revision: "r1" }),
    );
    expect(r.status).toBe(403);
    expect((await r.json()).code).toBe("insufficient_scope");
    expect(state.request).not.toHaveBeenCalled();
  });
  it("explains expiry without submitting the approval", async () => {
    state.connection.operations.op_test.expires_at = new Date(
      Date.now() - 1,
    ).toISOString();
    const r = await POST(
      request({ action: "approve", id: "op_test", revision: "r1" }),
    );
    expect(r.status).toBe(410);
    expect((await r.json()).code).toBe("proposal_expired");
    expect(state.request).not.toHaveBeenCalled();
  });
  it("declines locally: nothing is sent and the request is forgotten", async () => {
    const r = await POST(
      request({ action: "decline", id: "op_test", revision: "r1" }),
    );
    expect(r.status).toBe(200);
    expect((await r.json()).operation.state).toBe("declined");
    expect(state.connection.operations.op_test).not.toHaveProperty("request");
    expect(state.request).not.toHaveBeenCalled();
  });
  it("notes when each decision changed its operation, for the guide to know the newest", async () => {
    const op = () => state.connection.operations.op_test!;
    const clock = vi.spyOn(Date, "now");
    try {
      const at = (seconds: number) => {
        const time = Date.parse(op().expires_at as string) - 60000 + seconds;
        clock.mockReturnValue(time);
        return time;
      };
      // A refusal that leaves the terms waiting, then the User's decline.
      let time = at(1000);
      sendThenFail(() => new ProtocolError(409, undefined));
      const refused = await POST(
        request({ action: "approve", id: "op_test", revision: "r1" }),
      );
      expect((await refused.json()).operation).toMatchObject({
        state: "proposed",
        notPerformed: "refused",
        changed: time,
      });
      time = at(2000);
      const declined = await POST(
        request({ action: "decline", id: "op_test", revision: "r1" }),
      );
      expect((await declined.json()).operation).toMatchObject({
        state: "declined",
        changed: time,
      });
      // A new revision: declining r1 closed it permanently.
      op().revision = "r2";
      op().state = "proposed";
      op().request = { url: "http://juniper.localhost:4100/x", body: {} };
      time = at(3000);
      state.request.mockResolvedValueOnce({ summary: "Done" });
      const approved = await POST(
        request({ action: "approve", id: "op_test", revision: "r2" }),
      );
      expect((await approved.json()).operation).toMatchObject({
        state: "succeeded",
        changed: time,
      });
    } finally {
      clock.mockRestore();
    }
  });
  it("sends the server-owned request with the approval, ignoring client-supplied terms", async () => {
    let sent: unknown;
    state.request.mockImplementation(async (_run: unknown, op: unknown) => {
      sent = structuredClone(op);
      return { operation_id: "op_test", summary: "Done" };
    });
    const r = await POST(
      request({
        action: "approve",
        id: "op_test",
        revision: "r1",
        terms: { to: "evil" },
        approved_by: "standing",
      }),
    );
    expect(r.status).toBe(200);
    expect(sent).toMatchObject({
      operation_id: "op_test",
      revision: "r1",
      request: {
        url: "http://juniper.localhost:4100/api/account/delivery-change",
        body: { day: "Saturday" },
      },
    });
    const op = (await r.json()).operation;
    expect(op).toMatchObject({
      state: "succeeded",
      result: { summary: "Done" },
    });
    expect(JSON.stringify(op)).not.toContain("secret");
  });
  it("shows new terms for a fresh approval when the Company refuses the approved revision", async () => {
    state.request.mockRejectedValue(
      new ProtocolError(403, "approval_required", undefined, undefined, {
        operation_id: "op_test",
        revision: "r2",
        summary: "Move fictional delivery, now with a fee",
        terms: { to: "Saturday", fee_cents: 100 },
        expires_at: new Date(Date.now() + 60000).toISOString(),
      }),
    );
    const r = await POST(
      request({ action: "approve", id: "op_test", revision: "r1" }),
    );
    expect(r.status).toBe(409);
    const body = await r.json();
    expect(body.code).toBe("terms_changed");
    expect(body.operation).toMatchObject({ revision: "r2", state: "proposed" });
    expect(state.request).toHaveBeenCalledTimes(1);
    // The old approval can't be reused for the new terms.
    expect(
      (
        await POST(
          request({ action: "approve", id: "op_test", revision: "r1" }),
        )
      ).status,
    ).toBe(409);
  });
  describe("new terms under another operation ID", () => {
    const connection = state.connection as unknown as {
      operations: Record<string, Record<string, unknown>>;
    };
    /** The spec keeps the ID for new terms; a Company may still change it. */
    const otherId = (revision = "r9") =>
      new ProtocolError(403, "approval_required", undefined, undefined, {
        operation_id: "op_other",
        revision,
        summary: "Move fictional delivery, now with a fee",
        terms: { to: "Saturday", fee_cents: 100 },
        expires_at: new Date(Date.now() + 60000).toISOString(),
      });
    const approve = (id = "op_test", revision = "r1") =>
      POST(request({ action: "approve", id, revision }));
    afterEach(() => {
      delete connection.operations.op_other;
    });

    it("retires the approved proposal and returns both, so the page shows the new one in its place", async () => {
      sendThenFail(otherId);
      const r = await approve();
      expect(r.status).toBe(409);
      const body = await r.json();
      expect(body.code).toBe("terms_changed");
      expect(body.operation).toMatchObject({
        operation_id: "op_other",
        revision: "r9",
        state: "proposed",
      });
      // The one the User approved is over: the Company refused that
      // approval, and offered these terms instead.
      expect(body.replaced).toMatchObject({
        operation_id: "op_test",
        state: "superseded",
        result: {
          summary:
            "Juniper offered new terms instead of performing these, so they can no longer be approved.",
        },
      });
      expect(connection.operations.op_test).not.toHaveProperty("request");
      expect(connection.operations.op_test).not.toHaveProperty("approval");
      // A reload shows the same two: one retired, one waiting.
      const reloaded = await (
        await GET(
          new Request(
            "http://localhost:3000/api/account?conversation=run_fixture_0001",
          ),
        )
      ).json();
      expect(
        (reloaded.operations as Array<Record<string, unknown>>)
          .filter((o) =>
            ["op_test", "op_other"].includes(String(o.operation_id)),
          )
          .map((o) => [o.operation_id, o.state]),
      ).toEqual([
        ["op_test", "superseded"],
        ["op_other", "proposed"],
      ]);
      // The retired one is never sent again; the new one is the User's to approve.
      expect((await approve()).status).toBe(409);
      expect(state.request).toHaveBeenCalledTimes(1);
      state.request.mockResolvedValueOnce({ summary: "Moved." });
      expect((await approve("op_other", "r9")).status).toBe(200);
    });

    it("takes them as new terms even when the revision reads the same", async () => {
      sendThenFail(() => otherId("r1"));
      const body = await (await approve()).json();
      expect(body.code).toBe("terms_changed");
      expect(body.replaced).toMatchObject({ state: "superseded" });
      expect(body.operation).toMatchObject({ operation_id: "op_other" });
    });

    it("keeps for the new one that the Company declined Iris's approval of the old one (§6)", async () => {
      connection.operations.op_test!.agentDeclined = {
        reason: "Not for agents.",
      };
      sendThenFail(otherId);
      const body = await (await approve()).json();
      expect(body.operation).toMatchObject({
        operation_id: "op_other",
        agentDeclined: { reason: "Not for agents." },
      });
    });

    it("leaves another operation's unknown outcome alone (§7)", async () => {
      const out = {
        operation_id: "op_other",
        revision: "r9",
        state: "uncertain",
        summary: "Move fictional delivery, now with a fee",
        terms: { to: "Saturday", fee_cents: 100 },
        expires_at: new Date(Date.now() + 60000).toISOString(),
        approval: {
          approver: "user",
          approved_at: 1791487000,
          reference: "a0",
        },
        request: { url: "http://juniper.localhost:4100/x", body: {} },
      };
      connection.operations.op_other = structuredClone(out);
      sendThenFail(otherId);
      const r = await approve();
      const body = await r.json();
      // Naming it doesn't say whether its own approval was performed, and
      // offers nothing to approve: the approval sent now was refused.
      expect(body.code).toBe("not_performed");
      expect(body.operation).toMatchObject({
        operation_id: "op_test",
        state: "proposed",
      });
      expect(connection.operations.op_other).toEqual(out);
    });
  });
  describe("an approval that wasn't performed, with the terms still waiting", () => {
    const stored = () =>
      state.connection.operations.op_test as Record<string, unknown>;
    const reloaded = async () =>
      (
        (
          await (
            await GET(
              new Request(
                "http://localhost:3000/api/account?conversation=run_fixture_0001",
              ),
            )
          ).json()
        ).operations as Array<Record<string, unknown>>
      ).find((o) => o.operation_id === "op_test");
    const refuse = () =>
      sendThenFail(() =>
        Object.assign(new ProtocolError(409, undefined), {
          companyCode: "insufficient_funds",
        }),
      );

    it("keeps the Company's refusal on the proposal, where its card shows it", async () => {
      refuse();
      const body = await (await act("approve")).json();
      expect(body.code).toBe("not_performed");
      // The card shows `result`; the guide reads why the terms wait again.
      expect(body.operation).toMatchObject({
        state: "proposed",
        notPerformed: "refused",
        result: { summary: body.error },
      });
      // It is there after a reload, and whatever else the User does next.
      expect(await reloaded()).toMatchObject({
        notPerformed: "refused",
        result: { summary: body.error },
      });
    });

    it.each([
      [
        "performed",
        () => state.request.mockResolvedValueOnce({ summary: "Done" }),
      ],
      ["lost", () => sendThenFail(lost)],
    ])(
      "drops the refusal once another approval is sent and %s",
      async (outcome, answer) => {
        refuse();
        const refusal = (await (await act("approve")).json()).error;
        answer();
        await act("approve");
        expect(stored()).not.toHaveProperty("notPerformed");
        expect(JSON.stringify(stored())).not.toContain(refusal);
        expect(stored().state).toBe(
          outcome === "lost" ? "uncertain" : "succeeded",
        );
      },
    );

    it("drops it when the User declines", async () => {
      refuse();
      await act("approve");
      await act("decline");
      expect(stored()).toMatchObject({
        state: "declined",
        result: { summary: "Declined. No approval was sent to the Company." },
      });
      expect(stored()).not.toHaveProperty("notPerformed");
    });

    it("drops it when the terms expire", async () => {
      refuse();
      await act("approve");
      stored().expires_at = new Date(Date.now() - 1).toISOString();
      expect((await act("approve")).status).toBe(410);
      expect(stored().state).toBe("expired");
      expect(stored()).not.toHaveProperty("notPerformed");
      expect(stored()).not.toHaveProperty("result");
    });

    it("says on the new terms that they answer an approval", async () => {
      sendThenFail(
        () =>
          new ProtocolError(403, "approval_required", undefined, undefined, {
            operation_id: "op_test",
            revision: "r2",
            terms: { to: "Saturday", fee_cents: 100 },
            expires_at: new Date(Date.now() + 60000).toISOString(),
          }),
      );
      const body = await (await act("approve")).json();
      expect(body.code).toBe("terms_changed");
      expect(body.error).toBe(
        "Juniper returned these new terms instead of performing the ones you approved. Nothing was performed. Approve them if you still want this, or decline.",
      );
      expect(body.operation).toMatchObject({
        revision: "r2",
        state: "proposed",
        notPerformed: "new_terms",
        result: { summary: body.error },
      });
    });

    it("says on the same terms that the Company asked for them again", async () => {
      sendThenFail(
        () =>
          new ProtocolError(403, "approval_required", undefined, undefined, {
            operation_id: "op_test",
            revision: "r1",
            summary: "Move fictional delivery",
            terms: { to: "Saturday" },
            expires_at: stored().expires_at,
          }),
      );
      const body = await (await act("approve")).json();
      expect(body.code).toBe("approval_not_accepted");
      expect(body.operation).toMatchObject({
        state: "proposed",
        notPerformed: "refused",
        result: { summary: body.error },
      });
    });
  });
  it("records a Company's decline: nothing performed, never sent again (Operations v3 §6)", async () => {
    state.request.mockRejectedValue(
      new ProtocolError(
        403,
        "approval_declined",
        undefined,
        undefined,
        undefined,
        {
          reason: "Only the account holder can do this.",
        },
      ),
    );
    const r = await POST(
      request({ action: "approve", id: "op_test", revision: "r1" }),
    );
    expect(r.status).toBe(200);
    const body = await r.json();
    expect(body.code).toBe("approval_declined");
    expect(body.operation).toMatchObject({ state: "refused" });
    expect(body.operation.result.summary).toContain(
      "Only the account holder can do this.",
    );
    // Neither approve nor retry sends it again.
    for (const action of ["approve", "retry"])
      expect(
        (await POST(request({ action, id: "op_test", revision: "r1" }))).status,
      ).not.toBe(200);
    expect(state.request).toHaveBeenCalledTimes(1);
  });
  it.each([
    "The kitchen has closed",
    "The kitchen has closed.",
    " The kitchen has closed \n",
  ])(
    "ends the sentence with the Company's reason once (%j)",
    async (reason) => {
      state.request.mockRejectedValue(
        new ProtocolError(
          403,
          "approval_declined",
          undefined,
          undefined,
          undefined,
          { reason },
        ),
      );
      const body = await (
        await POST(
          request({ action: "approve", id: "op_test", revision: "r1" }),
        )
      ).json();
      expect(body.operation.result.summary).toBe(
        "Juniper declined this approval and did nothing. Its reason: The kitchen has closed.",
      );
      // The model's line ends the same way.
      expect(state.run.history.at(-1)).toEqual({
        role: "assistant",
        company: "http://juniper.localhost:4100",
        accounts: ["http://juniper.localhost:4100"],
        outcome: true,
        disclosureChecked: true,
        content:
          "Company declined the approval; nothing was performed. Juniper declined this approval and did nothing. Its reason: The kitchen has closed.",
      });
    },
  );
  it("keeps a reason's own question mark, and adds no sentence for an empty one", async () => {
    const decline = async (reason: string) => {
      state.request.mockRejectedValue(
        new ProtocolError(
          403,
          "approval_declined",
          undefined,
          undefined,
          undefined,
          { reason },
        ),
      );
      return (
        await (
          await POST(
            request({ action: "approve", id: "op_test", revision: "r1" }),
          )
        ).json()
      ).operation.result.summary;
    };
    expect(await decline("Why not order tomorrow?")).toBe(
      "Juniper declined this approval and did nothing. Its reason: Why not order tomorrow?",
    );
    Object.assign(state.connection.operations.op_test!, {
      state: "proposed",
      request: { url: "http://juniper.localhost:4100/api/account/x", body: {} },
    });
    expect(await decline("  ")).toBe(
      "Juniper declined this approval and did nothing.",
    );
  });
  it("leaves the same terms for a new approval when the Company answers an approval with its own revision (Operations v3 §6)", async () => {
    const sent = { approver: "user", approved_at: 1791487260, reference: "a1" };
    state.request.mockImplementationOnce(
      async (_run: unknown, op: Record<string, unknown>) => {
        // As sendApproval does: the approval stays with the operation.
        op.approval = sent;
        throw new ProtocolError(
          403,
          "approval_required",
          undefined,
          undefined,
          {
            ...state.connection.operations.op_test,
            approval: undefined,
            request: undefined,
            state: undefined,
          },
        );
      },
    );
    const approve = () =>
      POST(request({ action: "approve", id: "op_test", revision: "r1" }));
    const r = await approve();
    expect(r.status).toBe(409);
    const body = await r.json();
    // Nothing was performed and the outcome is known: the page shows what
    // the server holds, the terms waiting for an approval.
    expect(body.code).toBe("approval_not_accepted");
    expect(body.error).toContain("Nothing was performed");
    expect(body.operation).toMatchObject({ revision: "r1", state: "proposed" });
    expect(state.connection.operations.op_test.state).toBe("proposed");
    expect(state.request).toHaveBeenCalledTimes(1);
    // The approval the Company answered that way is never sent again…
    expect(state.connection.operations.op_test).not.toHaveProperty("approval");
    expect(
      (await POST(request({ action: "retry", id: "op_test", revision: "r1" })))
        .status,
    ).toBe(409);
    expect(state.request).toHaveBeenCalledTimes(1);
    // …and the User's next tap, a new approval, works.
    state.request.mockResolvedValueOnce({ summary: "Done" });
    const again = await approve();
    expect(again.status).toBe(200);
    expect((await again.json()).operation.state).toBe("succeeded");
  });
  it.each([
    ["lost response", new Error("socket hang up")],
    [
      "503 while performing",
      new ProtocolError(503, undefined, Date.now() + 1000),
    ],
  ])(
    "marks the outcome unknown after a %s and retries only the same approval on request",
    async (_name, error) => {
      sendThenFail(() => error);
      const r = await POST(
        request({ action: "approve", id: "op_test", revision: "r1" }),
      );
      expect([429, 502]).toContain(r.status);
      expect(state.connection.operations.op_test.state).toBe("uncertain");
      expect(state.request).toHaveBeenCalledTimes(1);
      // A new approval isn't possible; only "retry" resends the same one,
      // and the answer says so, never to ask for the change again.
      const approved = await POST(
        request({ action: "approve", id: "op_test", revision: "r1" }),
      );
      expect(approved.status).toBe(409);
      const refusal = await approved.json();
      expect(refusal.code).toBe("outcome_unknown");
      expect(refusal.error).toContain("Retry the same approval");
      expect(refusal.error).not.toMatch(/ask for the change again/i);
      expect(refusal.operation).toMatchObject({ state: "uncertain" });
      // Nor is it declined: it may have been performed.
      const declined = await POST(
        request({ action: "decline", id: "op_test", revision: "r1" }),
      );
      expect(declined.status).toBe(409);
      expect((await declined.json()).code).toBe("outcome_unknown");
      expect(state.connection.operations.op_test.state).toBe("uncertain");
      state.request.mockResolvedValueOnce({ summary: "Done once" });
      const retried = await POST(
        request({ action: "retry", id: "op_test", revision: "r1" }),
      );
      expect(retried.status).toBe(200);
      expect(state.request).toHaveBeenCalledTimes(2);
      expect(state.request.mock.calls[1]![1]).toMatchObject({
        revision: "r1",
        approval: { approver: "user", reference: firstReference() },
      });
    },
  );
  const act = (action: string) =>
    POST(request({ action, id: "op_test", revision: "r1" }));
  it.each([
    // No code at all: not the protocol's, and none of the Company's own.
    [409, undefined],
    [409, "request_id_conflict"],
    [400, "invalid_request"],
    [404, undefined],
    [422, undefined],
    // A 401 that doesn't ask for sign-in.
    [401, "invalid_dpop_proof"],
  ])(
    "says nothing was performed when the Company refuses the approved request with %s %s",
    async (status, code) => {
      sendThenFail(() => new ProtocolError(status, code));
      const r = await act("approve");
      expect(r.status).toBe(409);
      const body = await r.json();
      expect(body.code).toBe("not_performed");
      expect(body.next).toBe("review");
      expect(body.error).toContain("Nothing was performed");
      // The Company's status and code, never its own words.
      expect(body.error).toContain(
        `Juniper refused this request (HTTP ${status}${code ? `, ${code}` : ""})`,
      );
      // The page shows what the server holds: the terms, still waiting.
      expect(body.operation).toMatchObject({
        revision: "r1",
        state: "proposed",
      });
      expect(state.connection.operations.op_test.state).toBe("proposed");
      // Nothing is uncertain, so there is nothing to retry…
      const retried = await act("retry");
      expect(retried.status).toBe(409);
      expect((await retried.json()).code).toBe("nothing_to_retry");
      expect(state.request).toHaveBeenCalledTimes(1);
      // …and the User can approve again: the same approval goes out (§7).
      state.request.mockResolvedValueOnce({ summary: "Done" });
      const again = await act("approve");
      expect(again.status).toBe(200);
      expect((await again.json()).operation.state).toBe("succeeded");
      expect(state.request.mock.calls[1]![1]).toMatchObject({
        approval: { approver: "user", reference: firstReference() },
      });
    },
  );
  it.each([
    // As Harborline's: a code of its own, which isn't one of the protocol's.
    [undefined, "insufficient_funds", "insufficient_funds"],
    [undefined, "account_changed", "account_changed"],
    // The protocol's code comes first when the answer has both.
    ["request_id_conflict", "request_id_conflict", "request_id_conflict"],
    ["invalid_dpop_proof", "card_locked", "invalid_dpop_proof"],
  ])(
    "tells the User why the Company refused: its own error code (%s, %s)",
    async (code, companyCode, shown) => {
      sendThenFail(() =>
        Object.assign(new ProtocolError(409, code), { companyCode }),
      );
      const r = await act("approve");
      expect(r.status).toBe(409);
      const body = await r.json();
      expect(body.code).toBe("not_performed");
      expect(body.error).toContain(
        `Juniper refused this request (HTTP 409, ${shown}). Nothing was performed.`,
      );
    },
  );
  it.each([
    // As Harborline's refusals, which name no currency.
    [
      409,
      { error: "insufficient_funds", available_cents: 422000 },
      "insufficient_funds; available balance: 4,220.00",
    ],
    [
      422,
      { error: "recipient_limit_exceeded", limit_cents: 500000 },
      "recipient_limit_exceeded; limit: 5,000.00",
    ],
    // Money only in the currency the answer itself names.
    [
      409,
      {
        error: "insufficient_funds",
        available_cents: 422000,
        currency: "USD",
        message: "Words of the Company's own.",
      },
      "insufficient_funds; available balance: $4,220.00",
    ],
  ])(
    "puts on the card the number the Company gave with its refusal (%s %o)",
    async (status, answer, shown) => {
      sendThenFail(
        () =>
          new ProtocolError(
            status,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            answer,
            answer.error,
          ),
      );
      const body = await (await act("approve")).json();
      expect(body.code).toBe("not_performed");
      const sentence = `Juniper refused this request (HTTP ${status}, ${shown}). Nothing was performed. The terms still wait for you: approve them again once what stopped it is sorted out, or ask for the change again to get fresh terms.`;
      expect(body.error).toBe(sentence);
      // The card shows the operation's own sentence.
      expect(body.operation.result).toEqual({ summary: sentence });
      expect(JSON.stringify(body)).not.toContain("Words of the Company");
    },
  );
  it("says nothing was performed when the Company answers an approval with terms it can't use", async () => {
    sendThenFail(
      () =>
        new ProtocolError(403, "approval_required", undefined, undefined, {
          operation_id: "op_test",
          revision: "r2",
          terms: { to: "Saturday" },
          expires_at: new Date(Date.now() - 1000).toISOString(),
        }),
    );
    const r = await act("approve");
    expect(r.status).toBe(409);
    const body = await r.json();
    expect(body.code).toBe("not_performed");
    expect(body.operation).toMatchObject({ revision: "r1", state: "proposed" });
    expect(state.connection.operations.op_test).toMatchObject({
      revision: "r1",
      state: "proposed",
    });
  });
  it.each([
    ["500", () => new ProtocolError(500, undefined)],
    ["429", () => new ProtocolError(429, "rate_limited")],
    ["408", () => new ProtocolError(408, undefined)],
  ])(
    "keeps the outcome unknown after a %s: that isn't a refusal",
    async (_name, error) => {
      sendThenFail(error);
      const r = await act("approve");
      expect(r.status).toBe(502);
      expect((await r.json()).code).toBe("outcome_unknown");
      expect(state.connection.operations.op_test.state).toBe("uncertain");
    },
  );
  it("keeps the outcome unknown when the Company refuses a retry", async () => {
    sendThenFail(lost);
    expect((await act("approve")).status).toBe(502);
    // The refusal is of the retry. It doesn't say what became of the
    // approval sent before it, so nothing new may be approved yet (§7).
    sendThenFail(() => new ProtocolError(409, undefined));
    const r = await act("retry");
    expect(r.status).toBe(502);
    expect((await r.json()).code).toBe("outcome_unknown");
    expect(state.connection.operations.op_test).toMatchObject({
      state: "uncertain",
      approval: { approver: "user", reference: firstReference() },
    });
    expect((await act("approve")).status).toBe(409);
  });
  it.each([
    ["a new revision", { operation_id: "op_test", revision: "r2" }],
    ["another operation", { operation_id: "op_other", revision: "r1" }],
  ])(
    "doesn't offer %s for approval when it answers a Retry: the first outcome is still unknown (Operations v3 §7)",
    async (_name, named) => {
      sendThenFail(lost);
      expect((await act("approve")).status).toBe(502);
      sendThenFail(
        () =>
          new ProtocolError(403, "approval_required", undefined, undefined, {
            ...named,
            summary: "Move fictional delivery, now with a fee",
            terms: { to: "Saturday", fee_cents: 100 },
            expires_at: new Date(Date.now() + 60000).toISOString(),
          }),
      );
      const r = await act("retry");
      expect(r.status).toBe(409);
      const body = await r.json();
      expect(body.code).toBe("new_terms_after_retry");
      expect(body.next).toBe("status");
      // The card stays the approved revision's, and says what to check.
      expect(body.operation).toMatchObject({
        operation_id: "op_test",
        revision: "r1",
        state: "uncertain",
        terms: { to: "Saturday" },
        result: { summary: body.error },
      });
      expect(body.error).toContain("doesn't say whether");
      expect(body.error).toContain("Juniper's own records");
      expect(body.error).not.toContain("fee");
      // Nothing of the new terms is kept, so nothing asks for their approval.
      expect(Object.keys(state.connection.operations)).not.toContain(
        "op_other",
      );
      expect(JSON.stringify(state.connection.operations)).not.toContain(
        "fee_cents",
      );
      for (const revision of ["r1", "r2"])
        expect(
          (
            await POST(
              request({ action: "approve", id: named.operation_id, revision }),
            )
          ).status,
        ).not.toBe(200);
      expect(state.request).toHaveBeenCalledTimes(2);
      // Retry still works, and still sends only the approval sent first.
      state.request.mockResolvedValueOnce({ summary: "Done once" });
      const again = await act("retry");
      expect(again.status).toBe(200);
      expect((await again.json()).operation).toMatchObject({
        state: "succeeded",
        result: { summary: "Done once" },
      });
      expect(state.request.mock.calls[2]![1]).toMatchObject({
        revision: "r1",
        approval: { approver: "user", reference: firstReference() },
      });
    },
  );
  it.each([
    ["the same revision", { revision: "r1", terms: { to: "Saturday" } }],
    ["a new revision", { revision: "r2", terms: { to: "Sunday" } }],
  ])(
    "leaves only Retry when the Company proposes %s again before the outcome is known (Operations v3 §7)",
    async (_name, again) => {
      sendThenFail(lost);
      expect((await act("approve")).status).toBe(502);
      const { expires_at } = state.connection.operations.op_test;
      // The model calls the tool again, and the Company answers as before.
      recordOperation(
        state.connection as never,
        { operation_id: "op_test", ...again, expires_at },
        {
          url: "http://juniper.localhost:4100/api/account/delivery-change",
          body: { day: "Saturday" },
        },
      );
      expect(state.connection.operations.op_test).toMatchObject({
        revision: "r1",
        state: "uncertain",
        terms: { to: "Saturday" },
        approval: { approver: "user", reference: firstReference() },
      });
      // No revision of it can be approved, by the User or by a rule.
      for (const revision of ["r1", "r2"])
        for (const instruction of [undefined, { maxCents: 2000 }])
          expect(
            (
              await POST(
                request({
                  action: "approve",
                  id: "op_test",
                  revision,
                  ...(instruction ? { instruction } : {}),
                }),
              )
            ).status,
          ).not.toBe(200);
      expect(state.request).toHaveBeenCalledTimes(1);
      // Retry still sends the approval sent first, and its answer is final.
      state.request.mockResolvedValueOnce({ summary: "Done once" });
      const retried = await act("retry");
      expect(retried.status).toBe(200);
      expect((await retried.json()).operation.state).toBe("succeeded");
      expect(state.request.mock.calls[1]![1]).toMatchObject({
        revision: "r1",
        approval: { approver: "user", reference: firstReference() },
      });
    },
  );
  it("takes the same terms in answer to a Retry as a known outcome: nothing was performed", async () => {
    sendThenFail(lost);
    expect((await act("approve")).status).toBe(502);
    const { expires_at } = state.connection.operations.op_test;
    sendThenFail(
      () =>
        new ProtocolError(403, "approval_required", undefined, undefined, {
          operation_id: "op_test",
          revision: "r1",
          terms: { to: "Saturday" },
          expires_at,
        }),
    );
    const r = await act("retry");
    expect(r.status).toBe(409);
    const body = await r.json();
    expect(body.code).toBe("approval_not_accepted");
    // The answer is to the approval itself, so the terms wait again.
    expect(body.operation).toMatchObject({ revision: "r1", state: "proposed" });
    expect(state.connection.operations.op_test).not.toHaveProperty("approval");
    expect((await act("retry")).status).toBe(409);
    state.request.mockResolvedValueOnce({ summary: "Done" });
    expect((await act("approve")).status).toBe(200);
  });
  it.each([
    [new ProtocolError(401, undefined), 401, "account_unavailable"],
    [new ProtocolError(403, "insufficient_scope"), 403, "insufficient_scope"],
  ])(
    "still asks for sign-in or permission when the Company answers the approval with %s",
    async (error, status, code) => {
      sendThenFail(() => error);
      const r = await act("approve");
      expect(r.status).toBe(status);
      expect((await r.json()).code).toBe(code);
      // Without the permission the terms still wait. Without the access
      // they go with everything else Iris got with the account.
      if (code === "insufficient_scope")
        expect(state.connection.operations.op_test.state).toBe("proposed");
      else expect(state.connection.operations).toEqual({});
    },
  );
  it("marks unavailable access without retrying, and drops what was shown with the account", async () => {
    const run = state.run as unknown as {
      history: unknown[];
      transcript?: unknown[];
      title?: string;
    };
    const connection = state.connection as { publicHistory?: unknown[] };
    const publicTurns = [
      { role: "user", content: "When do you deliver?" },
      { role: "assistant", content: "Tuesday and Saturday." },
    ];
    const signedOut = publicTurns.map((turn) => ({ ...turn, signedOut: true }));
    connection.publicHistory = structuredClone(publicTurns);
    run.history = [
      ...publicTurns,
      { role: "assistant", content: "Elena's delivery is on Thursday." },
    ];
    run.transcript = [
      ...signedOut,
      { role: "user", content: "my deliveries" },
      { role: "assistant", content: "Elena's delivery is on Thursday." },
    ];
    run.title = "When do you deliver?";
    try {
      state.request.mockRejectedValue(new ProtocolError(401, "invalid_token"));
      const r = await POST(
        request({ action: "approve", id: "op_test", revision: "r1" }),
      );
      expect(r.status).toBe(401);
      const body = await r.json();
      // The message about the lost access, and what the page still shows.
      expect(body).toMatchObject({
        code: "account_unavailable",
        error:
          "The Company no longer accepts this access. It may have expired or been revoked. Sign in again to reconnect; no action has been retried.",
        history: signedOut,
      });
      expect(state.connection.accountUnavailable).toBe(true);
      expect(state.request).toHaveBeenCalledTimes(1);
      // As after a sign-in that may be someone else's: the public part
      // stays, for the page and the model, and no proposal.
      expect(run.transcript).toEqual(signedOut);
      expect(run.history).toEqual(publicTurns);
      expect(state.connection.operations).toEqual({});
      const restored = await (
        await GET(
          new Request(
            "http://localhost:3000/api/account?conversation=run_fixture_0001",
          ),
        )
      ).json();
      expect(restored).toMatchObject({
        signedIn: false,
        history: signedOut,
        operations: [],
        recovery: { code: "account_unavailable" },
      });
      expect(JSON.stringify(restored)).not.toContain("Elena");
      // Iris knew already: another refused request takes nothing more.
      run.transcript.push({ role: "user", content: "What do you sell?" });
      const again = await POST(
        request({ action: "approve", id: "op_test", revision: "r1" }),
      );
      expect(await again.json()).not.toHaveProperty("history");
      expect(run.transcript).toHaveLength(3);
    } finally {
      run.history = [];
      delete connection.publicHistory;
      delete run.transcript;
      delete run.title;
    }
  });
  it("tells a reloaded page about an open Direct Conversation (§8.10)", async () => {
    const connection = state.connection as { conversation?: unknown };
    const restored = async () =>
      (
        await (
          await GET(
            new Request(
              "http://localhost:3000/api/account?conversation=run_fixture_0001",
            ),
          )
        ).json()
      ).directConversation;
    try {
      expect(await restored()).toEqual({
        direct: false,
        conversation: false,
        invitation: null,
      });
      connection.conversation = {
        endpoint: "http://juniper.localhost:4100/agent",
        id: "conv_1",
        seen: [],
        invitation: { event: "evt_1", reason: "About your refund" },
      };
      expect(await restored()).toEqual({
        direct: false,
        conversation: true,
        invitation: "About your refund",
      });
      // Accepted: the page must send the next words to the Company.
      connection.conversation = {
        endpoint: "http://juniper.localhost:4100/agent",
        id: "conv_1",
        seen: [],
        direct: { id: "dir_1", seen: [] },
      };
      expect(await restored()).toEqual({
        direct: true,
        conversation: true,
        invitation: null,
      });
      // The Company took the access back: nothing to talk from until the
      // User signs in again, so the page offers no "Talk to … yourself".
      connection.conversation = {
        endpoint: "http://juniper.localhost:4100/agent",
        id: "conv_1",
        seen: [],
      };
      state.connection.accountUnavailable = true;
      expect(await restored()).toEqual({
        direct: false,
        conversation: false,
        invitation: null,
      });
    } finally {
      delete connection.conversation;
      state.connection.accountUnavailable = false;
    }
  });
  it("gives a reloaded page the transcript, not the model's context", async () => {
    const run = state.run as {
      history: unknown[];
      transcript?: unknown[];
    };
    const shown = [
      { role: "user", content: "My order never arrived" },
      {
        role: "company",
        content: "Shall we refund it?",
        author: "Juniper · automated agent",
        direct: true,
      },
      { role: "user", content: "yes", direct: true },
      {
        role: "assistant",
        content: "Protocol demo (no LLM). Told.",
        demo: true,
        data: '{"replies":1}',
      },
    ];
    try {
      run.history = [
        { role: "user", content: "(The user wrote to Juniper directly.)" },
      ];
      run.transcript = shown;
      const restored = await (
        await GET(
          new Request(
            "http://localhost:3000/api/account?conversation=run_fixture_0001",
          ),
        )
      ).json();
      expect(restored.history).toEqual(shown);
    } finally {
      run.history = [];
      delete run.transcript;
    }
  });
  it("rejects cross-origin approval", async () => {
    expect(
      (
        await POST(
          request(
            { action: "approve", id: "op_test", revision: "r1" },
            "https://evil.example",
          ),
        )
      ).status,
    ).toBe(403);
    expect(state.request).not.toHaveBeenCalled();
  });
  it("tells the page its conversation has ended, and starts no new one in its place", async () => {
    // Thirty minutes passed in a tab left open: History says read-only.
    const visitor = await seedRun("v".repeat(43), "run_ended_fixture_01", {
      protocol: "1.0",
      expires: Date.now() - 1000,
      created: Date.now() - 1801000,
      calls: 1,
      busy: false,
      history: [],
      title: "my orders",
      transcript: [{ role: "user", content: "my orders" }],
      connections: [
        {
          url: "http://juniper.localhost:4100",
          user: "",
          accountToken: "old-secret",
        },
      ],
    } as never);
    const before = (await listConversations(visitor)).length;
    state.connect.mockClear();
    for (const action of ["signin", "signout", "approve"]) {
      const r = await POST(
        new Request("http://localhost:3000/api/account", {
          method: "POST",
          headers: {
            origin: "http://localhost:3000",
            "Content-Type": "application/json",
            "X-PAP-Company": "http://juniper.localhost:4100",
            "X-Poppy-Conversation": "run_ended_fixture_01",
          },
          body: JSON.stringify({ action, id: "op_test", revision: "r1" }),
        }),
      );
      expect(r.status).toBe(410);
      expect(r.headers.get("X-Poppy-Conversation-Ended")).toBe(
        "run_ended_fixture_01",
      );
      expect(r.headers.get("X-Poppy-Conversation")).toBeNull();
      expect(await r.json()).toEqual({
        code: "conversation_ended",
        error:
          "This conversation has ended and is read-only, so nothing was sent to any company. Start a new conversation to go on.",
        keptUntil: expect.any(Number),
      });
    }
    expect(state.connect).not.toHaveBeenCalled();
    expect(state.revoke).not.toHaveBeenCalled();
    expect(state.request).not.toHaveBeenCalled();
    expect(await listConversations(visitor)).toHaveLength(before);
  });
  it("answers for a conversation stored before connections as it did then, and goes on in it", async () => {
    const proposal = {
      operation_id: "op_1",
      revision: "r1",
      state: "proposed",
      summary: "Move fictional delivery",
      terms: { to: "Saturday" },
      expires_at: new Date(Date.now() + 60000).toISOString(),
      request: {
        url: "http://juniper.localhost:4100/api/account/delivery-change",
        body: { day: "Saturday" },
      },
    };
    /** What the conversation keeps for itself. */
    const words = () => ({
      protocol: "1.0",
      expires: Date.now() + 60000,
      calls: 2,
      busy: false,
      title: "When do you deliver?",
      history: [
        { role: "user", content: "my deliveries" },
        { role: "assistant", content: "Thursday." },
      ],
      transcript: [
        { role: "user", content: "When do you deliver?", signedOut: true },
        { role: "assistant", content: "Tuesday.", signedOut: true },
        { role: "user", content: "my deliveries" },
        { role: "assistant", content: "Thursday.", data: '{"day":"Thu"}' },
      ],
      log: [
        { at: 1000, text: "GET /api/delivery · 200", signedOut: true },
        { at: 2000, text: "GET /api/account/deliveries · 200" },
      ],
    });
    /** What it holds for its one Company. */
    const held = () => ({
      url: "http://juniper.localhost:4100",
      user: "usr_elena",
      sessionId: "sid_1",
      accountToken: "secret",
      token: "general-token",
      tokenExpires: Date.now() + 60000,
      scopes: "poppy:read poppy:write",
      consentVersion: 1,
      company: structuredClone(state.connection.company),
      operations: { op_1: structuredClone(proposal) },
      tasks: {
        sid: "sid_1",
        value: {
          excludedTasks: [{ task: "Pay with a gift card" }],
          skills: [],
        },
      },
      conversation: {
        endpoint: "http://juniper.localhost:4100/poppy/conversations",
        id: "cnv_1",
        seen: ["evt_1"],
        invitation: { event: "evt_1", reason: "About your refund" },
      },
    });
    // As it was stored: one object. And the same conversation as it is
    // stored now, with the Company's part in its connection and each
    // entry, line and turn saying which Company it came from.
    await seedRun("v".repeat(43), "run_stored_flat_0001", {
      ...words(),
      ...held(),
    } as never);
    const tagged = <T>(kept: T[]) =>
      kept.map((entry) => ({ ...entry, company: held().url }));
    await seedRun("v".repeat(43), "run_stored_split_001", {
      ...words(),
      history: tagged(words().history),
      transcript: tagged(words().transcript),
      log: tagged(words().log),
      connections: [held()],
    } as never);
    const read = async (id: string) =>
      (
        await GET(
          new Request(`http://localhost:3000/api/account?conversation=${id}`),
        )
      ).json();
    const flat = await read("run_stored_flat_0001");
    expect(flat).toEqual({
      ...(await read("run_stored_split_001")),
      conversation: "run_stored_flat_0001",
    });
    expect(flat).toMatchObject({
      missing: false,
      readOnly: false,
      url: "http://juniper.localhost:4100",
      signedIn: true,
      scopes: "poppy:read poppy:write",
      consentVersion: 1,
      history: words().transcript,
      log: words().log,
      // The card's fields: the request it keeps stays on the server.
      operations: [
        {
          operation_id: "op_1",
          revision: "r1",
          state: "proposed",
          summary: "Move fictional delivery",
          terms: { to: "Saturday" },
          expires_at: proposal.expires_at,
        },
      ],
      excludedTasks: [{ task: "Pay with a gift card" }],
      directConversation: {
        direct: false,
        conversation: true,
        invitation: "About your refund",
      },
    });
    // The proposal it held is still the User's to decide.
    const declined = await POST(
      new Request("http://localhost:3000/api/account", {
        method: "POST",
        headers: {
          origin: "http://localhost:3000",
          "Content-Type": "application/json",
          "X-Poppy-Conversation": "run_stored_flat_0001",
        },
        body: JSON.stringify({ action: "decline", id: "op_1", revision: "r1" }),
      }),
    );
    expect(declined.status).toBe(200);
    expect(declined.headers.get("X-Poppy-Conversation")).toBe(
      "run_stored_flat_0001",
    );
    const after = await read("run_stored_flat_0001");
    expect(after.operations).toMatchObject([
      { operation_id: "op_1", state: "declined" },
    ]);
    expect(after.log.map((line: { text: string }) => line.text)).toEqual([
      "GET /api/delivery · 200",
      "GET /api/account/deliveries · 200",
      "Operation declined · revision r1",
    ]);
  });
  it("is disabled in production", async () => {
    vi.stubEnv("NODE_ENV", "production");
    expect(
      (
        await POST(
          request({ action: "approve", id: "op_test", revision: "r1" }),
        )
      ).status,
    ).toBe(403);
  });
  it.each([
    // Terms the User wasn't shown: the current ones come back to show.
    [
      { action: "approve", id: "op_test", revision: "r2" },
      409,
      "terms_changed",
    ],
    [
      { action: "approve", id: "unknown", revision: "r1" },
      404,
      "proposal_not_found",
    ],
    [{ action: "execute", id: "op_test", revision: "r1" }, 400, undefined],
  ])(
    "rejects unknown actions, unknown proposals and unreviewed terms: %j",
    async (body, status, code) => {
      const r = await POST(request(body));
      expect(r.status).toBe(status);
      const answer = await r.json();
      if (code) expect(answer.code).toBe(code);
      if (code === "terms_changed")
        expect(answer.operation).toMatchObject({ revision: "r1" });
      expect(state.request).not.toHaveBeenCalled();
    },
  );
  it.each([
    ["retry", "nothing_to_retry"],
    ["settle", "outcome_known"],
  ])(
    "answers a %s of an approval never sent with %s, and sends nothing",
    async (action, code) => {
      const r = await POST(
        request({ action, id: "op_test", revision: "r1", outcome: "done" }),
      );
      expect(r.status).toBe(409);
      expect((await r.json()).code).toBe(code);
      expect(state.request).not.toHaveBeenCalled();
    },
  );
});

describe("What the page is told of an operation", () => {
  const reload = async () =>
    (await GET(
      new Request(
        "http://localhost:3000/api/account?conversation=run_fixture_0001",
      ),
    )) as Response;
  /** Every key anywhere in a JSON value, with the path it is at. */
  const keysIn = (value: unknown, at = "$"): string[] =>
    Array.isArray(value)
      ? value.flatMap((v, i) => keysIn(v, `${at}[${i}]`))
      : value && typeof value === "object"
        ? Object.entries(value).flatMap(([k, v]) => [
            `${at}.${k}`,
            ...keysIn(v, `${at}.${k}`),
          ])
        : [];
  /** What a card and the guide read of an operation, and nothing else. */
  const PUBLIC = [
    "operation_id",
    "revision",
    "summary",
    "terms",
    "expires_at",
    "state",
    "result",
    "notPerformed",
    "changed",
    "approval",
    "approvedBy",
    "agentDeclined",
    "agentSuperseded",
    "notApplied",
    "userSaid",
  ];
  afterEach(() => {
    delete (state.connection.operations.op_test as Record<string, unknown>)
      .someInternalField;
  });

  it("answers a reload with the card's fields: not the request kept for a retry, a token or the ledger's own", async () => {
    const op = state.connection.operations.op_test as Record<string, unknown>;
    // As an approval with an unknown outcome is kept, for its retry.
    Object.assign(op, {
      state: "uncertain",
      approval: {
        approver: "user",
        approved_at: 1791487260,
        reference: "ledger-ref-7f3a",
        input_type: "typed",
      },
      direct: true,
    });
    const response = await reload();
    expect(response.status).toBe(200);
    const text = await response.text();
    const body = JSON.parse(text) as {
      operations: Array<Record<string, unknown>>;
      connections: Array<{ operations: Array<Record<string, unknown>> }>;
    };
    for (const shown of [body.operations, body.connections[0]!.operations])
      expect(shown).toEqual([
        {
          operation_id: "op_test",
          revision: "r1",
          state: "uncertain",
          summary: "Move fictional delivery",
          terms: { to: "Saturday" },
          expires_at: op.expires_at,
          approval: { approved_at: 1791487260 },
        },
      ]);
    expect(keysIn(body).filter((k) => /\.request(\.|$)/.test(k))).toEqual([]);
    for (const internal of [
      "delivery-change",
      '"day"',
      "ledger-ref-7f3a",
      "input_type",
      "secret",
      "general-token",
    ])
      expect(text).not.toContain(internal);
    for (const shown of [body.operations, body.connections[0]!.operations])
      expect(shown[0]).not.toHaveProperty("direct");
  });

  it("answers a settled outcome with the card's fields, and a reload keeps what the User said", async () => {
    const op = state.connection.operations.op_test as Record<string, unknown>;
    const settle = (outcome: string) =>
      POST(
        request({ action: "settle", id: "op_test", revision: "r1", outcome }),
      );
    // Not unknown: nothing to settle, and the request isn't told.
    const known = await settle("done");
    expect(known.status).toBe(409);
    const knownText = await known.text();
    expect(JSON.parse(knownText).code).toBe("outcome_known");
    expect(knownText).not.toContain("delivery-change");
    expect(knownText).not.toContain('"day"');
    Object.assign(op, {
      state: "uncertain",
      approval: {
        approver: "user",
        approved_at: 1791487260,
        reference: "ledger-ref-7f3a",
      },
      direct: true,
    });
    const settled = await settle("not_done");
    expect(settled.status).toBe(200);
    const text = await settled.text();
    const body = JSON.parse(text) as { operation: Record<string, unknown> };
    expect(body.operation).toMatchObject({
      state: "expired",
      userSaid: { outcome: "not_done", at: expect.any(Number) },
    });
    for (const key of Object.keys(body.operation))
      expect(PUBLIC).toContain(key);
    expect(text).not.toContain("ledger-ref-7f3a");
    expect(text).not.toContain('"direct"');
    // A reload shows the card as the User left it: "Not done, as you said".
    const reloaded = (await (await reload()).json()) as {
      operations: Array<Record<string, unknown>>;
    };
    expect(reloaded.operations[0]).toMatchObject({
      state: "expired",
      userSaid: { outcome: "not_done" },
    });
  });

  it("keeps a field the stored operation gains later on the server, until it is named for the page", async () => {
    Object.assign(state.connection.operations.op_test, {
      someInternalField: { url: "http://juniper.localhost:4100/internal" },
    });
    const body = (await (await reload()).json()) as {
      operations: Array<Record<string, unknown>>;
    };
    expect(body.operations).toHaveLength(1);
    for (const shown of body.operations)
      for (const key of Object.keys(shown)) expect(PUBLIC).toContain(key);
    expect(JSON.stringify(body)).not.toContain("someInternalField");
  });

  it("answers an approval with the card's fields too, and keeps the request on the server", async () => {
    // Refused: nothing performed, and the terms wait to be approved again.
    sendThenFail(() => new ProtocolError(409, "insufficient_funds"));
    const r = await POST(
      request({ action: "approve", id: "op_test", revision: "r1" }),
    );
    expect(r.status).toBe(409);
    const text = await r.text();
    // A new approval of the same terms sends it again: the server keeps it.
    expect(state.connection.operations.op_test.request).toBeDefined();
    const body = JSON.parse(text) as {
      code: string;
      operation: Record<string, unknown>;
    };
    expect(body.code).toBe("not_performed");
    expect(body.operation).toMatchObject({
      operation_id: "op_test",
      state: "proposed",
      notPerformed: "refused",
    });
    for (const key of Object.keys(body.operation))
      expect(PUBLIC).toContain(key);
    // The log's line names the path it was sent to; the card has no URL.
    expect(JSON.stringify(body.operation)).not.toContain("delivery-change");
    expect(text).not.toContain('"day"');
    expect(text).not.toContain('"reference":"a1"');
  });
});

describe("An operation whose conversation refuses the approval (§8.10, §8.12)", () => {
  const act = (action: string) =>
    POST(request({ action, id: "op_test", revision: "r1" }));
  beforeEach(() => {
    // Proposed in a conversation: the approval goes there in a message.
    state.connection.operations.op_test.request = {
      conversation: {
        endpoint: "http://juniper.localhost:4100/agent",
        id: "cnv_direct",
      },
    };
  });

  it.each(["conversation_closed", "conversation_not_found"])(
    "says nothing was performed and that it can't be approved any more after %s",
    async (code) => {
      state.request.mockRejectedValue(
        new ProtocolError(code === "conversation_closed" ? 409 : 404, code),
      );
      const r = await act("approve");
      expect(r.status).toBe(409);
      const body = await r.json();
      expect(body.code).toBe(code);
      expect(body.error).toContain("Nothing was performed");
      // The page shows it as no longer approvable, with the reason.
      expect(body.operation).toMatchObject({
        state: "expired",
        result: { summary: body.error },
      });
      expect(state.connection.operations.op_test).not.toHaveProperty("request");
      // Nothing is left to retry or approve, and nothing is sent again.
      expect((await act("retry")).status).toBe(409);
      expect((await act("approve")).status).toBe(410);
      expect(state.request).toHaveBeenCalledTimes(1);
    },
  );

  it("does not infer nonperformance from a closed thread after losing an approval reply", async () => {
    sendThenFail(lost);
    expect((await act("approve")).status).toBe(502);
    expect(state.connection.operations.op_test.state).toBe("uncertain");
    // The gateway's bounded request history can lose the original ID.
    const original = structuredClone(state.connection.operations.op_test);
    state.request.mockRejectedValueOnce(
      new ProtocolError(409, "conversation_closed"),
    );
    const r = await act("retry");
    expect(r.status).toBe(502);
    expect(await r.json()).toMatchObject({
      code: "outcome_unknown",
      operationState: "uncertain",
    });
    expect(state.connection.operations.op_test).toMatchObject({
      state: "uncertain",
      approval: original.approval,
      request: original.request,
    });
    expect((await act("decline")).status).toBe(409);
    expect(state.request).toHaveBeenCalledTimes(2);
  });

  it("keeps the outcome unknown when a retry finds the conversation gone", async () => {
    sendThenFail(lost);
    expect((await act("approve")).status).toBe(502);
    state.request.mockRejectedValueOnce(
      new ProtocolError(404, "conversation_not_found"),
    );
    const r = await act("retry");
    expect(r.status).toBe(502);
    expect((await r.json()).code).toBe("outcome_unknown");
    expect(state.connection.operations.op_test.state).toBe("uncertain");
  });

  it.each([
    [410, "cursor_expired"],
    [400, "invalid_cursor"],
  ])(
    "keeps the outcome unknown after %s %s: the Company takes the message before it reads the reply (§8.3)",
    async (status, code) => {
      sendThenFail(() => new ProtocolError(status, code));
      const r = await act("approve");
      expect(r.status).toBe(502);
      expect((await r.json()).code).toBe("outcome_unknown");
      expect(state.connection.operations.op_test.state).toBe("uncertain");
      // Only the approval that was sent goes out again.
      state.request.mockResolvedValueOnce({ summary: "Refunded." });
      expect((await act("retry")).status).toBe(200);
      expect(state.request.mock.calls[1]![1]).toMatchObject({
        approval: { approver: "user", reference: firstReference() },
      });
    },
  );

  it("leaves it waiting while the User is in a Direct Conversation", async () => {
    state.request.mockRejectedValueOnce(
      new ProtocolError(409, "direct_conversation_open"),
    );
    const r = await act("approve");
    expect(r.status).toBe(409);
    const body = await r.json();
    expect(body.code).toBe("direct_conversation_open");
    expect(body.error).toContain("Nothing was performed");
    expect(body.error).toContain("Leave the direct conversation");
    // Said on the proposal's card, which is where the User pressed Approve.
    expect(body.operation).toMatchObject({
      revision: "r1",
      state: "proposed",
      notPerformed: "refused",
      result: { summary: body.error },
    });
    // Once the User has left it, the same tap works.
    state.request.mockResolvedValueOnce({ summary: "Refunded." });
    const again = await act("approve");
    expect(again.status).toBe(200);
    expect((await again.json()).operation.state).toBe("succeeded");
  });
});

describe("An operation proposed in the User's Direct Conversation (§8.10)", () => {
  const run = state.run as unknown as {
    history: Array<{ role: string; content: string }>;
    transcript?: Array<{ role: string; content: string }>;
  };
  const connection = state.connection as unknown as {
    operations: Record<string, Record<string, unknown>>;
  };
  const act = (revision = "r1", instruction?: unknown) =>
    POST(
      request({
        action: "approve",
        id: "op_test",
        revision,
        ...(instruction ? { instruction } : {}),
      }),
    );
  /** Everything a model turn after this one would be sent. */
  const forModel = () => JSON.stringify(run.history);
  const forPage = () => JSON.stringify(run.transcript ?? []);
  // What only the Company and the User said or agreed in that thread.
  const theirs = ["ord_LNB0907", "37.00", "3700", "holder", "Refund"];
  beforeEach(() => {
    run.history.length = 0;
    delete run.transcript;
    Object.assign(connection.operations.op_test!, {
      summary: "Refund all of order ord_LNB0907 (USD 37.00).",
      terms: { order_id: "ord_LNB0907", total_cents: 3700, currency: "USD" },
      request: {
        conversation: {
          endpoint: "http://juniper.localhost:4100/agent",
          id: "cnv_direct",
        },
      },
      // Set when the operation arrived in the User's own thread.
      direct: true,
    });
  });
  const declined = () =>
    new ProtocolError(
      403,
      "approval_declined",
      undefined,
      undefined,
      undefined,
      { reason: "Only the card holder can take a refund of USD 37.00." },
    );

  it("tells the model that one was approved, and keeps the Company's result for the page", async () => {
    state.request.mockResolvedValue({
      summary: "Refunded USD 37.00 for order ord_LNB0907.",
    });
    const r = await act();
    expect(r.status).toBe(200);
    // The operation's entry shows the User what the Company answered. No
    // line of Iris's says it, under a bar that says Iris isn't reading.
    expect((await r.json()).operation.result.summary).toBe(
      "Refunded USD 37.00 for order ord_LNB0907.",
    );
    expect(forPage()).toBe("[]");
    for (const word of theirs) expect(forModel()).not.toContain(word);
    expect(run.history).toEqual([
      {
        role: "assistant",
        company: "http://juniper.localhost:4100",
        accounts: ["http://juniper.localhost:4100"],
        outcome: true,
        disclosureChecked: true,
        content:
          "(An operation proposed in the user's direct conversation with Juniper was approved and performed.)",
      },
    ]);
  });

  it("tells the model that the Company declined one, without its reason", async () => {
    state.request.mockRejectedValue(declined());
    const body = await (await act()).json();
    expect(body.code).toBe("approval_declined");
    expect(body.operation.result.summary).toContain(
      "Only the card holder can take a refund",
    );
    expect(forPage()).toBe("[]");
    for (const word of theirs) expect(forModel()).not.toContain(word);
    expect(run.history).toEqual([
      {
        role: "assistant",
        company: "http://juniper.localhost:4100",
        accounts: ["http://juniper.localhost:4100"],
        outcome: true,
        disclosureChecked: true,
        content:
          "(The Company declined an operation proposed in the user's direct conversation with Juniper. Nothing was performed.)",
      },
    ]);
  });

  it("keeps the reason from the model when the Company declines Iris's approval of one too", async () => {
    state.request.mockRejectedValue(declined());
    const body = await (
      await act("r1", { maxCents: 5000, currency: "USD" })
    ).json();
    expect(body.code).toBe("agent_approval_declined");
    expect(body.operation.agentDeclined.reason).toContain(
      "Only the card holder can take a refund",
    );
    expect(forPage()).toBe("[]");
    for (const word of theirs) expect(forModel()).not.toContain(word);
    expect(run.history).toHaveLength(1);
  });

  it("keeps new terms the Company answers with in that thread, and their result, from the model", async () => {
    state.request.mockRejectedValueOnce(
      new ProtocolError(403, "approval_required", undefined, undefined, {
        operation_id: "op_test",
        revision: "r2",
        summary: "Refund all of order ord_LNB0907 (USD 37.00), less a fee.",
        terms: { order_id: "ord_LNB0907", total_cents: 3500, currency: "USD" },
        expires_at: new Date(Date.now() + 60000).toISOString(),
      }),
    );
    const changed = await (await act()).json();
    expect(changed.code).toBe("terms_changed");
    expect(changed.operation).toMatchObject({ revision: "r2" });
    // Proposed in that thread too, which only the server needs to know.
    expect(changed.operation).not.toHaveProperty("direct");
    expect(state.connection.operations.op_test).toMatchObject({
      revision: "r2",
      direct: true,
    });
    state.request.mockResolvedValueOnce({
      summary: "Refunded USD 35.00 for order ord_LNB0907.",
    });
    const done = await act("r2");
    expect(done.status).toBe(200);
    expect((await done.json()).operation.result.summary).toContain(
      "Refunded USD 35.00",
    );
    for (const word of [...theirs, "35.00"])
      expect(forModel()).not.toContain(word);
  });

  it("still tells the model the result of an operation Iris's own conversation proposed", async () => {
    delete connection.operations.op_test!.direct;
    state.request.mockResolvedValue({ summary: "Refunded USD 8.00." });
    expect((await act()).status).toBe(200);
    expect(run.history).toEqual([
      {
        role: "assistant",
        company: "http://juniper.localhost:4100",
        accounts: ["http://juniper.localhost:4100"],
        outcome: true,
        disclosureChecked: true,
        content: "Company operation succeeded: Refunded USD 8.00.",
      },
    ]);
    // A reload shows what the page showed: the result on the operation's
    // entry, and no message of Iris's with the model's line.
    const restored = await (
      await GET(
        new Request(
          "http://localhost:3000/api/account?conversation=run_fixture_0001",
        ),
      )
    ).json();
    expect(restored.history).toEqual([]);
    expect(restored.operations).toEqual([
      expect.objectContaining({
        state: "succeeded",
        result: { summary: "Refunded USD 8.00." },
      }),
    ]);
  });
});

describe("What the page's log is told when an approval isn't performed", () => {
  const act = (action = "approve") =>
    POST(request({ action, id: "op_test", revision: "r1" }));
  const trace = async (r: Promise<Response>) => (await (await r).json()).trace;
  const newTerms = (operation_id: string, revision: string) =>
    new ProtocolError(403, "approval_required", undefined, undefined, {
      operation_id,
      revision,
      summary: "Move fictional delivery",
      terms: { to: "Saturday" },
      expires_at: state.connection.operations.op_test.expires_at,
    });
  afterEach(() => {
    delete (state.connection.operations as Record<string, unknown>).op_other;
  });

  it.each([
    [409, undefined, "insufficient_funds", " insufficient_funds"],
    [409, "request_id_conflict", undefined, " request_id_conflict"],
    [422, undefined, undefined, ""],
  ])(
    "names the request the Company refused, its status and its code (%s %s %s)",
    async (status, code, companyCode, shown) => {
      sendThenFail(() =>
        Object.assign(new ProtocolError(status, code), {
          companyCode,
          // The Company's own words and headers never reach the log.
          body: { message: "Call us on 555-0100", authorization: "Bearer x" },
        }),
      );
      const lines = await trace(act());
      // The method and the path only: no host, query, header or body.
      expect(lines).toEqual([
        `POST /api/account/delivery-change · refused by the Company · HTTP ${status}${shown}`,
      ]);
    },
  );

  it("names the conversation's message when the conversation refuses it", async () => {
    state.connection.operations.op_test.request = {
      conversation: {
        endpoint: "http://juniper.localhost:4100/poppy/conversations",
        id: "cnv_1",
      },
    } as never;
    for (const [status, code] of [
      [409, "direct_conversation_open"],
      [409, "conversation_closed"],
    ] as const) {
      state.connection.operations.op_test.state = "proposed";
      state.request.mockRejectedValueOnce(new ProtocolError(status, code));
      expect(await trace(act())).toEqual([
        `POST /poppy/conversations/cnv_1/messages · refused by the Company · HTTP ${status} ${code}`,
      ]);
    }
  });

  it("says in one line each: declined, new terms, the same terms again", async () => {
    sendThenFail(() => newTerms("op_test", "r2"));
    expect(await trace(act())).toEqual([
      "Approval answered with new terms · nothing performed",
    ]);
    state.connection.operations.op_test.revision = "r1";
    sendThenFail(() => newTerms("op_other", "r7"));
    expect(await trace(act())).toEqual([
      "Approval answered with new terms · nothing performed",
    ]);
    Object.assign(state.connection.operations.op_test, {
      state: "proposed",
      request: { url: "http://juniper.localhost:4100/x", body: {} },
    });
    sendThenFail(() => newTerms("op_test", "r1"));
    expect(await trace(act())).toEqual([
      "Approval answered with the same terms again · nothing performed",
    ]);
    state.request.mockRejectedValueOnce(
      new ProtocolError(
        403,
        "approval_declined",
        undefined,
        undefined,
        undefined,
        {
          reason: "Only the account holder can do this.",
        },
      ),
    );
    expect(await trace(act())).toEqual([
      "Approval declined by the Company · nothing performed",
    ]);
  });

  it("says a retry got new terms, and that its outcome is still unknown", async () => {
    sendThenFail(lost);
    await act();
    sendThenFail(() => newTerms("op_test", "r2"));
    expect(await trace(act("retry"))).toEqual([
      "Retry answered with new terms · outcome still unknown",
    ]);
  });

  it("says how an operation ended when nothing else is to be said: performed, or declined by the User", async () => {
    state.request.mockResolvedValueOnce({ summary: "Done" });
    expect(await trace(act())).toEqual(["Operation succeeded · revision r1"]);
    state.connection.operations.op_test.state = "proposed";
    expect(await trace(act("decline"))).toEqual([
      "Operation declined · revision r1",
    ]);
  });
});

describe("Agent approvals on a standing instruction (Operations v3 §5)", () => {
  const rule = { maxCents: 2000, currency: "USD" };
  const connection = state.connection as unknown as {
    operations: Record<string, Record<string, unknown>>;
  };
  const juniper = "http://juniper.localhost:4100";
  /** The hour's agent approvals at Juniper, as the server keeps them. */
  const approvals = () => recentAgentApprovals(visitor, juniper);
  const propose = (cents = 1200, id = "op_rule") => {
    connection.operations[id] = {
      operation_id: id,
      account: ELENA,
      accountWords: "tracked",
      revision: "r1",
      state: "proposed",
      summary: "Place the basket order.",
      terms: { total_cents: cents, currency: "USD" },
      expires_at: new Date(Date.now() + 60000).toISOString(),
      request: {
        url: "http://juniper.localhost:4100/api/account/checkout",
        body: {},
      },
    };
  };
  beforeEach(async () => {
    await storage().remove(visitor, `agent-approvals:${juniper}`);
    propose();
  });
  const approve = (instruction?: unknown, revision = "r1", id = "op_rule") =>
    POST(
      request({
        action: "approve",
        id,
        revision,
        ...(instruction ? { instruction } : {}),
      }),
    );

  it("sends an agent approval only when the server's own check covers the exact terms", async () => {
    state.request.mockResolvedValue({ summary: "Ordered." });
    const r = await approve(rule);
    expect(r.status).toBe(200);
    expect(state.request).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ operation_id: "op_rule" }),
      "agent",
      "tap",
    );
    const body = await r.json();
    expect(body.operation).toMatchObject({
      state: "succeeded",
      approvedBy: {
        approver: "agent",
        rule: expect.stringContaining("$20.00"),
      },
    });
    // The page wrote "Applying…" before it asked, so the answer doesn't
    // repeat it; a reload lists both lines.
    expect(body.trace).toEqual(["Operation succeeded · revision r1"]);
    expect(
      (state.run as { log?: Array<{ text: string }> })
        .log!.slice(-2)
        .map((line) => line.text),
    ).toEqual([
      `Applying your standing instruction · ${body.operation.approvedBy.rule}`,
      "Operation succeeded · revision r1",
    ]);
  });

  it("leaves to the User what the rule doesn't cover, and never trusts a malformed rule", async () => {
    for (const instruction of [
      { maxCents: 1000, currency: "USD" },
      { maxCents: 2000, currency: "EUR" },
      { maxCents: -5, currency: "USD" },
      { maxCents: 2000 },
    ]) {
      const r = await approve(instruction);
      expect(r.status).toBe(409);
      expect((await r.json()).code).toBe("not_covered");
    }
    expect(state.request).not.toHaveBeenCalled();
    expect(connection.operations.op_rule!.state).toBe("proposed");
  });

  describe("the instruction it applies, as the agent keeps it", () => {
    const sent = (instruction: unknown, action = "approve") =>
      route(request({ action, id: "op_rule", revision: "r1", instruction }));

    it("never takes the limit from the request", async () => {
      // The User's own limit is $10.00; the request says $20.00.
      await stand({ maxCents: 1000, currency: "USD" });
      const r = await sent(rule);
      expect(r.status).toBe(409);
      expect(await r.json()).toMatchObject({
        code: "not_covered",
        error:
          "Your standing instruction doesn't cover these exact terms. Approve them yourself if you want them.",
      });
      // None kept: none applies, whatever the request says.
      await stand(null);
      const none = await sent(rule);
      expect(none.status).toBe(409);
      expect((await none.json()).error).toBe(
        "No standing instruction of yours applies to the account you're signed in with here. Approve these terms yourself if you want them.",
      );
      expect((await sent(rule, "not_applied")).status).toBe(400);
      expect(state.request).not.toHaveBeenCalled();
    });

    it("applies none set for another account at the same Company, in the same browser", async () => {
      // Elena set it; Robin is signed in here now.
      await stand(rule);
      const robin = state.connection as { companyAccount?: string };
      robin.companyAccount = "acct-robin-0000000000000";
      const r = await sent(rule);
      expect(r.status).toBe(409);
      expect((await r.json()).code).toBe("not_covered");
      expect((await sent(rule, "not_applied")).status).toBe(400);
      expect(state.request).not.toHaveBeenCalled();
      expect(connection.operations.op_rule!.state).toBe("proposed");
      // A sign-in from before sign-ins were named is no one's either.
      delete robin.companyAccount;
      expect((await sent(rule)).status).toBe(409);
      expect(state.request).not.toHaveBeenCalled();
    });

    it("is set, confirmed and removed for the account signed in here", async () => {
      const set = (instruction: unknown) =>
        route(request({ action: "instruction", instruction }));
      const robin = state.connection as { companyAccount?: string };
      // Set by Elena.
      const r = await set(rule);
      expect(r.status).toBe(200);
      expect((await r.json()).instructions).toEqual([
        {
          company: { origin: "http://juniper.localhost:4100", name: "Juniper" },
          ...rule,
          status: "on",
        },
      ]);
      // Robin signs in: it's off for him, and kept.
      robin.companyAccount = "acct-robin-0000000000000";
      expect((await sent(rule)).status).toBe(409);
      // Confirmed by Robin, it is his, and no longer Elena's.
      const confirmed = await set(rule);
      expect((await confirmed.json()).instructions[0].status).toBe("on");
      robin.companyAccount = ELENA;
      expect((await sent(rule)).status).toBe(409);
      // Removed.
      const removed = await set(null);
      expect((await removed.json()).instructions).toEqual([]);
      // Nothing to set it for while signed out, and nothing malformed.
      delete (state.connection as { accountToken?: string }).accountToken;
      const signedOut = await set(rule);
      expect(signedOut.status).toBe(409);
      expect((await signedOut.json()).code).toBe("signin_required");
      state.connection.accountToken = "secret";
      expect((await set({ maxCents: 0, currency: "USD" })).status).toBe(400);
      expect((await set({ maxCents: 2000 })).status).toBe(400);
      expect(state.request).not.toHaveBeenCalled();
    });
  });

  it("says to try again when other saves keep coming between it and the instruction it saves", async () => {
    const store = storage();
    const put = store.put;
    // Every save of the instruction finds it changed since it was read.
    store.put = async (bucket, key, ...rest) =>
      key.startsWith("instruction:")
        ? false
        : put.call(store, bucket, key, ...rest);
    try {
      const r = await route(
        request({ action: "instruction", instruction: rule }),
      );
      expect(r.status).toBe(409);
      expect(await r.json()).toEqual({
        code: "instruction_conflict",
        error:
          "Your standing instruction was being changed elsewhere at the same time, so it wasn't saved. Try again.",
      });
    } finally {
      store.put = put;
    }
  });

  it("holds its own hourly limit, whatever the browser says", async () => {
    // Five on this rule in the last hour, in any of the User's conversations.
    for (let i = 0; i < 5; i++)
      await recordAgentApproval(visitor, juniper, {
        at: Date.now() - 1000,
        cents: 100,
      });
    const r = await approve(rule);
    expect(r.status).toBe(409);
    const body = await r.json();
    expect(body.error).toContain("last hour");
    expect(state.request).not.toHaveBeenCalled();
    // The Inspector says the instruction was not applied after all, once.
    const held =
      "Standing instruction not applied · it already approved 5 changes in the last hour; waiting for you";
    expect(body.trace).toEqual([held]);
    expect((await (await approve(rule)).json()).trace).toEqual([]);
    expect(
      (state.run as { log?: Array<{ text: string }> }).log!.filter(
        (line) => line.text === held,
      ),
    ).toHaveLength(1);
  });

  it("sends one of two agent approvals asked at once in two conversations when one place is left in the hour", async () => {
    for (let i = 0; i < 4; i++)
      await recordAgentApproval(visitor, juniper, {
        at: Date.now() - 1000,
        cents: 100,
      });
    // The same User's second conversation, with the same Company.
    const other = {
      ...structuredClone(state.connection),
      operations: { op_rule: structuredClone(connection.operations.op_rule) },
    };
    await seedRun("v".repeat(43), "run_fixture_0002", {
      ...state.run,
      history: [],
      connections: [other],
    } as never);
    await stand(rule);
    // Each Company answer takes a moment: both requests are checked first.
    state.request.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      return { summary: "Ordered." };
    });
    const inConversation = (id: string) =>
      route(
        new Request("http://localhost:3000/api/account", {
          method: "POST",
          headers: {
            origin: "http://localhost:3000",
            "Content-Type": "application/json",
            "X-Poppy-Conversation": id,
          },
          body: JSON.stringify({
            action: "approve",
            id: "op_rule",
            revision: "r1",
            instruction: rule,
          }),
        }),
      );
    const answers = await Promise.all([
      inConversation("run_fixture_0001"),
      inConversation("run_fixture_0002"),
    ]);
    expect(answers.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(state.request).toHaveBeenCalledTimes(1);
    expect(await approvals()).toHaveLength(5);
  });

  it("gives the hour's place back when the Company shows the agent's approval wasn't performed, and keeps it when it may have been", async () => {
    for (let i = 0; i < 4; i++)
      await recordAgentApproval(visitor, juniper, {
        at: Date.now() - 1000,
        cents: 100,
      });
    // Refused before anything was performed: the place is given back.
    sendThenFail(() => new ProtocolError(409, "out_of_stock"));
    expect((await approve(rule)).status).toBe(409);
    expect(await approvals()).toHaveLength(4);
    // A different order is declined: its place is given back too.
    propose(1200, "op_declined");
    state.request.mockRejectedValueOnce(
      new ProtocolError(403, "approval_declined"),
    );
    expect((await approve(rule, "r1", "op_declined")).status).toBe(200);
    expect(await approvals()).toHaveLength(4);
    // An unknown outcome keeps it: it may have been performed.
    propose(1200, "op_unknown");
    sendThenFail(lost);
    expect((await approve(rule, "r1", "op_unknown")).status).toBe(502);
    expect(await approvals()).toHaveLength(5);
  });

  it("counts an approval with an unknown outcome once, at its amount, retried or not", async () => {
    // Each is $20.00 under a $20.00 rule: three fit in the hour's total.
    propose(2000);
    state.request.mockImplementationOnce(
      async (_run: unknown, op: Record<string, unknown>, approver: string) => {
        // As sendApproval does: the approval stays with the operation.
        op.approval = { approver, approved_at: 1791487260, reference: "a1" };
        throw new Error("socket hang up");
      },
    );
    expect((await approve(rule)).status).toBe(502);
    // It may have been performed, so it counts before anyone retries it.
    expect(await approvals()).toMatchObject([{ cents: 2000 }]);
    state.request.mockResolvedValue({ summary: "Ordered." });
    const retried = await POST(
      request({ action: "retry", id: "op_rule", revision: "r1" }),
    );
    expect(retried.status).toBe(200);
    expect((await retried.json()).operation).toMatchObject({
      state: "succeeded",
      approvedBy: { approver: "agent" },
    });
    // The retry is the same approval: not zero cents, and not a second one.
    expect(await approvals()).toMatchObject([{ cents: 2000 }]);
    for (const [index, status] of [200, 200, 409].entries()) {
      const id = `op_order_${index}`;
      propose(2000, id);
      expect((await approve(rule, "r1", id)).status).toBe(status);
    }
    expect(state.request).toHaveBeenCalledTimes(4);
  });

  it("gives the operation back to the User when the Company declines the agent's approval", async () => {
    state.request.mockRejectedValueOnce(
      new ProtocolError(
        403,
        "approval_declined",
        undefined,
        undefined,
        undefined,
        { reason: "Approve money moves yourself." },
      ),
    );
    const r = await approve(rule);
    expect(r.status).toBe(200);
    const body = await r.json();
    expect(body.code).toBe("agent_approval_declined");
    expect(body.operation).toMatchObject({
      state: "proposed",
      agentDeclined: { reason: "Approve money moves yourself." },
    });
    // Never again on the rule for this operation…
    expect((await approve(rule)).status).toBe(409);
    // …but the User can approve it themselves, with a new approval.
    state.request.mockResolvedValueOnce({ summary: "Ordered." });
    const mine = await approve();
    expect(mine.status).toBe(200);
    expect(state.request).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.anything(),
      "user",
      "tap",
    );
  });

  it.each(["Approve money moves yourself.", "Approve money moves yourself"])(
    "tells the model the Company's reason for declining it, ended once (%j)",
    async (reason) => {
      state.request.mockRejectedValueOnce(
        new ProtocolError(
          403,
          "approval_declined",
          undefined,
          undefined,
          undefined,
          { reason },
        ),
      );
      await approve(rule);
      expect(state.run.history.at(-1)).toEqual({
        role: "assistant",
        company: "http://juniper.localhost:4100",
        accounts: ["http://juniper.localhost:4100"],
        outcome: true,
        disclosureChecked: true,
        content:
          "The Company declined the approval Iris sent on the user's standing instruction; nothing was performed, and it's waiting for the user. Its reason: Approve money moves yourself.",
      });
    },
  );

  it("gives the operation back to the User when the Company answers the agent's approval with its own revision", async () => {
    state.request.mockRejectedValueOnce(
      new ProtocolError(403, "approval_required", undefined, undefined, {
        ...connection.operations.op_rule,
        request: undefined,
        state: undefined,
      }),
    );
    const r = await approve(rule);
    expect(r.status).toBe(409);
    expect((await r.json()).operation).toMatchObject({
      state: "proposed",
      agentDeclined: {},
    });
    // Iris doesn't try the rule on it again; the User can still approve.
    expect((await approve(rule)).status).toBe(409);
    expect(state.request).toHaveBeenCalledTimes(1);
    state.request.mockResolvedValueOnce({ summary: "Ordered." });
    expect((await approve()).status).toBe(200);
    expect(state.request).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.anything(),
      "user",
      "tap",
    );
  });

  // $13.00 where $12.00 was approved: other terms, still under the rule.
  const newTerms = () =>
    new ProtocolError(403, "approval_required", undefined, undefined, {
      operation_id: "op_rule",
      revision: "r2",
      summary: "Place the basket order.",
      terms: { total_cents: 1300, currency: "USD" },
      expires_at: new Date(Date.now() + 60000).toISOString(),
    });

  it("leaves a new revision to the User when the Company answers the agent's approval with one the rule also covers", async () => {
    state.request.mockRejectedValueOnce(newTerms());
    const r = await approve(rule);
    expect(r.status).toBe(409);
    const body = await r.json();
    expect(body.code).toBe("terms_changed");
    expect(body.operation).toMatchObject({ revision: "r2", state: "proposed" });
    // The page's check, as after a reload, doesn't offer the new revision…
    expect(
      nextAutoApproval({
        operations: [body.operation],
        instruction: rule,
        signedIn: true,
        busy: false,
        decided: new Set(),
      }),
    ).toBeNull();
    // …and the server takes no agent approval for it, whatever the page asks.
    const second = await approve(rule, "r2");
    expect(second.status).toBe(409);
    expect((await second.json()).error).toContain("new terms");
    expect(state.request).toHaveBeenCalledTimes(1);
    expect(body.operation).toMatchObject({ agentSuperseded: true });
    expect(body.operation).not.toHaveProperty("agentDeclined");
    // The card's note about Iris's approval says it; no second sentence.
    expect(body.operation.notPerformed).toBe("new_terms");
    expect(body.operation).not.toHaveProperty("result");
    expect(body.error).toContain("Iris approved on your standing instruction");
    // The User can still approve the new revision themselves.
    state.request.mockResolvedValueOnce({ summary: "Ordered." });
    expect((await approve(undefined, "r2")).status).toBe(200);
    expect(state.request).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ revision: "r2" }),
      "user",
      "tap",
    );
  });

  it("leaves it to the User too when the answer is to a retry of the agent's approval", async () => {
    state.request.mockImplementationOnce(
      async (_run: unknown, op: Record<string, unknown>, approver: string) => {
        // As sendApproval does: the approval stays with the operation.
        op.approval = { approver, approved_at: 1791487260, reference: "a1" };
        throw new Error("socket hang up");
      },
    );
    expect((await approve(rule)).status).toBe(502);
    state.request.mockRejectedValueOnce(newTerms());
    const retried = await POST(
      request({ action: "retry", id: "op_rule", revision: "r1" }),
    );
    expect(retried.status).toBe(409);
    // §7: the new terms don't say whether Iris's approval was performed, so
    // they aren't kept: neither Iris nor the User can approve them yet.
    expect((await retried.json()).operation).toMatchObject({
      revision: "r1",
      state: "uncertain",
      agentSuperseded: true,
    });
    for (const by of [rule, undefined])
      expect((await approve(by, "r2")).status).toBe(409);
    expect(state.request).toHaveBeenCalledTimes(2);
    // Nor when the Company offers them again for a new request (§7).
    const offer = () =>
      recordOperation(connection as never, newTerms().operation, {
        url: "http://juniper.localhost:4100/api/account/checkout",
        body: {},
      });
    expect(offer()).toMatchObject({ revision: "r1", state: "uncertain" });
    for (const by of [rule, undefined])
      expect((await approve(by, "r2")).status).toBe(409);
    expect(state.request).toHaveBeenCalledTimes(2);
    // Once the outcome is known (the Company declines a later retry), the
    // terms it offers again are kept, and the rule still doesn't approve
    // them (§5).
    sendThenFail(() => new ProtocolError(403, "approval_declined"));
    await POST(request({ action: "retry", id: "op_rule", revision: "r1" }));
    expect(offer()).toMatchObject({ revision: "r2", state: "proposed" });
    const second = await approve(rule, "r2");
    expect(second.status).toBe(409);
    expect((await second.json()).operation).toMatchObject({
      revision: "r2",
      agentSuperseded: true,
    });
    expect(state.request).toHaveBeenCalledTimes(3);
  });

  it("drops the unknown-outcome note once a later retry is declined: that outcome is known", async () => {
    sendThenFail(lost);
    expect((await approve(rule)).status).toBe(502);
    sendThenFail(newTerms);
    const retry = () =>
      POST(request({ action: "retry", id: "op_rule", revision: "r1" }));
    expect((await (await retry()).json()).operation.result.summary).toContain(
      "doesn't say whether",
    );
    sendThenFail(() => new ProtocolError(403, "approval_declined"));
    const declined = (await (await retry()).json()).operation;
    expect(declined).toMatchObject({ state: "proposed", revision: "r1" });
    expect(declined).not.toHaveProperty("result");
  });

  it("lets the rule look at a new revision the Company returned for the User's own approval", async () => {
    state.request.mockRejectedValueOnce(newTerms());
    const r = await approve();
    expect(r.status).toBe(409);
    expect((await r.json()).operation).not.toHaveProperty("agentSuperseded");
    state.request.mockResolvedValueOnce({ summary: "Ordered." });
    expect((await approve(rule, "r2")).status).toBe(200);
    expect(state.request).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.anything(),
      "agent",
      "tap",
    );
  });

  const retry = (revision = "r1") =>
    POST(request({ action: "retry", id: "op_rule", revision }));
  const approvers = () =>
    state.request.mock.calls.map((call: unknown[]) => call[2]);

  it("never turns a Retry into the User's approval once the Company declined the agent's", async () => {
    // Iris's approval times out: the outcome is unknown.
    sendThenFail(lost);
    expect((await approve(rule)).status).toBe(502);
    expect(connection.operations.op_rule!.state).toBe("uncertain");
    // The User clicks Retry, and the Company declines agent approvals here.
    sendThenFail(
      () =>
        new ProtocolError(
          403,
          "approval_declined",
          undefined,
          undefined,
          undefined,
          { reason: "Approve money moves yourself." },
        ),
    );
    const declined = await retry();
    expect(declined.status).toBe(200);
    const body = await declined.json();
    expect(body.code).toBe("agent_approval_declined");
    // A second Retry has no approval to resend, so it sends nothing.
    state.request.mockResolvedValue({ summary: "Paid." });
    expect((await retry()).status).toBe(409);
    expect(approvers()).toEqual(["agent", "agent"]);
    // The outcome is known, and it waits for the User's own Approve.
    expect(body.operation).toMatchObject({
      state: "proposed",
      agentDeclined: { reason: "Approve money moves yourself." },
    });
    expect(body.operation).not.toHaveProperty("approval");
    expect(connection.operations.op_rule!.state).toBe("proposed");
    // Only Approve sends an approval in the User's name.
    const mine = await approve();
    expect(mine.status).toBe(200);
    expect((await mine.json()).operation).toMatchObject({
      state: "succeeded",
      approvedBy: { approver: "user" },
    });
    expect(approvers()).toEqual(["agent", "agent", "user"]);
  });

  it("refuses a Retry when no approval is stored, and sends nothing", async () => {
    // As a conversation saved before the fix above can still hold.
    Object.assign(connection.operations.op_rule!, {
      state: "uncertain",
      agentDeclined: {},
    });
    state.request.mockResolvedValue({ summary: "Paid." });
    expect((await retry()).status).toBe(409);
    expect(state.request).not.toHaveBeenCalled();
    expect(connection.operations.op_rule!.state).toBe("uncertain");
  });

  it("spends none of the hour's allowance on an approval the Company refused", async () => {
    // As Harborline's 409 insufficient_funds, once the balance has dropped.
    sendThenFail(() => new ProtocolError(409, undefined));
    const r = await approve(rule);
    expect(r.status).toBe(409);
    const body = await r.json();
    expect(body.code).toBe("not_performed");
    expect(body.operation).toMatchObject({ state: "proposed" });
    // Neither the server's count nor the page's takes it for performed.
    expect(await approvals()).toEqual([]);
    expect(usesAllowance({ status: r.status, operation: body.operation })).toBe(
      false,
    );
    // It waits for the User, who can approve it themselves.
    state.request.mockResolvedValueOnce({ summary: "Ordered." });
    expect((await approve()).status).toBe(200);
    expect(approvers()).toEqual(["agent", "user"]);
  });

  describe("the line for a change the instruction leaves to the User", () => {
    type Line = { at: number; text: string };
    const kept = () =>
      ((state.run as { log?: Line[] }).log ?? []).map((line) => line.text);
    const note = (instruction: unknown, more: object = {}) =>
      POST(
        request({
          action: "not_applied",
          id: "op_rule",
          revision: "r1",
          instruction,
          ...more,
        }),
      );
    const traced = async (instruction: unknown, more: object = {}) =>
      (await (await note(instruction, more)).json()).trace;
    const lower = { maxCents: 1000, currency: "USD" };
    const over =
      "Standing instruction not applied · the total, $12.00, is over your limit of $10.00; waiting for you";

    it("is kept once with the conversation, in the words of the server's own check", async () => {
      const r = await note(lower);
      expect(r.status).toBe(200);
      const body = await r.json();
      expect(body.trace).toEqual([over]);
      // The operation names the reason, so a reloaded page doesn't ask again.
      expect(body.operation).toMatchObject({
        state: "proposed",
        notApplied: "the total, $12.00, is over your limit of $10.00",
      });
      const at = (state.run as { log?: Line[] }).log![0]!.at;
      // Asked again all the same: nothing new.
      expect(await traced(lower)).toEqual([]);
      expect(kept()).toEqual([over]);
      // A reload, or History, lists it as it was.
      const reloaded = await (
        await GET(
          new Request(
            "http://localhost:3000/api/account?conversation=run_fixture_0001",
          ),
        )
      ).json();
      expect(reloaded.log).toEqual([
        {
          at,
          text: over,
          from: { origin: "http://juniper.localhost:4100", name: "Juniper" },
        },
      ]);
      // Nothing was sent to the Company, and the terms still wait.
      expect(state.request).not.toHaveBeenCalled();
    });

    it("gives the reason the card gives: a refund, or another limit", async () => {
      connection.operations.op_rule!.terms = {
        total_cents: 1200,
        refund_cents: 500,
        currency: "USD",
      };
      expect(await traced(rule)).toEqual([
        "Standing instruction not applied · the terms include a refund, which it never approves; waiting for you",
      ]);
      const id = "op_without_refund";
      propose(1200, id);
      await note(lower, { id });
      // The User lowered the limit: the reason is another, and is kept too.
      await note({ maxCents: 500, currency: "USD" }, { id });
      expect(kept().slice(-2)).toEqual([
        over,
        "Standing instruction not applied · the total, $12.00, is over your limit of $5.00; waiting for you",
      ]);
    });

    it("says which of the hour's limits held a covered change back, in its own words", async () => {
      // The page counts the hour over every conversation with the Company.
      expect(await traced(rule, { allowance: "count" })).toEqual([
        "Standing instruction not applied · it already approved 5 changes in the last hour; waiting for you",
      ]);
      propose();
      expect(await traced(rule, { allowance: "total" })).toEqual([
        "Standing instruction not applied · with this change it would approve more than 3 times your limit ($60.00) within an hour; waiting for you",
      ]);
      // Terms the rule doesn't cover are left for that reason, whatever
      // the page says about the hour.
      propose();
      expect(await traced(lower, { allowance: "count" })).toEqual([over]);
    });

    it("keeps nothing for a change the instruction doesn't leave to the User", async () => {
      // Covered, and nothing holds it back: the rule approves it.
      expect(await traced(rule)).toEqual([]);
      expect(await traced(rule, { allowance: "<b>any words</b>" })).toEqual([]);
      // The Company's own answer has its own line.
      connection.operations.op_rule!.agentDeclined = {};
      expect(await traced(lower)).toEqual([]);
      // No longer waiting.
      propose();
      connection.operations.op_rule!.state = "declined";
      expect(await traced(lower)).toEqual([]);
      expect(kept()).toEqual([]);
    });

    it("rejects invalid instructions and stale terms without logging a decision", async () => {
      expect((await note({ maxCents: -5, currency: "USD" })).status).toBe(400);
      expect(
        (
          await POST(
            request({
              action: "not_applied",
              id: "op_rule",
              revision: "r0",
              instruction: rule,
            }),
          )
        ).status,
      ).toBe(409);
      expect(kept()).toEqual([]);
    });
  });

  // Every answer an approval can get, sent first or retried, by the User
  // or by Iris, with the state it leaves. Retry is taken only while the
  // outcome is unknown, and then it resends the approval that was sent.
  const sameTerms = () =>
    new ProtocolError(403, "approval_required", undefined, undefined, {
      ...connection.operations.op_rule,
      request: undefined,
      state: undefined,
      approval: undefined,
    });
  const declinedBy = { user: "refused", agent: "proposed" };
  const answers: [
    name: string,
    answer: () => unknown,
    first: string | typeof declinedBy,
    retried: string | typeof declinedBy,
  ][] = [
    [
      "a decline",
      () => new ProtocolError(403, "approval_declined"),
      declinedBy,
      declinedBy,
    ],
    ["the revision it names", sameTerms, "proposed", "proposed"],
    // §7: new terms in answer to a retry don't say what became of the
    // approval sent first, and aren't offered until that is known.
    ["new terms", newTerms, "proposed", "uncertain"],
    [
      "a closed conversation",
      () => new ProtocolError(409, "conversation_closed"),
      "expired",
      "uncertain",
    ],
    [
      "a conversation the Company no longer has",
      () => new ProtocolError(404, "conversation_not_found"),
      "expired",
      "uncertain",
    ],
    [
      "a Direct Conversation still open",
      () => new ProtocolError(409, "direct_conversation_open"),
      "proposed",
      "uncertain",
    ],
    [
      "another refusal",
      () => new ProtocolError(409, undefined),
      "proposed",
      "uncertain",
    ],
    // Refused at once, nothing was performed, and the proposal goes with
    // what Iris got with the account. Refused on a retry, the approval
    // sent first may have been performed: it stays, to be retried.
    [
      "access it no longer accepts",
      () => new ProtocolError(401, "invalid_token"),
      "gone",
      "uncertain",
    ],
    ["no answer", lost, "uncertain", "uncertain"],
  ];
  describe.each(["user", "agent"] as const)("an approval by the %s", (by) => {
    describe.each(["approve", "retry"] as const)("sent by %s", (action) => {
      it.each(answers)(
        "and answered with %s",
        async (name, answer, ...left) => {
          if (name.includes("onversation"))
            connection.operations.op_rule!.request = {
              conversation: {
                endpoint: "http://juniper.localhost:4100/agent",
                id: "cnv_1",
              },
            };
          const first = () => approve(by === "agent" ? rule : undefined);
          if (action === "retry") {
            sendThenFail(lost);
            expect((await first()).status).toBe(502);
          }
          sendThenFail(answer);
          await (action === "retry" ? retry() : first());
          const sends = action === "retry" ? 2 : 1;
          const expected = left[action === "retry" ? 1 : 0]!;
          if (expected === "gone") {
            expect(connection.operations).not.toHaveProperty("op_rule");
            expect((await retry()).status).toBe(404);
            expect(approvers()).toEqual(Array(sends).fill(by));
            return;
          }
          const op = connection.operations.op_rule!;
          expect(op.state).toBe(
            typeof expected === "string" ? expected : expected[by],
          );
          const unknown = op.state === "uncertain";
          // What Retry would resend is the approval that was sent, or nothing.
          if (unknown) expect(op.approval).toMatchObject({ approver: by });
          if (unknown && name === "access it no longer accepts") {
            // A retry cannot leave the device until access has been restored.
            expect((await retry()).status).toBe(401);
            expect(approvers()).toEqual(Array(sends).fill(by));
            // Simulate a verified return to the same account.
            state.connection.accountUnavailable = false;
          }
          state.request.mockResolvedValue({ summary: "Paid." });
          // A known outcome has nothing to retry: `outcome_known`.
          expect((await retry(op.revision as string)).status).toBe(
            unknown ? 200 : 409,
          );
          expect(approvers()).toEqual(
            Array(sends + (unknown ? 1 : 0)).fill(by),
          );
          if (unknown)
            expect(state.request.mock.calls[sends]![1]).toMatchObject({
              approval: { approver: by, reference: firstReference() },
            });
        },
      );
    });
  });
});

describe("Use FDX (poppylab.dev/fdx v1)", () => {
  const entry = {
    version: "1",
    base_url: "http://juniper.localhost:4100/fdx/v6",
    consent_endpoint: "http://juniper.localhost:4100/fdx/v6/consents",
  };
  const bank = (connection: Record<string, unknown>) => {
    const company = connection.company as { profile: Record<string, unknown> };
    company.profile = {
      ...company.profile,
      scopes: ["poppy:read", "poppy:write", "fdx:ACCOUNT_BASIC"],
      scopeHints: {
        "poppy:read": { changes: "none", personal_data: true },
        "poppy:write": { changes: "irreversible", personal_data: true },
        "fdx:ACCOUNT_BASIC": { changes: "none", personal_data: true },
      },
      extensions: { "poppylab.dev/fdx": entry },
    };
    return connection;
  };
  const restored = async () =>
    (
      await GET(
        new Request(
          "http://localhost:3000/api/account?conversation=run_fixture_0001",
        ),
      )
    ).json();
  const connection = state.connection as typeof state.connection & {
    fdx?: boolean;
    fdxConsent?: string;
    sessionId?: string;
  };
  const company = structuredClone(state.connection.company);
  const connect = state.connect.getMockImplementation()!;
  beforeEach(() => {
    state.connection.company = structuredClone(company);
    delete connection.fdx;
    connection.sessionId = "sid-before";
  });

  it("is off by default, and a change starts a new Session the page restores (§3.4)", async () => {
    bank(state.connection);
    expect((await restored()).fdx).toBe(false);
    const on = await POST(request({ action: "fdx", enabled: true }));
    expect(on.status).toBe(200);
    const body = await on.json();
    expect(body.fdx).toBe(true);
    expect(connection.fdx).toBe(true);
    expect(body.sessionId).not.toBe("sid-before");
    expect(connection.sessionId).toBe(body.sessionId);
    expect((await restored()).fdx).toBe(true);
    // The Inspector's line, which a reload lists again.
    expect(body.trace).toEqual([
      "Use FDX on · new Session · poppylab.dev/fdx v1 declared",
    ]);
    expect((await restored()).log.at(-1).text).toBe(body.trace[0]);
    // The same choice again keeps the Session.
    await POST(request({ action: "fdx", enabled: true }));
    expect(connection.sessionId).toBe(body.sessionId);
    const off = await POST(request({ action: "fdx", enabled: false }));
    expect((await off.json()).trace).toEqual([
      "Use FDX off · new Session · poppylab.dev/fdx not declared",
    ]);
    expect(connection.fdx).toBeUndefined();
    expect(connection.sessionId).not.toBe(body.sessionId);
  });

  it("can't be turned on where the Company lists no valid entry, or a saved profile has none", async () => {
    const r = await POST(request({ action: "fdx", enabled: true }));
    expect(r.status).toBe(400);
    expect(connection.fdx).toBeUndefined();
    expect(connection.sessionId).toBe("sid-before");
    expect(
      (await POST(request({ action: "fdx", enabled: "yes" }))).status,
    ).toBe(400);
  });

  it("asks for the FDX-shaped data clusters only with Use FDX on", async () => {
    state.connect.mockImplementation(async (r: Record<string, unknown>) =>
      bank(Object.assign(r, { company: structuredClone(company) })),
    );
    try {
      bank(state.connection);
      const scope = async () =>
        new URL(
          (await (await POST(request({ action: "signin" }))).json()).url,
        ).searchParams.get("scope");
      expect(await scope()).toBe("poppy:read");
      await POST(request({ action: "fdx", enabled: true }));
      expect(await scope()).toBe("poppy:read fdx:ACCOUNT_BASIC");
    } finally {
      state.connect.mockImplementation(connect);
      delete (state.connection as { auth?: unknown }).auth;
    }
  });

  it("forgets the consent id at sign-out", async () => {
    connection.fdxConsent = "grant_1";
    state.revoke.mockResolvedValue(undefined);
    expect((await POST(request({ action: "signout" }))).status).toBe(200);
    expect(connection.fdxConsent).toBeUndefined();
  });
});

describe("Revoking the FDX consent (poppylab.dev/fdx v1)", () => {
  const entry = {
    version: "1",
    base_url: "http://juniper.localhost:4100/fdx/v6",
    consent_endpoint: "http://juniper.localhost:4100/fdx/v6/consents",
  };
  const revocation =
    "http://juniper.localhost:4100/fdx/v6/consents/grant_1/revocation";
  type FdxRun = typeof state.connection & {
    fdx?: boolean;
    fdxConsent?: string;
    visitor?: string;
    dpop?: unknown;
    tokenType?: string;
    sessionId?: string;
    resourceTokens?: unknown;
  };
  const connection = state.connection as FdxRun;
  const company = structuredClone(state.connection.company);
  let dpop: unknown;
  beforeAll(async () => {
    const keys = await createIdentity();
    vi.stubEnv("POPPY_IDENTITY", JSON.stringify(keys));
    dpop = (await createIdentity()).privateKey;
  });
  beforeEach(() => {
    vi.stubEnv("NODE_ENV", "development");
    const bank = structuredClone(company) as { profile: object };
    bank.profile = {
      ...bank.profile,
      extensions: { "poppylab.dev/fdx": entry },
    };
    Object.assign(connection, {
      company: bank,
      fdx: true,
      fdxConsent: "grant_1",
      visitor: "visitor-fixture",
      dpop,
      tokenType: "DPoP",
      // Not due for a refresh: the revocation goes with this token.
      tokenExpires: Date.now() + 3600000,
      resourceTokens: {
        "http://juniper.localhost:4100/api": {
          value: "service-token",
          type: "DPoP",
          expires: Date.now() + 3600000,
        },
      },
      history: [{ role: "user", content: "my balances" }],
    });
    state.transport.mockReset();
    state.transport.mockRejectedValue(new Error("Unexpected request"));
  });
  afterEach(() => {
    state.connection.company = structuredClone(company);
    for (const key of [
      "fdx",
      "fdxConsent",
      "visitor",
      "dpop",
      "tokenType",
      "sessionId",
      "resourceTokens",
    ] as const)
      delete connection[key];
    state.run.history = [];
  });
  const signedOut = () => {
    expect(connection.accountToken).toBeUndefined();
    expect(connection.token).toBeUndefined();
    expect(connection.tokenType).toBeUndefined();
    expect(connection.scopes).toBeUndefined();
    expect(connection.fdxConsent).toBeUndefined();
    expect(connection.resourceTokens).toBeUndefined();
    expect(connection.accountUnavailable).toBeUndefined();
    expect(state.run.history).toEqual([]);
    // The run and its Session go on, signed out (§5.5).
    expect(connection.sessionId).toEqual(expect.any(String));
    // The dead refresh token isn't revoked again.
    expect(state.revoke).not.toHaveBeenCalled();
  };
  const kept = () => {
    expect(connection.accountToken).toBe("secret");
    expect(connection.token).toBe("general-token");
    expect(connection.fdxConsent).toBe("grant_1");
    expect(connection.resourceTokens).toBeDefined();
  };

  it("is refused, sending nothing, without a consent, with Use FDX off or signed out", async () => {
    const refused = async () => {
      const r = await POST(request({ action: "fdx_revoke" }));
      expect(r.status).toBe(400);
      expect(await r.json()).toMatchObject({ code: "no_fdx_consent" });
    };
    delete connection.fdxConsent;
    await refused();
    connection.fdxConsent = "grant_1";
    delete connection.fdx;
    await refused();
    connection.fdx = true;
    // A profile with no valid entry: the extension isn't in use.
    state.connection.company = structuredClone(company);
    await refused();
    Object.assign(connection, { company: structuredClone(company) });
    (connection.company as { profile: object }).profile = {
      ...(connection.company as { profile: object }).profile,
      extensions: { "poppylab.dev/fdx": entry },
    };
    delete (connection as { accountToken?: string }).accountToken;
    await refused();
    connection.accountToken = "secret";
    // Access the Company already refused: sign in again, nothing sent.
    connection.accountUnavailable = true;
    const lost = await POST(request({ action: "fdx_revoke" }));
    expect(lost.status).toBe(401);
    expect(await lost.json()).toMatchObject({ code: "account_unavailable" });
    connection.accountUnavailable = false;
    expect(state.transport).not.toHaveBeenCalled();
    expect(state.revoke).not.toHaveBeenCalled();
    expect(connection.fdxConsent).toBe("grant_1");
  });

  it("sends one PUT to the stored consent's revocation, as a Poppy request with the extension declared", async () => {
    state.transport.mockResolvedValue(null);
    // The body's own URL or id are never used.
    const r = await POST(
      request({
        action: "fdx_revoke",
        consentId: "grant_other",
        url: "http://juniper.localhost:4100/elsewhere",
      }),
    );
    expect(r.status).toBe(200);
    expect(state.transport).toHaveBeenCalledTimes(1);
    const [url, init, , dpopOption, options] = state.transport.mock
      .calls[0] as [
      string,
      RequestInit,
      unknown,
      { token?: string },
      { acceptEmpty?: boolean },
    ];
    expect(url).toBe(revocation);
    expect(init.method).toBe("PUT");
    expect(JSON.parse(String(init.body))).toEqual({
      reason: "USER_ACTION",
      initiator: "INDIVIDUAL",
    });
    const headers = init.headers as Record<string, string>;
    expect(headers["Content-Type"]).toBe("application/json");
    expect(headers.Authorization).toBe("DPoP general-token");
    expect(headers.DPoP).toEqual(expect.any(String));
    expect(headers["Poppy-Session"]).toEqual(expect.any(String));
    expect(headers["Poppy-Version"]).toBe("1.0");
    expect(headers["Poppy-Extensions"]).toContain('"poppylab.dev/fdx";v="1"');
    expect(dpopOption.token).toBe("general-token");
    expect(options).toMatchObject({ acceptEmpty: true });
    const body = await r.json();
    expect(body).toMatchObject({
      signedIn: false,
      revoked: "revoked",
      consent: "grant_1",
    });
    expect(body.trace).toContain(
      "PUT /fdx/v6/consents/grant_1/revocation · FDX consent revoked · 204",
    );
    signedOut();
  });

  it.each(["-Hk2_a", "_Hk2-a"])(
    "revokes a consent whose base64url id starts with - or _ (%s), as one in 32 grant IDs does",
    async (id) => {
      connection.fdxConsent = id;
      state.transport.mockResolvedValue(null);
      const r = await POST(request({ action: "fdx_revoke" }));
      expect(r.status).toBe(200);
      expect(state.transport.mock.calls[0]![0]).toBe(
        revocation.replace("grant_1", id),
      );
    },
  );

  it("takes a 401 for a consent that has already ended, and signs out the same way", async () => {
    state.transport.mockRejectedValue(new ProtocolError(401, "invalid_token"));
    const kept = state.run as { log?: Array<{ at: number; text: string }> };
    kept.log = [{ at: 1000, text: "GET /fdx/v6/accounts · FDX-shaped" }];
    const r = await POST(request({ action: "fdx_revoke" }));
    const answer = await r.json();
    expect(r.status).toBe(200);
    expect(answer).toMatchObject({
      signedIn: false,
      revoked: "already_ended",
    });
    expect(state.transport).toHaveBeenCalledTimes(1);
    signedOut();
    // The Inspector's lines go with the conversation, as at Sign out: what
    // this answer carries is all that is kept.
    expect(answer.trace.length).toBeGreaterThan(0);
    expect(kept.log!.map((line) => line.text)).toEqual(answer.trace);
  });

  it("keeps the sign-in and says so when the Company doesn't revoke it", async () => {
    for (const error of [
      new ProtocolError(404, undefined),
      new ProtocolError(403, "extension_required"),
      new ProtocolError(503, undefined),
      new Error("lost response"),
    ]) {
      state.transport.mockReset();
      state.transport.mockRejectedValue(error);
      const r = await POST(request({ action: "fdx_revoke" }));
      expect(r.status).toBe(502);
      const body = await r.json();
      expect(body.code).toBe("fdx_revoke_failed");
      expect(body.error).toMatch(/still signed in/);
      expect(body.trace[0]).toMatch(
        /^PUT \/fdx\/v6\/consents\/grant_1\/revocation · FDX consent revocation failed · /,
      );
      expect(state.transport).toHaveBeenCalledTimes(1);
      kept();
    }
    expect(state.revoke).not.toHaveBeenCalled();
  });

  it("shows the consent's status and accounts from the bank's record, and its id on a reload", async () => {
    state.transport.mockResolvedValue({
      id: "grant_1",
      status: "ACTIVE",
      expirationTime: "2027-01-01T00:00:00Z",
      resources: [
        {
          resourceType: "ACCOUNT",
          resourceId: "acc_1",
          dataClusters: ["ACCOUNT_BASIC"],
        },
      ],
      note: "<script>",
    });
    const r = await POST(request({ action: "fdx_consent" }));
    expect(r.status).toBe(200);
    expect((await r.json()).consent).toEqual({
      id: "grant_1",
      status: "ACTIVE",
      expirationTime: "2027-01-01T00:00:00Z",
      accounts: ["acc_1"],
    });
    expect(state.transport.mock.calls[0]?.[0]).toBe(
      "http://juniper.localhost:4100/fdx/v6/consents/grant_1",
    );
    const restored = await (
      await GET(
        new Request(
          "http://localhost:3000/api/account?conversation=run_fixture_0001",
        ),
      )
    ).json();
    expect(restored.fdxConsent).toBe("grant_1");
    connection.accountUnavailable = true;
    const off = await (
      await GET(
        new Request(
          "http://localhost:3000/api/account?conversation=run_fixture_0001",
        ),
      )
    ).json();
    expect(off.fdxConsent).toBeUndefined();
    connection.accountUnavailable = false;
  });
});

describe("Use ESPI (poppylab.dev/espi v1)", () => {
  const entry = {
    version: "1",
    resource_endpoint: "http://juniper.localhost:4100/espi/1_1/resource",
  };
  const utility = (connection: Record<string, unknown>) => {
    const company = connection.company as { profile: Record<string, unknown> };
    company.profile = {
      ...company.profile,
      scopes: [
        "poppy:read",
        "poppy:write",
        "espi:usage",
        "espi:summary",
        "espi:customer",
      ],
      scopeHints: {
        "poppy:read": { changes: "none", personal_data: true },
        "poppy:write": { changes: "irreversible", personal_data: true },
        "espi:usage": { changes: "none", personal_data: true },
        "espi:summary": { changes: "none", personal_data: true },
        "espi:customer": { changes: "none", personal_data: true },
      },
      extensions: { "poppylab.dev/espi": entry },
    };
    return connection;
  };
  const restored = async () =>
    (
      await GET(
        new Request(
          "http://localhost:3000/api/account?conversation=run_fixture_0001",
        ),
      )
    ).json();
  const connection = state.connection as typeof state.connection & {
    espi?: boolean;
    fdx?: boolean;
    espiResourceUri?: string;
    espiAuthorizationUri?: string;
    sessionId?: string;
  };
  const company = structuredClone(state.connection.company);
  const connect = state.connect.getMockImplementation()!;
  beforeEach(() => {
    state.connection.company = structuredClone(company);
    delete connection.espi;
    delete connection.fdx;
    connection.sessionId = "sid-before";
  });

  it("is off by default, and a change starts a new Session the page restores (§3.4)", async () => {
    utility(state.connection);
    expect(await restored()).toMatchObject({ espi: false, fdx: false });
    const on = await POST(request({ action: "espi", enabled: true }));
    expect(on.status).toBe(200);
    const body = await on.json();
    expect(body).toEqual({
      espi: true,
      sessionId: expect.any(String),
      trace: ["Use ESPI on · new Session · poppylab.dev/espi v1 declared"],
    });
    expect(connection.espi).toBe(true);
    expect(connection.fdx).toBeUndefined();
    expect(body.sessionId).not.toBe("sid-before");
    expect((await restored()).espi).toBe(true);
    await POST(request({ action: "espi", enabled: true }));
    expect(connection.sessionId).toBe(body.sessionId);
    await POST(request({ action: "espi", enabled: false }));
    expect(connection.espi).toBeUndefined();
    expect(connection.sessionId).not.toBe(body.sessionId);
  });

  it("can't be turned on where the Company lists no valid entry, and Use FDX can't at a utility", async () => {
    const r = await POST(request({ action: "espi", enabled: true }));
    expect(r.status).toBe(400);
    expect((await r.json()).error).toContain("ESPI-shaped");
    expect(connection.espi).toBeUndefined();
    utility(state.connection);
    expect((await POST(request({ action: "fdx", enabled: true }))).status).toBe(
      400,
    );
    expect(connection.fdx).toBeUndefined();
    expect(connection.sessionId).toBe("sid-before");
  });

  it("asks for the scopes the ESPI-shaped tools use only with Use ESPI on, never espi:customer", async () => {
    state.connect.mockImplementation(async (r: Record<string, unknown>) =>
      utility(Object.assign(r, { company: structuredClone(company) })),
    );
    try {
      utility(state.connection);
      const scope = async (access?: string) =>
        new URL(
          (await (await POST(request({ action: "signin", access }))).json())
            .url,
        ).searchParams.get("scope");
      expect(await scope()).toBe("poppy:read");
      await POST(request({ action: "espi", enabled: true }));
      expect(await scope()).toBe("poppy:read espi:usage espi:summary");
      expect(await scope("write")).toBe(
        "poppy:read poppy:write espi:usage espi:summary",
      );
    } finally {
      state.connect.mockImplementation(connect);
      delete (state.connection as { auth?: unknown }).auth;
    }
  });

  it("forgets the subscription and authorization at sign-out", async () => {
    connection.espiResourceUri = `${entry.resource_endpoint}/Batch/Subscription/g`;
    connection.espiAuthorizationUri = `${entry.resource_endpoint}/Authorization/g`;
    state.revoke.mockResolvedValue(undefined);
    expect((await POST(request({ action: "signout" }))).status).toBe(200);
    expect(connection.espiResourceUri).toBeUndefined();
    expect(connection.espiAuthorizationUri).toBeUndefined();
  });
});

describe("Revoking the ESPI authorization (poppylab.dev/espi v1)", () => {
  const RE = "http://juniper.localhost:4100/espi/1_1/resource";
  const entry = { version: "1", resource_endpoint: RE };
  const authorization = `${RE}/Authorization/grant_1`;
  type EspiRun = typeof state.connection & {
    espi?: boolean;
    espiResourceUri?: string;
    espiAuthorizationUri?: string;
    visitor?: string;
    dpop?: unknown;
    tokenType?: string;
    sessionId?: string;
    resourceTokens?: unknown;
  };
  const connection = state.connection as EspiRun;
  const company = structuredClone(state.connection.company);
  let dpop: unknown;
  beforeAll(async () => {
    const keys = await createIdentity();
    vi.stubEnv("POPPY_IDENTITY", JSON.stringify(keys));
    dpop = (await createIdentity()).privateKey;
  });
  const withEntry = () => {
    const utility = structuredClone(company) as { profile: object };
    utility.profile = {
      ...utility.profile,
      extensions: { "poppylab.dev/espi": entry },
    };
    return utility;
  };
  beforeEach(() => {
    vi.stubEnv("NODE_ENV", "development");
    Object.assign(connection, {
      company: withEntry(),
      espi: true,
      espiResourceUri: `${RE}/Batch/Subscription/grant_1`,
      espiAuthorizationUri: authorization,
      visitor: "visitor-fixture",
      dpop,
      tokenType: "DPoP",
      tokenExpires: Date.now() + 3600000,
      scopes: "poppy:read espi:usage espi:summary",
      resourceTokens: {
        "http://juniper.localhost:4100/api": {
          value: "service-token",
          type: "DPoP",
          expires: Date.now() + 3600000,
        },
      },
      history: [{ role: "user", content: "my usage" }],
    });
    state.transport.mockReset();
    state.transport.mockRejectedValue(new Error("Unexpected request"));
  });
  afterEach(() => {
    state.connection.company = structuredClone(company);
    for (const key of [
      "espi",
      "espiResourceUri",
      "espiAuthorizationUri",
      "visitor",
      "dpop",
      "tokenType",
      "sessionId",
      "resourceTokens",
    ] as const)
      delete connection[key];
    state.connection.scopes = "poppy:read poppy:write";
    state.run.history = [];
  });
  const signedOut = () => {
    expect(connection.accountToken).toBeUndefined();
    expect(connection.token).toBeUndefined();
    expect(connection.scopes).toBeUndefined();
    expect(connection.espiResourceUri).toBeUndefined();
    expect(connection.espiAuthorizationUri).toBeUndefined();
    expect(connection.resourceTokens).toBeUndefined();
    expect(connection.accountUnavailable).toBeUndefined();
    expect(state.run.history).toEqual([]);
    // The run, its Session and Use ESPI go on, signed out (§5.5).
    expect(connection.sessionId).toEqual(expect.any(String));
    expect(connection.espi).toBe(true);
    // The dead refresh token isn't revoked again.
    expect(state.revoke).not.toHaveBeenCalled();
  };
  const kept = () => {
    expect(connection.accountToken).toBe("secret");
    expect(connection.token).toBe("general-token");
    expect(connection.espiAuthorizationUri).toBe(authorization);
    expect(connection.resourceTokens).toBeDefined();
  };
  const restored = async () =>
    (
      await GET(
        new Request(
          "http://localhost:3000/api/account?conversation=run_fixture_0001",
        ),
      )
    ).json();
  afterEach(() => {
    connection.accountToken = "secret";
    connection.token = "general-token";
    connection.accountUnavailable = false;
    state.revoke.mockClear();
  });

  it("is refused, sending nothing, without an authorization, with Use ESPI off or signed out", async () => {
    const refused = async (action: string) => {
      const r = await POST(request({ action }));
      expect(r.status).toBe(400);
      expect(await r.json()).toMatchObject({ code: "no_espi_authorization" });
    };
    for (const action of ["espi_revoke", "espi_authorization"]) {
      delete connection.espiAuthorizationUri;
      await refused(action);
      // One that doesn't fit the entry is no authorization either.
      connection.espiAuthorizationUri = `${authorization}?x`;
      await refused(action);
      connection.espiAuthorizationUri = authorization;
      delete connection.espi;
      await refused(action);
      connection.espi = true;
      state.connection.company = structuredClone(company);
      await refused(action);
      Object.assign(connection, { company: withEntry() });
      delete (connection as { accountToken?: string }).accountToken;
      await refused(action);
      connection.accountToken = "secret";
      connection.accountUnavailable = true;
      const lost = await POST(request({ action }));
      expect(lost.status).toBe(401);
      expect(await lost.json()).toMatchObject({ code: "account_unavailable" });
      connection.accountUnavailable = false;
    }
    expect(state.transport).not.toHaveBeenCalled();
    expect(state.revoke).not.toHaveBeenCalled();
    expect(connection.espiAuthorizationUri).toBe(authorization);
  });

  it("sends one DELETE to the kept authorization URI, as a Poppy request with the extension declared", async () => {
    state.transport.mockResolvedValue(null);
    expect((await restored()).espiAuthorization).toBe("grant_1");
    // The body's own URL or id are never used.
    const r = await POST(
      request({
        action: "espi_revoke",
        authorizationId: "grant_other",
        url: "http://juniper.localhost:4100/elsewhere",
      }),
    );
    expect(r.status).toBe(200);
    expect(state.transport).toHaveBeenCalledTimes(1);
    const [url, init, , dpopOption, options] = state.transport.mock
      .calls[0] as [
      string,
      RequestInit,
      unknown,
      { token?: string },
      { acceptEmpty?: boolean },
    ];
    expect(url).toBe(authorization);
    expect(init.method).toBe("DELETE");
    expect(init.body).toBeUndefined();
    const headers = init.headers as Record<string, string>;
    expect(headers["Content-Type"]).toBeUndefined();
    expect(headers.Authorization).toBe("DPoP general-token");
    expect(headers.DPoP).toEqual(expect.any(String));
    expect(headers["Poppy-Session"]).toEqual(expect.any(String));
    expect(headers["Poppy-Version"]).toBe("1.0");
    expect(headers["Poppy-Extensions"]).toContain('"poppylab.dev/espi";v="1"');
    expect(dpopOption.token).toBe("general-token");
    expect(options).toMatchObject({ acceptEmpty: true });
    expect(await r.json()).toEqual({
      signedIn: false,
      revoked: "revoked",
      authorization: "grant_1",
      trace: [
        "DELETE /espi/1_1/resource/Authorization/grant_1 · ESPI authorization revoked · 204",
      ],
      // What the conversation still shows: nothing, with its one Company.
      history: [],
      log: [],
      language: "en",
    });
    signedOut();
    expect((await restored()).espiAuthorization).toBeUndefined();
  });

  it("takes a 401 for an authorization that has already ended, and signs out the same way", async () => {
    state.transport.mockRejectedValue(new ProtocolError(401, "invalid_token"));
    const r = await POST(request({ action: "espi_revoke" }));
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({
      signedIn: false,
      revoked: "already_ended",
      authorization: "grant_1",
    });
    expect(state.transport).toHaveBeenCalledTimes(1);
    signedOut();
  });

  it("keeps the sign-in and says so when the utility doesn't revoke it", async () => {
    for (const error of [
      new ProtocolError(404, undefined),
      new ProtocolError(403, "extension_required"),
      new ProtocolError(429, undefined, Date.now() + 60000),
      new ProtocolError(503, undefined),
      new Error("lost response"),
    ]) {
      state.transport.mockReset();
      state.transport.mockRejectedValue(error);
      const r = await POST(request({ action: "espi_revoke" }));
      expect(r.status).toBe(502);
      const body = await r.json();
      expect(body.code).toBe("espi_revoke_failed");
      expect(body.error).toMatch(/still signed in/);
      expect(body.trace[0]).toMatch(
        /^DELETE \/espi\/1_1\/resource\/Authorization\/grant_1 · ESPI authorization revocation failed · /,
      );
      expect(state.transport).toHaveBeenCalledTimes(1);
      kept();
    }
    expect(state.revoke).not.toHaveBeenCalled();
  });

  it("shows the subscription's status, meters and expiry through the ESPI-shaped tools", async () => {
    const xml = (body: string) => ({
      contentType: "application/atom+xml",
      bytes: new TextEncoder().encode(body),
    });
    const ns = `xmlns="http://www.w3.org/2005/Atom" xmlns:espi="http://naesb.org/espi"`;
    state.transport.mockImplementation(async (url: string) => {
      if (url === authorization)
        return xml(
          `<entry ${ns}><id>urn:uuid:a</id><title>A</title><link rel="self" href="${authorization}"/><content><espi:Authorization><espi:status>1</espi:status><espi:expires_at>1800000000</espi:expires_at></espi:Authorization></content></entry>`,
        );
      if (url === `${RE}/Subscription/grant_1/UsagePoint`)
        return xml(
          `<feed ${ns}><id>urn:uuid:f</id><entry><id>urn:uuid:u</id><title>EV charger</title><link rel="self" href="${RE}/Subscription/grant_1/UsagePoint/UP-E2"/><content><espi:UsagePoint><espi:ServiceCategory><espi:kind>0</espi:kind></espi:ServiceCategory></espi:UsagePoint></content></entry></feed>`,
        );
      if (url === `${RE}/Subscription/grant_1/UsagePoint/UP-E2/MeterReading`)
        return xml(`<feed ${ns}><id>urn:uuid:m</id></feed>`);
      throw new Error(`Unexpected ${url}`);
    });
    const r = await POST(request({ action: "espi_authorization" }));
    expect(r.status).toBe(200);
    expect((await r.json()).authorization).toEqual({
      id: "grant_1",
      status: "active",
      expiresAt: "2027-01-15T08:00:00Z",
      meters: [{ id: "UP-E2", title: "EV charger" }],
    });
    // Without espi:usage the meters aren't read; the rest is.
    state.connection.scopes = "poppy:read espi:summary";
    state.transport.mockClear();
    const summary = await (
      await POST(request({ action: "espi_authorization" }))
    ).json();
    expect(summary.authorization).toEqual({
      id: "grant_1",
      status: "active",
      expiresAt: "2027-01-15T08:00:00Z",
    });
    expect(state.transport).toHaveBeenCalledTimes(1);
    // No record: a message of ours.
    state.transport.mockReset();
    state.transport.mockRejectedValue(new ProtocolError(404, undefined));
    const missing = await (
      await POST(request({ action: "espi_authorization" }))
    ).json();
    expect(missing.authorization).toBeUndefined();
    expect(missing.error).toBe("The utility didn't return this authorization.");
  });
});

describe("FDX statements in the account row (poppylab.dev/fdx v1)", () => {
  const entry = {
    version: "1",
    base_url: "http://juniper.localhost:4100/fdx/v6",
    consent_endpoint: "http://juniper.localhost:4100/fdx/v6/consents",
  };
  const document =
    "http://juniper.localhost:4100/fdx/v6/accounts/acc_1/statements/stmt_1";
  type FdxRun = typeof state.connection & {
    fdx?: boolean;
    fdxConsent?: string;
    visitor?: string;
    dpop?: unknown;
    tokenType?: string;
    sessionId?: string;
  };
  const connection = state.connection as FdxRun;
  const company = structuredClone(state.connection.company);
  const scopes = state.connection.scopes;
  const pdf = Buffer.from("%PDF-1.4\n%\xe2\xe3\n1 0 obj\n", "latin1");
  let dpop: unknown;
  beforeAll(async () => {
    const keys = await createIdentity();
    vi.stubEnv("POPPY_IDENTITY", JSON.stringify(keys));
    dpop = (await createIdentity()).privateKey;
  });
  beforeEach(() => {
    vi.stubEnv("NODE_ENV", "development");
    const bank = structuredClone(company) as { profile: object };
    bank.profile = {
      ...bank.profile,
      extensions: { "poppylab.dev/fdx": entry },
    };
    Object.assign(connection, {
      company: bank,
      fdx: true,
      fdxConsent: "grant_1",
      visitor: "visitor-fixture",
      dpop,
      tokenType: "DPoP",
      tokenExpires: Date.now() + 3600000,
      scopes: "poppy:read fdx:ACCOUNT_BASIC fdx:STATEMENTS",
    });
    state.transport.mockReset();
    state.transport.mockRejectedValue(new Error("Unexpected request"));
  });
  afterEach(() => {
    state.connection.company = structuredClone(company);
    state.connection.scopes = scopes;
    for (const key of [
      "fdx",
      "fdxConsent",
      "visitor",
      "dpop",
      "tokenType",
      "sessionId",
    ] as const)
      delete connection[key];
  });
  /** The bank's network: only FDX-shaped routes answer. */
  const bank = (answer: (url: string, options: unknown) => unknown) =>
    state.transport.mockImplementation(async (url, ...rest) => {
      if (!url.startsWith(entry.base_url))
        throw new ProtocolError(404, undefined);
      (rest[3] as { beforeSend?: () => void } | undefined)?.beforeSend?.();
      return answer(url, rest[3]);
    });
  const fdxCalls = () =>
    state.transport.mock.calls.filter(([url]) =>
      url.startsWith(entry.base_url),
    );

  it("is refused, sending nothing, signed out, with Use FDX off, for bad ids or lost access", async () => {
    const refused = async (body: unknown, status: number, code: string) => {
      const r = await POST(request(body));
      expect(r.status).toBe(status);
      expect(await r.json()).toMatchObject({ code });
    };
    const download = {
      action: "fdx_statement",
      accountId: "acc_1",
      statementId: "stmt_1",
    };
    delete connection.fdx;
    await refused(download, 400, "no_fdx_access");
    await refused({ action: "fdx_statements" }, 400, "no_fdx_access");
    connection.fdx = true;
    delete (connection as { accountToken?: string }).accountToken;
    await refused(download, 400, "no_fdx_access");
    connection.accountToken = "secret";
    for (const ids of [
      { accountId: "acc_1", statementId: "../../oauth/token" },
      { accountId: "acc_1", statementId: "http://evil.example/x" },
      { accountId: "acc/1", statementId: "stmt_1" },
      { accountId: "acc_1", statementId: 7 },
      { accountId: "acc_1" },
    ])
      await refused(
        { action: "fdx_statement", ...ids },
        400,
        "invalid_request",
      );
    connection.accountUnavailable = true;
    await refused(download, 401, "account_unavailable");
    connection.accountUnavailable = false;
    expect(state.transport).not.toHaveBeenCalled();
  });

  it("returns the PDF as an attachment, fetched once from the entry's base URL with the checked ids", async () => {
    bank(async () => ({ contentType: "application/pdf", bytes: pdf }));
    const r = await POST(
      request({
        action: "fdx_statement",
        accountId: "acc_1",
        statementId: "stmt_1",
        // Never used: the URL comes from the entry.
        url: "http://juniper.localhost:4100/oauth/token",
      }),
    );
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toBe("application/pdf");
    expect(r.headers.get("content-disposition")).toBe(
      'attachment; filename="statement-acc_1-stmt_1.pdf"',
    );
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(r.headers.get("x-content-type-options")).toBe("nosniff");
    expect(r.headers.get("x-poppy-statement-sha256")).toMatch(/^[0-9a-f]{64}$/);
    expect(Buffer.from(await r.arrayBuffer())).toEqual(pdf);
    const calls = fdxCalls();
    expect(calls).toHaveLength(1);
    const [url, init, , dpopOption, options] = calls[0] as [
      string,
      RequestInit,
      unknown,
      { token?: string },
      unknown,
    ];
    expect(url).toBe(document);
    expect(init.method).toBe("GET");
    const headers = init.headers as Record<string, string>;
    expect(headers.Accept).toBe("application/pdf");
    expect(headers.Authorization).toBe("DPoP general-token");
    expect(headers["Poppy-Session"]).toEqual(expect.any(String));
    expect(headers["Poppy-Extensions"]).toContain('"poppylab.dev/fdx";v="1"');
    expect(dpopOption.token).toBe("general-token");
    expect(options).toEqual({
      errorBody: true,
      binary: { maxBytes: 512000 },
      beforeSend: expect.any(Function),
    });
    // The answer is the file, so the page writes the Inspector's line
    // itself; the same line is kept for a reload, and no other.
    expect(
      (state.run as { log?: Array<{ text: string }> }).log!.map(
        (line) => line.text,
      ),
    ).toEqual([
      `Statement stmt_1 · PDF downloaded · ${pdf.byteLength} bytes · not shown to Iris`,
    ]);
    // A file name of our own, whatever the ids hold.
    bank(async () => ({ contentType: "application/pdf", bytes: pdf }));
    const odd = await POST(
      request({
        action: "fdx_statement",
        accountId: 'a"c;c',
        statementId: "s=1",
      }),
    );
    expect(odd.headers.get("content-disposition")).toBe(
      'attachment; filename="statement-a_c_c-s_1.pdf"',
    );
  });

  it("answers in its own words when the bank has no such statement, sends no PDF, or the sign-in lacks the cluster", async () => {
    const download = {
      action: "fdx_statement",
      accountId: "acc_1",
      statementId: "stmt_1",
    };
    bank(async () => {
      throw new ProtocolError(
        404,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        { code: "statement_not_found", message: "<b>Not found</b>" },
      );
    });
    const missing = await POST(request(download));
    expect(missing.status).toBe(404);
    const body = await missing.json();
    expect(body).toMatchObject({ code: "statement_not_found" });
    expect(JSON.stringify(body)).not.toContain("<b>");
    for (const answer of [
      { contentType: "text/html", bytes: Buffer.from("<html>%PDF-") },
      {
        contentType: "application/pdf",
        bytes: Buffer.from("not a pdf at all"),
      },
      { accounts: [] },
    ]) {
      bank(async () => answer);
      const bad = await POST(request(download));
      expect(bad.status).toBe(502);
      expect(bad.headers.get("content-type")).toContain("application/json");
      expect(await bad.json()).toMatchObject({ code: "fdx_statement_failed" });
    }
    state.transport.mockClear();
    connection.scopes = "poppy:read fdx:ACCOUNT_BASIC";
    const scoped = await POST(request(download));
    expect(scoped.status).toBe(403);
    expect(await scoped.json()).toMatchObject({ code: "insufficient_scope" });
    expect(fdxCalls()).toHaveLength(0);
  });

  it("lists the shared accounts' statements with only the fields the row shows", async () => {
    bank(async (url) =>
      url.endsWith("/accounts")
        ? {
            accounts: [
              {
                accountId: "acc_1",
                productName: "Everyday checking",
                accountNumberDisplay: "0479",
              },
            ],
          }
        : {
            statements: [
              {
                statementId: "stmt_1",
                accountId: "acc_1",
                statementDate: "2026-11-20",
                description: "Monthly statement",
                status: "AVAILABLE",
                url: "http://evil.example",
              },
            ],
            page: { totalElements: 1 },
          },
    );
    const r = await POST(request({ action: "fdx_statements" }));
    expect(r.status).toBe(200);
    const body = await r.json();
    expect(body.accounts).toEqual([
      {
        accountId: "acc_1",
        productName: "Everyday checking",
        accountNumberDisplay: "0479",
        statements: [
          {
            statementId: "stmt_1",
            statementDate: "2026-11-20",
            description: "Monthly statement",
          },
        ],
      },
    ]);
    expect(body.trace).toContain(
      "GET /fdx/v6/accounts/acc_1/statements?limit=50 · FDX-shaped · fdx:STATEMENTS",
    );
    expect(fdxCalls().map(([url]) => url)).toEqual([
      "http://juniper.localhost:4100/fdx/v6/accounts",
      "http://juniper.localhost:4100/fdx/v6/accounts/acc_1/statements?limit=50",
    ]);
  });
});
