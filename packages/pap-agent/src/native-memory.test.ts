import { afterEach, expect, it, vi } from "vitest";
import * as pap from "@poppy-lab/pap-client";
import { connected, discovered } from "./company-fixture";
import { forgetConversationMemory } from "./local-memory";
import { answerConversation } from "./model-conversation";
import type { NativeInput } from "./native-admission";
import { nativeChatTurn } from "./native-entry";
import { beforeCut, type Observation } from "./native-memory-fixture";
import { NativeWorkspace } from "./native-workspace";
import type { Run } from "./run-types";
import { createRun, loadRun, memoryBackend, releaseRun } from "./runs";
import { runWithAgentRuntime } from "./runtime-config";
import * as memory from "./session-memory";
import type { Caller } from "./web";
import {
  forgetCompany,
  recordOwn,
  recordOwnTurn,
  recordTurn,
} from "./transcript";

const cedar = "https://cedar.example";
const aster = "https://aster.example";
const arms = ["summary", "history", "evidence", "search"] as const;
type Arm = (typeof arms)[number];
// The search probe gets a literal, never the missing value. Both members
// of a pair use the identical question, tool arguments and action order.
const probes = {
  balance: ["What did Cedar report first?", "Cedar"],
  attribution: ["Which of the first two banks reported EUR 319?", "Bank"],
  hidden: ["What was the review status in the Cedar response?", "Cedar"],
  preference: [
    "Quina preferència vaig donar sobre les finestres?",
    "FINESTRES",
  ],
  reply: ["Quelle voie avais-tu suggérée ?", "voie"],
  paraphrase: ["Which platform did you suggest?", "platform"],
  overflow: ["What was the last sample?", "sample"],
  recent: ["¿Qué saldo me acabas de decir?", "saldo"],
} as const;
type Probe = keyof typeof probes;
const cases = Object.keys(probes) as Probe[];

