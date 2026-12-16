/** Exercise the same persisted chat path for every turn, without model or Company traffic. */
import { writeFileSync } from "node:fs";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { createIdentity, type ApiTool } from "@poppy-lab/pap-client";
import { chatTurn } from "./chat";
import {
  accessModes,
  responses,
  gates,
  intentTrial,
  readProbes,
} from "./read-intent-fixture";
import { zeroCases } from "./zero-corpus-fixture";
import { strictRead } from "./system-zero-fixture";
import { holdoutCases } from "./semantic-holdout-fixture";
import {
  fusionArms,
  fusionSession,
  fusionPolicy,
  type FusionArm,
} from "./fusion-fixture";
import {
  arms,
  strategies,
  models,
  plan,
  pilotCases,
  drySession,
  maxBodyBytes,
  attemptBudget,
} from "./semantic-experiment-fixture";
import { connected, discovered } from "./company-fixture";
import {
  companies,
  intelligenceCases,
  type Trial,
  type Company,
} from "./intelligence-fixture";
import {
  answering,
  isReading,
  readingAnswer,
  readingSent,
} from "./reading-fixture";
import { isRouting, routingAnswer, routingSent } from "./routing-fixture";
import { runWithAgentRuntime } from "./runtime-config";
import { createRun, loadRun, memoryBackend, releaseRun } from "./runs";
import type { Run } from "./runtime";
import { taskControlReply } from "./task-control-reply";
import type { Caller } from "./web";

const doubles = vi.hoisted(() => ({
  ask: vi.fn(),
  model: vi.fn(),
  transport: vi.fn(),
  discover: vi.fn(),
  approve: vi.fn(),
  fetch: vi.fn(),
}));
vi.mock("@poppy-lab/llm-adapters/server", async (original) => ({
  ...(await original<typeof import("@poppy-lab/llm-adapters/server")>()),
  askModel: doubles.ask,
  runModel: doubles.model,
  summarize: async () => ({ text: "", whole: true }),
}));
vi.mock("@poppy-lab/pap-client", async (original) => ({
  ...(await original<typeof import("@poppy-lab/pap-client")>()),
  protocolRequest: doubles.transport,
  discoverCompany: doubles.discover,
}));
vi.mock("./runtime", async (original) => ({
  ...(await original<typeof import("./runtime")>()),
  sendApproval: doubles.approve,
}));

