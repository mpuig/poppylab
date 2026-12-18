import {
  createIdentity,
  createSessionKey,
  deriveOperatorKey,
  newSessionId,
  tokenHash,
} from "@poppy-lab/pap-client";
import { calculateJwkThumbprint } from "jose";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { HeldTurn } from "./chat-turn";
import { connected } from "./company-fixture";
import { defaultGrantStamp } from "./default-grant";
import * as evidence from "./native-evidence";
import {
  prepareSyntheticGrant,
  type SyntheticReadIssuance,
} from "./native-read-grant-fixture";
import { nativeDefaultResource } from "./native-default-resource";
import {
  serviceReadFrame,
  type SignedRehearsal,
} from "./native-service-read-fixture";
import { NativeWorkspace, takeAside } from "./native-workspace";
import { apiContract } from "./openapi-runtime";
import {
  acquireRun,
  configureBackend,
  createRun,
  memoryBackend,
  resetDemo,
  saveRun,
} from "./runs";
import { signalScopeLoss } from "./scope-loss";

const visitor = "native-signed-fence-visitor";
const agent = "https://agent.example";
const clientId = `${agent}/agent/client.json`;
const target = "https://tides.example";
const alternative = "https://harbor.example";
const path = "/api/reading";
const operation = "readTideHeight";
const asked = "What is the tide height?";
const reading = { height: 4, unit: "m" };
const fetchMock = vi.fn(() => {
  throw Error("Unexpected network access");
});

beforeEach(() => {
  vi.stubEnv("AGENT_PUBLIC_ORIGIN", agent);
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  configureBackend(memoryBackend());
  try {
    expect(fetchMock).not.toHaveBeenCalled();
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    fetchMock.mockClear();
  }
});

type FixtureSpec = {
  servers: unknown[];
  paths: Record<string, Record<string, unknown>>;
};
type ApiLayout =
  | "mcp"
  | "pinned"
  | "unpinned"
  | "wrong pin"
  | "pin to MCP"
  | "duplicate declaration"
  | "unknown type"
  | "wrong contract";

