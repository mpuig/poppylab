import { createIdentity } from "@poppy-lab/pap-client";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { discovered } from "./company-fixture";
import { defaultGrantStamp, matchesDefaultGrant } from "./default-grant";
import { nativeDefaultResource } from "./native-default-resource";
import { nativeReadDiscovery } from "./native-discovery";
import {
  acquireRun,
  configureBackend,
  createRun,
  memoryBackend,
  saveRun,
} from "./runs";
import type { Connection } from "./run-types";

const origin = "https://tides.example";
const target = `${origin}/api/account/orders`;
const agent = "https://agent.example";
const now = 1_800_000_000_000;
let key: Awaited<ReturnType<typeof createIdentity>>["privateKey"];
const fetchMock = vi.fn(() => {
  throw Error("Unexpected network request");
});

beforeAll(async () => {
  key = (await createIdentity()).privateKey;
});
beforeEach(() => {
  vi.spyOn(Date, "now").mockReturnValue(now);
  vi.stubEnv("AGENT_PUBLIC_ORIGIN", agent);
  vi.stubEnv("POPPY_PUBLIC", "true");
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  expect(fetchMock).not.toHaveBeenCalled();
});

function connection(expires = now + 60_000) {
  const company = discovered(origin, "Tides");
  company.document.apis!.push({
    type: "mcp",
    url: `${origin}/mcp`,
    description: "Separate resource for MCP tools",
  });
  company.metadata!.protected_resources!.push(`${origin}/mcp`);
  const row: Connection & { company: typeof company } = {
    company,
    url: `${origin}/welcome`,
    apiBase: origin,
    services: { [origin]: { resource: origin, until: now + 60_000 } },
    incarnation: "connection",
    user: "pap-user",
    companyAccount: "account",
    consentVersion: 1,
    token: "access-token",
    accountToken: "refresh-token",
    tokenType: "DPoP",
    tokenExpires: expires,
    scopes: "orders:read",
    dpop: key,
  };
  const stamp = defaultGrantStamp(row, origin, `${agent}/agent/client.json`);
  if (!stamp) throw Error("Expected a stamped synthetic grant");
  row.defaultGrantStamp = stamp;
  expect(matchesDefaultGrant(row)).toBe(true);
  return row;
}

type Row = ReturnType<typeof connection>;

it("keeps a selected resource current across its own checkpoint only", async () => {
  const visitor = "resource-visitor";
  configureBackend(memoryBackend());
  try {
    const initial = await createRun(visitor, origin);
    Object.assign(initial.run.connections[0]!, connection());
    await saveRun(visitor, initial);
    const held = await acquireRun(visitor, initial.id);
    if (!held || held === "busy") throw Error("Expected a lease");
    const row = held.run.connections[0]!;
    const frame = nativeReadDiscovery(held, new Map([[origin, "orders"]]));
    const list = (await frame.list.execute({})) as {
      services: { ref: string }[];
    };
    expect(frame.claim({ ref: list.services[0]!.ref })).toBe(origin);
    expect(await frame.checkpoint()).toBe(false);
    frame.close();
    expect(nativeDefaultResource(row, origin, target)).toBe(true);
    const version = held.version;
    const pending = frame.checkpoint();
    expect(await frame.checkpoint()).toBe(false);
    expect(await pending).toBe(true);
    expect(held.version).toBe(version + 1);
    expect(frame.current()).toBe(true);
    expect(nativeDefaultResource(row, origin, target)).toBe(true);
    expect(await frame.checkpoint()).toBe(false);
    held.version++;
    expect(frame.current()).toBe(false);
  } finally {
    configureBackend(memoryBackend());
  }
});

it("accepts a positively cached default root resource without touching the connection", () => {
  const row = connection();
  const before = structuredClone(row);
  expect(nativeDefaultResource(row, origin, target)).toBe(true);
  expect(row).toEqual(before);
});

it("accepts an explicitly inspected description among distinct APIs without lifting endpoint exclusions", () => {
  const row = connection();
  const apis = row.company.document.apis!;
  const [selected] = apis;
  apis.unshift({ ...selected!, url: `${origin}/other-openapi.json` });
  expect(nativeDefaultResource(row, origin, target)).toBe(false);
  expect(nativeDefaultResource(row, origin, target, selected!.url)).toBe(true);
  expect(
    nativeDefaultResource(row, origin, target, `${origin}/missing.json`),
  ).toBe(false);
  expect(nativeDefaultResource(row, origin, target, `${origin}/mcp`)).toBe(
    false,
  );
  apis[0]!.url = target;
  expect(nativeDefaultResource(row, origin, target, selected!.url)).toBe(false);
  apis.shift();
  apis.push({ ...selected! });
  expect(nativeDefaultResource(row, origin, target, selected!.url)).toBe(false);
});

