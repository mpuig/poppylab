/** Offline only. Real demo gateways, PKCE/DPoP grants and unmodified catalogs.
 * The selection script and the expected evidence selectors are test inputs. */
import { Socket } from "node:net";
import { calculateJwkThumbprint } from "jose";
import { afterEach, expect, it, vi } from "vitest";
import {
  createIdentity,
  deriveOperatorKey,
  discoverCompany,
  tokenHash,
  type ApiTool,
} from "@poppy-lab/pap-client";
import { setup } from "@poppy-lab/pap-company/testing";
import type {
  InitializableState,
  CompanyDefinition,
} from "@poppy-lab/pap-company";
import { nativeChatTurn } from "./native-entry";
import {
  prepareSyntheticGrant,
  type SyntheticReadIssuance,
} from "./native-read-grant-fixture";
import { defaultGrantStamp } from "./default-grant";
import { nativeDefaultResource } from "./native-default-resource";
import { NativeWorkspace } from "./native-workspace";
import { apiContract } from "./openapi-runtime";
import { createRun, loadRun, memoryBackend, releaseRun } from "./runs";
import { runWithAgentRuntime } from "./runtime-config";
import type { SignedRehearsal } from "./native-service-read";
import { juniperCompany } from "../../../apps/juniper/src/juniper";
import { lantern } from "../../../apps/lantern/src/lantern";
import { harborline } from "../../../apps/harborline/src/harborline";
import { northwind } from "../../../apps/northwind/src/northwind";
import { fernwick } from "../../../apps/fernwick/src/fernwick";

const model = vi.hoisted(() => vi.fn());
vi.mock("@poppy-lab/llm-adapters/server", async (original) => ({
  ...(await original<typeof import("@poppy-lab/llm-adapters/server")>()),
  runModel: model,
}));
vi.mock("node:dns/promises", () => ({
  lookup: async () => [{ address: "93.184.216.34", family: 4 }],
}));
const agent = "https://agent.example";
const client = `${agent}/agent/client.json`;
const visitor = "native_demo_visitor";
const demos = [
  {
    name: "juniper",
    start: () => lab("juniper", juniperCompany({ portal: true })),
    operation: "my_basket",
    path: "/api/account/basket",
    field: "total_cents",
    expected: 2350,
    message: "What is my basket total?",
  },
  {
    name: "lantern",
    start: () => lab("lantern", lantern),
    operation: "my_orders",
    path: "/api/account/orders",
    field: "total_cents",
    expected: 3700,
    message: "What is the total for my scheduled noodle order?",
    row: ["orders", "id", "ord_LNB1001"],
  },
  {
    name: "harborline",
    start: () => lab("harborline", harborline),
    operation: "accounts",
    path: "/api/account/accounts",
    field: "balance_cents",
    expected: 1284500,
    message: "What is my checking balance?",
    row: ["accounts", "id", "acc_HLB_A100"],
  },
  {
    name: "northwind",
    start: () => lab("northwind", northwind),
    operation: "upcoming_trips",
    path: "/api/account/bookings",
    field: "paid_cents",
    expected: 62000,
    message: "How much did I pay for my upcoming flight?",
    row: ["trips", "booking_reference", "NW7K2P"],
    nested: "fare",
  },
  {
    name: "fernwick",
    start: () => lab("fernwick", fernwick),
    operation: "account",
    path: "/api/account/account",
    field: "service_charge_cents",
    expected: 1150,
    message: "What is my meter service charge?",
    row: ["meters", "usage_point_id", "UP-E1"],
    consent: { "espi_meter_UP-E1": "yes" },
    rootCurrency: true,
  },
] as const;
const originOf = (name: string) => `https://${name}.example`;
function lab<S extends InitializableState<S>>(
  name: string,
  company: CompanyDefinition<S>,
) {
  return setup<S>({ isolation: "visitor" }, company, {
    origin: originOf(name),
    client,
    redirect: `${agent}/api/account/callback`,
  }).then((x) => ({ ...x, scope: company.readScope }));
}
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw Error("Expected record");
  return value as Record<string, unknown>;
}
// These fixture serializers explicitly define cents. Never derive a scale
// from an arbitrary field name, choose a first row, or retain the payload.
function project(demo: (typeof demos)[number], data: unknown) {
  const root = object(data);
  let row = root;
  if ("row" in demo) {
    const [list, key, id] = demo.row;
    const rows = root[list];
    if (!Array.isArray(rows)) throw Error("Missing collection");
    const matches = rows.filter((entry) => object(entry)[key] === id);
    if (matches.length !== 1) throw Error("Ambiguous row");
    row = object(matches[0]);
  }
  if ("nested" in demo) row = object(row[demo.nested]);
  const currency = ("rootCurrency" in demo ? root : row).currency;
  const value = row[demo.field];
  if (currency !== "USD" || !Number.isSafeInteger(value))
    throw Error("Unverified measure");
  return { [demo.field]: value, unit: "UScents" };
}

