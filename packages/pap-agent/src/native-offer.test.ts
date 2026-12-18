import { LOCAL_AGENT_ORIGIN, LOCAL_ORIGINS } from "@poppy-lab/pap-core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { chatTurn, runChat } from "./chat-engine";
import { checkedCatalog, type CatalogCompany } from "./company-catalog";
import { discovered } from "./company-fixture";
import { nativeOffer } from "./native-offer";
import { startupAnswer } from "./native-turn";
import { runModel } from "./observed-model";
import {
  acquireRun,
  createRun,
  memoryBackend,
  readConversation,
  saveRun,
} from "./runs";
import { runWithAgentRuntime } from "./runtime-config";
import { outgoingDiscoverCompany } from "./transport";
import { shownTranscript } from "./transcript";
import type { Caller } from "./web";

vi.mock("./observed-model", () => ({
  runModel: vi.fn(() => {
    throw Error("Unexpected model call");
  }),
}));
vi.mock("./transport", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./transport")>()),
  outgoingDiscoverCompany: vi.fn(),
}));

const fetch = vi.fn(() => {
  throw new Error("Unexpected network request");
});
const url = LOCAL_ORIGINS.lantern;
const name = "Lantern";
const message = "Find the details for private order X123.";
const companies = [{ url, name }];
const [company] = checkedCatalog(companies, true);
const caller: Caller = {
  authentic: true,
  localDev: true,
  origin: LOCAL_AGENT_ORIGIN,
  ip: null,
  user: () => "native-offer-visitor",
  signIns: { bind: vi.fn(), holds: () => false, release: vi.fn() },
};

beforeEach(() => {
  vi.stubEnv("NODE_ENV", "development");
  vi.stubEnv("POPPY_PUBLIC", "false");
  vi.stubGlobal("fetch", fetch);
  fetch.mockClear();
  vi.mocked(outgoingDiscoverCompany).mockReset();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  expect(fetch).not.toHaveBeenCalled();
});

async function offer(conversation: string, candidate: CatalogCompany) {
  return runChat(
    {
      conversation,
      requireConversation: true,
      read: async () => ({ message, companies: true, provider: "demo" }),
    },
    caller,
    () => ({
      channel: "local",
      admit: (_request, held) =>
        held
          ? {
              preserveQuestion: false,
              execute: async (turn) => nativeOffer(turn, candidate),
            }
          : null,
    }),
  );
}

it.each(["offer", "calculate", "status", "mixed status", "repeat status"])(
  "isolates the empty connection panel from startup offers: %s",
  async (mode) => {
    const answer = "No services are connected.";
    await runWithAgentRuntime(
      { storage: memoryBackend(), localOrigins: [url], companies },
      async () => {
        const visitor = caller.user(true);
        const held = await createRun(visitor);
        await saveRun(visitor, held);
        vi.mocked(runModel).mockImplementationOnce(
          async (_provider, _messages, tools) => {
            expect(Object.keys(tools).sort()).toEqual([
              "calculate",
              "list_connected_companies",
              "list_services",
              "suggest_company",
            ]);
            if (mode.includes("status")) {
              const status = tools.list_connected_companies!;
              expect(await status.execute({})).toEqual({
                ok: true,
                companies: [],
              });
              if (mode === "status") return answer;
              if (mode === "repeat status") {
                expect(await status.execute({})).toMatchObject({ ok: false });
                return "FORGED status";
              }
            }
            const { services } = (await tools.list_services!.execute({})) as {
              services: { ref: string }[];
            };
            expect(
              await tools.suggest_company!.execute({ ref: services[0]!.ref }),
            ).toEqual({ staged: true });
            if (mode === "calculate")
              await tools.calculate!.execute({ expression: "2+3" });
            return "FORGED startup prose";
          },
        );
        const result = await runChat(
          {
            conversation: held.id,
            requireConversation: true,
            read: async () => ({
              message,
              companies: true,
              provider: "openai-compatible",
              apiKey: "offline-only",
            }),
          },
          caller,
          () => ({
            channel: "startup",
            choose: () => ({ preserveQuestion: false, execute: startupAnswer }),
          }),
        );
        expect(result.status).toBe(200);
        expect(JSON.stringify(result.body)).not.toContain("FORGED");
        expect(outgoingDiscoverCompany).not.toHaveBeenCalled();
        const saved = (await readConversation(visitor, held.id))!;
        expect(saved.connections).toEqual([]);
        expect(JSON.stringify(shownTranscript(saved))).not.toContain("FORGED");
        if (mode === "status") {
          expect(result.body).toMatchObject({ text: answer, mode: "own" });
          expect(saved.history.at(-1)?.content).toBe(answer);
          expect(saved.asking).toBeUndefined();
          return;
        }
        expect(saved.history).toEqual([]);
        if (mode !== "offer") {
          expect(result.body).not.toHaveProperty("choices");
          expect(saved.asking).toBeUndefined();
        } else {
          expect(result.body).toMatchObject({
            choices: [{ answer: { connect: url } }],
          });
          expect(saved.asking).toMatchObject({
            connect: { company: url, asked: "" },
          });
        }
      },
    );
  },
);