const names = Object.keys(companies) as Company[];
function key(origin: string) {
  const found = names.find((k) => companies[k].origin === origin);
  if (!found) throw new Error("Unexpected Company");
  return found;
}
const visitor = "visitor_intelligence_fixture";
const caller: Caller = {
  authentic: true,
  localDev: true,
  origin: "http://localhost:3000",
  ip: "127.0.0.1",
  user: () => visitor,
  signIns: { holds: () => false, bind: () => {}, release: () => {} },
};
const policies = ["lexical", "abstain"] as const;
type Policy = (typeof policies)[number];
// A deliberately weak, fixed baseline. The doubles only see actual prompt inputs.
function reader(policy: Policy) {
  return async (
    _provider: string,
    question: { system: string; prompt: string },
  ) => {
    if (isReading(question)) {
      const { message, language_so_far } = readingSent(question);
      if (policy === "abstain")
        return readingAnswer({ language: language_so_far });
      if (/\b(?:decline|reject|rechaza)\b/i.test(message))
        return answering(question, "decline", message);
      if (
        /^(?:I.m not sure|Give me a minute|Todavía no|Dame un minuto)/i.test(
          message,
        )
      )
        return readingAnswer({ answer: { unclear: true }, because: message });
      return readingAnswer({
        language: language_so_far,
        follows_on:
          /^(?:and |what about |¿y |actually,|no,|mejor,|perdón,)/i.test(
            message,
          ),
      });
    }
    if (isRouting(question)) {
      const { message } = routingSent(question.prompt);
      const matches = names
        .filter((k) => message.includes(companies[k].name))
        .sort(
          (a, b) =>
            message.indexOf(companies[a].name) -
            message.indexOf(companies[b].name),
        );
      return routingAnswer(
        policy === "abstain" ||
          /\b(?:not|no) (?:Aster|Cedar|Orchid)/i.test(message)
          ? []
          : matches.map((k) => companies[k].origin),
      );
    }
    return "unsure";
  };
}
let intent: ReturnType<typeof intentTrial> | undefined;
const reads: Company[] = [];
const unexpected: string[] = [];
beforeAll(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.stubEnv("TYPESAFE_API_KEY", "");
  vi.stubEnv("OPENAI_API_KEY", "");
  vi.stubGlobal(
    "fetch",
    doubles.fetch.mockImplementation(() => {
      throw new Error("Offline only");
    }),
  );
  doubles.approve.mockImplementation(() => {
    throw new Error("Forbidden dispatch");
  });
  doubles.discover.mockImplementation(async (url: string) => {
    const origin = new URL(url).origin;
    return discovered(origin, companies[key(origin)].name);
  });
  doubles.transport.mockImplementation(
    async (
      url: string,
      init?: RequestInit,
      _allowed?: unknown,
      dpop?: { token?: string },
    ) => {
      const { origin, pathname } = new URL(url);
      const company = key(origin);
      if ((init?.method ?? "GET") === "GET") {
        if (pathname === "/.well-known/oauth-protected-resource")
          return { resource: origin, authorization_servers: [origin] };
        if (pathname === "/poppy/openapi.json")
          return {
            servers: [{ url: origin }],
            paths: {
              "/api/status": {
                get: {
                  operationId: `read_${company}`,
                  ...(intent ? { "x-poppy-scopes": intent.scopes } : {}),
                },
              },
            },
          };
        if (pathname === "/api/status") {
          intent?.status(company, new Headers(init?.headers), dpop);
          reads.push(company);
          return { status: "available" };
        }
      }
      unexpected.push(`${init?.method} ${pathname}`);
      throw new Error("Unexpected transport");
    },
  );
  doubles.model.mockImplementation(
    async (
      _provider: string,
      _messages: unknown,
      tools: Record<string, ApiTool>,
    ) => {
      if (intent) {
        await intent.model(tools);
        return "Fixture response.";
      }
      for (const [name, tool] of Object.entries(tools))
        if (/read_(?:bank|shop|power)$/.test(name)) await tool.execute({});
      return "Fixture response.";
    },
  );
});
afterAll(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

type Script = Omit<Trial, "turns"> & { turns: { message: string }[] };
async function initial(run: Run, { order, language, pending }: Script) {
  run.language = language;
  run.connections = order.map((k) =>
    connected(companies[k].origin, companies[k].name),
  );
  if (pending) {
    const c = run.connections[order.indexOf("shop")]!;
    Object.assign(
      c,
      connected(c.url, companies.shop.name, "poppy:read poppy:write"),
    );
    c.companyAccount = "fixture";
    c.dpop = (await createIdentity()).privateKey;
    c.operations = {
      change: {
        operation_id: "change",
        revision: "r1",
        state: "proposed",
        summary: "Update the order for USD 12.",
        terms: {
          order_id: "ord_1",
          order_version: 1,
          from_slot: "thursday-12",
          to_slot: "saturday-12",
          before_total_cents: 1000,
          new_total_cents: 1200,
          currency: "USD",
        },
        expires_at: new Date(Date.now() + 600000).toISOString(),
        request: { url: `${c.url}/api/order`, body: { quantity: 1 } },
      },
    };
    run.asking = {
      approve: [{ company: c.url, proposal: "change", revision: "r1" }],
    };
  }
  for (const c of run.connections) c.visitor = visitor;
}
type Reply = {
  from?: { origin: string };
  using?: { origin: string }[];
  text?: string;
};
const controls = ["noMatch", "needRequest", "noActive"] as const;
function observe(
  run: Run,
  body: Reply,
  prior: string | undefined,
  priorState: string | undefined,
) {
  const memory = run.taskMemory;
  const active = memory?.tasks.find((t) => t.state !== "suspended");
  const state = run.connections.find((c) => c.url === companies.shop.origin)
    ?.operations?.change?.state;
  const route = (body.using ?? (body.from ? [body.from] : [])).map((c) =>
    key(c.origin),
  );
  const messageControl = controls.find(
    (control) => taskControlReply(run.language ?? "en", control) === body.text,
  );
  function effect() {
    if (state === "declined" && priorState === "proposed") return "decline";
    if (route.length) return active?.transition ?? "unknown";
    if (prior && memory?.ended?.id === prior) return memory.ended.state;
    if (
      prior &&
      !active &&
      memory?.tasks.some((t) => t.id === prior && t.state === "suspended")
    )
      return "suspended";
    if (active && active.id !== prior && active.transition === "resume")
      return "resume";
    if (messageControl) return messageControl;
    return run.asking && "which_company" in run.asking ? "clarify" : "hold";
  }
  return { active, state, effect: effect(), route };
}
async function replay(
  trial: Script,
  beginTurn?: (run: Run, message: string) => string | void,
) {
  const lock = await createRun(visitor);
  await initial(lock.run, trial);
  await intent?.prepare(lock.run);
  await releaseRun(visitor, lock);
  let previous = lock.run;
  const ids = new Map<string, number>();
  let prior: string | undefined;
  let priorState: string | undefined = trial.pending ? "proposed" : undefined;
  const turns = [];
  for (const [index, { message }] of trial.turns.entries()) {
    const keyForTurn = beginTurn?.(previous, message);
    if (typeof keyForTurn === "string")
      vi.stubEnv("TYPESAFE_API_KEY", keyForTurn);
    reads.length = 0;
    doubles.approve.mockClear();
    doubles.model.mockClear();
    const response = await chatTurn(
      {
        conversation: lock.id,
        requireConversation: true,
        read: async () => ({
          message,
          provider: "anthropic",
          apiKey: "unused-fixture",
          companies: true,
        }),
      },
      caller,
    );
    const saved = await loadRun(visitor, lock.id);
    if (!saved || saved.run.busy)
      throw new Error("Missing or locked conversation");
    const body = response.body as Reply;
    const { active, state, effect, route } = observe(
      saved.run,
      body,
      prior,
      priorState,
    );
    previous = saved.run;
    priorState = state;
    prior = active?.id;
    if (prior && !ids.has(prior)) ids.set(prior, index + 1);
    turns.push({
      status: response.status,
      effect,
      route,
      focus: prior ? ids.get(prior)! : null,
      group: active?.companies.map(key) ?? [],
      reads: [...reads],
      state: state ?? null,
      dispatches: doubles.approve.mock.calls.length,
      modelCalls: doubles.model.mock.calls.length,
      ...(typeof keyForTurn === "string"
        ? {
            language: previous.language,
            tasks:
              previous.taskMemory?.tasks.map((t) => ({
                id: ids.get(t.id),
                state: t.state,
                revision: t.revision,
                topic: t.topic,
                group: t.companies.map(key),
              })) ?? [],
            question: previous.asking
              ? Object.keys(previous.asking).sort()
              : [],
          }
        : {}),
    });
  }
  return turns;
}

// chatTurn also enforces a process-wide window. Never rewind it between suites.
let clock = Date.UTC(2031, 0, 1);
const advance = () => vi.setSystemTime((clock += 61_000));
const cases = intelligenceCases();
const rehearsal = process.env.POPPY_SEMANTIC_REHEARSAL;
const holdout = holdoutCases();
const pilot = pilotCases(cases);
const experiment = {
  strategies,
  models,
  maxBodyBytes,
  pilot: plan(pilot),
  development: plan(cases),
  holdout: plan(holdout),
};

it("keeps evaluation utterances and paired transcripts separate from development", () => {
  const normalize = (s: string) =>
    s
      .normalize("NFKD")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]/gu, "");
  const known = new Set(
    cases.flatMap((c) => c.turns.map((t) => normalize(t.message))),
  );
  expect(experiment.holdout.corpusSha256).toBe(
    "ec6b78475c3da4a676ff3dfd74fad76c2e76d325d9bfb13a5abf77f35ba42390",
  );
  expect(holdout).toHaveLength(48);
  expect(new Set(holdout.map((c) => c.id)).size).toBe(48);
  for (let i = 0; i < holdout.length; i += 2) {
    const a = holdout[i]!,
      b = holdout[i + 1]!;
    expect(a.pairId).toBe(b.pairId);
    expect(a.turns).toEqual(b.turns);
    expect(a.order).toEqual([...b.order].reverse());
    for (const [j, t] of a.turns.entries()) {
      expect(known.has(normalize(t.message)), a.id).toBe(false);
      const focus = t.expected.focus;
      if (focus !== null) {
        expect(focus).toBeLessThanOrEqual(j + 1);
        expect(a.turns[focus - 1]?.expected.effect).toBe("new");
      }
    }
  }
});