async function stagedRead({
  changeSpec,
  layout,
  unsigned,
}: {
  changeSpec?: (spec: FixtureSpec) => void;
  layout?: ApiLayout;
  unsigned?: boolean;
} = {}) {
  const backend = memoryBackend();
  configureBackend(backend);
  expect(await resetDemo(visitor)).toBe(true);
  const initial = await createRun(visitor, target);
  const root = await createIdentity();
  const operator = await deriveOperatorKey(new Uint8Array(32).fill(7));
  const issuance = new Map<string, SyntheticReadIssuance>();
  const sources = new Map<string, { json: string; account?: string }>();
  const contracts = new Map<string, string>();
  const specUrls = new Map<string, string>();
  initial.run.connections = await Promise.all(
    (
      [
        [target, "Tides"],
        [alternative, "Harbor"],
      ] as const
    ).map(async ([origin, name]) => {
      const dpop = await createIdentity();
      const sessionKey = await createSessionKey(root.privateKey, clientId);
      const sessionId = newSessionId();
      const companyAccount = `${name}-account`;
      const scopes = "poppy:read";
      const at = {
        ...connected(origin, name, scopes),
        apiBase: origin,
        visitor,
        user: `${name}-user`,
        incarnation: `${name}-connection`,
        companyAccount,
        consentVersion: 1,
        sessionId,
        sessionKey,
        dpop: dpop.privateKey,
        services: {
          [origin]: { resource: origin, until: Date.now() + 60_000 },
        },
        defaultGrantStamp: "",
      };
      at.defaultGrantStamp = defaultGrantStamp(at, origin, clientId)!;
      issuance.set(origin, {
        kind: "synthetic-default-origin-issuance",
        issuer: origin,
        companyOrigin: origin,
        resource: origin,
        apiBase: origin,
        clientId,
        companyAccount,
        consentVersion: at.consentVersion,
        user: at.user,
        sessionId,
        sessionKeyThumbprint: sessionKey.kid,
        scopes,
        accessTokenHash: tokenHash(at.token!),
        dpopThumbprint: await calculateJwkThumbprint(dpop.publicKey),
        expires: at.tokenExpires!,
      });
      const apis = at.company!.document.apis!;
      const [api] = apis;
      if (origin === target && layout) {
        if (layout !== "mcp")
          apis.unshift({ ...api!, url: `${origin}/other-openapi.json` });
        const mcp = { type: "mcp", url: `${origin}/mcp`, description: "MCP" };
        apis.push(mcp);
        if (layout === "duplicate declaration") apis.push({ ...api! });
        if (layout === "unknown type") apis.push({ ...mcp, type: "other" });
        if (layout !== "unpinned" && layout !== "mcp")
          specUrls.set(
            origin,
            layout === "wrong pin"
              ? `${origin}/missing.json`
              : layout === "pin to MCP"
                ? mcp.url
                : api!.url,
          );
      }
      const specUrl = api!.url;
      const spec = {
        openapi: "3.1.0",
        info: { title: name, version: "1.0.0" },
        servers: [{ url: origin }],
        security: [{ dpop: [] }],
        components: {
          securitySchemes: { dpop: { type: "http", scheme: "DPoP" } },
        },
        paths: {
          "/api/public": { get: { operationId: "publicData" } },
          "/api/reading/{id}": {
            get: {
              operationId: "historicalReading",
              parameters: [
                {
                  in: "path",
                  name: "id",
                  required: true,
                  schema: { type: "string" },
                },
              ],
            },
          },
          [path]: {
            summary: "Tide reading",
            get: {
              operationId: operation,
              "x-poppy-scopes": [scopes],
              parameters: [],
            },
            post: { operationId: "reportReading" },
          },
        },
      };
      if (origin === target) changeSpec?.(spec);
      contracts.set(
        origin,
        apiContract(
          origin === target && layout === "wrong contract"
            ? apis[0]!.url
            : specUrl,
          spec,
        ),
      );
      for (const { type, url } of apis)
        if (type === "openapi")
          sources.set(url, { json: JSON.stringify(spec) });
      sources.set(origin + path, {
        account: companyAccount,
        json: JSON.stringify({ ...reading, height: 99 }),
      });
      return at;
    }),
  );
  await saveRun(visitor, initial);
  const held = await acquireRun(visitor, initial.id);
  if (!held || held === "busy") throw Error("Expected to hold the run");
  const run = held.run;
  const [at, other] = run.connections;
  const specUrl = specUrls.get(target) ?? at!.company!.document.apis![0]!.url;
  const choices = new Map(
    [target, alternative].map((origin) => {
      const workspace = new NativeWorkspace("direct");
      const selection = workspace.select(held, origin);
      const aside = takeAside(
        workspace.aside(null, operation, asked, contracts.get(origin)!),
      )!;
      return [origin, { selection, aside }];
    }),
  );
  const turn: HeldTurn = {
    scope: {
      run,
      parts: [],
      stage: "",
      knewLost: false,
      trace: [],
      did: { changed: false, kept: 0 },
    },
    conversation: run,
    catalog: [],
    provider: "demo",
    modelConfig: { apiKey: undefined, model: undefined },
    message: asked,
    asked,
    typed: asked,
    also: [],
  };
  // Entering this dispatcher is not a send. Only a successful final guard
  // lets the mock record a send or supply a reading.
  const sent = vi.fn<(_url: string) => typeof reading>(() => reading);
  const dispatch = vi.fn<SignedRehearsal["dispatch"]>(
    async (url, _init, beforeSend) => {
      beforeSend();
      return sent(url);
    },
  );
  const signed: SignedRehearsal = {
    specUrls,
    prepare: prepareSyntheticGrant(issuance, operator),
    dispatch,
    measures: new Map(
      [target, alternative].map((origin) => [
        origin,
        { field: "height", unit: "m" },
      ]),
    ),
    signal: new AbortController().signal,
  };
  const fixtures = unsigned ? sources : Object.assign(sources, { signed });
  const get = vi.spyOn(fixtures, "get");
  const frame = serviceReadFrame(
    turn,
    held,
    { kind: "serviceRead", window: undefined, choices },
    fixtures,
  );
  const listed = (await frame.metadata.list_services.execute({})) as {
    services: Array<{ name: string; operation: string; ref: string }>;
  };
  expect(listed.services).toMatchObject([
    { name: "Tides", operation, ref: expect.any(String) },
    { name: "Harbor", operation, ref: expect.any(String) },
  ]);
  expect(
    await frame.metadata.read_service!.execute({
      ref: listed.services[0]!.ref,
    }),
  ).toEqual({ staged: true });
  frame.close();
  const history = structuredClone(run.history);
  const transcript = structuredClone(run.transcript);
  return {
    backend,
    key: `run:${held.id}`,
    held,
    at: at!,
    other: other!,
    frame,
    history,
    transcript,
    specUrl,
    get,
    dispatch,
    sent,
    issuance,
  };
}

