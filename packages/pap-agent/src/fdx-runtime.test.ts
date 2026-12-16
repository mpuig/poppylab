import { traceText, readTraceEvent } from "./protocol-event";
/**
 * Use FDX (`poppylab.dev/fdx` v1) in the runtime, with a fake transport: the
 * declaration, which API the generic adapter gets, the native tools, and
 * which errors reach the model. `fdx-harborline.test.ts` drives the real
 * Harborline app.
 */
import { takeNeed } from "./account-needs";
import { it, expect, vi, beforeEach, onTestFinished } from "vitest";
const transport = vi.hoisted(() =>
  vi.fn<(url: string, ...args: unknown[]) => Promise<unknown>>(),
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
import { FDX_LIMITS, ProtocolError } from "@poppy-lab/pap-client";
import type { CompanyProfile } from "@poppy-lab/pap-core";
import {
  connect,
  FDX_GUIDANCE,
  fdxStatementDownload,
  papRequest,
  renewAccount,
  setFdx,
  type Connection,
} from "./runtime";
import { fdxShaped } from "./fdx-runtime";
import { UserFacingError } from "./user-error";
import {
  askedHere,
  askedOfLantern,
  callEach,
  refusedAt,
} from "./addressed-fixture";

const origin = "https://bank.example";
const fdxEntry = {
  version: "1" as const,
  base_url: `${origin}/fdx/v6`,
  consent_endpoint: `${origin}/fdx/v6/consents`,
};
const fdxScopes = [
  "fdx:ACCOUNT_BASIC",
  "fdx:ACCOUNT_DETAILED",
  "fdx:TRANSACTIONS",
  "fdx:STATEMENTS",
  "fdx:CUSTOMER_CONTACT",
];
/** Harborline's shape: its own API first, then the FDX-shaped one. */
function bank({
  fdx = false,
  signedIn = true,
  saved = false,
} = {}): Connection {
  const profile: CompanyProfile = {
    version: "1.0",
    identifier: origin,
    issuer: origin,
    signIn: { direct: true, device: false },
    scopes: ["accounts:read", ...fdxScopes],
    scopeDescriptions: {},
    scopeHints: {},
    operations: true,
    // A profile saved before profiles kept extensions has none.
    ...(saved ? {} : { extensions: { "poppylab.dev/fdx": fdxEntry } }),
  };
  return {
    url: origin,
    user: "",
    visitor: "visitor-fixture",
    ...(fdx ? { fdx: true } : {}),
    ...(signedIn
      ? {
          token: "access-1",
          tokenType: "Bearer" as const,
          accountToken: "refresh-1",
          scopes: ["accounts:read", ...fdxScopes].join(" "),
          tokenExpires: Date.now() + 3600000,
          fdxConsent: "grant_7Hk2",
        }
      : {}),
    company: {
      requestedUrl: origin,
      discoveryUrl: origin + "/.well-known/poppy.json",
      discoveredAt: new Date().toISOString(),
      trace: [],
      document: {
        protocol_version: "1.0",
        organization: { name: "Bank", domain: "bank.example" },
        apis: [
          {
            type: "openapi",
            url: `${origin}/openapi.json`,
            description: "Own",
          },
          {
            type: "openapi",
            url: `${origin}/openapi/fdx.json`,
            description: "FDX",
          },
        ],
        extensions: {
          operations: [{ version: "3" }],
          "poppylab.dev/fdx": [fdxEntry],
        },
      },
      metadata: {
        issuer: origin,
        token_endpoint: origin + "/oauth/token",
        revocation_endpoint: origin + "/oauth/revoke",
        authorization_endpoint: origin + "/oauth/authorize",
      },
      profile,
    },
  };
}
const ownSpec = {
  servers: [{ url: origin }],
  paths: {
    "/api/account/accounts": {
      get: {
        operationId: "accounts",
        "x-poppy-scopes": ["accounts:read"],
        responses: { "200": {} },
      },
    },
    // Should the Company's own API list an FDX-shaped route: never a tool.
    "/fdx/v6/accounts": {
      get: { operationId: "own_fdx_accounts", responses: { "200": {} } },
    },
  },
};
/** Harborline's: served outside the base URL, its server the origin. */
const fdxSpec = {
  servers: [{ url: origin }],
  paths: {
    "/fdx/v6/accounts": {
      get: { operationId: "listAccounts", responses: { "200": {} } },
    },
    "/fdx/v6/customers/current": {
      get: { operationId: "getCustomer", responses: { "200": {} } },
    },
  },
};
const headersOf = (call: unknown[]) =>
  (call[1] as RequestInit).headers as Record<string, string>;
const serve = (fdxAnswer: () => Promise<unknown> = async () => ({})) =>
  transport.mockImplementation(async (url: string) => {
    if (url === `${origin}/openapi.json`) return ownSpec;
    if (url === `${origin}/openapi/fdx.json`) return fdxSpec;
    if (url.includes("/.well-known/oauth-protected-resource"))
      throw new ProtocolError(404, undefined);
    if (url.startsWith(fdxEntry.base_url)) return fdxAnswer();
    return { ok: true };
  });
beforeEach(() => {
  transport.mockReset();
  rediscover.mockReset();
  serve();
});
const connected = async (run: Connection, trace: string[] = []) => {
  rediscover.mockResolvedValue(run.company!);
  return connect(run, trace);
};

it("declares poppylab.dev/fdx v1 next to Operations v3 only with Use FDX on (§3.3, §3.4)", async () => {
  for (const [run, expected] of [
    [bank(), '"operations";v="3"'],
    [bank({ fdx: true }), '"operations";v="3", "poppylab.dev/fdx";v="1"'],
    // A saved profile without extensions: nothing to declare it from.
    [bank({ fdx: true, saved: true }), '"operations";v="3"'],
  ] as const) {
    transport.mockClear();
    await papRequest(run, `${origin}/api/account/accounts`, "GET");
    expect(headersOf(transport.mock.calls.at(-1)!)["Poppy-Extensions"]).toBe(
      expected,
    );
  }
  const trace: string[] = [];
  await connected(bank({ fdx: true }), trace);
  expect(trace.map(traceText)[0]).toContain(
    'Poppy-Extensions "operations";v="3", "poppylab.dev/fdx";v="1"',
  );
  expect(trace.map(traceText)).toContain(
    "Extension poppylab.dev/fdx v1 · native FDX-shaped adapter · 7 read tools",
  );
});

it("starts a new Session when Use FDX changes, and only then", () => {
  const run = bank();
  run.sessionId = "sid-1";
  expect(setFdx(run, false)).toBe(false);
  expect(run.sessionId).toBe("sid-1");
  expect(setFdx(run, true)).toBe(true);
  expect(run.sessionId).not.toBe("sid-1");
  const on = run.sessionId;
  expect(setFdx(run, false)).toBe(true);
  expect(run.sessionId).not.toBe(on);
  expect(run).not.toHaveProperty("fdx");
});

it("never gives the FDX-shaped description to the generic adapter, wherever it is listed", async () => {
  for (const fdx of [false, true]) {
    const run = bank({ fdx });
    // Listed first: still skipped, and the Company's own API is used.
    run.company!.document.apis!.reverse();
    const trace: string[] = [];
    const tools = await connected(run, trace);
    expect(Object.keys(tools)).toContain("accounts");
    expect(Object.keys(tools)).not.toContain("listAccounts");
    expect(Object.keys(tools)).not.toContain("getCustomer");
    expect(Object.keys(tools)).not.toContain("own_fdx_accounts");
    expect(trace.map(traceText)).toContain(
      "Not loading /openapi/fdx.json as API tools · FDX-shaped (poppylab.dev/fdx), native adapter only",
    );
    expect(run.apiBase).toBe(origin);
    // FDX tools only with Use FDX on.
    expect(Object.keys(tools).some((n) => n.startsWith("fdx_"))).toBe(fdx);
  }
  // A description under base_url isn't even read.
  const run = bank();
  run.company!.document.apis = [
    {
      type: "openapi",
      url: `${origin}/fdx/v6/openapi.json`,
      description: "FDX",
    },
    { type: "openapi", url: `${origin}/openapi.json`, description: "Own" },
  ];
  transport.mockClear();
  await connected(run);
  expect(transport.mock.calls.map(([u]) => u)).not.toContain(
    `${origin}/fdx/v6/openapi.json`,
  );
});

it("recognizes FDX-shaped OpenAPI specs with relative servers[].url while preserving origin checks", async () => {
  expect(
    fdxShaped(
      { servers: [{ url: "/fdx/v6" }], paths: { "/accounts": {} } },
      `${origin}/openapi/fdx.json`,
      fdxEntry,
    ),
  ).toBe(true);
  expect(
    fdxShaped(
      { servers: [{ url: "v6" }], paths: { "/accounts": {} } },
      `${origin}/fdx/openapi.json`,
      fdxEntry,
    ),
  ).toBe(true);
  expect(
    fdxShaped(
      { servers: [{ url: "/" }], paths: { "/fdx/v6/accounts": {} } },
      `${origin}/openapi/fdx.json`,
      fdxEntry,
    ),
  ).toBe(true);
  expect(
    fdxShaped(
      { servers: [{ url: "/api/v1" }], paths: { "/accounts": {} } },
      `${origin}/openapi.json`,
      fdxEntry,
    ),
  ).toBe(false);
  expect(
    fdxShaped(
      {
        servers: [{ url: "//evil.example/fdx/v6" }],
        paths: { "/accounts": {} },
      },
      `${origin}/openapi/fdx.json`,
      fdxEntry,
    ),
  ).toBe(false);

  // End-to-end through connect(): an FDX description using a relative server
  // URL is skipped rather than loaded as generic API tools.
  const run = bank({ fdx: false });
  run.company!.document.apis!.reverse();
  transport.mockImplementation(async (url: string) => {
    if (url === `${origin}/openapi.json`) return ownSpec;
    if (url === `${origin}/openapi/fdx.json`)
      return {
        servers: [{ url: "/fdx/v6" }],
        paths: {
          "/accounts": {
            get: { operationId: "listAccounts", responses: { "200": {} } },
          },
        },
      };
    if (url.includes("/.well-known/oauth-protected-resource"))
      throw new ProtocolError(404, undefined);
    return { ok: true };
  });
  const trace: string[] = [];
  const tools = await connected(run, trace);
  expect(Object.keys(tools)).toContain("accounts");
  expect(Object.keys(tools)).not.toContain("listAccounts");
  expect(trace.map(traceText)).toContain(
    "Not loading /openapi/fdx.json as API tools · FDX-shaped (poppylab.dev/fdx), native adapter only",
  );
});

it("steers the model to the FDX tools for account data only with Use FDX on", async () => {
  for (const fdx of [false, true]) {
    const tools = await connected(bank({ fdx }));
    const steering = Object.entries(tools)
      .filter(([, tool]) => tool.description.includes(FDX_GUIDANCE))
      .map(([name]) => name);
    expect(steering).toEqual(fdx ? ["fdx_list_accounts"] : []);
  }
  expect(FDX_GUIDANCE).toBe(
    "The User turned on Use FDX: for accounts, balances, transactions and statements, use these fdx_ tools rather than the Company's own API tools.",
  );
});

it("sends the token and Session header from the FDX tools, and the consent id the bank gave", async () => {
  const run = bank({ fdx: true });
  const tools = await connected(run);
  serve(async () => ({ id: "grant_7Hk2", status: "ACTIVE" }));
  expect(await tools.fdx_consent_status!.execute({})).toMatchObject({
    id: "grant_7Hk2",
    status: "ACTIVE",
  });
  const call = transport.mock.calls.at(-1)!;
  expect(call[0]).toBe(`${origin}/fdx/v6/consents/grant_7Hk2`);
  // No data cluster, but the grant's own token (and the Session header).
  expect(headersOf(call).Authorization).toBe("Bearer access-1");
  expect(headersOf(call)["Poppy-Session"]).toBeTruthy();
  expect(call[4]).toEqual({
    errorBody: true,
    beforeSend: expect.any(Function),
  });
});

it("leads to sign-in signed out, and asks for a new sign-in without the data clusters, sending nothing", async () => {
  const trace: string[] = [];
  const out = await connected(bank({ fdx: true, signedIn: false }), trace);
  transport.mockClear();
  for (const name of ["fdx_list_accounts", "fdx_consent_status"])
    expect(await out[name]!.execute({})).toMatchObject({
      error:
        name === "fdx_consent_status" ? "consent_unknown" : "sign_in_required",
    });
  // The log says the read was not sent, never that it was made.
  expect(trace.map(traceText).at(-1)).toBe(
    "Not sent · GET /fdx/v6/accounts · sign-in needed",
  );
  expect(readTraceEvent(trace.at(-1)!)?.event).toEqual({
    kind: "not-sent",
    reason: "signin",
    target: "/fdx/v6/accounts",
  });
  const run = bank({ fdx: true });
  run.scopes = "accounts:read fdx:ACCOUNT_BASIC";
  trace.length = 0;
  const tools = await connected(run, trace);
  transport.mockClear();
  expect(await tools.fdx_list_accounts!.execute({ balances: true })).toEqual({
    error: "insufficient_scope",
    sent: false,
    missing: ["fdx:ACCOUNT_DETAILED"],
    instruction: expect.stringContaining("asks the user for this itself"),
  });
  // The exact data cluster, for the agent's own question.
  expect(takeNeed(run)).toEqual({
    kind: "scopes",
    scopes: ["fdx:ACCOUNT_DETAILED"],
    read: true,
  });
  expect(transport).not.toHaveBeenCalled();
  expect(trace.map(traceText).at(-1)).toBe(
    "Not sent · GET /fdx/v6/accounts · permission not granted",
  );
  expect(
    trace.map(traceText).filter((line) => line.startsWith("GET ")),
  ).toEqual([]);
});

it("gives the model an FDX-shaped error body as fdx_error, bounded", async () => {
  const tools = await connected(bank({ fdx: true }));
  serve(async () => {
    throw new ProtocolError(
      404,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { code: "701", message: "Account not found", note: "Fictional." },
    );
  });
  expect(
    await tools.fdx_get_account!.execute({ accountId: "acc_HLB_X" }),
  ).toEqual({
    error: "fdx_error",
    status: 404,
    code: "701",
    message: "Account not found",
  });
});

it.each([
  ["extension_required", new ProtocolError(403, "extension_required")],
  ["invalid_session", new ProtocolError(400, "invalid_session")],
  ["a token error", new ProtocolError(401, "invalid_token")],
  ["a bare challenge", new ProtocolError(401, undefined)],
  [
    "a server error with a body",
    new ProtocolError(
      503,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        code: "500",
      },
    ),
  ],
])("keeps the runtime's handling of %s", async (_name, error) => {
  const run = bank({ fdx: true });
  const tools = await connected(run);
  serve(async () => {
    throw error;
  });
  await expect(tools.fdx_list_accounts!.execute({})).rejects.toBe(error);
  if (error.code === "invalid_token") expect(run.accountUnavailable).toBe(true);
});

