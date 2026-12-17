import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { Socket } from "node:net";
import {
  createIdentity,
  createSessionKey,
  deriveOperatorKey,
  operatorSignatureHeaders,
  POPPY_VERSION,
  proof,
  ProtocolError,
  protocolRequest,
  signSessionHeader,
  verifyEd25519,
  verifySessionHeader,
} from "@poppy-lab/pap-client";
import { decodeJwt, importJWK, jwtVerify } from "jose";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const { lookup, pinnedFetch } = vi.hoisted(() => ({
  lookup:
    vi.fn<
      (
        host: string,
        options: { all: boolean; verbatim: boolean },
      ) => Promise<{ address: string; family: number }[]>
    >(),
  pinnedFetch: vi.fn<(url: URL, init: RequestInit) => Promise<Response>>(),
}));
vi.mock("node:dns/promises", () => ({ lookup }));
// Resolve from the client: undici is not a dependency of pap-agent.
const require = createRequire(import.meta.url);
const clientRequire = createRequire(require.resolve("@poppy-lab/pap-client"));
vi.doMock(clientRequire.resolve("undici"), () => ({
  Agent: class {
    async destroy() {}
  },
  fetch: pinnedFetch,
}));

const host = "tides.example";
const endpoint = `https://${host}/api/reading`;
const clientId = "https://agent.example/client";
const signatureAgent =
  "https://agent.example/.well-known/http-message-signatures-directory";
const addresses = [{ address: "93.184.216.34", family: 4 }];
const reading = { height: 2, unit: "m" };
const globalFetch = vi.fn(() => {
  throw new Error("Expected the stubbed Node pinned fetch");
});

// Preexisting by construction. These labels and opaque strings are not
// evidence that a real issuer issued a token for this resource or account.
async function storedCredentials() {
  const root = await createIdentity();
  return {
    rootPublicKey: root.publicKey,
    session: {
      id: "existing-session-tides",
      user: "synthetic-user",
      key: await createSessionKey(root.privateKey, clientId),
    },
    operator: await deriveOperatorKey(new Uint8Array(32).fill(1)),
    grant: {
      issuer: "https://issuer.example",
      resource: `https://${host}`,
      account: "synthetic-tide-account",
      scope: "reading:read",
      accessToken: "synthetic-access-token",
      refreshToken: "synthetic-refresh-token",
      dpop: await createIdentity(),
    },
  };
}

let credentials: Awaited<ReturnType<typeof storedCredentials>>;
let original: typeof credentials;
const blockSocketConnect = () =>
  vi.spyOn(Socket.prototype, "connect").mockImplementation(() => {
    throw new Error("Real socket connections are forbidden in this test");
  });
let socketConnect: ReturnType<typeof blockSocketConnect>;

beforeEach(async () => {
  lookup.mockReset().mockImplementation(async (hostname) => {
    if (hostname !== host) throw new Error(`Unexpected DNS: ${hostname}`);
    return addresses;
  });
  pinnedFetch.mockReset().mockImplementation(async () => {
    throw new Error("Unexpected additional request");
  });
  globalFetch.mockClear();
  vi.stubGlobal("fetch", globalFetch);
  socketConnect = blockSocketConnect();
  credentials = await storedCredentials();
  original = structuredClone(credentials);
});

afterEach(() => {
  vi.unstubAllGlobals();
  const socketAttempts = socketConnect.mock.calls.length;
  socketConnect.mockRestore();
  expect(socketAttempts).toBe(0);
  expect(globalFetch).not.toHaveBeenCalled();
  expect(credentials).toStrictEqual(original);
});

// Characterize just the signing and transport boundary, not an executable
// Native read path. Do not use agent wrappers that renew or replace state.
async function signedRead(beforeSend?: () => void, signal?: AbortSignal) {
  const { grant, operator, session } = credentials;
  const authorization = `DPoP ${grant.accessToken}`;
  const poppySession = await signSessionHeader({
    key: session.key,
    clientId,
    audience: grant.resource,
    sessionId: session.id,
    userId: session.user,
    method: "GET",
    url: endpoint,
    accessToken: grant.accessToken,
  });
  const headers = {
    "Poppy-Version": POPPY_VERSION,
    "Poppy-Session": poppySession,
    Authorization: authorization,
    ...(await operatorSignatureHeaders({
      key: operator,
      agent: signatureAgent,
      method: "GET",
      url: endpoint,
      poppySession,
      authorization,
    })),
    DPoP: await proof(
      grant.dpop.privateKey,
      endpoint,
      "GET",
      grant.accessToken,
    ),
  };
  return protocolRequest(
    endpoint,
    { method: "GET", headers, ...(signal && { signal }) },
    [],
    undefined,
    beforeSend ? { beforeSend } : undefined,
  );
}

function onlyReadAttempt() {
  expect(lookup.mock.calls).toEqual([[host, { all: true, verbatim: true }]]);
  expect(pinnedFetch).toHaveBeenCalledOnce();
  const [url, init] = pinnedFetch.mock.calls[0]!;
  expect(url.href).toBe(endpoint);
  expect(init.method).toBe("GET");
  expect(init.body).toBeUndefined();
  expect(init.redirect).toBe("manual");
  return Object.fromEntries(new Headers(init.headers));
}

