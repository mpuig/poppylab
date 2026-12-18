import { LOCAL_AGENT_ORIGIN, LOCAL_ORIGINS } from "@poppy-lab/pap-core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { sendMessage } from "./api";
import { checkoutTerms, connected } from "./company-fixture";
import { localNativeTransportOrigin } from "./local-native-transport";
import { canUseLocalVoiceNative } from "./local-native-voice";
import { nativeTurn } from "./native-turn";
import type { Operation, Run } from "./run-types";
import {
  configureBackend,
  createRun,
  loadRun,
  memoryBackend,
  saveRun,
} from "./runs";
import { runWithAgentRuntime } from "./runtime-config";
import { json, type Caller } from "./web";

const { askModel, lookup } = vi.hoisted(() => ({
  askModel: vi.fn<(...args: unknown[]) => unknown>(() => {
    throw new Error("Unexpected Current model turn");
  }),
  lookup: vi.fn(() => {
    throw new Error("Unexpected DNS lookup");
  }),
}));

vi.mock("./observed-model", () => ({
  askModel,
  runModel: askModel,
  summarize: askModel,
}));
vi.mock("node:dns/promises", () => ({ lookup }));
vi.mock("./native-turn", () => ({ nativeTurn: vi.fn() }));

const company = LOCAL_ORIGINS.juniper;
const otherCompany = LOCAL_ORIGINS.lantern;
const remoteCompany = "https://bank.example";
const visitor = "voice-bearer-visitor";

const network = vi.fn(() => {
  throw new Error("Unexpected fetch");
});

let store: ReturnType<typeof memoryBackend>;
let clock = Date.now();

function makeCaller(overrides: Partial<Caller> = {}): Caller {
  return {
    user: () => visitor,
    origin: LOCAL_AGENT_ORIGIN,
    authentic: true,
    localDev: false,
    ip: null,
    signIns: { bind() {}, holds: () => false, release() {} },
    account: { id: "account-1", session: "session-1", via: "bearer" },
    ...overrides,
  };
}

const baseInput = {
  text: "What can you tell me?",
  noDecisions: true as const,
  model: {
    provider: "openai-compatible" as const,
    apiKey: "fixture-not-a-key",
    model: "fixture-model",
  },
};

const reviewRef = {
  company,
  proposal: "fixture-checkout",
  revision: "fixture-revision",
};

function fixtureNativeReply(text = "Fixture Voice Native reply") {
  return json({
    text,
    spoken: text,
    mode: "own",
    language: "en",
  });
}

async function seedConversation(
  setup?: (run: Run) => void,
): Promise<{ id: string; run: Run }> {
  const held = await createRun(visitor);
  setup?.(held.run);
  await saveRun(visitor, held);
  const loaded = await loadRun(visitor, held.id);
  if (!loaded) throw new Error("Failed to load seeded conversation");
  return { id: held.id, run: loaded.run };
}

function addSignedConnection(run: Run, origin = company) {
  run.connections.push({
    ...connected(origin, "Juniper", "poppy:read poppy:write"),
    visitor,
    incarnation: "fixture-connection",
    companyAccount: "fixture-account",
    consentVersion: 1,
  });
}

function addTapOnlyReview(run: Run) {
  addSignedConnection(run, company);
  const connection = run.connections[0]!;
  const op: Operation = {
    operation_id: reviewRef.proposal,
    revision: reviewRef.revision,
    state: "proposed",
    expires_at: new Date(Date.now() + 60_000).toISOString(),
    terms: checkoutTerms(1200),
    account: connection.companyAccount!,
    tapOnly: true,
    requiresHumanApproval: true,
  };
  connection.operations = { [op.operation_id]: op };
  run.asking = { approve: [reviewRef] };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime((clock += 61_000));
  store = memoryBackend();
  configureBackend(store);
  vi.stubEnv("NODE_ENV", "development");
  vi.stubEnv("POPPY_PUBLIC", "false");
  vi.stubEnv("PAP_ALLOW_PRIVATE_NETWORK", "true");
  vi.stubEnv("OPENAI_API_KEY", "");
  vi.stubGlobal("fetch", network);
  vi.clearAllMocks();
  vi.mocked(nativeTurn).mockReset();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  configureBackend(memoryBackend());
  expect(network).not.toHaveBeenCalled();
  expect(lookup).not.toHaveBeenCalled();
});