it("turns the bank's insufficient_scope into the need it names, for the agent to ask about", async () => {
  const run = bank({ fdx: true });
  const tools = await connected(run);
  serve(async () => {
    throw new ProtocolError(
      403,
      "insufficient_scope",
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      ["fdx:TRANSACTIONS"],
    );
  });
  expect(await tools.fdx_list_accounts!.execute({})).toMatchObject({
    error: "insufficient_scope",
    sent: true,
    missing: ["fdx:TRANSACTIONS"],
  });
  expect(takeNeed(run)).toEqual({
    kind: "scopes",
    scopes: ["fdx:TRANSACTIONS"],
    read: true,
  });
});

it("starts one new Session after session_ended from an FDX route (§5.5)", async () => {
  const run = bank({ fdx: true });
  const tools = await connected(run);
  const sid = run.sessionId;
  let first = true;
  serve(async () => {
    if (!first) return { accounts: [] };
    first = false;
    throw new ProtocolError(400, "session_ended");
  });
  expect(await tools.fdx_list_accounts!.execute({})).toEqual({ accounts: [] });
  expect(run.sessionId).not.toBe(sid);
});

it("keeps the consent id the bank returns on refresh (§4.4)", async () => {
  vi.stubEnv("PAP_ACCOUNT_ORIGINS", origin);
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  const run = bank({ fdx: true });
  transport.mockResolvedValueOnce({
    access_token: "access-2",
    token_type: "Bearer",
    expires_in: 600,
    consent_id: "grant_new",
  });
  await renewAccount(run);
  expect(run.fdxConsent).toBe("grant_new");
  // A refresh without one keeps the grant's.
  transport.mockResolvedValueOnce({
    access_token: "access-3",
    token_type: "Bearer",
  });
  await renewAccount(run);
  expect(run.fdxConsent).toBe("grant_new");
});

