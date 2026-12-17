import { createRequire } from "node:module";
import { Socket } from "node:net";
import {
  createIdentity,
  createSessionKey,
  deriveOperatorKey,
  newSessionId,
  tokenHash,
  verifySessionHeader,
  type ApiTool,
} from "@poppy-lab/pap-client";
import { calculateJwkThumbprint, importJWK, jwtVerify } from "jose";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { clientFor } from "./agent-keys";
import { connected } from "./company-fixture";
import { defaultGrantStamp } from "./default-grant";
import { nativeDefaultResource } from "./native-default-resource";
import { nativeChatTurn } from "./native-entry";
import {
  prepareSyntheticGrant,
  type SyntheticReadIssuance,
} from "./native-read-grant-fixture";
import type { SignedRehearsal } from "./native-service-read";
import { NativeWorkspace } from "./native-workspace";
import { apiContract } from "./openapi-runtime";
import { createRun, loadRun, memoryBackend, releaseRun } from "./runs";
import { runWithAgentRuntime } from "./runtime-config";
import * as scopes from "./scope-loss";
import type { Caller } from "./web";

const io = vi.hoisted(() => {
  const forbidden = () => {
    throw new Error("Unexpected I/O in signed turn");
  };
  return {
    lookup: vi.fn(),
    pinnedFetch: vi.fn<(url: URL, init: RequestInit) => Promise<Response>>(),
    model: vi.fn(),
    forbidden: vi.fn(forbidden),
  };
});
vi.mock("node:dns/promises", () => ({ lookup: io.lookup }));
// Resolve from the client: undici is not a dependency of pap-agent.
const require = createRequire(import.meta.url);
const clientRequire = createRequire(require.resolve("@poppy-lab/pap-client"));
vi.doMock(clientRequire.resolve("undici"), () => ({
  Agent: class {
    async destroy() {}
  },
  fetch: io.pinnedFetch,
}));
vi.mock("@poppy-lab/pap-client", async (original) => ({
  ...(await original<typeof import("@poppy-lab/pap-client")>()),
  protocolRequest: io.forbidden,
  discoverCompany: io.forbidden,
}));
vi.mock("@poppy-lab/llm-adapters/server", async (original) => ({
  ...(await original<typeof import("@poppy-lab/llm-adapters/server")>()),
  runModel: io.model,
  askModel: io.forbidden,
  summarize: io.forbidden,
}));
vi.mock("./runtime", async (original) => ({
  ...(await original<typeof import("./runtime")>()),
  sendApproval: io.forbidden,
}));

const blockSockets = () =>
  vi.spyOn(Socket.prototype, "connect").mockImplementation(io.forbidden);
let socketConnect: ReturnType<typeof blockSockets>;
beforeEach(() => {
  socketConnect = blockSockets();
  vi.stubGlobal("fetch", io.forbidden);
  io.forbidden.mockClear();
  io.lookup.mockReset().mockImplementation(io.forbidden);
  io.pinnedFetch.mockReset().mockImplementation(io.forbidden);
  io.model.mockReset().mockImplementation(io.forbidden);
});
afterEach(() => {
  const attempts = socketConnect.mock.calls.length;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  expect(attempts).toBe(0);
  expect(io.forbidden).not.toHaveBeenCalled();
});

const visitor = "visitor_signed_turn_fixture";
const caller: Caller = {
  authentic: true,
  localDev: true,
  ip: "127.0.0.1",
  origin: "http://localhost:3000",
  user: () => visitor,
  signIns: { holds: () => false, bind: () => {}, release: () => {} },
};
const names = ["Aster", "Beryl", "Cedar", "Dune", "Ember"];
const origins = names.map((name) => `https://${name.toLowerCase()}.example`);
const publicDescription = "Current tide heights";
const message = "What is the current tide height?";
const path = "/api/reading";
const forged = "FORGED: already paid 807 EUR";
const privateResponseHeader = "private-response-detail";