it("admits local-only Voice turn without transport scope and calls stream.language", async () => {
  const { id } = await seedConversation();
  const caller = makeCaller();
  const language = vi.fn();
  let observedTransport: string | undefined = "unset";
  let observedPlanKind: string | undefined;

  vi.mocked(nativeTurn).mockImplementation(async (turn, plan) => {
    observedTransport = localNativeTransportOrigin();
    observedPlanKind = plan.kind;
    expect(plan.kind).toBe("local");
    if (plan.kind === "local") {
      expect(plan.discovery).toBeUndefined();
      expect(plan.navigation).toBeUndefined();
    }
    expect(turn.voice).toBe(true);
    expect(turn.stream).toBeUndefined();
    return fixtureNativeReply("Hello from local voice");
  });

  const result = await sendMessage(caller, id, baseInput, {
    voice: true,
    stream: {
      text: vi.fn(),
      line: vi.fn(),
      language,
    },
  });

  expect(result.ok).toBe(true);
  expect(nativeTurn).toHaveBeenCalledTimes(1);
  expect(askModel).not.toHaveBeenCalled();
  expect(observedPlanKind).toBe("local");
  expect(observedTransport).toBeUndefined();
  expect(caller.localDev).toBe(false);
  expect(language).toHaveBeenCalledWith("en", "en", undefined);
});

it("admits selected local-demo read with transport scope bound to company", async () => {
  const { id } = await seedConversation((run) => {
    addSignedConnection(run, company);
  });
  const caller = makeCaller();
  const language = vi.fn();
  let observedTransport: string | undefined;

  vi.mocked(nativeTurn).mockImplementation(async (turn, plan) => {
    observedTransport = localNativeTransportOrigin();
    expect(plan.kind).toBe("read");
    if (plan.kind === "read") {
      expect(plan.target.company).toBe(company);
    }
    expect(turn.voice).toBe(true);
    expect(turn.stream).toBeUndefined();
    return fixtureNativeReply("Here is your local read");
  });

  const result = await sendMessage(
    caller,
    id,
    { ...baseInput, company },
    {
      voice: true,
      stream: { text: vi.fn(), line: vi.fn(), language },
    },
  );

  expect(result.ok).toBe(true);
  expect(nativeTurn).toHaveBeenCalledTimes(1);
  expect(askModel).not.toHaveBeenCalled();
  expect(observedTransport).toBe(company);
  expect(localNativeTransportOrigin()).toBeUndefined();
  expect(caller.localDev).toBe(false);
  expect(language).toHaveBeenCalledWith("en", "en", undefined);
});

it("admits sole pending manual tapOnly card review without transport scope", async () => {
  const { id } = await seedConversation((run) => {
    addTapOnlyReview(run);
  });
  const caller = makeCaller();
  let observedTransport: string | undefined = "unset";

  vi.mocked(nativeTurn).mockImplementation(async (turn, plan) => {
    observedTransport = localNativeTransportOrigin();
    expect(plan.kind).toBe("review");
    if (plan.kind === "review") {
      expect(plan.target.company).toBe(company);
      expect(plan.review).toEqual(reviewRef);
    }
    expect(turn.voice).toBe(true);
    return fixtureNativeReply("Reviewing the pending checkout terms");
  });

  const result = await sendMessage(
    caller,
    id,
    { ...baseInput, company, text: "What are the terms of this checkout?" },
    { voice: true },
  );

  expect(result.ok).toBe(true);
  expect(nativeTurn).toHaveBeenCalledTimes(1);
  expect(askModel).not.toHaveBeenCalled();
  expect(observedTransport).toBeUndefined();
  expect(caller.localDev).toBe(false);
});

