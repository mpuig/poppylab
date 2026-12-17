import {
  createIdentity,
  createSessionKey,
  deriveOperatorKey,
  newSessionId,
  openApiTools,
  tokenHash,
  verifySessionHeader,
} from "@poppy-lab/pap-client";
import { calculateJwkThumbprint, importJWK, jwtVerify } from "jose";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { discovered } from "./company-fixture";
import {
  nativeReadGrant,
  type SyntheticReadIssuance,
} from "./native-read-grant-fixture";
import type { Connection } from "./run-types";

const companyOrigin = "https://tides.example";
const agentOrigin = "https://agent.example";
const clientId = `${agentOrigin}/agent/client.json`;
const apiBase = `${companyOrigin}/api`;
const url = `${apiBase}/reading`;
const scopes = ["poppy:read"];
const target = { apiBase, url, scopes };
const reading = { height: 2, unit: "m" };
const denial = "Native read not authorized";
const fetchMock = vi.fn(() => {
  throw new Error("External I/O forbidden");
});

beforeEach(() => {
  vi.stubEnv("AGENT_PUBLIC_ORIGIN", agentOrigin);
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  expect(fetchMock).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

async function fixture() {
  const root = await createIdentity();
  const dpop = await createIdentity();
  const operator = await deriveOperatorKey(new Uint8Array(32).fill(7));
  const sessionKey = await createSessionKey(root.privateKey, clientId);
  const sessionId = newSessionId();
  const token = "synthetic-access";
  const expires = Date.now() + 60_000;
  const user = "synthetic-pap-user";
  const companyAccount = "synthetic-company-account";
  const consentVersion = 2;
  const connection: Connection = {
    url: companyOrigin,
    apiBase,
    company: discovered(companyOrigin, "Tides"),
    token,
    tokenType: "DPoP",
    tokenExpires: expires,
    accountToken: "synthetic-refresh-never-used",
    dpop: dpop.privateKey,
    scopes: scopes.join(" "),
    user,
    sessionId,
    sessionKey,
    companyAccount,
    consentVersion,
  };
  // Positive test input from the fixture issuer, not from discovery or the
  // OpenAPI contract. Nothing in this harness attests to a real grant.
  const issuance: SyntheticReadIssuance = {
    kind: "synthetic-default-origin-issuance",
    issuer: companyOrigin,
    companyOrigin,
    clientId,
    resource: companyOrigin,
    apiBase,
    companyAccount,
    consentVersion,
    user,
    sessionId,
    sessionKeyThumbprint: sessionKey.kid,
    scopes: scopes.join(" "),
    accessTokenHash: tokenHash(token),
    dpopThumbprint: await calculateJwkThumbprint(dpop.publicKey),
    expires,
  };
  const controller = new AbortController();
  const current = vi.fn<() => boolean>(() => true);
  const dispatch = vi.fn<Parameters<typeof nativeReadGrant>[0]["dispatch"]>(
    async (_url, _init, beforeSend) => {
      beforeSend();
      return reading;
    },
  );
  return {
    options: {
      issuance,
      target,
      connection,
      operator,
      current,
      dispatch,
      signal: controller.signal,
    },
    connection,
    issuance,
    dispatch,
    current,
    controller,
    root,
    dpop,
  };
}

const request = [url, "GET", undefined, scopes] as const;

it("dispatches the exact scoped OpenAPI GET once with existing PAP and DPoP credentials", async () => {
  const { options, dispatch, connection, root, dpop, current } =
    await fixture();
  const original = structuredClone(connection);
  const send = nativeReadGrant(options);
  const tools = openApiTools(
    {
      servers: [{ url: apiBase }],
      paths: {
        "/reading": {
          get: { operationId: "reading", "x-poppy-scopes": scopes },
        },
      },
    },
    `${companyOrigin}/openapi.json`,
    { allowProposals: false, blockedPaths: [], trace: () => {}, request: send },
  );
  expect(tools.reading?.readOnly).toBe(true);
  const result = tools.reading!.execute({});
  await expect(send(...request)).rejects.toThrow(denial);
  await expect(result).resolves.toEqual(reading);
  await expect(send(...request)).rejects.toThrow(denial);
  expect(current).toHaveBeenCalledTimes(4);
  expect(dispatch).toHaveBeenCalledExactlyOnceWith(
    url,
    {
      method: "GET",
      signal: options.signal,
      headers: {
        "Poppy-Version": "1.0",
        "Poppy-Extensions": expect.any(String),
        "Poppy-Session": expect.any(String),
        Authorization: "DPoP synthetic-access",
        Signature: expect.any(String),
        "Signature-Input": expect.any(String),
        "Signature-Agent": expect.any(String),
        DPoP: expect.any(String),
      },
    },
    expect.any(Function),
  );
  expect(dispatch.mock.calls[0]![2]).toThrow(denial);
  const { headers } = dispatch.mock.calls[0]![1];
  await expect(
    verifySessionHeader(headers["Poppy-Session"]!, {
      audience: companyOrigin,
      method: "GET",
      url,
      accessToken: original.token!,
      keysFor: async (id) => (id === clientId ? [root.publicKey] : []),
    }),
  ).resolves.toEqual({
    clientId,
    sessionId: original.sessionId,
    userId: original.user,
  });
  const { payload } = await jwtVerify(
    headers.DPoP!,
    await importJWK(dpop.publicKey),
  );
  expect(payload).toMatchObject({
    htu: url,
    htm: "GET",
    ath: tokenHash(original.token!),
  });
  expect(connection).toStrictEqual(original);
});

it.each([
  ["issuer", "https://other.example"],
  ["clientId", "https://other.example/agent/client.json"],
  ["resource", apiBase],
  ["companyOrigin", "https://other.example"],
  ["apiBase", `${companyOrigin}/other`],
  ["companyAccount", "another-account"],
  ["consentVersion", 0],
  ["consentVersion", 3],
  ["user", "another-user"],
  ["sessionId", "another-session-id"],
  ["sessionKeyThumbprint", "another-key"],
  ["dpopThumbprint", "another-key"],
  ["scopes", ""],
  ["scopes", "poppy:write"],
  ["accessTokenHash", "another-token-digest"],
  ["expires", Infinity],
] as const)(
  "refuses issuance with mismatched %s (%s)",
  async (field, value) => {
    const { options, dispatch, issuance } = await fixture();
    const send = nativeReadGrant({
      ...options,
      issuance: { ...issuance, [field]: value },
    });
    await expect(send(...request)).rejects.toThrow(denial);
    expect(dispatch).not.toHaveBeenCalled();
  },
);

it("does not take proof of issuance from matching discovery or a resource cache", async () => {
  const { options, connection, dispatch } = await fixture();
  connection.services = {
    [apiBase]: { resource: companyOrigin, until: Infinity },
  };
  await expect(
    nativeReadGrant({ ...options, issuance: undefined })(...request),
  ).rejects.toThrow(denial);
  expect(dispatch).not.toHaveBeenCalled();
});

it.each([
  ["another URL", `${apiBase}/other`, "GET", undefined, scopes],
  ["a write", url, "POST", undefined, scopes],
  ["a body", url, "GET", {}, scopes],
  ["no scopes", url, "GET", undefined, []],
  ["different scopes", url, "GET", undefined, ["poppy:write"]],
] as const)(
  "refuses %s and spends the guard",
  async (_, requestedUrl, method, body, required) => {
    const { options, dispatch } = await fixture();
    const send = nativeReadGrant(options);
    await expect(send(requestedUrl, method, body, required)).rejects.toThrow(
      denial,
    );
    await expect(send(...request)).rejects.toThrow(denial);
    expect(dispatch).not.toHaveBeenCalled();
  },
);

it.each([
  `http://tides.example/api/reading`,
  `https://tides.example/api-other/reading`,
  `${url}?`,
  `${url}#`,
  `https://user@tides.example/api/reading`,
  `https://elsewhere.example/api/reading`,
])("refuses an unsafe inspected URL: %s", async (url) => {
  const { options, dispatch } = await fixture();
  const send = nativeReadGrant({ ...options, target: { ...target, url } });
  await expect(send(url, "GET", undefined, scopes)).rejects.toThrow(denial);
  expect(dispatch).not.toHaveBeenCalled();
});

it.each([
  [
    "Bearer",
    (c: Connection) => {
      c.tokenType = "Bearer";
    },
  ],
  [
    "implicit token type",
    (c: Connection) => {
      delete c.tokenType;
    },
  ],
  [
    "unavailable account",
    (c: Connection) => {
      c.accountUnavailable = true;
    },
  ],
  [
    "missing session",
    (c: Connection) => {
      delete c.sessionId;
    },
  ],
  [
    "missing scopes",
    (c: Connection) => {
      delete c.scopes;
    },
  ],
  [
    "missing API base",
    (c: Connection) => {
      delete c.apiBase;
    },
  ],
  [
    "non-default cached resource",
    (c: Connection) => {
      c.services = { [apiBase]: { resource: apiBase, until: Infinity } };
    },
  ],
] as const)("refuses a connection with %s", async (_, modify) => {
  const { options, dispatch, connection } = await fixture();
  modify(connection);
  await expect(nativeReadGrant(options)(...request)).rejects.toThrow(denial);
  expect(dispatch).not.toHaveBeenCalled();
});

it.each(["access token", "PAP delegation"] as const)(
  "refuses an expired %s even when the issuance matches",
  async (expired) => {
    const { options, issuance, connection, dispatch } = await fixture();
    vi.useFakeTimers({ toFake: ["Date"] });
    if (expired === "PAP delegation") {
      vi.setSystemTime(connection.sessionKey!.expires);
      // Keep the access token live to isolate the expired delegation.
      connection.tokenExpires = Date.now() + 60_000;
      options.issuance = { ...issuance, expires: connection.tokenExpires };
    } else {
      vi.setSystemTime(issuance.expires);
    }
    await expect(nativeReadGrant(options)(...request)).rejects.toThrow(denial);
    expect(dispatch).not.toHaveBeenCalled();
  },
);

it.each([
  [
    "token",
    (c: Connection) => {
      c.token = "rotated-access";
    },
  ],
  [
    "DPoP key in place",
    (c: Connection) => {
      c.dpop!.d = "changed";
    },
  ],
  [
    "PAP session key in place",
    (c: Connection) => {
      c.sessionKey!.privateKey.d = "changed";
    },
  ],
] as const)(
  "vetoes dispatch if the %s changes after signing",
  async (_, modify) => {
    const { options, dispatch, connection, current } = await fixture();
    current.mockReturnValueOnce(true).mockImplementationOnce(() => {
      modify(connection);
      return true;
    });
    await expect(nativeReadGrant(options)(...request)).rejects.toThrow(denial);
    expect(current).toHaveBeenCalledTimes(2);
    expect(dispatch).not.toHaveBeenCalled();
  },
);

it("checks live authority at dispatch and refuses without sending if stale", async () => {
  const { options, dispatch, current } = await fixture();
  current.mockReturnValueOnce(true).mockReturnValueOnce(false);
  await expect(nativeReadGrant(options)(...request)).rejects.toThrow(denial);
  expect(dispatch).not.toHaveBeenCalled();
});

it("withholds the result when live authority disappears during dispatch", async () => {
  const { options, dispatch, current } = await fixture();
  dispatch.mockImplementationOnce(async (_url, _init, beforeSend) => {
    beforeSend();
    current.mockReturnValue(false);
    return reading;
  });
  await expect(nativeReadGrant(options)(...request)).rejects.toThrow(denial);
  expect(dispatch).toHaveBeenCalledOnce();
  expect(current).toHaveBeenCalledTimes(4);
});

it("refuses dispatch if cancelled during asynchronous signing work", async () => {
  const { options, dispatch, current, controller } = await fixture();
  current.mockImplementationOnce(() => {
    queueMicrotask(() => controller.abort());
    return true;
  });
  await expect(nativeReadGrant(options)(...request)).rejects.toThrow(denial);
  expect(dispatch).not.toHaveBeenCalled();
});

it("withholds an in-flight result if a token rotates despite a live turn", async () => {
  const { options, dispatch, connection } = await fixture();
  dispatch.mockImplementationOnce(async (_url, _init, beforeSend) => {
    beforeSend();
    connection.token = "rotated-access";
    return reading;
  });
  await expect(nativeReadGrant(options)(...request)).rejects.toThrow(denial);
  expect(dispatch).toHaveBeenCalledOnce();
});

it("vetoes token replacement between signing and the final send hook", async () => {
  const { options, dispatch, connection } = await fixture();
  const wire = vi.fn();
  dispatch.mockImplementationOnce(async (_url, _init, beforeSend) => {
    await Promise.resolve();
    connection.token = "replaced-during-dns";
    beforeSend();
    wire();
    return reading;
  });
  await expect(nativeReadGrant(options)(...request)).rejects.toThrow(denial);
  expect(wire).not.toHaveBeenCalled();
});

it("rejects an unchecked result and retires its unused send hook", async () => {
  const { options, dispatch } = await fixture();
  dispatch.mockResolvedValueOnce(reading);
  await expect(nativeReadGrant(options)(...request)).rejects.toThrow(denial);
  expect(dispatch.mock.calls[0]![2]).toThrow(denial);
});

it("does not leak dispatch errors or retry on refusal", async () => {
  const { options, dispatch } = await fixture();
  dispatch.mockRejectedValueOnce(new Error("sensitive response"));
  const send = nativeReadGrant(options);
  await expect(send(...request)).rejects.toThrow(
    /^Native read not authorized$/,
  );
  await expect(send(...request)).rejects.toThrow(denial);
  expect(dispatch).toHaveBeenCalledOnce();
});