it("persists a local offer and reloads its ordinary connect-only button", async () => {
  const runtime = { storage: memoryBackend(), localOrigins: [url], companies };
  const conversation = await runWithAgentRuntime(runtime, async () => {
    const held = await createRun(caller.user(true));
    await saveRun(caller.user(true), held);
    const reply = await offer(held.id, { ...company!, name: "Untrusted name" });
    expect(reply.status).toBe(200);
    expect(reply.body).toMatchObject({
      mode: "own",
      text: "That looks like one for Lantern. Shall I connect it?",
      choices: [{ label: name, answer: { connect: url } }],
    });
    expect(outgoingDiscoverCompany).not.toHaveBeenCalled();
    return held.id;
  });

  await runWithAgentRuntime(runtime, async () => {
    const run = (await readConversation(caller.user(true), conversation))!;
    expect(run.connections).toEqual([]);
    expect(run.history).toEqual([]);
    expect(run.waiting).toBeUndefined();
    expect(run.asking).toEqual({
      connect: { company: url, name, asked: "", offerId: expect.any(String) },
    });
    const transcript = shownTranscript(run);
    expect(transcript).toMatchObject([
      { role: "user", content: message },
      { role: "assistant", choices: [{ answer: { connect: url } }] },
    ]);
    const answer = transcript[1]!.choices![0]!.answer;
    vi.mocked(outgoingDiscoverCompany).mockResolvedValueOnce(
      discovered(url, name),
    );
    const reply = await chatTurn(
      {
        conversation,
        requireConversation: true,
        read: async () => ({ answer, companies: true, provider: "demo" }),
      },
      caller,
    );
    expect(reply.status).toBe(200);
    expect(outgoingDiscoverCompany).toHaveBeenCalledExactlyOnceWith(url, {
      allowedPrivateOrigins: [url],
    });
    const connected = (await readConversation(
      caller.user(true),
      conversation,
    ))!;
    expect(connected.connections).toMatchObject([{ url }]);
    expect(connected.asking).toBeUndefined();
    expect(connected.waiting).toBeUndefined();
    expect(JSON.stringify(connected.history)).not.toContain(message);
  });
});

it("rejects a stale connect-only click before it can forward a different request for the same Company", async () => {
  await runWithAgentRuntime(
    { storage: memoryBackend(), localOrigins: [url], companies },
    async () => {
      const visitor = caller.user(true);
      const initial = await createRun(visitor);
      const conversation = initial.id;
      await saveRun(visitor, initial);
      await offer(conversation, company!);
      const earlier = (await readConversation(visitor, conversation))!;
      const answer = shownTranscript(earlier)[1]!.choices![0]!.answer;
      expect(answer).toMatchObject({
        connect: url,
        offerId: expect.any(String),
      });
      const press = (choice: unknown) =>
        chatTurn(
          {
            conversation,
            requireConversation: true,
            read: async () => ({
              answer: choice,
              companies: true,
              provider: "openai-compatible",
              apiKey: "offline-only",
            }),
          },
          caller,
        );
      for (const invalid of [
        { connect: url },
        { connect: url, offerId: "bad" },
        { connect: url, offerId: crypto.randomUUID() },
      ])
        expect((await press(invalid)).status).toBe(400);
      const held = await acquireRun(visitor, conversation);
      if (!held || held === "busy") throw Error("Lost conversation");
      const replacement = {
        connect: {
          company: url,
          name,
          asked: "A new private request from a different tab.",
        },
      };
      held.run.asking = replacement;
      await saveRun(visitor, held);
      const reply = await press(answer);
      expect(reply.status).toBe(400);
      expect(reply.body).toMatchObject({ code: "invalid_answer" });
      expect((await readConversation(visitor, conversation))?.asking).toEqual(
        replacement,
      );
      expect(outgoingDiscoverCompany).not.toHaveBeenCalled();
    },
  );
});

it.each([
  ["not allowed locally", companies, [], url],
  ["not in the active catalog", [], [url], url],
  ["not an exact catalog origin", companies, [url], `${url}/`],
] as const)(
  "refuses an offer that is %s",
  async (_why, catalog, origins, candidate) => {
    await runWithAgentRuntime(
      { storage: memoryBackend(), companies: catalog, localOrigins: origins },
      async () => {
        const held = await createRun(caller.user(true));
        await saveRun(caller.user(true), held);
        const reply = await offer(held.id, { ...company!, url: candidate });
        expect(reply.status).toBe(400);
        expect(reply.body).toMatchObject({ code: "unsupported_native_turn" });
        const run = (await readConversation(caller.user(true), held.id))!;
        expect(run.asking).toBeUndefined();
        expect(shownTranscript(run)).toEqual([]);
        expect(outgoingDiscoverCompany).not.toHaveBeenCalled();
      },
    );
  },
);