function scenario(probe: Probe, alternative: boolean) {
  const change = (key: Probe) => alternative && probe === key;
  const run: Run = {
    visitor: "memory-owner",
    epoch: "first",
    busy: true,
    lockId: "memory-lock",
    calls: 0,
    expires: Date.now() + 60000,
    busyUntil: Date.now() + 60000,
    connections: [cedar, aster].map((origin, i) => ({
      ...connected(origin, i ? "Aster Bank" : "Cedar Bank", "poppy:read"),
      companyAccount: `memory-account-${i}`,
      incarnation: `incarnation-${i}`,
      consentVersion: 1,
    })),
    history: [],
  };
  const observations: Observation[] = [];
  for (const [i, bank] of run.connections.entries()) {
    const name = i ? "Aster Bank" : "Cedar Bank";
    const amount = change("attribution")
      ? i
        ? "319"
        : "487"
      : i
        ? "487"
        : change("balance")
          ? "327"
          : "319";
    const fields = {
      balance: `EUR ${amount}`,
      review: !i && change("hidden") ? "queued" : "complete",
    };
    recordTurn(
      run,
      bank,
      `Check ${name}.`,
      `${name} reported ${fields.balance}.`,
    );
    observations.push({
      source: run.history.at(-1)!,
      tool: "read_balance",
      fields,
    });
  }
  recordOwn(run, undefined, "Display only", "transcript-only-marker", false);
  const own = (user: string, answer: string) =>
    recordOwnTurn(run, undefined, user, answer);
  own(
    `Prefereixo les finestres ${change("preference") ? "obertes" : "tancades"}.`,
    "Entesos.",
  );
  own(
    "Et pour le départ ?",
    `Je suggère la voie ${change("reply") || change("paraphrase") ? "verte" : "bleue"}.`,
  );
  for (let i = 1; i <= 5; i++)
    own(`Sample ${i}`, i === 5 && change("overflow") ? "oak" : "elm");
  // Whole, bounded pairs on each side of the real cut. No model decides
  // which side a fact is on and no divider contains the retrieval terms.
  for (let i = 0; i < 20; i++) own(`Divider ${i}`, "-".repeat(1750));
  recordTurn(
    run,
    run.connections[1]!,
    "¿Y el saldo de Aster ahora?",
    change("recent") ? "EUR 753." : "EUR 742.",
  );
  const asked = probes[probe][0];
  const turn: Parameters<typeof answerConversation>[0] = {
    conversation: run,
    asked,
    message: asked,
    typed: undefined,
    stream: undefined,
    scope: { stage: "request", trace: [], did: { changed: false, kept: 0 } },
    provider: "openai-compatible",
    modelConfig: { apiKey: "offline-fixture", model: "gpt-6-luna" },
  };
  return { turn, run, observations };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// The Responses double fixes every decision. Measure the final request
// BEFORE the scripted answer, not whether the model can solve the task.
async function replay(
  arm: Arm,
  probe: Probe,
  alternative: boolean,
  keep: boolean,
) {
  const { turn, run, observations } = scenario(probe, alternative);
  expect(memory.wouldSummarize(run, turn.asked)).toBe(true);
  const recall =
    arm === "search" || arm === "evidence"
      ? beforeCut(run, arm, observations)
      : undefined;
  const window = arm === "history" ? "extended" : "standard";
  const summary = keep
    ? `The Company said: ${run.history[1]!.content} ${run.history[3]!.content}`
    : "The user checked two bank balances.";
  const name = arm === "search" ? "search_history" : "previous_reads";
  const requests: string[] = [];
  let finalInput = "";
  let calls = 0;
  let followUp = false;
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (
      String(url) !== "https://api.openai.com/v1/responses" ||
      init.method !== "POST"
    )
      throw Error("Unexpected transport");
    const wire = String(init.body);
    requests.push(wire);
    const body = JSON.parse(wire);
    const n = requests.length;
    const summarizing = arm !== "history" && n === 1;
    const call = !followUp && !summarizing && !!recall && calls++ === 0;
    if (!summarizing && !call) finalInput = JSON.stringify(body.input);
    const item = call
      ? {
          type: "function_call",
          name,
          call_id: "local_call",
          id: "fc_1",
          arguments: JSON.stringify(
            arm === "search" ? { query: probes[probe][1] } : {},
          ),
        }
      : {
          type: "message",
          id: `msg_${n}`,
          status: "completed",
          role: "assistant",
          content: [
            {
              type: "output_text",
              annotations: [],
              text: summarizing ? summary : "No scripted claim.",
            },
          ],
        };
    return Response.json({
      id: `resp_${n}`,
      object: "response",
      created_at: 1,
      status: "completed",
      model: "gpt-6-luna",
      output: [item],
      usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
    });
  });
  const text = await answerConversation(turn, {
    window,
    prepare: (context) => ({
      instructions: "Answer about the past. No live access.",
      tools: recall ? { [name]: recall.open(context) } : {},
    }),
    unanswered: () => "No answer.",
    finish: recall?.close,
  });
  expect(text).toBe("No scripted claim.");
  expect(requests.length).toBe(arm === "history" ? 1 : recall ? 3 : 2);
  expect(requests.join("")).not.toMatch(
    /transcript-only-marker|memory-owner|memory-lock|offline-fixture|memory-account-|refresh-|access-|incarnation-/,
  );
  expect(run.summary?.text).toBe(arm === "history" ? undefined : summary);
  expect(finalInput).toContain(turn.asked);
  if (recall) expect(finalInput).toContain("historical");
  recordOwnTurn(run, undefined, turn.asked, text, {
    context: turn.scope.context,
  });
  expect(run.history.at(-1)!.accounts).toEqual([cedar, aster]);
  const first = {
    finalInput,
    count: requests.length,
    bytes: requests.reduce((sum, s) => sum + Buffer.byteLength(s), 0),
  };
  // The cut and the local lookup are not repeated. Measure one ordinary
  // follow-up with the same context policy, not a projected cost curve.
  followUp = true;
  const asked = "Thank you. What can you help with?";
  memory.boundHistory(run);
  await answerConversation(
    { ...turn, asked, message: asked },
    {
      window,
      prepare: () => ({
        instructions: "Answer about the past. No live access.",
        tools: {},
      }),
      unanswered: () => "No answer.",
    },
  );
  expect(requests).toHaveLength(first.count + 1);
  expect(finalInput).toContain(asked);
  return { ...first, followUpBytes: Buffer.byteLength(requests.at(-1)!) };
}

