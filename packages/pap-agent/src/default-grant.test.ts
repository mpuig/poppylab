import { createIdentity } from "@poppy-lab/pap-client";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { readAccount } from "./account";
import { discovered } from "./company-fixture";
import { defaultGrantStamp, matchesDefaultGrant } from "./default-grant";
import type { Connection } from "./run-types";
import {
  configureBackend,
  createRun,
  memoryBackend,
  nodeBackend,
  readConversation,
  releaseRun,
  snapshotRows,
} from "./runs";
import type { Caller } from "./web";

const issuer = "https://tides.example";
const agentOrigin = "https://agent.example";
const clientId = `${agentOrigin}/agent/client.json`;
const otherIssuer = "https://other-tides.example";
const visitor = "synthetic-visitor";
const fetchMock = vi.fn(() => {
  throw new Error("Unexpected network request");
});
const caller: Caller = {
  authentic: true,
  localDev: false,
  origin: agentOrigin,
  ip: "127.0.0.1",
  user: () => visitor,
  signIns: { holds: () => false, bind: () => {}, release: () => {} },
};

let dpop: Awaited<ReturnType<typeof createIdentity>>["privateKey"];
let replacementKey: typeof dpop;
beforeAll(async () => {
  dpop = (await createIdentity()).privateKey;
  replacementKey = (await createIdentity()).privateKey;
});

beforeEach(() => {
  vi.stubEnv("AGENT_PUBLIC_ORIGIN", agentOrigin);
  vi.stubEnv("POPPY_PUBLIC", "true");
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  configureBackend(memoryBackend());
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  expect(fetchMock).not.toHaveBeenCalled();
});

const companyUrl = `${issuer}/welcome`;

function connectedGrant(incarnation = "synthetic-connection"): Connection {
  return {
    url: companyUrl,
    company: discovered(issuer, "Tides"),
    incarnation,
    user: "synthetic-pap-user",
    companyAccount: "synthetic-account",
    consentVersion: 2,
    scopes: "poppy:read poppy:write",
    tokenType: "DPoP",
    token: "synthetic-access-token",
    tokenExpires: Date.now() + 60_000,
    accountToken: "synthetic-refresh-token",
    dpop: { ...dpop },
  };
}

function stamp(c: Connection, from = issuer, client = clientId): string {
  const digest = defaultGrantStamp(c, from, client);
  expect(digest).toMatch(/^[A-Za-z0-9_-]{43}$/);
  return digest!;
}

it.each(["stamped", "legacy"])(
  "round-trips a %s grant privately without backfilling",
  async (kind) => {
    const snapshot = {
      value: [] as ReturnType<typeof snapshotRows>,
      save() {},
    };
    configureBackend(nodeBackend(snapshot));
    const held = await createRun(visitor, companyUrl);
    const c = held.run.connections[0]!;
    Object.assign(c, connectedGrant(c.incarnation));
    const digest = stamp(c);
    if (kind === "stamped") c.defaultGrantStamp = digest;
    expect(await releaseRun(visitor, held)).toBe(true);

    const value: typeof snapshot.value = JSON.parse(
      JSON.stringify(snapshot.value),
    );
    configureBackend(nodeBackend({ value, save() {} }));
    const restored = (await readConversation(visitor, held.id))?.connections[0];
    expect(restored).toBeDefined();
    expect(defaultGrantStamp(restored!, issuer, clientId)).toBe(digest);
    expect(matchesDefaultGrant(restored!)).toBe(kind === "stamped");
    if (kind === "stamped") expect(restored?.defaultGrantStamp).toBe(digest);
    else expect(restored).not.toHaveProperty("defaultGrantStamp");

    const reply = await readAccount(held.id, caller);
    expect(reply.status).toBe(200);
    expect(reply.body).toMatchObject({
      connections: [{ origin: issuer, signedIn: true }],
    });
    const serialized = JSON.stringify(reply.body);
    for (const privateValue of [
      "defaultGrantStamp",
      digest,
      c.token!,
      c.accountToken!,
      dpop.d!,
    ]) {
      expect(serialized).not.toContain(privateValue);
    }
  },
);

