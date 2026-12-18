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
import { retainedEvidence } from "./native-evidence";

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
import {
  rehearseRead,
  type SignedRehearsal,
} from "./native-service-read-fixture";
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
// These trusted fixture serializers explicitly define US cents; field names
// alone do not establish the unit.
const demos = [
  {
    name: "juniper",
    start: () => lab("juniper", juniperCompany({ portal: true })),
    operation: "my_basket",
    path: "/api/account/basket",
    projection: {
      path: [],
      field: "total_cents",
      unit: "UScents",
      label: { from: "root", field: "currency", equals: "USD" },
    },
    expected: 2350,
    message: "What is my basket total?",
  },
  {
    name: "lantern",
    start: () => lab("lantern", lantern),
    operation: "my_orders",
    path: "/api/account/orders",
    projection: {
      path: ["orders", { key: "id", equals: "ord_LNB1001" }],
      field: "total_cents",
      unit: "UScents",
      label: { from: "record", field: "currency", equals: "USD" },
    },
    expected: 3700,
    message: "What is the total for my scheduled noodle order?",
  },
  {
    name: "harborline",
    start: () => lab("harborline", harborline),
    operation: "accounts",
    path: "/api/account/accounts",
    projection: {
      path: ["accounts", { key: "id", equals: "acc_HLB_A100" }],
      field: "balance_cents",
      unit: "UScents",
      label: { from: "record", field: "currency", equals: "USD" },
    },
    expected: 1284500,
    message: "What is my checking balance?",
  },
  {
    name: "northwind",
    start: () => lab("northwind", northwind),
    operation: "upcoming_trips",
    path: "/api/account/bookings",
    projection: {
      path: ["trips", { key: "booking_reference", equals: "NW7K2P" }, "fare"],
      field: "paid_cents",
      unit: "UScents",
      label: { from: "record", field: "currency", equals: "USD" },
    },
    expected: 62000,
    message: "How much did I pay for my upcoming flight?",
  },
  {
    name: "fernwick",
    start: () => lab("fernwick", fernwick),
    operation: "account",
    path: "/api/account/account",
    projection: {
      path: ["meters", { key: "usage_point_id", equals: "UP-E1" }],
      field: "service_charge_cents",
      unit: "UScents",
      label: { from: "root", field: "currency", equals: "USD" },
    },
    expected: 1150,
    message: "What is my meter service charge?",
    consent: { "espi_meter_UP-E1": "yes" },
  },
] as const;
const pairDemos = [demos[0], demos[2]] as const;
const pairMessage =
  "What are my Juniper basket total and Harborline checking balance?";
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

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  model.mockReset();
});
const cases = [
  ...demos.flatMap((selected) =>
    (["isolated", "local"] as const).map((mode) => ({
      title:
        mode === "local"
          ? `chooses one private ${selected.name} read over local calculation`
          : `reads one private ${selected.name} fact`,
      selected,
      mode,
      duplicateOrders: false,
    })),
  ),
  {
    title:
      "does not render or cache a Lantern fact when the gateway returns duplicate order IDs",
    selected: demos[1],
    mode: "isolated",
    duplicateOrders: true,
  },
  ...(["none", "during-first", "during-second"] as const).map((revocation) => ({
    title:
      revocation === "during-second"
        ? "withholds both facts when Juniper is revoked during Harborline dispatch"
        : revocation === "during-first"
          ? "withholds both facts when Harborline is revoked during Juniper dispatch"
          : "reads the host-authorized Juniper and Harborline pair only",
    selected: pairDemos[0],
    mode: "pair" as const,
    duplicateOrders: false,
    revocation,
  })),
];