it("rejects production and publicMode without calling nativeTurn", async () => {
  const { id, run } = await seedConversation();
  const caller = makeCaller();

  vi.stubEnv("NODE_ENV", "production");
  expect(canUseLocalVoiceNative(caller, run, baseInput, { voice: true })).toBe(
    false,
  );

  vi.stubEnv("NODE_ENV", "development");
  vi.stubEnv("POPPY_PUBLIC", "true");
  vi.stubEnv("AGENT_PUBLIC_ORIGIN", "https://agent.example");
  expect(canUseLocalVoiceNative(caller, run, baseInput, { voice: true })).toBe(
    false,
  );

  const result = await sendMessage(caller, id, baseInput, { voice: true });
  expect(result.ok).toBe(true);
  if (result.ok) {
    expect(result.value.messages.at(-1)?.text).toContain(
      "This conversation has no company yet",
    );
  }
  expect(nativeTurn).not.toHaveBeenCalled();

  vi.stubEnv("POPPY_PUBLIC", "false");
  runWithAgentRuntime(
    {
      publicMode: true,
      localOrigins: [company],
    },
    () => {
      expect(
        canUseLocalVoiceNative(caller, run, baseInput, { voice: true }),
      ).toBe(false);
    },
  );
});

it("rejects missing PAP_ALLOW_PRIVATE_NETWORK without calling nativeTurn", async () => {
  const { id, run } = await seedConversation();
  const caller = makeCaller();

  vi.stubEnv("PAP_ALLOW_PRIVATE_NETWORK", "false");
  expect(canUseLocalVoiceNative(caller, run, baseInput, { voice: true })).toBe(
    false,
  );

  const result = await sendMessage(caller, id, baseInput, { voice: true });
  expect(result.ok).toBe(true);
  if (result.ok) {
    expect(result.value.messages.at(-1)?.text).toContain(
      "This conversation has no company yet",
    );
  }
  expect(nativeTurn).not.toHaveBeenCalled();
});

it("rejects missing noDecisions, non-local origin, localDev caller, and server-key-only requests", async () => {
  const { run } = await seedConversation((r) => {
    addSignedConnection(r, remoteCompany);
  });
  const caller = makeCaller();

  // Missing noDecisions
  const withoutNoDecisions = {
    text: baseInput.text,
    model: baseInput.model,
  };
  expect(
    canUseLocalVoiceNative(caller, run, withoutNoDecisions, { voice: true }),
  ).toBe(false);

  // Non-local origin
  expect(
    canUseLocalVoiceNative(
      caller,
      run,
      { ...baseInput, company: remoteCompany },
      { voice: true },
    ),
  ).toBe(false);

  // localDev caller must never enter buffered-voice
  expect(
    canUseLocalVoiceNative(makeCaller({ localDev: true }), run, baseInput, {
      voice: true,
    }),
  ).toBe(false);

  // Never allow serverKey fallback when apiKey is missing
  vi.stubEnv("OPENAI_API_KEY", "sk-server-key-must-not-be-used");
  const localOnly = await seedConversation();
  expect(
    canUseLocalVoiceNative(
      caller,
      localOnly.run,
      {
        ...baseInput,
        model: { provider: "openai-compatible", apiKey: "   " },
      },
      { voice: true },
    ),
  ).toBe(false);

  // Real sendMessage for non-local origin does not invoke nativeTurn
  const remoteResult = await sendMessage(
    caller,
    localOnly.id,
    { ...baseInput, company: remoteCompany },
    { voice: true },
  );
  expect(remoteResult.ok).toBe(false);
  expect(nativeTurn).not.toHaveBeenCalled();

  // Real sendMessage for missing noDecisions on local-only does not invoke nativeTurn
  const noDecisionsResult = await sendMessage(
    caller,
    localOnly.id,
    withoutNoDecisions,
    { voice: true },
  );
  expect(noDecisionsResult.ok).toBe(true);
  if (noDecisionsResult.ok) {
    expect(noDecisionsResult.value.messages.at(-1)?.text).toContain(
      "This conversation has no company yet",
    );
  }
  expect(nativeTurn).not.toHaveBeenCalled();

  // Local origin outside allowedLocalOrigins is rejected
  runWithAgentRuntime(
    {
      publicMode: false,
      localOrigins: [otherCompany],
    },
    () => {
      expect(
        canUseLocalVoiceNative(
          caller,
          run,
          { ...baseInput, company },
          { voice: true },
        ),
      ).toBe(false);
    },
  );
});