it.each<[string, () => Partial<Connection>]>([
  ["access token", () => ({ token: "replacement-access-token" })],
  ["refresh token", () => ({ accountToken: "replacement-refresh-token" })],
  ["account", () => ({ companyAccount: "other-account" })],
  ["user", () => ({ user: "other-user" })],
  ["consent version", () => ({ consentVersion: 3 })],
  ["scope", () => ({ scopes: "poppy:read" })],
  ["expiry", () => ({ tokenExpires: 1 })],
  ["DPoP key", () => ({ dpop: replacementKey })],
  ["incarnation", () => ({ incarnation: "reconnected" })],
])("rejects a stored stamp after changing the %s", (_, change) => {
  const c = connectedGrant();
  c.defaultGrantStamp = stamp(c);
  expect(matchesDefaultGrant(c)).toBe(true);
  const changed = { ...c, ...change() };
  expect(stamp(changed)).not.toBe(c.defaultGrantStamp);
  expect(matchesDefaultGrant(changed)).toBe(false);
});

it("rejects a mismatched issuer or client even with a complete grant", () => {
  const c = connectedGrant();
  c.defaultGrantStamp = stamp(c);
  expect(defaultGrantStamp(c, otherIssuer, clientId)).toBeUndefined();
  const otherClientId = "https://other-agent.example/agent/client.json";
  expect(defaultGrantStamp(c, issuer, otherClientId)).toBeUndefined();

  const moved = {
    ...c,
    url: otherIssuer,
    company: discovered(otherIssuer, "Other Tides"),
  };
  expect(stamp(moved, otherIssuer)).not.toBe(c.defaultGrantStamp);
  expect(matchesDefaultGrant(moved)).toBe(false);
  vi.stubEnv("AGENT_PUBLIC_ORIGIN", new URL(otherClientId).origin);
  expect(defaultGrantStamp(c, issuer, clientId)).toBeUndefined();
  expect(stamp(c, issuer, otherClientId)).not.toBe(c.defaultGrantStamp);
  expect(matchesDefaultGrant(c)).toBe(false);
});

it.each<[string, (c: Connection) => void]>([
  ["malformed URL", (c) => Object.assign(c, { url: "invalid" })],
  [
    "conflicting profile issuer",
    (c) => Object.assign(c.company!.profile, { issuer: otherIssuer }),
  ],
  [
    "conflicting metadata issuer",
    (c) => Object.assign(c.company!.metadata!, { issuer: otherIssuer }),
  ],
  [
    "conflicting company identifier",
    (c) => Object.assign(c.company!.profile, { identifier: otherIssuer }),
  ],
  [
    "no ES256 support",
    (c) =>
      Object.assign(c.company!.metadata!, {
        dpop_signing_alg_values_supported: ["RS256"],
      }),
  ],
  ["Bearer token", (c) => Object.assign(c, { tokenType: "Bearer" })],
  ["public-only DPoP key", (c) => Object.assign(c.dpop!, { d: undefined })],
  ["missing incarnation", (c) => Object.assign(c, { incarnation: undefined })],
])("fails closed with %s", (_, change) => {
  const c = connectedGrant();
  c.defaultGrantStamp = stamp(c);
  change(c);
  expect(defaultGrantStamp(c, issuer, clientId)).toBeUndefined();
  expect(matchesDefaultGrant(c)).toBe(false);
});

it("requires HTTPS even when discovery and exchange agree on the issuer", () => {
  const c = connectedGrant();
  c.defaultGrantStamp = stamp(c);
  const http = issuer.replace("https:", "http:");
  const insecure = { ...c, url: http, company: discovered(http, "Tides") };
  expect(defaultGrantStamp(insecure, http, clientId)).toBeUndefined();
  expect(matchesDefaultGrant(insecure)).toBe(false);
});

it("matches an expired predecessor so refresh can check continuity", () => {
  const c = { ...connectedGrant(), tokenExpires: Date.now() - 1 };
  c.defaultGrantStamp = stamp(c);
  expect(matchesDefaultGrant(c)).toBe(true);
});