it("sends one bodyless PAP GET with cryptographically bound session, operator and DPoP headers", async () => {
  pinnedFetch.mockResolvedValueOnce(Response.json(reading));
  await expect(signedRead()).resolves.toEqual(reading);
  const headers = onlyReadAttempt();
  const { rootPublicKey, session, grant, operator } = original;
  const authorization = "DPoP synthetic-access-token";
  const agent = `"${signatureAgent}"`;
  expect(headers).toEqual({
    accept: "application/json",
    authorization,
    dpop: expect.any(String),
    "poppy-session": expect.any(String),
    "poppy-version": "1.0",
    signature: expect.stringMatching(/^sig1=:[A-Za-z0-9+/]+==:$/),
    "signature-agent": `sig1=${agent}`,
    "signature-input": expect.any(String),
    "user-agent": "Poppy-Lab/0.1",
  });

  const jwt = headers["poppy-session"]!;
  await expect(
    verifySessionHeader(jwt, {
      audience: `https://${host}`,
      method: "GET",
      url: endpoint,
      accessToken: grant.accessToken,
      keysFor: async (id) => {
        expect(id).toBe(clientId);
        return [rootPublicKey];
      },
    }),
  ).resolves.toEqual({ clientId, sessionId: session.id, userId: session.user });
  const binding = {
    htm: "GET",
    htu: endpoint,
    ath: createHash("sha256").update(grant.accessToken).digest("base64url"),
    iat: expect.any(Number),
    jti: expect.stringMatching(/^[A-Za-z0-9_-]+$/),
  };
  expect(decodeJwt(jwt)).toEqual({
    ...binding,
    aud: `https://${host}`,
    iss: clientId,
    sid: session.id,
    sub: session.user,
  });

  const { payload, protectedHeader } = await jwtVerify(
    headers.dpop!,
    await importJWK(grant.dpop.publicKey, "ES256"),
    { algorithms: ["ES256"], typ: "dpop+jwt", maxTokenAge: "60s" },
  );
  const { kty, crv, x, y, kid } = grant.dpop.publicKey;
  expect(protectedHeader).toEqual({
    alg: "ES256",
    typ: "dpop+jwt",
    jwk: { kty, crv, x, y, kid, alg: "ES256" },
  });
  expect(payload).toEqual(binding);

  const components = [
    ['"@authority"', host],
    ['"@method"', "GET"],
    ['"@path"', "/api/reading"],
    ['"signature-agent";key="sig1"', agent],
    ['"poppy-session"', jwt],
    ['"authorization"', authorization],
  ];
  const params = headers["signature-input"]!.slice("sig1=".length);
  const created = /;created=(\d+)/.exec(params)?.[1];
  const nonce = /;nonce="([A-Za-z0-9_-]{22})"/.exec(params)?.[1];
  expect(created).toBeDefined();
  expect(nonce).toBeDefined();
  const covered = components.map(([name]) => name).join(" ");
  expect(headers["signature-input"]).toBe(
    `sig1=(${covered});created=${created};expires=${Number(created) + 300};keyid="${operator.keyid}";alg="ed25519";nonce="${nonce}";tag="web-bot-auth"`,
  );
  const base = [
    ...components.map(([name, value]) => `${name}: ${value}`),
    `"@signature-params": ${params}`,
  ].join("\n");
  await expect(
    verifyEd25519(operator.publicKey, base, headers.signature!.slice(6, -1)),
  ).resolves.toBe(true);
});

it("discards even valid JSON when the signed read is cancelled before EOF", async () => {
  const controller = new AbortController();
  const reason = new Error("Read withdrawn");
  const cancel = vi.fn();
  pinnedFetch.mockImplementationOnce(async () => {
    const body = new ReadableStream<Uint8Array>({
      start(stream) {
        stream.enqueue(new TextEncoder().encode(JSON.stringify(reading)));
      },
      pull() {
        controller.abort(reason);
      },
      cancel,
    });
    return new Response(body, {
      headers: { "content-type": "application/json" },
    });
  });
  await expect(signedRead(undefined, controller.signal)).rejects.toBe(reason);
  expect(cancel).toHaveBeenCalledOnce();
  expect(onlyReadAttempt()).toHaveProperty("poppy-session");
});

it("refuses a protocol redirect without contacting the destination", async () => {
  pinnedFetch.mockResolvedValueOnce(
    Response.redirect("https://redirect.example/api/reading", 307),
  );
  await expect(signedRead()).rejects.toThrow(
    "Protocol endpoint redirects are refused",
  );
  onlyReadAttempt();
});

it.each([
  { status: 401, code: "use_dpop_nonce", nonce: "synthetic-nonce" },
  { status: 401, code: "invalid_token" },
  { status: 400, code: "session_ended" },
  { status: 400, code: "version_unsupported" },
])(
  "surfaces $code without retry, refresh, or session replacement",
  async ({ status, code, nonce }) => {
    pinnedFetch.mockResolvedValueOnce(
      Response.json(
        { error: code },
        {
          status,
          ...(nonce ? { headers: { "DPoP-Nonce": nonce } } : {}),
        },
      ),
    );
    const result = signedRead();
    await expect(result).rejects.toBeInstanceOf(ProtocolError);
    await expect(result).rejects.toMatchObject({ status, code, nonce });
    onlyReadAttempt();
  },
);

it("lets a stale beforeSend guard veto dispatch after DNS", async () => {
  let current = true;
  lookup.mockImplementationOnce(async () => {
    current = false;
    return addresses;
  });
  const stale = new Error("Stale read authority");
  const beforeSend = vi.fn(() => {
    if (!current) throw stale;
  });
  await expect(signedRead(beforeSend)).rejects.toBe(stale);
  expect(lookup).toHaveBeenCalledOnce();
  expect(beforeSend).toHaveBeenCalledOnce();
  expect(pinnedFetch).not.toHaveBeenCalled();
});