type Staged = Awaited<ReturnType<typeof stagedRead>>;

function expectNoRead(staged: Staged, answer: string | undefined) {
  expect.soft(answer).toBeUndefined();
  expect.soft(staged.held.run.history).toEqual(staged.history);
  expect.soft(staged.held.run.transcript).toEqual(staged.transcript);
  expect.soft(staged.get).toHaveBeenCalledExactlyOnceWith(staged.specUrl);
}

it("checkpoints and records just the selected signed reading", async () => {
  const s = await stagedRead();
  const version = s.held.version;
  await expect(s.frame.answer()).resolves.toContain("height: 4 m");
  expect(s.get).toHaveBeenCalledExactlyOnceWith(s.specUrl);
  expect(s.dispatch).toHaveBeenCalledExactlyOnceWith(
    target + path,
    expect.objectContaining({ method: "GET" }),
    expect.any(Function),
  );
  expect(s.sent).toHaveBeenCalledExactlyOnceWith(target + path);
  expect(s.held.version).toBe(version + 1);
  expect(s.held.run.history.at(-1)).toMatchObject({
    role: "assistant",
    company: target,
    nativeReadEvidence: { reads: [{ origin: target, values: [4] }] },
  });
});

it.each(["missing", "rejected"])(
  "does not checkpoint or fall back for a %s target grant",
  async (kind) => {
    const s = await stagedRead();
    if (kind === "missing") s.issuance.delete(target);
    else
      s.issuance.set(target, {
        ...s.issuance.get(target)!,
        accessTokenHash: tokenHash("wrong-token"),
      });
    const put = vi.spyOn(s.backend, "put");
    expectNoRead(s, await s.frame.answer());
    expect(put).not.toHaveBeenCalled();
    expect(s.dispatch).not.toHaveBeenCalled();
  },
);

it("does not enter dispatch when a same-lock writer defeats the checkpoint CAS", async () => {
  const s = await stagedRead();
  const stored = (await s.backend.get(visitor, s.key))!;
  const put = vi.fn<typeof s.backend.put>(async (...args) => {
    await s.backend.put(visitor, s.key, stored.value, stored.version);
    return s.backend.put(...args);
  });
  configureBackend({ ...s.backend, put });
  expectNoRead(s, await s.frame.answer());
  expect(put).toHaveBeenCalledOnce();
  await expect(put.mock.results[0]!.value).resolves.toBe(false);
  expect(await s.backend.get(visitor, s.key)).toEqual({
    ...stored,
    version: stored.version + 1,
  });
  expect(s.held.version).toBe(stored.version);
  expect(s.dispatch).not.toHaveBeenCalled();
});

it("does not enter dispatch after a reset before storage authorization", async () => {
  const s = await stagedRead();
  const version = s.held.version;
  expect(await resetDemo(visitor)).toBe(true);
  expectNoRead(s, await s.frame.answer());
  expect(s.held.version).toBe(version);
  expect(s.dispatch).not.toHaveBeenCalled();
});

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