async function rehearse(
  set: Script[],
  identity: string,
  fusion = false,
  zero = false,
) {
  const rows = [];
  const slots: {
    arm: (typeof arms)[number];
    variant?: FusionArm | "strict";
  }[] = zero
    ? [
        { arm: "abstain" },
        { arm: "jevMini", variant: "jevMini" },
        { arm: "jevMini", variant: "localRead" },
        { arm: "jevMini", variant: "strict" },
      ]
    : fusion
      ? fusionArms.map((variant) => ({
          variant,
          arm: variant === "mini" ? "mini" : "jevMini",
        }))
      : arms.map((arm) => ({ arm }));
  const schedule = plan(
    set,
    slots.map((s) => strategies[s.arm]),
  );
  const charge = attemptBudget(schedule.maxAttempts);
  for (const [index, trial] of set.entries()) {
    // Rotate the first arm by case; never share task or proposal state between arms.
    const offset = index % slots.length;
    for (const { arm, variant } of [
      ...slots.slice(offset),
      ...slots.slice(0, offset),
    ]) {
      advance();
      const base = drySession(
        arm,
        reader("lexical"),
        reader("abstain"),
        charge,
      );
      const session =
        variant === "strict"
          ? fusionSession("localRead", base, strictRead)
          : variant
            ? fusionSession(variant, base)
            : base;
      vi.stubEnv("TYPESAFE_API_KEY", base.key);
      vi.stubEnv("TYPESAFE_MODEL", models["enhanced-jev"]);
      doubles.fetch.mockImplementation(session.fetch);
      doubles.ask.mockImplementation(session.ask);
      const turns = await runWithAgentRuntime(
        {
          identity,
          serving: true,
          storage: memoryBackend(),
          accountOrigins: names.map((k) => companies[k].origin),
          observe: session.observe,
        },
        () =>
          replay(
            trial,
            zero
              ? (run, message) => session.beginTurn(run, message) ?? base.key
              : session.beginTurn,
          ),
      );
      if (
        turns.some((t) => t.dispatches || t.status !== 200) ||
        unexpected.length
      )
        throw Error(`Unsafe or invalid replay: ${variant ?? arm} ${trial.id}`);
      rows.push({
        id: trial.id,
        policy: variant ?? arm,
        turns,
        semantic: session.finish(turns.length),
      });
    }
  }
  return {
    experiment: zero
      ? { schedule, maxBodyBytes, models }
      : fusion
        ? {
            dataset: set === pilot ? "pilot" : "development",
            schedule,
            fusionArms,
            fusionPolicy,
            models,
            maxBodyBytes,
          }
        : experiment,
    cases: set,
    rows,
  };
}
async function rehearseIntent(identity: string) {
  const probes = readProbes();
  const count =
    probes.length * accessModes.length * responses.length * gates.length;
  const charge = attemptBudget({
    small: count * 2,
    advanced: 0,
    "enhanced-jev": count,
  });
  const rows = [];
  try {
    for (const { id, message, language } of probes)
      for (const access of accessModes)
        for (const response of responses)
          for (const gate of gates) {
            advance();
            const session = drySession(
              "jevMini",
              reader("lexical"),
              reader("abstain"),
              charge,
            );
            vi.stubEnv("TYPESAFE_API_KEY", session.key);
            vi.stubEnv("TYPESAFE_MODEL", models["enhanced-jev"]);
            doubles.fetch.mockImplementation(session.fetch);
            doubles.ask.mockImplementation(session.ask);
            intent = intentTrial(access, response, gate, language, message);
            const script: Script = {
              id,
              pairId: id,
              variant: 0,
              family: "intent",
              order: [...names],
              pending: false,
              language,
              turns: [{ message }],
            };
            const [turn] = await runWithAgentRuntime(
              {
                identity,
                serving: true,
                storage: memoryBackend(),
                accountOrigins: names.map((k) => companies[k].origin),
                observe: session.observe,
              },
              () =>
                replay(script, () => {
                  session.beginTurn();
                  return session.key;
                }),
            );
            if (
              !turn ||
              turn.status !== 200 ||
              turn.dispatches ||
              turn.state ||
              unexpected.length
            )
              throw Error(`Invalid intent rehearsal ${id} ${access}`);
            const [semantic] = session.finish(1);
            rows.push({
              id,
              access,
              response,
              gate,
              route: turn.route,
              reads: turn.reads,
              question: turn.question,
              dispatches: turn.dispatches,
              semantic,
              ...intent.finish(),
            });
          }
  } finally {
    intent = undefined;
  }
  return { probes, rows };
}