it("fails closed with 400 unsupported_native_turn on lease-time drift without Current fallback", async () => {
  const { id } = await seedConversation((run) => {
    addSignedConnection(run, company);
  });
  const caller = makeCaller();
  const key = `run:${id}`;
  const realGet = store.get.bind(store);
  let reads = 0;

  store.get = async (user, name) => {
    const entry = await realGet(user, name);
    if (user === visitor && name === key && entry) {
      reads += 1;
      if (reads >= 3) {
        // Simulate lease-time drift: connection signed out before acquireRun.
        const drifted = structuredClone(entry.value) as Run;
        delete drifted.connections[0]!.accountToken;
        return { ...entry, value: drifted };
      }
    }
    return entry;
  };

  const result = await sendMessage(
    caller,
    id,
    { ...baseInput, company },
    { voice: true },
  );

  expect(reads).toBeGreaterThanOrEqual(3);
  expect(result).toEqual({
    ok: false,
    status: 400,
    code: "unsupported_native_turn",
    error: expect.any(String),
  });
  expect(nativeTurn).not.toHaveBeenCalled();
  expect(askModel).not.toHaveBeenCalled();
});

it("fails closed with 400 unsupported_native_turn on review lease-time drift without Current fallback", async () => {
  const { id } = await seedConversation((run) => {
    addTapOnlyReview(run);
  });
  const caller = makeCaller();
  const key = `run:${id}`;
  const realGet = store.get.bind(store);
  let reads = 0;

  store.get = async (user, name) => {
    const entry = await realGet(user, name);
    if (user === visitor && name === key && entry) {
      reads += 1;
      if (reads >= 3) {
        // Simulate lease-time drift: pending review card was declined before lease.
        const drifted = structuredClone(entry.value) as Run;
        drifted.connections[0]!.operations![reviewRef.proposal]!.state =
          "declined";
        return { ...entry, value: drifted };
      }
    }
    return entry;
  };

  const result = await sendMessage(
    caller,
    id,
    { ...baseInput, company, text: "Tell me the terms" },
    { voice: true },
  );

  expect(reads).toBeGreaterThanOrEqual(3);
  expect(result).toEqual({
    ok: false,
    status: 400,
    code: "unsupported_native_turn",
    error: expect.any(String),
  });
  expect(nativeTurn).not.toHaveBeenCalled();
  expect(askModel).not.toHaveBeenCalled();
});

it("returns 409 turn_interrupted and releases lease when signal aborts", async () => {
  const { id } = await seedConversation();
  const caller = makeCaller();
  const controller = new AbortController();

  vi.mocked(nativeTurn).mockImplementation(async (turn) => {
    expect(turn.modelSignal).toBe(controller.signal);
    controller.abort(new DOMException("Interrupted by caller", "AbortError"));
    turn.modelSignal?.throwIfAborted();
    return fixtureNativeReply();
  });

  const result = await sendMessage(caller, id, baseInput, {
    voice: true,
    signal: controller.signal,
  });

  expect(result).toEqual({
    ok: false,
    status: 409,
    code: "turn_interrupted",
    error: "The voice turn was interrupted.",
  });
  expect(askModel).not.toHaveBeenCalled();
  expect(caller.localDev).toBe(false);

  const after = await loadRun(visitor, id);
  expect(after?.run.busy).toBe(false);
  expect(after?.run.lockId).toBeUndefined();
});