it("requires exactly one matching row, integer minor units and explicit USD", () => {
  const order = { id: "ord_LNB1001", total_cents: 3700, currency: "USD" };
  const other = { ...order, id: "another", total_cents: 8100 };
  const from = (...orders: unknown[]) => project(demos[1], { orders });
  expect(from(other, order)).toEqual({ total_cents: 3700, unit: "UScents" });
  expect(() => from(other)).toThrow();
  expect(() => from(order, order)).toThrow();
  for (const override of [
    { currency: undefined },
    { currency: "EUR" },
    { total_cents: "3700" },
    { total_cents: 37.5 },
  ])
    expect(() => from({ ...order, ...override })).toThrow();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  model.mockReset();
});
it.each(demos)(
  "reads one private $name fact from five connected gateways",
  async (selected) => {
    const forbid = vi.fn(() => {
      throw Error("Unexpected network");
    });
    vi.spyOn(Socket.prototype, "connect").mockImplementation(forbid);
    vi.stubGlobal("fetch", forbid);
    vi.setSystemTime(new Date("2027-05-01T12:00:00Z"));
    const identity = await createIdentity();
    await runWithAgentRuntime(
      {
        serving: true,
        publicOrigin: agent,
        identity: JSON.stringify(identity),
        storage: memoryBackend(),
        accountOrigins: demos.map((d) => originOf(d.name)),
      },
      async () => {
        const held = await createRun(visitor);
        const issuance = new Map<string, SyntheticReadIssuance>();
        const specUrls = new Map<string, string>();
        const fixtures = new Map<string, { json: string }>();
        const gateways = new Map<
          string,
          (url: string, init: RequestInit) => Promise<Response>
        >();
        held.run.connections = await Promise.all(
          demos.map(async (demo) => {
            const origin = originOf(demo.name);
            const x = await demo.start();
            const request = async (url: string, init?: RequestInit) => {
              if (new URL(url).origin !== origin) throw Error("Wrong gateway");
              return x.app.request(url, init);
            };
            gateways.set(origin, request);
            const company = await discoverCompany(origin, {
              fetchImpl: async (url, init) => request(String(url), init),
            });
            const specUrl = `${origin}/openapi.json`;
            specUrls.set(origin, specUrl);
            fixtures.set(specUrl, {
              json: await (await request(specUrl)).text(),
            });
            const resource = (await (
              await request(`${origin}/.well-known/oauth-protected-resource`)
            ).json()) as { resource: string };
            expect(resource.resource).toBe(origin);
            const tokens = await x.signIn(
              x.scope,
              "consent" in demo ? demo.consent : {},
            );
            if ("refused" in tokens) throw Error("Consent refused");
            expect(tokens.scope).toBe(x.scope);
            expect(tokens.token_type).toBe("DPoP");
            const expires = Date.now() + 60_000;
            const at = {
              url: origin,
              company,
              visitor,
              user: "usr_test",
              incarnation: crypto.randomUUID(),
              companyAccount: crypto.randomUUID(),
              consentVersion: 1,
              scopes: x.scope,
              token: tokens.access_token,
              accountToken: tokens.refresh_token,
              tokenType: "DPoP" as const,
              tokenExpires: expires,
              dpop: x.dpop.privateKey,
              sessionKey: x.sessionKey,
              sessionId: x.sessionId,
              apiBase: origin,
              services: {
                [origin]: { resource: resource.resource, until: expires },
              },
            };
            issuance.set(origin, {
              kind: "synthetic-default-origin-issuance",
              issuer: origin,
              clientId: client,
              resource: origin,
              companyOrigin: origin,
              apiBase: origin,
              companyAccount: at.companyAccount,
              consentVersion: 1,
              user: at.user,
              sessionId: at.sessionId,
              sessionKeyThumbprint: x.sessionKey.kid,
              scopes: x.scope,
              accessTokenHash: tokenHash(at.token),
              dpopThumbprint: await calculateJwkThumbprint(x.dpop.publicKey),
              expires,
            });
            const stamp = defaultGrantStamp(at, origin, client);
            if (!stamp) throw Error(`Missing stamp: ${origin}`);
            const row = { ...at, defaultGrantStamp: stamp };
            expect(
              nativeDefaultResource(row, origin, origin + demo.path, specUrl),
              origin,
            ).toBe(true);
            return row;
          }),
        );
        const { id } = held;
        expect(await releaseRun(visitor, held)).toBe(true);
        const run = (await loadRun(visitor, id))!.run;
        const tickets = demos.map((d) => {
          const origin = originOf(d.name);
          const url = specUrls.get(origin)!;
          const workspace = new NativeWorkspace("direct");
          workspace.select({ id, run }, origin);
          return workspace.aside(
            null,
            d.operation,
            selected.message,
            apiContract(url, JSON.parse(fixtures.get(url)!.json)),
          );
        });
        const sent: string[] = [];
        const signed: SignedRehearsal = {
          specUrls,
          prepare: prepareSyntheticGrant(
            issuance,
            await deriveOperatorKey(new Uint8Array(32).fill(7)),
          ),
          measures: new Map(
            demos.map((d) => [
              originOf(d.name),
              { field: d.field, unit: "UScents" },
            ]),
          ),
          signal: new AbortController().signal,
          dispatch: async (url, init, beforeSend) => {
            beforeSend();
            sent.push(`${init.method} ${url}`);
            const origin = new URL(url).origin;
            const response = await gateways.get(origin)!(url, init);
            const raw = await response.text();
            if (response.status !== 200 || Buffer.byteLength(raw) > 16000)
              throw Error("Bad response");
            return project(
              demos.find((d) => originOf(d.name) === origin)!,
              JSON.parse(raw),
            );
          },
        };
        model.mockImplementationOnce(
          async (_p, messages, tools: Record<string, ApiTool>) => {
            expect(messages).toEqual([
              { role: "user", content: selected.message },
            ]);
            const { services } = (await tools.list_services!.execute({})) as {
              services: { operation: string; ref: string }[];
            };
            expect(services).toHaveLength(5);
            const ref = services.find(
              (s) => s.operation === selected.operation,
            )!.ref;
            expect(await tools.read_service!.execute({ ref })).toEqual({
              staged: true,
            });
            return "Ignored";
          },
        );
        const response = await nativeChatTurn(
          {
            conversation: id,
            requireConversation: true,
            nativeServiceRead: tickets,
            read: async () => ({
              message: selected.message,
              provider: "openai-compatible",
              model: "gpt-6-luna",
              apiKey: "unused-fixture",
            }),
          },
          {
            authentic: true,
            localDev: true,
            ip: "127.0.0.1",
            origin: agent,
            user: () => visitor,
            signIns: { holds: () => false, bind: () => {}, release: () => {} },
          },
          Object.assign(fixtures, { signed }),
        );
        expect(model).toHaveBeenCalledOnce();
        const origin = originOf(selected.name);
        expect(sent).toEqual([`GET ${origin}${selected.path}`]);
        expect(response.status).toBe(200);
        expect(JSON.stringify(response.body)).toContain(
          `${selected.field}: ${selected.expected} UScents`,
        );
        const saved = (await loadRun(visitor, id))!.run;
        expect(saved.history.at(-1)).toMatchObject({
          company: origin,
          nativeReadEvidence: {
            reads: [
              {
                origin,
                tool: selected.operation,
                values: [selected.expected],
                measure: { field: selected.field, unit: "UScents" },
              },
            ],
          },
        });
        const visible = JSON.stringify([
          response.body,
          saved.history,
          saved.transcript,
        ]);
        for (const connection of run.connections) {
          expect(visible.includes(connection.token!)).toBe(false);
          expect(visible.includes(connection.accountToken!)).toBe(false);
        }
        expect(visible).not.toMatch(
          /Elena|access_token|refresh_token|service_address|account_number|passenger|recipient/,
        );
        expect(forbid).not.toHaveBeenCalled();
      },
    );
  },
);