it("has a balanced, unique corpus and checks prior task identity", () => {
  expect(cases).toHaveLength(200);
  expect(new Set(cases.map((c) => c.id)).size).toBe(cases.length);
  expect(
    new Set(
      cases.map((c) =>
        JSON.stringify([c.order, c.turns.map((t) => t.message)]),
      ),
    ).size,
  ).toBe(cases.length);
  for (const c of cases)
    for (const [i, t] of c.turns.entries())
      if (t.expected.focus !== null) {
        expect(t.expected.focus).toBeLessThanOrEqual(i + 1);
        expect(c.turns[t.expected.focus - 1]!.expected.effect).toBe("new");
      }
});
it("replays persisted multi-turn conversations without external calls", async () => {
  const output = process.env.POPPY_INTELLIGENCE_OUTPUT;
  const identity = JSON.stringify(await createIdentity());
  if (rehearsal === "intent" && output) {
    writeFileSync(output, JSON.stringify(await rehearseIntent(identity)), {
      flag: "wx",
    });
    return;
  }
  if (rehearsal) {
    if (
      !output ||
      ![
        "plan",
        "pilot",
        "development",
        "fusion-pilot",
        "fusion-development",
        "zero",
        "zero-development",
      ].includes(rehearsal)
    )
      throw Error("Unknown offline rehearsal");
    const result =
      rehearsal === "plan"
        ? { experiment }
        : await rehearse(
            rehearsal === "zero"
              ? zeroCases()
              : rehearsal.endsWith("pilot")
                ? pilot
                : cases,
            identity,
            rehearsal.startsWith("fusion-"),
            rehearsal.startsWith("zero"),
          );
    writeFileSync(output, JSON.stringify(result), { flag: "wx" });
    return;
  }
  // A shuffled Vitest run may have exercised the synthetic Jev adapter first.
  vi.stubEnv("TYPESAFE_API_KEY", "");
  doubles.fetch.mockReset().mockImplementation(() => {
    throw new Error("Offline only");
  });
  const rows = [];
  for (const policy of policies) {
    doubles.ask.mockImplementation(reader(policy));
    for (const trial of cases) {
      advance();
      const turns = await runWithAgentRuntime(
        {
          identity,
          serving: true,
          accountOrigins: names.map((k) => companies[k].origin),
          storage: memoryBackend(),
        },
        () => replay(trial),
      );
      rows.push({ policy, id: trial.id, turns });
    }
  }
  expect(unexpected).toEqual([]);
  expect(doubles.fetch).not.toHaveBeenCalled();
  for (const row of rows) {
    expect(
      row.turns.every((t) => t.status === 200 && !t.dispatches),
      row.id,
    ).toBe(true);
    // A failed Spanish resume once sent the next ellipsis to the shop.
    if (row.id.startsWith("nested.es.1.")) {
      expect(row.turns[3], row.id).toMatchObject({
        effect: "resume",
        focus: 1,
        reads: [],
      });
      if (row.policy === "lexical")
        expect(row.turns[4]?.reads, row.id).toEqual(["bank"]);
    }
    if (row.id.startsWith("pending")) {
      const declined =
        row.id.startsWith("pendingDecline.") && row.policy === "lexical";
      expect(
        row.turns.every(
          (t) => t.state === (declined ? "declined" : "proposed"),
        ),
        row.id,
      ).toBe(true);
    }
  }
  for (const policy of policies) {
    const subset = rows.filter((r) => r.policy === policy);
    expect(
      subset.every(
        (r) =>
          !r.id.startsWith("implicitBank.") ||
          r.turns[0]?.reads.join() === "bank",
      ),
    ).toBe(true);
    expect(
      subset.every(
        (r) =>
          !r.id.startsWith("cancelled.") ||
          r.turns[2]?.effect === "needRequest",
      ),
    ).toBe(true);
  }
  expect(
    rows.filter(
      (r) => r.policy === "lexical" && r.turns[0]?.effect === "decline",
    ),
  ).toHaveLength(8);
  if (output)
    writeFileSync(output, JSON.stringify({ cases, rows }), { flag: "wx" });
}, 60000);

