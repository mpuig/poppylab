// In-process Operations v3 rehearsal. Only the model and network boundary are scripted.
import { createRequire } from "node:module";
import { Socket } from "node:net";
import { afterEach, expect, it, vi } from "vitest";
import { companyProfile } from "@poppy-lab/pap-core";
import {
  createIdentity,
  discoverCompany,
  openApiTools,
  type ApiTool,
} from "@poppy-lab/pap-client";
import { setup } from "@poppy-lab/pap-company/testing";
import type {
  InitializableState,
  CompanyDefinition,
} from "@poppy-lab/pap-company";
import { juniperCompany } from "../../../apps/juniper/src/juniper";
import { lantern } from "../../../apps/lantern/src/lantern";
import { harborline } from "../../../apps/harborline/src/harborline";
import { northwind } from "../../../apps/northwind/src/northwind";
import { fernwick } from "../../../apps/fernwick/src/fernwick";
import { userFor } from "./agent-keys";
import { accountAction } from "./account";
import { nativeChatTurn } from "./native-entry";
import { NativeWorkspace } from "./native-workspace";
import { createRun, loadRun, memoryBackend, releaseRun } from "./runs";
import { runWithAgentRuntime } from "./runtime-config";

const model = vi.hoisted(() => {
  // Initialize the shared chat capacity clock before importing the engine.
  vi.setSystemTime(new Date("2026-11-01T12:00:00Z"));
  return vi.fn();
});
vi.mock("@poppy-lab/llm-adapters/server", async (original) => ({
  ...(await original<typeof import("@poppy-lab/llm-adapters/server")>()),
  runModel: model,
}));
vi.mock("node:dns/promises", () => ({
  lookup: async () => [{ address: "93.184.216.34", family: 4 }],
}));
const req = createRequire(import.meta.url);
const pinned = vi.fn<(url: URL, init: RequestInit) => Promise<Response>>();
vi.doMock(
  createRequire(req.resolve("@poppy-lab/pap-client")).resolve("undici"),
  () => ({
    Agent: class {
      async destroy() {}
    },
    fetch: pinned,
  }),
);
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  model.mockReset();
  pinned.mockReset();
});
const agent = "https://agent.example";
let clock = Date.parse("2026-11-01T12:00:00Z");
function gateway<S extends InitializableState<S>>(
  definition: CompanyDefinition<S>,
) {
  return (
    origin: string,
    identity: Awaited<ReturnType<typeof createIdentity>>,
  ) =>
    setup<S>({ isolation: "visitor" }, definition, {
      origin,
      identity,
      client: `${agent}/agent/client.json`,
      redirect: `${agent}/api/account/callback`,
    });
}
const demos = [
  {
    name: "juniper",
    start: gateway(juniperCompany({ portal: true })),
    scope: "poppy:read poppy:write",
    warm: "my_basket",
    read: "/api/account/basket",
    operation: "propose_checkout",
    path: "/api/account/checkout",
    args: { day: "Saturday" },
    terms: { total_cents: 2350 },
    result: { status: "simulated" },
    after: { items: [] },
  },
  {
    name: "harborline",
    start: gateway(harborline),
    scope: "budgets:read budgets:write",
    consent: { allow_budgets_write: "yes" },
    warm: "budgets",
    read: "/api/account/budgets",
    operation: "create_budget",
    path: "/api/account/budgets",
    args: {
      name: "Harbor trips",
      category: "travel",
      limit_cents: 90000,
      month: "2026-12",
      idempotency_key: "budget-create-01",
    },
    terms: { limit_cents: 90000 },
    result: { budget: { name: "Harbor trips" } },
    after: {
      budgets: expect.arrayContaining([
        expect.objectContaining({ name: "Harbor trips", version: 1 }),
      ]),
    },
  },
  {
    name: "northwind",
    start: gateway(northwind),
    scope: "bookings:read bookings:change",
    warm: "upcoming_trips",
    read: "/api/account/bookings",
    operation: "create_booking",
    path: "/api/account/bookings",
    args: {
      flight_id: "flt_dyn_PAU_ALD_20270810_1",
      fare: "FLEX",
      seat: "14A",
    },
    terms: { total_cents: 36900 },
    result: { booking_reference: expect.any(String) },
    after: {
      trips: expect.arrayContaining([
        expect.objectContaining({
          itinerary: expect.arrayContaining([
            expect.objectContaining({ seat: "14A" }),
          ]),
        }),
      ]),
    },
  },
  {
    name: "fernwick",
    start: gateway(fernwick),
    scope: "account:read plan:write",
    consent: { allow_plan_write: "yes", "espi_meter_UP-E1": "yes" },
    warm: "account",
    read: "/api/account/account",
    operation: "change_plan",
    path: "/api/account/plan",
    args: {
      usage_point_id: "UP-E1",
      plan: "time-of-use",
      idempotency_key: "plan-switch-001",
    },
    terms: { to_plan: "time-of-use" },
    result: { change: { to_plan: "time-of-use" } },
    after: {
      meters: expect.arrayContaining([
        expect.objectContaining({
          scheduled_change: expect.objectContaining({ plan: "time-of-use" }),
        }),
      ]),
    },
  },
  {
    name: "lantern",
    start: gateway(lantern),
    scope: "orders:read orders:write",
    warm: "my_orders",
    read: "/api/account/orders",
    operation: "change_order",
    path: "/api/account/orders/ord_LNB1001/changes",
    args: {
      order_id: "ord_LNB1001",
      slot_id: "sat-1900",
      user_counted: "unclear",
    },
    terms: { new_total_cents: 3700 },
    result: { id: "ord_LNB1001", version: 2 },
    after: {
      orders: expect.arrayContaining([
        expect.objectContaining({ id: "ord_LNB1001", version: 2 }),
      ]),
    },
  },
] as const;
it.each(demos.flatMap((demo) => [false, true].map((lost) => ({ demo, lost }))))(
  "$demo.name $demo.operation (lost acknowledgment: $lost)",
  async ({ demo, lost }) => {
    const origin = `https://${demo.name}.example`;
    const forbid = vi.fn(() => {
      throw Error("Unexpected network");
    });
    vi.spyOn(Socket.prototype, "connect").mockImplementation(forbid);
    vi.stubGlobal("fetch", forbid);
    // Request limits share a clock across independent in-memory backends.
    vi.setSystemTime((clock += 120000));
    const visitor = crypto.randomUUID();
    const identity = await createIdentity();
    await runWithAgentRuntime(
      {
        serving: true,
        publicOrigin: agent,
        identity: JSON.stringify(identity),
        storage: memoryBackend(),
        accountOrigins: [origin],
      },
      async () => {
        const x = await demo.start(origin, identity);
        const company = await discoverCompany(origin, {
          fetchImpl: async (url, init) => x.app.request(String(url), init),
        });
        const tokens = await x.signIn(
          demo.scope,
          "consent" in demo ? demo.consent : {},
        );
        if ("refused" in tokens) throw Error("Consent refused");
        expect(tokens.scope?.split(" ").sort()).toEqual(
          demo.scope.split(" ").sort(),
        );
        const held = await createRun(visitor),
          id = held.id;
        const user = await userFor(visitor, companyProfile(company).identifier);
        held.run.connections = [
          {
            url: origin,
            company,
            visitor,
            user,
            incarnation: crypto.randomUUID(),
            companyAccount: crypto.randomUUID(),
            consentVersion: 1,
            scopes: tokens.scope!,
            token: tokens.access_token,
            accountToken: tokens.refresh_token,
            tokenType: "DPoP",
            tokenExpires: Date.now() + 300000,
            dpop: x.dpop.privateKey,
            sessionKey: x.sessionKey,
            sessionId: x.sessionId,
            apiBase: origin,
            services: {
              [origin]: { resource: origin, until: Date.now() + 300000 },
            },
          },
        ];
        await releaseRun(visitor, held);
        const read = async () => {
          const response = await x.call(demo.read, {
            access: tokens.access_token,
            user,
          });
          expect(response.status).toBe(200);
          return response.json();
        };
        const before = await read();
        const posts: {
          approved: boolean;
          status: number;
          body: unknown;
          reply: unknown;
        }[] = [];
        const calls: string[] = [];
        pinned.mockImplementation(async (url, init) => {
          calls.push(`${init.method ?? "GET"} ${url.pathname}`);
          if (
            url.origin !== origin ||
            (init.method === "POST" && url.pathname !== demo.path)
          )
            throw Error("Unexpected destination");
          const response = await x.app.request(url.href, init);
          if (init.method === "POST")
            posts.push({
              approved: new Headers(init.headers).has("Poppy-Approval"),
              status: response.status,
              body: JSON.parse(String(init.body)),
              reply: await response.clone().json(),
            });
          if (lost && init.method === "POST" && posts.length === 2)
            throw Error("Lost acknowledgment after execution");
          return response;
        });
        const specUrl = origin + "/openapi.json";
        const document = await (await x.app.request(specUrl)).json();
        const tools = openApiTools(document, specUrl, {
          allowProposals: true,
          blockedPaths: [],
          trace: () => {},
          request: async () => {
            throw Error("Schema only");
          },
        });
        const workspace = new NativeWorkspace("direct");
        const selection = workspace.select(
          (await loadRun(visitor, id))!,
          origin,
        );
        const caller = {
          authentic: true,
          localDev: true,
          ip: "127.0.0.1",
          origin: agent,
          user: () => visitor,
          signIns: { holds: () => false, bind: () => {}, release: () => {} },
        };
        const turn = (message: string, control: object) =>
          nativeChatTurn(
            {
              conversation: id,
              requireConversation: true,
              read: async () => ({
                message,
                company: origin,
                companies: true,
                provider: "openai-compatible",
                model: "gpt-6-luna",
                apiKey: "unused-fixture",
              }),
              ...control,
            },
            caller,
          );
        const scriptWarmRead = () =>
          model.mockImplementationOnce(
            async (_p, _m, t: Record<string, ApiTool>) => {
              const { reads } = (await t.list_reads!.execute({})) as {
                reads: { ref: string; name: string }[];
              };
              await t.call_read!.execute({
                ref: reads.find((r) => r.name === demo.warm)!.ref,
                args: "{}",
              });
              return "Checked.";
            },
          );
        const warmRead = () =>
          turn("Check my account.", { nativeRead: selection });
        const successfulRead = {
          status: 200,
          conversation: id,
          body: { text: "Checked." },
        };
        expect(() => workspace.draftFromContract("Draft")).toThrow();
        scriptWarmRead();
        expect(await warmRead()).toMatchObject(successfulRead);
        expect(calls).toContain(`GET ${demo.read}`);
        const message = "Prepare the change for review.";
        const count = calls.length;
        const catalog = !lost;
        if (catalog && demo.name === "juniper") {
          for (const duplicates of [false, true]) {
            const prompt = duplicates
              ? "Draft both changes."
              : "What could I change?";
            model.mockImplementationOnce(
              async (_p, _m, t: Record<string, ApiTool>) => {
                if (duplicates) {
                  const [first, second] = Object.values(t);
                  await Promise.all([first!.execute({}), second!.execute({})]);
                }
                return "Already submitted.";
              },
            );
            const unresolved = await turn(prompt, {
              nativePrepare: workspace.draftFromContract(prompt),
            });
            expect(unresolved.status).toBe(200);
            expect(JSON.stringify(unresolved.body)).not.toContain(
              "Already submitted.",
            );
            expect(workspace.disclosure).toBeUndefined();
            expect(calls).toHaveLength(count);
            expect(posts).toHaveLength(0);
          }
        }
        const offered = (t: Record<string, ApiTool>) =>
          Object.values(t).find((tool) =>
            tool.description.includes(`"operation":"${demo.operation}"`),
          )!;
        model.mockImplementationOnce(
          async (_p, _m, t: Record<string, ApiTool>) => {
            if (catalog) {
              expect(
                Object.keys(t).every((name) => /^draft_\d+$/.test(name)),
              ).toBe(true);
              expect(offered(t).schema).toEqual(tools[demo.operation]!.schema);
            }
            await (catalog ? offered(t) : t.draft_terms!).execute({
              ...demo.args,
            });
            return "Draft.";
          },
        );
        const draftReply = await turn(message, {
          nativePrepare: catalog
            ? workspace.draftFromContract(message)
            : workspace.draft(
                demo.operation,
                tools[demo.operation]!.schema,
                message,
              ),
        });
        expect(draftReply.status).toBe(200);
        expect(calls).toHaveLength(count);
        let card = workspace.disclosure!;
        if (catalog && demo.name === "juniper") {
          const prior = await workspace.previewDraft(card);
          const edit = "Keep Saturday.";
          model.mockImplementationOnce(
            async (_p, _m, t: Record<string, ApiTool>) => {
              await t.local_draft!.execute({});
              await t.draft_terms!.execute({ ...demo.args });
              return "Edited.";
            },
          );
          const edited = await turn(edit, {
            nativePrepare: workspace.redraft(prior, edit),
          });
          expect(edited.status).toBe(200);
          expect(() => workspace.disclose(prior, "Share")).toThrow();
          card = workspace.disclosure!;
          expect(card.post).toBeUndefined();
        }
        expect(JSON.parse(card.payload)).toEqual(demo.args);
        const confirm = "Share these details.";
        expect(card.operation).toBe(demo.operation);
        if (catalog) expect(() => workspace.disclose(card, confirm)).toThrow();
        await expect(
          workspace.previewPost(card, specUrl, {}),
        ).rejects.toThrow();
        const reviewed = catalog
          ? await workspace.previewDraft(card)
          : await workspace.previewPost(card, specUrl, document);
        const body =
          demo.name === "lantern" ? { slot_id: demo.args.slot_id } : demo.args;
        expect(reviewed.post!.url).toBe(origin + demo.path);
        expect(JSON.parse(reviewed.post!.body)).toEqual(body);
        expect(() => workspace.disclose(card, confirm)).toThrow();
        expect(calls).toHaveLength(count);
        const disclosureReply = await turn(confirm, {
          nativePrepare: workspace.disclose(reviewed, confirm),
        });
        expect(disclosureReply.status).toBe(200);
        expect(posts).toHaveLength(1);
        expect(posts[0]).toMatchObject({
          approved: false,
          body,
          status: 403,
          reply: { error: "approval_required" },
        });
        expect(await read()).toEqual(before);
        const operations = async () =>
          (await loadRun(visitor, id))!.run.connections[0]!.operations!;
        const saved = async () => Object.values(await operations())[0]!;
        const op = await saved();
        expect(op).toMatchObject({ state: "proposed", terms: demo.terms });
        const approve = (action = "approve") =>
          accountAction(
            {
              conversation: id,
              requireConversation: true,
              shown: origin,
              read: async () => ({
                action,
                id: op.operation_id,
                revision: op.revision,
              }),
            },
            caller,
          );
        expect((await approve()).status).toBe(lost ? 502 : 200);
        expect(posts).toHaveLength(2);
        expect(posts[1]).toMatchObject({
          approved: true,
          status: 200,
          reply: {
            data: demo.result,
            operation_id: op.operation_id,
            revision: op.revision,
            approver: "user",
          },
        });
        expect(posts[1]!.body).toEqual(posts[0]!.body);
        expect((await saved()).state).toBe(lost ? "uncertain" : "succeeded");
        const after = await read();
        expect(after).not.toEqual(before);
        expect(after).toMatchObject(demo.after);
        expect((await approve()).status).toBe(409);
        expect(posts).toHaveLength(2);
        if (lost) {
          const uncertain = await saved();
          const contacts = calls.length;
          const modelCalls = model.mock.calls.length;
          expect(await warmRead()).toMatchObject({
            status: 400,
            conversation: id,
            body: { code: "unsupported_native_turn" },
          });
          expect(calls).toHaveLength(contacts);
          expect(forbid).not.toHaveBeenCalled();
          expect(model).toHaveBeenCalledTimes(modelCalls);
          expect(await saved()).toEqual(uncertain);

          expect((await approve("retry")).status).toBe(200);
          expect(posts).toHaveLength(3);
          expect(posts[2]).toEqual(posts[1]);
          expect((await saved()).state).toBe("succeeded");
          expect((await approve("retry")).status).toBe(409);
          expect(posts).toHaveLength(3);
        }
        const terminal = await saved();
        expect((await loadRun(visitor, id))!.run.asking).toMatchObject({
          approve: [
            {
              company: origin,
              proposal: op.operation_id,
              revision: op.revision,
            },
          ],
        });
        const contacts = calls.length;
        scriptWarmRead();
        expect(await warmRead()).toMatchObject(successfulRead);
        expect(calls.slice(contacts)).toContain(`GET ${demo.read}`);
        expect(posts).toHaveLength(lost ? 3 : 2);
        expect(await saved()).toEqual(terminal);
        expect((await loadRun(visitor, id))!.run.asking).toBeUndefined();
        expect(await read()).toEqual(after);
        if (demo.name === "harborline" && !lost) {
          const secondArgs = {
            ...demo.args,
            name: "Harbor groceries",
            category: "groceries",
            idempotency_key: "budget-create-02",
          };
          const secondMessage = "Prepare a separate grocery budget for review.";
          const beforeDraft = calls.length;
          model.mockImplementationOnce(
            async (_p, _m, t: Record<string, ApiTool>) => {
              await t.draft_terms!.execute(secondArgs);
              return "Draft.";
            },
          );
          const secondDraft = await turn(secondMessage, {
            nativePrepare: workspace.draft(
              demo.operation,
              tools[demo.operation]!.schema,
              secondMessage,
            ),
          });
          expect(calls).toHaveLength(beforeDraft);
          expect(await operations()).toEqual({ [op.operation_id]: terminal });
          expect(secondDraft).toMatchObject({ status: 200 });
          const secondCard = workspace.disclosure!;
          expect(secondCard).toBeDefined();
          expect(secondCard.replaces).toBeUndefined();
          expect(JSON.parse(secondCard.payload)).toEqual(secondArgs);
          const secondPreview = await workspace.previewPost(
            secondCard,
            specUrl,
            document,
          );
          expect(secondPreview.post!.url).toBe(origin + demo.path);
          expect(JSON.parse(secondPreview.post!.body)).toEqual(secondArgs);
          expect(calls).toHaveLength(beforeDraft);
          expect(
            await turn(confirm, {
              nativePrepare: workspace.disclose(secondPreview, confirm),
            }),
          ).toMatchObject({ status: 200 });
          expect(posts).toHaveLength(3);
          const proposed = await operations();
          expect(proposed[op.operation_id]).toEqual(terminal);
          expect(Object.keys(proposed)).toHaveLength(2);
          const secondOp = Object.values(proposed).find(
            (candidate) => candidate.operation_id !== op.operation_id,
          )!;
          expect(secondOp).toMatchObject({ state: "proposed", tapOnly: true });
          expect(posts[2]).toMatchObject({
            approved: false,
            status: 403,
            body: secondArgs,
            reply: {
              error: "approval_required",
              operation: {
                operation_id: secondOp.operation_id,
                revision: secondOp.revision,
              },
            },
          });
          expect(await read()).toEqual(after);

          const beforeDecline = calls.length;
          const secondRef = {
            company: origin,
            proposal: secondOp.operation_id,
            revision: secondOp.revision,
          };
          let inspected: unknown;
          model.mockImplementationOnce(
            async (_p, _m, t: Record<string, ApiTool>) => {
              inspected = await t.operation_terms!.execute({});
              return "Review.";
            },
          );
          const review = await turn("Review the new budget.", {
            nativeRead: selection,
            nativeReview: secondRef,
          });
          expect(review.status).toBe(200);
          expect(inspected).toMatchObject({
            note: { operations: [{ operation_id: secondRef.proposal }] },
            proposal: {
              operation_id: secondRef.proposal,
              revision: secondRef.revision,
              terms: secondOp.terms,
            },
          });
          expect(JSON.stringify(inspected)).not.toContain(op.operation_id);
          expect(await operations()).toEqual(proposed);
          const declined = await accountAction(
            {
              conversation: id,
              requireConversation: true,
              shown: origin,
              read: async () => ({
                action: "decline",
                id: secondOp.operation_id,
                revision: secondOp.revision,
              }),
            },
            caller,
          );
          expect(declined.status).toBe(200);
          expect(calls).toHaveLength(beforeDecline);
          const declinedOperations = await operations();
          expect(declinedOperations[op.operation_id]).toEqual(terminal);
          expect(declinedOperations[secondOp.operation_id]).toMatchObject({
            revision: secondOp.revision,
            state: "declined",
          });
          scriptWarmRead();
          expect(await warmRead()).toMatchObject(successfulRead);
          expect(calls.slice(beforeDecline)).toContain(`GET ${demo.read}`);
          expect(posts).toHaveLength(3);
          expect(await operations()).toEqual(declinedOperations);
          expect(await read()).toEqual(after);
        }
        expect(forbid).not.toHaveBeenCalled();
      },
    );
  },
);