it("vetoes send and recording when reset wins after storage authorization but before send", async () => {
  const s = await stagedRead();
  const version = s.held.version;
  const entered = deferred();
  const release = deferred();
  s.dispatch.mockImplementationOnce(async (url, _init, beforeSend) => {
    entered.resolve();
    await release.promise;
    beforeSend();
    return s.sent(url);
  });
  const pending = s.frame.answer();
  try {
    expect(
      await Promise.race([
        entered.promise.then(() => "entered"),
        pending.then(() => "finished"),
      ]),
    ).toBe("entered");
    expect(s.held.version).toBe(version + 1);
    expect(await s.backend.get(visitor, s.key)).toMatchObject({
      version: version + 1,
    });
    expect(await resetDemo(visitor)).toBe(true);
  } finally {
    release.resolve();
  }
  expectNoRead(s, await pending);
  expect.soft(s.sent).not.toHaveBeenCalled();
  // Persistence rejecting the stale holder is not the same as vetoing send.
  await expect(saveRun(visitor, s.held)).rejects.toMatchObject({
    reason: "conflict",
  });
});

it.each([
  ["scope loss", "beforeSend"],
  ["grant replacement", "beforeSend"],
  ["scope loss", "after read"],
  ["grant replacement", "after read"],
] as const)("drops %s at %s without falling back", async (kind, timing) => {
  const s = await stagedRead();
  const change = vi.fn(() => {
    if (kind === "scope loss") signalScopeLoss(s.held.run, s.other);
    else {
      s.at.token = "replacement-access";
      s.at.defaultGrantStamp = defaultGrantStamp(s.at, target, clientId)!;
    }
  });
  s.dispatch.mockImplementationOnce(async (url, _init, beforeSend) => {
    if (timing === "beforeSend") change();
    beforeSend();
    const result = s.sent(url);
    if (timing === "after read") change();
    return result;
  });
  expectNoRead(s, await s.frame.answer());
  expect(s.dispatch).toHaveBeenCalledOnce();
  expect(change).toHaveBeenCalledOnce();
  // Still an eligible default resource, but no longer the signed grant.
  if (kind === "grant replacement")
    expect(nativeDefaultResource(s.at, target, target + path)).toBe(true);
  expect(s.sent).toHaveBeenCalledTimes(timing === "beforeSend" ? 0 : 1);
});

it.each<[string, (spec: FixtureSpec) => void]>([
  [
    "normalized",
    ({ paths }) => {
      paths[`/ignored/..${path}`] = paths[path]!;
      delete paths[path];
    },
  ],
  [
    "a different path normalizing to the selected GET",
    ({ paths }) => {
      paths[`/ignored/..${path}`] = { get: { operationId: "aliasedReading" } };
    },
  ],
  [
    "encoded",
    ({ paths }) => {
      paths["/api/%72eading"] = paths[path]!;
      delete paths[path];
    },
  ],
  [
    "unscoped",
    ({ paths }) => {
      paths[path]!.get = { operationId: operation };
    },
  ],
  [
    "not a GET",
    ({ paths }) => {
      paths[path]!.head = paths[path]!.get;
      delete paths[path]!.get;
    },
  ],
  [
    "nonexact root server",
    (spec) => {
      spec.servers = [{ url: target + "/" }];
    },
  ],
  [
    "multiple root servers",
    (spec) => {
      spec.servers.push({ url: target });
    },
  ],
  [
    "path-level server override",
    ({ paths }) => {
      paths[path]!.servers = [];
    },
  ],
  [
    "operation-level server override",
    ({ paths }) => {
      Object.assign(paths[path]!.get!, { servers: [{ url: target }] });
    },
  ],
  [
    "path reference",
    ({ paths }) => {
      paths[path]!.$ref = "#/components/pathItems/reading";
    },
  ],
  [
    "operation reference",
    ({ paths }) => {
      Object.assign(paths[path]!.get!, { $ref: "#/components/getReading" });
    },
  ],
  [
    "declared parameter even if the tool hides it",
    ({ paths }) => {
      Object.assign(paths[path]!.get!, {
        parameters: [{ in: "header", name: "Poppy-Version" }],
      });
    },
  ],
  [
    "duplicate ID on another method at the same path",
    ({ paths }) => {
      paths[path]!.post = { operationId: operation };
    },
  ],
  [
    "duplicate ID beyond the tool generator's 64-path limit",
    ({ paths }) => {
      for (let i = 0; i < 64; i++) paths[`/other${i}`] = {};
      paths["/duplicate"] = { head: { operationId: operation } };
    },
  ],
  [
    "duplicate of an unrelated ID",
    ({ paths }) => {
      paths["/duplicate"] = { put: { operationId: "publicData" } };
    },
  ],
])(
  "does not checkpoint, dispatch or fall back for a contract with %s",
  async (_, changeSpec) => {
    const s = await stagedRead({ changeSpec });
    const version = s.held.version;
    expectNoRead(s, await s.frame.answer());
    expect(s.held.version).toBe(version);
    expect(s.dispatch).not.toHaveBeenCalled();
  },
);