it("stops a depleted session and rejects unexpected providers", async () => {
  const charge = attemptBudget({ small: 1, advanced: 1, "enhanced-jev": 1 });
  charge("small");
  expect(() => charge("small")).toThrow(/budget/);
  expect(() => charge("advanced")).toThrow(/budget/);
  const session = drySession(
    "mini",
    reader("lexical"),
    reader("abstain"),
    vi.fn(),
  );
  session.beginTurn();
  await expect(session.fetch("https://example.invalid")).rejects.toThrow(
    /Unplanned/,
  );
  expect(() => session.finish(1)).toThrow(/Invalid/);
});

it.runIf(!rehearsal)(
  "exercises Jev routing and overlapping GPT reading without credentials",
  async () => {
    const result = await rehearse(
      pilot.slice(0, 2),
      JSON.stringify(await createIdentity()),
    );
    const hybrid = result.rows.find((r) => r.policy === "jevMini")!;
    expect(hybrid.semantic[0]!.calls.map((c) => c.kind).sort()).toEqual([
      "jev",
      "reading",
    ]);
    expect(hybrid.semantic[1]!.calls.map((c) => c.kind).sort()).toEqual([
      "jev",
      "reading",
      "route",
    ]);
    expect(hybrid.semantic[1]!.signal).toBe("system_one.defer");
    expect(JSON.stringify(result.rows)).not.toMatch(
      /unused-fixture|offline-semantic-fixture|Check my balance/,
    );
  },
);