it.each([
  `http://tides.example/api/account/orders`,
  `https://other.example/api/account/orders`,
  `https://user@tides.example/api/account/orders`,
  `https://TIDES.example/api/account/orders`,
  `https://tides.example:443/api/account/orders`,
  "/api/account/orders",
  `${target}?page=1`,
  `${target}?`,
  `${target}#`,
  `${target}/`,
  `${target};format=json`,
  `${origin}/api//account/orders`,
  `${origin}/api/./account/orders`,
  `${origin}/api/%61ccount/orders`,
  `${origin}/api/{order}`,
  `${origin}/`,
  `${origin}/.well-known/oauth-protected-resource`,
  `${origin}/poppy/openapi.json`,
  `${origin}/poppy/conversations`,
  `${origin}/api/OAuth/authorize`,
  `${origin}/agent/client.json`,
  `${origin}/api/operations/receipt`,
  `${origin}/site/settings`,
  `${origin}/mcp/tools`,
])(
  "rejects a nonliteral, noncanonical, foreign or reserved destination: %s",
  (url) => {
    expect(nativeDefaultResource(connection(), origin, url)).toBe(false);
  },
);

it.each([`${origin}/`, `${origin}/api`, "https://other.example"])(
  "requires the exact root-origin API base, even if %s has a fresh cache entry",
  (base) => {
    const row = connection();
    row.apiBase = base;
    row.services![base] = { resource: base, until: now + 1 };
    expect(nativeDefaultResource(row, base, target)).toBe(false);
  },
);

it.each<[string, (row: Row) => void]>([
  ["stored API base missing", (row) => delete row.apiBase],
  [
    "connection address noncanonical",
    (row) => {
      row.url = "https://TIDES.example/welcome";
    },
  ],
  [
    "foreign discovery",
    (row) => {
      row.company.discoveryUrl = "https://other.example/.well-known/poppy.json";
    },
  ],
  [
    "wrong organization domain",
    (row) => {
      row.company.document.organization.domain = "other.example";
    },
  ],
  [
    "no exact issuer resource",
    (row) => {
      row.company.metadata!.protected_resources = [`${origin}/`];
    },
  ],
  [
    "sign-in disabled",
    (row) => {
      row.company.document.auth = { disabled: true };
    },
  ],
  [
    "no OpenAPI description",
    (row) => {
      row.company.document.apis!.shift();
    },
  ],
  [
    "ambiguous OpenAPI descriptions",
    (row) => {
      row.company.document.apis!.push(row.company.document.apis![0]!);
    },
  ],
  [
    "foreign OpenAPI description",
    (row) => {
      row.company.document.apis![0]!.url = "https://other.example/openapi.json";
    },
  ],
  [
    "the OpenAPI description itself as destination",
    (row) => {
      row.company.document.apis![0]!.url = target;
    },
  ],
  ["service cache missing", (row) => delete row.services],
  [
    "inherited service cache entry",
    (row) => {
      row.services = Object.create(row.services!);
    },
  ],
  ["negative cache hit", (row) => delete row.services![origin]!.resource],
  [
    "inherited positive resource",
    (row) => {
      row.services![origin] = Object.assign(
        Object.create({ resource: origin }),
        { until: now + 1 },
      );
    },
  ],
  [
    "stale cache hit",
    (row) => {
      row.services![origin]!.until = now;
    },
  ],
  [
    "invalid cache expiry",
    (row) => {
      row.services![origin]!.until = Infinity;
    },
  ],
  [
    "nonexact cache resource",
    (row) => {
      row.services![origin]!.resource = `${origin}/`;
    },
  ],
  [
    "resource-specific cache hit",
    (row) => {
      row.services![origin]!.resource = `${origin}/api`;
    },
  ],
  [
    "resource cache under a covering service",
    (row) => {
      row.services![`${origin}/api`] = {
        resource: `${origin}/api`,
        until: now + 1,
      };
    },
  ],
  [
    "issuer advertises a covering service",
    (row) => {
      row.company.metadata!.protected_resources!.push(`${origin}/api/account`);
    },
  ],
  [
    "covering service refused signed-in access",
    (row) => {
      row.resourceTokens = {
        [`${origin}/api`]: { unavailable: true, until: now + 1 },
      };
    },
  ],
  [
    "MCP at a nonstandard covering path",
    (row) => {
      row.company.document.apis![1]!.url = `${origin}/api`;
    },
  ],
  [
    "declared conversation endpoint",
    (row) => {
      row.company.document.agent = {
        protocols: [
          { type: "poppy", endpoint: target, description: "Conversation" },
        ],
      };
    },
  ],
  [
    "extension endpoint",
    (row) => {
      row.company.document.extensions = {
        example: [{ version: "1", endpoint: `${origin}/api/account` }],
      };
    },
  ],
  [
    "account unavailable",
    (row) => {
      row.accountUnavailable = true;
    },
  ],
  ["missing grant stamp", (row) => delete row.defaultGrantStamp],
  [
    "access token changed",
    (row) => {
      row.token = "different-token";
    },
  ],
  [
    "Bearer token",
    (row) => {
      row.tokenType = "Bearer";
    },
  ],
])("fails closed with %s", (_, change) => {
  const row = connection();
  change(row);
  expect(nativeDefaultResource(row, origin, target)).toBe(false);
});

it("rejects an expired token even when its stamp still matches", () => {
  expect(nativeDefaultResource(connection(now), origin, target)).toBe(false);
});