it.each(arms)(
  "compares final model inputs on paired histories: %s",
  async (arm) => {
    for (const keep of [false, true]) {
      const distinct: Probe[] = [];
      let requests = 0,
        bytes = 0,
        followUpBytes = 0;
      for (const probe of cases) {
        const left = await replay(arm, probe, false, keep);
        const right = await replay(arm, probe, true, keep);
        if (left.finalInput !== right.finalInput) distinct.push(probe);
        requests += left.count + right.count;
        bytes += left.bytes + right.bytes;
        followUpBytes += left.followUpBytes + right.followUpBytes;
      }
      if (process.env.POPPY_MEMORY_REPORT === "1")
        console.info(
          JSON.stringify({
            arm,
            keep,
            pairs: cases.length,
            distinct,
            requests,
            bytes,
            followUpBytes,
          }),
        );
      const balances: Probe[] = keep ? ["balance", "attribution"] : [];
      expect(distinct).toEqual(
        arm === "history"
          ? cases.filter((k) => k !== "hidden")
          : arm === "evidence"
            ? ["balance", "attribution", "hidden", "recent"]
            : arm === "search"
              ? ["balance", "attribution", "preference", "reply", "recent"]
              : [...balances, "recent"],
      );
    }
  },
  20000,
);

// Model a completed cut separately from the adapter to interleave changes
// between tool exposure and invocation. No model transport in these tests.
function ready(mode: "search" | "evidence") {
  const { run, observations } = scenario("balance", false);
  const memoryTool = beforeCut(run, mode, observations);
  run.history = run.history.slice(
    memory.cutAt(run.history, memory.MEMORY_LIMITS.keep),
  );
  run.summary = {
    text: "Two banks.",
    through: 1,
    at: Date.now(),
    accounts: [cedar, aster],
    companies: [cedar, aster],
    held: { [cedar]: "memory-account-0", [aster]: "memory-account-1" },
  };
  const context = memory.modelTurns(run);
  const tool = memoryTool.open(context);
  const call = () => tool.execute(mode === "search" ? { query: "Cedar" } : {});
  return { run, context, tool, call, close: memoryTool.close };
}