it.each(cases)(
  "Signed read with five connected gateways: $title",
  async (testCase) => {
    const { selected, mode, duplicateOrders } = testCase;
    const pair = mode === "pair";
    const revocation = "revocation" in testCase ? testCase.revocation : "none";
    const message = pair ? pairMessage : selected.message;
    const expectedReads =
      pair && revocation !== "during-first" ? pairDemos : [selected];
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
        const gatewayCalls: string[] = [];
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
              gatewayCalls.push(`${init?.method ?? "GET"} ${url}`);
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
        const selections = (pair ? pairDemos : demos).map((d) => {
          const origin = originOf(d.name);
          const url = specUrls.get(origin)!;
          const workspace = new NativeWorkspace("direct");
          workspace.select({ id, run }, origin);
          return {
            workspace,
            ticket: workspace.aside(
              null,
              d.operation,
              message,
              apiContract(url, JSON.parse(fixtures.get(url)!.json)),
            ),
          };
        });
        const tickets = selections.map(({ ticket }) => ticket);
        gatewayCalls.length = 0; // Only count Company contact during the turn.
        const sent: string[] = [];
        const dispatched: unknown[] = [];
        let modelFinished = false;
        const providerProse = "Unverified prose from the selection model.";
        const signed: SignedRehearsal = {
          specUrls,
          prepare: prepareSyntheticGrant(
            issuance,
            await deriveOperatorKey(new Uint8Array(32).fill(7)),
          ),
          measures: new Map(demos.map((d) => [originOf(d.name), d.projection])),
          signal: new AbortController().signal,
          dispatch: async (url, init, beforeSend) => {
            expect(modelFinished).toBe(true);
            beforeSend();
            sent.push(`${init.method} ${url}`);
            const origin = new URL(url).origin;
            if (pair) {
              expect(init.headers).toMatchObject({
                Authorization: `DPoP ${run.connections.find((c) => c.url === origin)!.token}`,
                DPoP: expect.stringMatching(/\S/),
                Signature: expect.stringMatching(/\S/),
                "Signature-Input": expect.stringMatching(/\S/),
                "Poppy-Session": expect.stringMatching(/\S/),
              });
            }
            const response = await gateways.get(origin)!(url, init);
            const raw = await response.text();
            if (response.status !== 200 || Buffer.byteLength(raw) > 16000)
              throw Error("Bad response");
            let payload: unknown = JSON.parse(raw);
            if (duplicateOrders) {
              const { orders } = payload as { orders: unknown[] };
              if (!orders.length) throw Error("Missing Lantern orders fixture");
              payload = { orders: [...orders, ...orders] };
            }
            dispatched.push(payload);
            // The first GET has succeeded; withdraw Harborline before returning
            // the first response to the pair resolver.
            if (
              revocation === "during-first" &&
              origin === originOf(pairDemos[0].name)
            )
              selections[1]!.workspace.clear();
            if (
              revocation === "during-second" &&
              origin === originOf(pairDemos[1].name)
            )
              selections[0]!.workspace.clear();
            return payload;
          },
        };
        model.mockImplementationOnce(
          async (_p, messages, tools: Record<string, ApiTool>) => {
            expect(messages).toEqual([{ role: "user", content: message }]);
            const expectedTools = [
              "list_services",
              pair ? "read_services" : "read_service",
            ];
            if (mode === "local") expectedTools.push("calculate");
            expect(Object.keys(tools).sort()).toEqual(expectedTools.sort());
            const { services } = (await tools.list_services!.execute({})) as {
              services: { operation?: string; ref: string }[];
            };
            if (pair) {
              expect(
                services
                  .flatMap((s) =>
                    Object.hasOwn(s, "operation") ? [s.operation] : [],
                  )
                  .sort(),
              ).toEqual(pairDemos.map((d) => d.operation).sort());
              const refs = pairDemos.map(
                ({ operation }) =>
                  services.find((s) => s.operation === operation)!.ref,
              );
              expect(new Set(refs).size).toBe(2);
              expect(
                await tools.read_services!.execute({ refs: refs.reverse() }),
              ).toEqual({
                staged: true,
              });
            } else {
              expect(services).toHaveLength(5);
              const ref = services.find(
                (s) => s.operation === selected.operation,
              )!.ref;
              expect(await tools.read_service!.execute({ ref })).toEqual({
                staged: true,
              });
            }
            expect(sent).toEqual([]);
            expect(gatewayCalls).toEqual([]);
            modelFinished = true;
            return providerProse;
          },
        );
        const response = await rehearseRead(
          {
            conversation: id,
            requireConversation: true,
            nativeServiceRead: pair
              ? { mode: "pair", tickets: [tickets[0]!, tickets[1]!] }
              : mode === "local"
                ? { mode: "local", tickets }
                : tickets,
            read: async () => ({
              message,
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
        expect(sent).toEqual(
          expectedReads.map((d) => `GET ${originOf(d.name)}${d.path}`),
        );
        expect(gatewayCalls).toEqual(sent);
        expect(response.status).toBe(200);
        const { field } = selected.projection;
        const saved = (await loadRun(visitor, id))!.run;
        const visible = JSON.stringify([
          response.body,
          response.entries,
          saved.transcript,
        ]);
        const visibleAndSaved = visible + JSON.stringify(saved.history);
        expect(visibleAndSaved).not.toContain(providerProse);
        if (pair) {
          const reads = saved.history.flatMap(
            (turn) => turn.nativeReadEvidence?.reads ?? [],
          );
          if (revocation !== "none") {
            expect(reads).toEqual([]);
            for (const { expected, projection } of pairDemos) {
              expect(visibleAndSaved).not.toContain(`${projection.field}:`);
              expect(visibleAndSaved).not.toMatch(
                new RegExp(`\\b${expected}\\b`),
              );
            }
          } else {
            const answer = JSON.stringify(response.body);
            expect(reads).toHaveLength(2);
            const origins = pairDemos.map((d) => originOf(d.name));
            for (const turn of saved.history.slice(-2))
              expect(turn.accounts).toEqual(origins);
            expect(retainedEvidence(saved, saved.history)).toEqual(reads);
            for (const origin of origins) {
              const changed = structuredClone(saved);
              changed.connections.find((c) => c.url === origin)!
                .consentVersion!++;
              expect(retainedEvidence(changed, changed.history)).toEqual([]);
            }
            for (const d of pairDemos) {
              const origin = originOf(d.name);
              const { field } = d.projection;
              expect(answer).toContain(new URL(origin).host);
              expect(answer).toContain(`${field}: ${d.expected} UScents`);
              const evidence = reads.find((read) => read.origin === origin);
              expect(evidence).toMatchObject({
                tool: d.operation,
                values: [d.expected],
                measure: { field, unit: "UScents" },
              });
              const sourceRef = evidence!.sourceRef!;
              expect(sourceRef).toMatch(/^[A-Za-z0-9_-]{43}$/);
              expect(visible).not.toContain(sourceRef);
            }
            expect(visible).not.toContain("sourceRef");
          }
        } else if (duplicateOrders) {
          expect(response.body).toMatchObject({
            text: "I can’t verify that from the available information.",
          });
          expect(visibleAndSaved).not.toContain(`${field}:`);
          expect(saved.history.some((turn) => turn.nativeReadEvidence)).toBe(
            false,
          );
        } else {
          expect(JSON.stringify(response.body)).toContain(
            `${field}: ${selected.expected} UScents`,
          );
          const last = saved.history.at(-1)!;
          expect(last).toMatchObject({
            company: origin,
            nativeReadEvidence: {
              reads: [
                {
                  origin,
                  tool: selected.operation,
                  values: [selected.expected],
                  measure: { field, unit: "UScents" },
                },
              ],
            },
          });
          const sourceRef = last.nativeReadEvidence!.reads[0]!.sourceRef!;
          expect(sourceRef).toMatch(/^[A-Za-z0-9_-]{43}$/);
          expect(visible).not.toContain(sourceRef);
          expect(visible).not.toContain("sourceRef");
        }
        expect(dispatched).toHaveLength(expectedReads.length);
        for (const payload of dispatched) {
          expect(payload).toBeDefined();
          expect(visibleAndSaved).not.toContain(JSON.stringify(payload));
        }
        for (const d of pair ? pairDemos : [selected]) {
          expect(visibleAndSaved).not.toContain(
            `${JSON.stringify(d.projection.field)}:`,
          );
          for (const step of d.projection.path)
            if (typeof step !== "string")
              expect(visibleAndSaved).not.toContain(step.equals);
        }
        for (const connection of run.connections) {
          expect(visibleAndSaved.includes(connection.token!)).toBe(false);
          expect(visibleAndSaved.includes(connection.accountToken!)).toBe(
            false,
          );
        }
        expect(visibleAndSaved).not.toMatch(
          /Elena|access_token|refresh_token|service_address|account_number|passenger|recipient/,
        );
        expect(forbid).not.toHaveBeenCalled();
      },
    );
  },
);
