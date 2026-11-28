/**
 * A Company proposes a change while every proposal Iris keeps for it is an
 * approval already sent whose outcome is unknown (Operations v3 §7): none
 * of those may be forgotten, so the new one can't be kept for the User's
 * approval. The real chat route and runtime; only the network and the
 * model are replaced, and the model is a script that calls the tool.
 */
import { beforeEach, expect, it, vi } from "vitest";
const transport = vi.hoisted(() =>
  vi.fn<(url: string, init?: RequestInit) => Promise<unknown>>(),
);
const discover = vi.hoisted(() => vi.fn());
const model = vi.hoisted(() => vi.fn());
vi.mock("@poppy-lab/pap-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@poppy-lab/pap-client")>()),
  protocolRequest: transport,
  discoverCompany: discover,
}));
vi.mock("@poppy-lab/llm-adapters/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@poppy-lab/llm-adapters/server")>()),
  runModel: model,
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      name.includes("visitor") ? { value: "p".repeat(43) } : undefined,
    set: vi.fn(),
  }),
}));
vi.mock("@poppy-lab/pap-agent/deployment", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@poppy-lab/pap-agent/deployment")>()),
  serving: () => true,
  publicMode: () => false,
  isAccountCompany: () => true,
  proposalsAllowed: () => true,
}));
import { createIdentity, ProtocolError } from "@poppy-lab/pap-client";
import { connected, discovered } from "@poppy-lab/pap-agent/testing";
import { readConversation, seedRun } from "@poppy-lab/pap-agent/runs";
import type { Operation, Run } from "@poppy-lab/pap-agent/runtime";
import { POST } from "./route";

const shop = "https://shop.papsandbox.com";
const api = {
  servers: [{ url: shop }],
  paths: {
    "/api/account/basket/items": {
      post: {
        operationId: "add_to_basket",
        "x-poppy-proposal": true,
        "x-poppy-scopes": ["poppy:read", "poppy:write"],
        responses: { "403": { description: "approval_required" } },
        requestBody: {
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: { product: { type: "string" } },
                required: ["product"],
              },
            },
          },
        },
      },
    },
  },
};
type Tools = Record<
  string,
  { execute: (input?: Record<string, unknown>) => Promise<unknown> }
>;
const expires = () => new Date(Date.now() + 600000).toISOString();
/** An approval sent for each of twenty changes, with no word back. */
const unknownOutcomes = () =>
  Object.fromEntries(
    Array.from({ length: 20 }, (_, i): [string, Operation] => [
      `op_sent_${i}`,
      {
        operation_id: `op_sent_${i}`,
        revision: "r1",
        terms: { total_cents: 100 + i, currency: "USD" },
        expires_at: expires(),
        state: "uncertain",
        approval: { approver: "user", approved_at: 1, reference: `a${i}` },
        request: { url: `${shop}/api/account/basket/items`, body: {} },
      },
    ]),
  );

const id = "run_proposals_full_0001";
let visitor = "";
beforeEach(async () => {
  const run: Run = {
    protocol: "1.0",
    visitor: "",
    expires: Date.now() + 3600000,
    calls: 0,
    busy: false,
    history: [],
    connections: [connected(shop, "Juniper Market", "poppy:read poppy:write")],
  };
  run.connections[0]!.dpop = (await createIdentity()).privateKey;
  run.connections[0]!.operations = unknownOutcomes();
  visitor = await seedRun("p".repeat(43), id, run);
  transport.mockReset().mockImplementation(async (url) => {
    const path = new URL(url).pathname;
    if (path === "/poppy/openapi.json") return api;
    if (path === "/api/account/basket/items")
      throw new ProtocolError(403, "approval_required", undefined, undefined, {
        operation_id: "op_oranges",
        revision: "r1",
        summary: "Add a bag of oranges to the basket",
        terms: { total_cents: 450, currency: "USD" },
        expires_at: expires(),
      });
    return { ok: true };
  });
  discover
    .mockReset()
    .mockImplementation(async () => discovered(shop, "Juniper Market"));
  model.mockReset().mockImplementation(async (_p, _m, tools: Tools) => {
    await tools.add_to_basket!.execute({ product: "oranges" });
    return "Juniper Market tiene lista la bolsa de naranjas.";
  });
});

it("refuses the new proposal in the User's language, and forgets none of the approvals out", async () => {
  const response = await POST(
    new Request("http://localhost:3000/api/chat", {
      method: "POST",
      headers: {
        Origin: "http://localhost:3000",
        "Content-Type": "application/json",
        "X-Poppy-Conversation": id,
      },
      body: JSON.stringify({
        provider: "anthropic",
        apiKey: "key",
        url: shop,
        companies: true,
        message: "añade una bolsa de naranjas a la cesta, por favor",
      }),
    }),
  );
  expect(response.status).toBe(409);
  const answer = (await response.json()) as { code?: string; error?: string };
  expect(answer.code).toBe("proposals_full");
  // Iris's own words, never the model's "it's ready".
  expect(answer.error).toBe(
    "Juniper Market ha ofrecido un cambio nuevo, pero aún no puedo guardarlo para que lo apruebes: todas las propuestas que guardo allí son aprobaciones ya enviadas cuyo resultado no se sabe. No se ha hecho nada. Reintenta esas aprobaciones, o mira los registros de Juniper Market, y vuelve a pedirlo.",
  );
  const stored = await readConversation(visitor, id);
  expect(stored?.busy).toBe(false);
  const kept = stored!.connections[0]!.operations!;
  expect(Object.keys(kept).sort()).toEqual(
    Object.keys(unknownOutcomes()).sort(),
  );
  expect(Object.values(kept).every((op) => op.state === "uncertain")).toBe(
    true,
  );
});