it("reads a statement as a PDF with Accept: application/pdf, and gives the model only its size and hash", async () => {
  const run = bank({ fdx: true });
  const tools = await connected(run);
  const bytes = new Uint8Array(
    Buffer.from("%PDF-1.4\n%\xe2\xe3\n1 0 obj\n", "latin1"),
  );
  serve(async () => ({ contentType: "application/pdf", bytes }));
  const answer = await tools.fdx_get_statement!.execute({
    accountId: "acc_1",
    statementId: "stmt_1",
  });
  expect(answer).toEqual({
    statementId: "stmt_1",
    accountId: "acc_1",
    contentType: "application/pdf",
    bytes: bytes.byteLength,
    sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
  });
  const call = transport.mock.calls.at(-1)!;
  expect(call[0]).toBe(`${origin}/fdx/v6/accounts/acc_1/statements/stmt_1`);
  expect(headersOf(call).Accept).toBe("application/pdf");
  expect(headersOf(call).Authorization).toBe("Bearer access-1");
  expect(headersOf(call)["Poppy-Session"]).toBeTruthy();
  expect(headersOf(call)["Poppy-Extensions"]).toContain(
    '"poppylab.dev/fdx";v="1"',
  );
  expect(call[4]).toEqual({
    errorBody: true,
    beforeSend: expect.any(Function),
    binary: { maxBytes: FDX_LIMITS.statementBytes },
  });
  // An HTML page where a PDF was expected: refused.
  serve(async () => ({
    contentType: "text/html",
    bytes: new Uint8Array(Buffer.from("<html>")),
  }));
  expect(
    await tools.fdx_get_statement!.execute({
      accountId: "acc_1",
      statementId: "stmt_1",
    }),
  ).toEqual({ error: "invalid_response" });
  // The bank's own 406 or 404 body reaches the model as fdx_error.
  serve(async () => {
    throw new ProtocolError(
      406,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { code: "not_acceptable", message: "Not acceptable" },
    );
  });
  expect(
    await tools.fdx_get_statement!.execute({
      accountId: "acc_1",
      statementId: "stmt_1",
    }),
  ).toMatchObject({ error: "fdx_error", status: 406, code: "not_acceptable" });
});