it.each(["mcp", "pinned"] as const)(
  "uses only the signed OpenAPI URL with %s discovery",
  async (layout) => {
    const s = await stagedRead({ layout });
    await expect(s.frame.answer()).resolves.toContain("height: 4 m");
    expect(s.get).toHaveBeenCalledExactlyOnceWith(s.specUrl);
    expect(s.sent).toHaveBeenCalledExactlyOnceWith(target + path);
  },
);

it.each([
  "unpinned",
  "wrong pin",
  "pin to MCP",
  "duplicate declaration",
  "unknown type",
] as const)(
  "does not pick a fallback API or source with %s discovery",
  async (layout) => {
    const s = await stagedRead({ layout });
    const version = s.held.version;
    await expect(s.frame.answer()).resolves.toBeUndefined();
    expect(s.held.version).toBe(version);
    expect(s.get).not.toHaveBeenCalled();
    expect(s.dispatch).not.toHaveBeenCalled();
  },
);

it("does not fall back when the pinned URL disagrees with the ticket", async () => {
  const s = await stagedRead({ layout: "wrong contract" });
  const version = s.held.version;
  expectNoRead(s, await s.frame.answer());
  expect(s.held.version).toBe(version);
  expect(s.dispatch).not.toHaveBeenCalled();
});

it("does not widen unsigned reads to OpenAPI alongside MCP", async () => {
  const s = await stagedRead({ layout: "mcp", unsigned: true });
  await expect(s.frame.answer()).resolves.toBeUndefined();
  expect(s.get).not.toHaveBeenCalled();
  expect(s.dispatch).not.toHaveBeenCalled();
});

it.each([
  { height: 4, unit: "km" },
  { depth: 4, unit: "m" },
])("does not record a different measure: %o", async (result) => {
  const s = await stagedRead();
  s.dispatch.mockImplementationOnce(async (url, _init, beforeSend) => {
    beforeSend();
    s.sent(url);
    return result;
  });
  expectNoRead(s, await s.frame.answer());
  expect(s.sent).toHaveBeenCalledOnce();
});

it("rechecks the grant after transport returns, before recording", async () => {
  const s = await stagedRead();
  const original = evidence.observation;
  const observe = vi
    .spyOn(evidence, "observation")
    .mockImplementationOnce((tool, output) => {
      const result = original(tool, output);
      queueMicrotask(() => {
        delete s.at.sessionKey;
      });
      return result;
    });
  expectNoRead(s, await s.frame.answer());
  expect(observe).toHaveBeenCalled();
  expect(s.sent).toHaveBeenCalledOnce();
});

it("retires a stalled dispatcher on reset even when it ignores cancellation", async () => {
  const s = await stagedRead();
  const entered = deferred();
  s.dispatch.mockImplementationOnce(() => {
    entered.resolve();
    return new Promise<never>(() => {});
  });
  const pending = s.frame.answer();
  await entered.promise;
  expect(await resetDemo(visitor)).toBe(true);
  expectNoRead(s, await pending);
  expect(s.dispatch.mock.calls[0]![2]).toThrow();
  expect(s.sent).not.toHaveBeenCalled();
});

it("drops a signed response over the byte limit before observation", async () => {
  const s = await stagedRead();
  const observe = vi.spyOn(evidence, "observation");
  s.dispatch.mockImplementationOnce(async (url, _init, beforeSend) => {
    beforeSend();
    return { ...s.sent(url), detail: "é".repeat(8_001) };
  });
  expectNoRead(s, await s.frame.answer());
  expect(s.sent).toHaveBeenCalledExactlyOnceWith(target + path);
  expect(observe).toHaveBeenCalledExactlyOnceWith(operation, undefined);
});