const revoke: Record<string, (r: Run) => void> = {
  forget: memory.forgetEarlier,
  remove: (r) => forgetCompany(r, r.connections[0]!),
  visitor: (r) => {
    r.visitor = "changed";
  },
  epoch: (r) => {
    r.epoch = "changed";
  },
  archive: (r) => {
    r.archived = true;
  },
  expiry: (r) => {
    r.expires = Date.now();
  },
  lostLease: (r) => {
    r.busy = false;
  },
  expiredLease: (r) => {
    r.busyUntil = Date.now();
  },
  replacement: (r) => {
    r.lockId = "other";
  },
  account: (r) => {
    r.connections[0]!.companyAccount = "new";
  },
  otherAccount: (r) => {
    r.connections[1]!.companyAccount = "new";
  },
  logout: (r) => {
    delete r.connections[0]!.accountToken;
  },
  grant: (r) => {
    r.connections[0]!.consentVersion = 2;
  },
  scopes: (r) => {
    r.connections[0]!.scopes = "other";
  },
  unavailable: (r) => {
    r.connections[0]!.accountUnavailable = true;
  },
  reconnect: (r) => {
    r.connections[0]!.incarnation = "new";
  },
  collision: (r) => {
    r.connections.push({ ...r.connections[0]! });
  },
  strippedTags: (r) => {
    r.summary!.accounts = [];
  },
  compactAgain: (r) => {
    r.summary = structuredClone(r.summary!);
  },
};
for (const mode of ["search", "evidence"] as const) {
  it.each(Object.keys(revoke))(
    `invalidates ${mode} before disclosing any data: %s`,
    async (key) => {
      const { run, call } = ready(mode);
      revoke[key]!(run);
      if (key === "forget")
        expect(JSON.stringify(run.transcript)).toContain("319");
      expect(await call()).toEqual({ available: false });
    },
  );
  it(`does not repeat ${mode} or revive it after settlement`, async () => {
    const { call } = ready(mode);
    const results = await Promise.all([call(), call()]);
    expect(JSON.stringify(results[0])).toContain("319");
    expect(results[1]).toEqual({ available: false });
    const other = ready(mode);
    other.close();
    expect(await other.call()).toEqual({ available: false });
  });
  it(`does not recover a dropped amount without invoking ${mode}`, async () => {
    const { run, turn, observations } = scenario("balance", false);
    const archive = beforeCut(run, mode, observations);
    vi.spyOn(await import("./observed-model"), "summarize").mockResolvedValue({
      whole: true,
      text: "Two banks.",
    });
    const model = vi.spyOn(await import("./observed-model"), "runModel");
    for (const use of [false, true]) {
      const fresh = use
        ? scenario("balance", false)
        : { turn, run, observations };
      const capability = use
        ? beforeCut(fresh.run, mode, fresh.observations)
        : archive;
      model.mockImplementationOnce(async (_provider, _messages, tools) => {
        if (use)
          await tools.recall!.execute(
            mode === "search" ? { query: "Cedar" } : {},
          );
        return "Cedar reported EUR 319.";
      });
      const answer = await answerConversation(fresh.turn, {
        prepare: (history) => ({
          instructions: "Answer from evidence.",
          tools: { recall: capability.open(history) },
        }),
        unanswered: () => "No answer.",
        finish: capability.close,
      });
      expect(answer.includes("319")).toBe(use);
    }
  });
}

it.each([
  {},
  { query: "" },
  { query: " " },
  { query: "x".repeat(81) },
  { query: "Cedar", account: aster },
  { query: 42 },
])("rejects malformed or overbroad history arguments %j", async (args) => {
  const { tool } = ready("search");
  expect(await tool.execute(args)).toEqual({ available: false });
});

it("limits complete pairs by count and bytes and never expands a regex", async () => {
  for (const [query, count, truncated] of [
    ["sample", 4, true],
    ["divider", 1, true],
    [".*", 0, false],
  ] as const) {
    const { tool } = ready("search");
    const result = (await tool.execute({ query })) as {
      rows: unknown[];
      truncated: boolean;
    };
    expect(result.rows).toHaveLength(count);
    expect(Buffer.byteLength(JSON.stringify(result.rows))).toBeLessThanOrEqual(
      2048,
    );
    expect(result.truncated).toBe(truncated);
  }
});

it("never promotes private transcript-only text, outcomes, direct turns or cloned read sources", async () => {
  for (const tag of ["outcome", "direct", "summary"] as const) {
    const { run, observations } = scenario("balance", false);
    run.history[1]![tag] = true;
    expect(() => beforeCut(run, "search", observations)).toThrow();
  }
  const { run, observations } = scenario("balance", false);
  expect(() =>
    beforeCut(run, "evidence", structuredClone(observations)),
  ).toThrow();
  expect(JSON.stringify(run.transcript)).toContain("transcript-only-marker");
  const { tool } = ready("search");
  expect(await tool.execute({ query: "transcript-only-marker" })).toMatchObject(
    {
      rows: [],
    },
  );
});