it("downloads a statement for the User from the entry and checked ids only", async () => {
  const run = bank({ fdx: true });
  await connected(run);
  const bytes = new Uint8Array(Buffer.from("%PDF-1.4\n".repeat(3)));
  serve(async () => ({ contentType: "application/pdf", bytes }));
  transport.mockClear();
  const trace: string[] = [];
  const read = await fdxStatementDownload(run, "acc_1", "stmt_1", trace);
  expect(read.pdf).toEqual(bytes);
  // One request to the bank's FDX-shaped routes, built from the entry.
  expect(
    transport.mock.calls
      .map((call) => call[0])
      .filter((url) => url.startsWith(fdxEntry.base_url)),
  ).toEqual([`${origin}/fdx/v6/accounts/acc_1/statements/stmt_1`]);
  expect(trace.map(traceText)).toEqual([
    "GET /fdx/v6/accounts/acc_1/statements/stmt_1 · FDX-shaped · fdx:STATEMENTS · application/pdf",
  ]);
  transport.mockClear();
  for (const [accountId, statementId] of [
    ["acc_1", "../../oauth/token"],
    ["acc_1", "https://evil.example/x"],
    ["acc/1", "stmt_1"],
    [7, "stmt_1"],
    ["acc_1", undefined],
  ])
    await expect(
      fdxStatementDownload(run, accountId, statementId, []),
    ).rejects.toBeInstanceOf(UserFacingError);
  // Use FDX off: no entry to build a URL from.
  setFdx(run, false);
  await expect(
    fdxStatementDownload(run, "acc_1", "stmt_1", []),
  ).rejects.toBeInstanceOf(UserFacingError);
  expect(transport).not.toHaveBeenCalled();
});

it("sends no FDX request, nor any other, for a request that wasn't asked of the bank", async () => {
  rediscover.mockResolvedValue(bank({ fdx: true }).company!);
  const tools = await connect(
    bank({ fdx: true }),
    [],
    [],
    askedOfLantern(origin, "Bank"),
  );
  expect(
    Object.keys(tools).filter((n) => n.startsWith("fdx_")).length,
  ).toBeGreaterThan(0);
  const calls = transport.mock.calls.length;
  expect(await callEach(tools)).toEqual(
    Object.keys(tools).map((name) => [name, refusedAt("Bank")]),
  );
  expect(transport.mock.calls.length).toBe(calls);
  // Asked of the bank, its FDX tools read there.
  const asked = await connect(
    bank({ fdx: true }),
    [],
    [],
    askedHere(origin, "Bank"),
  );
  const first = Object.keys(asked).find((n) => n.startsWith("fdx_"))!;
  await asked[first]!.execute({});
  expect(
    transport.mock.calls.some(([url]) => url.startsWith(fdxEntry.base_url)),
  ).toBe(true);
});