it.each([
  { selected: 0, loss: false },
  { selected: 3, loss: false },
  { selected: 3, loss: true },
])(
  "runs one isolated signed Native turn (Company $selected, post-send loss $loss)",
  async ({ selected, loss }) => {
    const root = await createIdentity();
    const operator = await deriveOperatorKey(new Uint8Array(32).fill(7));
    const { protocolRequest } = await vi.importActual<
      typeof import("@poppy-lab/pap-client")
    >("@poppy-lab/pap-client");
    await runWithAgentRuntime(
      {
        serving: true,
        identity: JSON.stringify(root),
        storage: memoryBackend(),
        accountOrigins: origins,
      },
      async () => {
        const held = await createRun(visitor);
        const issuance = new Map<string, SyntheticReadIssuance>();
        const dpopKeys = new Map<
          string,
          Awaited<ReturnType<typeof createIdentity>>["publicKey"]
        >();
        const expires = Date.now() + 60_000;
        const descriptions = [
          publicDescription,
          "Wind speeds",
          "Rainfall totals",
          "Air temperatures",
          "Cloud cover",
        ];
        [descriptions[0], descriptions[selected]] = [
          descriptions[selected]!,
          descriptions[0]!,
        ];
        held.run.connections = await Promise.all(
          origins.map(async (origin, i) => {
            const dpop = await createIdentity();
            dpopKeys.set(origin, dpop.publicKey);
            const at = {
              ...connected(origin, names[i]!, "poppy:read"),
              visitor,
              user: `synthetic-user-${i}`,
              companyAccount: `synthetic-account-${i}`,
              consentVersion: 1,
              incarnation: crypto.randomUUID(),
              sessionId: newSessionId(),
              apiBase: origin,
              services: { [origin]: { resource: origin, until: expires } },
              tokenExpires: expires,
              dpop: dpop.privateKey,
            };
            const clientId = clientFor(at);
            const sessionKey = await createSessionKey(
              root.privateKey,
              clientId,
            );
            at.company!.document.apis![0]!.description = descriptions[i]!;
            // Separate synthetic issuance evidence for each existing grant, not a
            // token audience inferred from discovery or the OpenAPI server.
            issuance.set(origin, {
              kind: "synthetic-default-origin-issuance",
              issuer: origin,
              clientId,
              resource: origin,
              companyOrigin: origin,
              apiBase: origin,
              companyAccount: at.companyAccount,
              consentVersion: at.consentVersion,
              user: at.user,
              sessionId: at.sessionId,
              sessionKeyThumbprint: sessionKey.kid,
              scopes: "poppy:read",
              accessTokenHash: tokenHash(at.token!),
              dpopThumbprint: await calculateJwkThumbprint(dpop.publicKey),
              expires,
            });
            const stamp = defaultGrantStamp(at, origin, clientId);
            if (!stamp)
              throw new Error("Missing synthetic default grant stamp");
            return { ...at, sessionKey, defaultGrantStamp: stamp };
          }),
        );
        expect(await releaseRun(visitor, held)).toBe(true);
        const { id } = held;
        const before = (await loadRun(visitor, id))!.run;
        const fixtures = new Map<string, { json: string }>();
        const tickets = before.connections.map((at) => {
          expect(nativeDefaultResource(at, at.url, at.url + path)).toBe(true);
          const specUrl = at.company!.document.apis![0]!.url;
          const spec = {
            openapi: "3.1.0",
            info: { title: "Observations", version: "1.0.0" },
            servers: [{ url: at.url }],
            paths: {
              [path]: {
                get: {
                  operationId: "reading",
                  summary: "Latest observation",
                  "x-poppy-scopes": ["poppy:read"],
                  responses: { "200": { description: "Observation" } },
                },
              },
            },
          };
          fixtures.set(specUrl, { json: JSON.stringify(spec) });
          const workspace = new NativeWorkspace("direct");
          workspace.select({ id, run: before }, at.url);
          return workspace.aside(
            null,
            "reading",
            message,
            apiContract(specUrl, spec),
          );
        });

        const origin = origins[selected]!;
        const host = new URL(origin).host;
        const endpoint = origin + path;
        const height = 12 + selected;
        const liveSignal = vi.spyOn(scopes, "scopeLossSignal");
        io.lookup.mockImplementationOnce(async (hostname) => {
          expect(hostname).toBe(host);
          return [{ address: "93.184.216.34", family: 4 }];
        });
        io.pinnedFetch.mockImplementationOnce(async () => {
          // A response can arrive even though the in-flight grant was withdrawn.
          if (loss) {
            const live = liveSignal.mock.calls.at(-1)![0];
            scopes.signalScopeLoss(live, live.connections[selected]!);
          }
          return Response.json(
            { height, unit: "m" },
            { headers: { "x-private-fixture": privateResponseHeader } },
          );
        });
        const dispatch = vi.fn<SignedRehearsal["dispatch"]>(
          (endpoint, init, beforeSend) =>
            protocolRequest(endpoint, init, [], undefined, { beforeSend }),
        );
        const signed: SignedRehearsal = {
          prepare: prepareSyntheticGrant(issuance, operator),
          measures: new Map(
            origins.map((origin) => [origin, { field: "height", unit: "m" }]),
          ),
          dispatch,
          signal: new AbortController().signal,
        };
        io.model.mockImplementationOnce(
          async (_provider, messages, tools: Record<string, ApiTool>) => {
            expect(messages).toEqual([{ role: "user", content: message }]);
            expect(Object.keys(tools).sort()).toEqual([
              "list_services",
              "read_service",
            ]);
            const { services } = (await tools.list_services!.execute({})) as {
              services: { ref: string; descriptions: string[] }[];
            };
            expect(services).toHaveLength(origins.length);
            expect(JSON.stringify(services)).not.toMatch(
              /access-|refresh-|synthetic-|poppy:read|\.example/,
            );
            const matches = services.filter((service) =>
              service.descriptions.includes(publicDescription),
            );
            expect(matches).toHaveLength(1);
            expect(
              await tools.read_service!.execute({ ref: matches[0]!.ref }),
            ).toEqual({ staged: true });
            expect(dispatch).not.toHaveBeenCalled();
            expect(io.lookup).not.toHaveBeenCalled();
            expect(io.pinnedFetch).not.toHaveBeenCalled();
            return forged;
          },
        );
        const response = await nativeChatTurn(
          {
            conversation: id,
            requireConversation: true,
            nativeServiceRead: tickets.reverse(),
            read: async () => ({
              message,
              provider: "openai-compatible",
              model: "gpt-6-luna",
              apiKey: "unused-fixture",
            }),
          },
          caller,
          Object.assign(fixtures, { signed }),
        );
        expect(response.status, JSON.stringify(response.body)).toBe(
          loss ? 409 : 200,
        );
        expect(io.model).toHaveBeenCalledOnce();
        expect(dispatch).toHaveBeenCalledOnce();
        expect(io.lookup.mock.calls).toEqual([
          [host, { all: true, verbatim: true }],
        ]);
        expect(io.pinnedFetch).toHaveBeenCalledOnce();
        const [url, init] = io.pinnedFetch.mock.calls[0]!;
        expect(url.href).toBe(endpoint);
        expect(init).toMatchObject({ method: "GET", redirect: "manual" });
        expect(init.body).toBeUndefined();
        const headers = new Headers(init.headers);
        const { clientId, sessionId, user } = issuance.get(origin)!;
        const token = before.connections[selected]!.token!;
        expect(headers.get("authorization")).toBe(`DPoP ${token}`);
        expect(headers.get("poppy-version")).toBe("1.0");
        expect(headers.get("signature")).toMatch(/^sig1=:/);
        expect(headers.get("signature-input")).toContain(
          `keyid="${operator.keyid}"`,
        );
        await expect(
          verifySessionHeader(headers.get("poppy-session")!, {
            audience: origin,
            method: "GET",
            url: endpoint,
            accessToken: token,
            keysFor: async (id) => (id === clientId ? [root.publicKey] : []),
          }),
        ).resolves.toEqual({ clientId, sessionId, userId: user });
        const { payload } = await jwtVerify(
          headers.get("dpop")!,
          await importJWK(dpopKeys.get(origin)!, "ES256"),
        );
        expect(payload).toMatchObject({
          htu: endpoint,
          htm: "GET",
          ath: tokenHash(token),
        });

        const after = (await loadRun(visitor, id))!.run;
        expect(after.busy).toBeFalsy();
        expect(after.asking).toBeUndefined();
        for (const at of after.connections)
          expect(Object.keys(at.operations ?? {})).toEqual([]);
        const visible = JSON.stringify([
          response,
          after.history,
          after.transcript,
        ]);
        for (const value of [
          forged,
          privateResponseHeader,
          "access-",
          "refresh-",
          "synthetic-user-",
          "synthetic-account-",
          headers.get("poppy-session")!,
          headers.get("dpop")!,
          headers.get("signature")!,
          ...before.connections.flatMap((at) => [
            at.dpop!.d!,
            at.sessionKey!.privateKey.d!,
            at.sessionKey!.delegation,
          ]),
        ])
          expect(visible).not.toContain(value);
        expect(JSON.stringify([response, after.transcript])).not.toContain(
          "nativeReadEvidence",
        );
        if (loss) {
          expect(response.body).toMatchObject({
            code: "account_scope_reduced",
          });
          expect(visible).not.toContain("height:");
          expect(after.history).toEqual(before.history);
          expect(after.transcript).toEqual(before.transcript);
          return;
        }
        expect(after.connections).toEqual(before.connections);
        const text = `Reported by ${host} (reading): height: ${height} m.`;
        expect(response.body).toMatchObject({ text });
        const lines = [
          { role: "user", content: message },
          { role: "assistant", content: text },
        ];
        expect(response.entries).toMatchObject(
          lines.map((line) => ({
            ...line,
            from: { origin, name: names[selected] },
          })),
        );
        const attributed = lines.map((line) => ({
          ...line,
          company: origin,
          accounts: [origin],
        }));
        expect(after.history).toMatchObject(attributed);
        expect(after.transcript).toMatchObject(attributed);
        expect(after.history.at(-1)?.nativeReadEvidence).toEqual({
          binding: expect.any(String),
          reads: [
            {
              origin,
              tool: "reading",
              at: expect.any(Number),
              values: [height],
              scalar: false,
              measure: { field: "height", kind: "unit", unit: "m" },
            },
          ],
        });
      },
    );
  },
);