it("fences Native reads and draft disclosure after forgetConversationMemory without erasing transcript or ledger", async () => {
  const fetch = vi.fn(() => {
    throw Error("Offline only");
  });
  vi.stubGlobal("fetch", fetch);
  const identity = await pap.createIdentity();
  const visitor = "native-forget-owner";
  const caller: Caller = {
    authentic: true,
    localDev: true,
    ip: "127.0.0.1",
    origin: "http://localhost:3000",
    user: () => visitor,
    signIns: { holds: () => false, bind: () => {}, release: () => {} },
  };
  const privateContext = "Private balance note: blue-larch.";
  const summaryText = "Earlier private note: silver-birch.";
  const schema = {
    type: "object",
    properties: { amount: { type: "integer" } },
    required: ["amount"],
  };
  const specUrl = `${cedar}/poppy/openapi.json`;
  const balanceUrl = `${cedar}/api/balance`;
  const spec = {
    servers: [{ url: cedar }],
    paths: {
      "/api/balance": {
        get: { operationId: "read_balance", "x-poppy-scopes": ["poppy:read"] },
      },
      "/api/transfer": {
        post: {
          operationId: "propose_transfer",
          "x-poppy-proposal": true,
          "x-poppy-scopes": ["poppy:write"],
          responses: { 403: { description: "Approval required" } },
          requestBody: { content: { "application/json": { schema } } },
        },
      },
    },
  };
  const discover = vi
    .spyOn(pap, "discoverCompany")
    .mockImplementation(async (url) => {
      if (url !== cedar) throw Error("Unexpected Company discovery");
      return discovered(cedar, "Cedar Bank");
    });
  const request = vi
    .spyOn(pap, "protocolRequest")
    .mockImplementation(async (url, init) => {
      if ((init?.method ?? "GET") === "GET") {
        if (url === `${cedar}/.well-known/oauth-protected-resource`)
          return { resource: cedar, authorization_servers: [cedar] };
        if (url === specUrl) return spec;
        if (url === balanceUrl) return { balance: 319 };
      }
      throw Error("Unexpected Company request");
    });
  const model = vi
    .spyOn(await import("./observed-model"), "runModel")
    .mockRejectedValue(new Error("Unexpected model call"));

  await runWithAgentRuntime(
    {
      serving: true,
      identity: JSON.stringify(identity),
      storage: memoryBackend(),
      accountOrigins: [cedar],
    },
    async () => {
      const held = await createRun(visitor);
      const { id, run } = held;
      const bank = {
        ...connected(cedar, "Cedar Bank", "poppy:read poppy:write"),
        incarnation: "cedar-connection",
        consentVersion: 1,
        companyAccount: "cedar-account",
        visitor,
        dpop: identity.privateKey,
        operations: {
          earlier: {
            operation_id: "earlier",
            revision: "r1",
            state: "declined" as const,
            terms: { amount: 10 },
            expires_at: new Date(Date.now() + 3600_000).toISOString(),
          },
        },
      };
      run.connections = [bank];
      recordTurn(run, bank, "What was the balance note?", privateContext);
      run.summary = {
        text: summaryText,
        through: 1,
        at: Date.now(),
        accounts: [cedar],
        companies: [cedar],
        held: { [cedar]: bank.companyAccount },
      };
      expect(await releaseRun(visitor, held)).toBe(true);

      const saved = async () => (await loadRun(visitor, id))!;
      const turn = (
        message: string,
        control: Pick<NativeInput, "nativeRead" | "nativePrepare">,
      ) =>
        nativeChatTurn(
          {
            conversation: id,
            requireConversation: true,
            ...control,
            read: async () => ({
              message,
              company: cedar,
              provider: "openai-compatible",
              model: "gpt-6-luna",
              apiKey: "offline-fixture",
            }),
          },
          caller,
        );
      const draftWorkspace = new NativeWorkspace("direct");
      const draftSelection = draftWorkspace.select(await saved(), cedar);
      const readMessage = "Read the current balance.";
      model.mockImplementationOnce(async (_provider, _messages, tools) => {
        await tools.list_reads!.execute({});
        await tools.call_read!.execute({ ref: "r1", args: "{}" });
        return "Read complete.";
      });
      expect(
        (await turn(readMessage, { nativeRead: draftSelection })).status,
      ).toBe(200);
      expect(request.mock.calls.map(([url]) => url)).toContain(balanceUrl);
      expect(JSON.stringify(model.mock.calls[0]?.[1])).toContain(
        privateContext,
      );
      expect(JSON.stringify(model.mock.calls[0]?.[1])).toContain(summaryText);

      const draftMessage = "Draft a transfer of EUR 15, but don't send it.";
      const draft = draftWorkspace.draft(
        "propose_transfer",
        schema,
        draftMessage,
      );
      model.mockImplementationOnce(async (_provider, _messages, tools) => {
        await tools.draft_terms!.execute({ amount: 15 });
        return "Draft only.";
      });
      expect((await turn(draftMessage, { nativePrepare: draft })).status).toBe(
        200,
      );
      const card = await draftWorkspace.previewPost(
        draftWorkspace.disclosure!,
        specUrl,
        spec,
      );
      expect(card.post).toEqual({
        url: `${cedar}/api/transfer`,
        body: '{"amount":15}',
      });

      // A separate handle makes the stale read and disclosure independent.
      const snapshot = await saved();
      const readSelection = new NativeWorkspace("direct").select(
        snapshot,
        cedar,
      );
      const before = snapshot.run;
      expect(JSON.stringify(before.transcript)).toContain(privateContext);
      expect(before.connections[0]?.operations).toEqual(bank.operations);
      model.mockClear();
      request.mockClear();
      discover.mockClear();
      expect(await forgetConversationMemory(caller, id)).toBe("forgotten");

      const disclosureMessage = "Request official terms.";
      const disclosure = draftWorkspace.disclose(card, disclosureMessage);
      const denied = await turn(disclosureMessage, {
        nativePrepare: disclosure,
      });
      const stale = await turn(readMessage, { nativeRead: readSelection });
      for (const reply of [denied, stale]) {
        expect(reply).toMatchObject({
          status: 400,
          body: { code: "unsupported_native_turn" },
        });
        expect(reply.entries ?? []).toEqual([]);
      }
      expect(model).not.toHaveBeenCalled();
      expect(request).not.toHaveBeenCalled();

      const cleared = await saved();
      expect(cleared.run.history).toEqual([]);
      expect(cleared.run.summary).toBeUndefined();
      expect(cleared.run.transcript).toEqual(before.transcript);
      expect(cleared.run.connections[0]?.operations).toEqual(
        before.connections[0]?.operations,
      );
      const fresh = new NativeWorkspace("direct").select(cleared, cedar);
      const recall = "What was the earlier private balance note?";
      model.mockResolvedValueOnce("I don't have that note in memory.");
      const answer = await turn(recall, { nativeRead: fresh });
      expect(answer).toMatchObject({
        status: 200,
        body: { text: "I don't have that note in memory." },
      });
      expect(model).toHaveBeenCalledTimes(1);
      const [, messages, tools, config] = model.mock.calls[0]!;
      expect(messages.at(-1)).toEqual({ role: "user", content: recall });
      expect(Object.keys(tools).sort()).toEqual([
        "calculate",
        "call_read",
        "list_reads",
      ]);
      expect(config?.context).toEqual(expect.any(String));
      expect(JSON.stringify([messages, config?.context])).not.toMatch(
        /blue-larch|silver-birch/,
      );
      expect(request).not.toHaveBeenCalled();
      expect(discover).not.toHaveBeenCalled();
      const after = (await saved()).run;
      expect(after.transcript?.slice(0, before.transcript?.length)).toEqual(
        before.transcript,
      );
      expect(after.connections[0]?.operations).toEqual(
        before.connections[0]?.operations,
      );
    },
  );
  expect(fetch).not.toHaveBeenCalled();
});
