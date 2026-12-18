import { LOCAL_AGENT_ORIGIN, LOCAL_ORIGINS } from "@poppy-lab/pap-core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createAccount, opaqueId } from "./account-store";
import { startSession } from "./api-sessions";
import { chat } from "./chat";
import { checkoutTerms, connected } from "./company-fixture";
import { reviewTag, shownOperations } from "./shown-operation";
import { account } from "./account";
import { answerConversation } from "./model-conversation";
import { canContinueRead } from "./chat-model-policy";
import {
  askToResume,
  keepRequest,
  signInButtonQuestion,
} from "./chat-questions";
import { localNativeTransportOrigin } from "./local-native-transport";
import { nativeTurn } from "./native-turn";
import {
  currentSelection,
  isPublicSelection,
  NativeWorkspace,
  readHints,
  type NativeSelection,
} from "./native-workspace";
import { apiContract } from "./openapi-runtime";
import type { Operation, Run } from "./run-types";
import { acquireRun, createRun, loadRun, memoryBackend, saveRun } from "./runs";
import { runWithAgentRuntime } from "./runtime-config";
import { signalScopeLoss } from "./scope-loss";
import { recordOwnTurn, shownTranscript } from "./transcript";
import { accountCookie, json, type CookieStore } from "./web";

const { askModel, lookup } = vi.hoisted(() => ({
  askModel: vi.fn<(...args: unknown[]) => unknown>(() => {
    throw new Error("Unexpected ordinary model turn");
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
// Keep browser admission, account and run storage, and the disclosure lifecycle
// real. Replace Native execution so even a successfully admitted turn stays offline.
vi.mock("./native-turn", () => ({ nativeTurn: vi.fn() }));

const company = LOCAL_ORIGINS.juniper;
const otherCompany = LOCAL_ORIGINS.lantern;
const contextQuery = "?action=context";
const body = {
  company,
  provider: "openai-compatible",
  apiKey: "fixture-not-a-key",
  model: "fixture-model",
  message: "Prepare my checkout.",
};
const anonymous: CookieStore = { get: () => undefined, set: vi.fn() };
const network = vi.fn(() => {
  throw new Error("Unexpected fetch");
});

// Each independent browser case has a fresh chat capacity window.
let clock = Date.now();
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime((clock += 61000));
  vi.stubEnv("NODE_ENV", "development");
  vi.stubEnv("POPPY_PUBLIC", "false");
  vi.stubEnv("PAP_ALLOW_PRIVATE_NETWORK", "true");
  vi.stubEnv("OPENAI_API_KEY", undefined);
  vi.stubGlobal("fetch", network);
  vi.clearAllMocks();
  vi.mocked(nativeTurn).mockReset();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  expect(network).not.toHaveBeenCalled();
  expect(lookup).not.toHaveBeenCalled();
  expect(askModel).not.toHaveBeenCalled();
});

function post({
  query = "?action=selected",
  at = LOCAL_AGENT_ORIGIN,
  origin = at,
  conversation = "fixture-conversation",
  disclosure,
  tag,
  accept,
  signal,
  fields = {},
  rawBody,
}: {
  query?: string;
  at?: string;
  origin?: string | null;
  conversation?: string | null;
  disclosure?: string | string[];
  tag?: string | null;
  accept?: string;
  signal?: AbortSignal;
  rawBody?: string;
  fields?: Partial<
    Record<
      | keyof typeof body
      | "url"
      | "answer"
      | "direct"
      | "companies"
      | "noDecisions"
      | "nativeRead"
      | "nativeReview",
      unknown
    >
  >;
} = {}) {
  const headers = new Headers({ "Content-Type": "application/json" });
  if (accept) headers.set("Accept", accept);
  if (tag != null) headers.set("X-Poppy-Review", tag);
  if (origin !== null) headers.set("Origin", origin);
  if (conversation !== null) headers.set("X-Poppy-Conversation", conversation);
  for (const token of [disclosure].flat())
    if (token !== undefined) headers.append("X-Poppy-Disclosure", token);
  return new Request(`${at}/api/chat${query}`, {
    method: "POST",
    headers,
    body: rawBody ?? JSON.stringify({ ...body, ...fields }),
    ...(signal ? { signal } : {}),
  });
}

async function refused(response: Response, status: number, field: object) {
  expect(response.status).toBe(status);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toEqual({
    error: expect.any(String),
    ...field,
  });
}

it.each([
  ["missing browser Origin", { origin: null }],
  ["cross-origin browser request", { origin: "https://elsewhere.example" }],
  [
    "same-origin request on another loopback host",
    { at: LOCAL_AGENT_ORIGIN.replace("localhost", "127.0.0.1") },
  ],
  ["missing Company origin", { fields: { company: undefined } }],
  ["changed Company origin", { fields: { company: `${company}/` } }],
  ["missing conversation", { conversation: null }],
  ["unknown action", { query: "?action=Selected" }],
  ["repeated action", { query: "?action=selected&action=selected" }],
  ["conflicting actions", { query: "?action=selected&action=disclose" }],
  [
    "disclosure header without an action",
    { query: "", disclosure: "fixture-disclosure" },
  ],
  ["disclose action without a header", { query: "?action=disclose" }],
  ["disclosure header on selection", { disclosure: "fixture-disclosure" }],
  ["an empty review header on selection", { tag: "" }],
  ["malformed JSON", { rawBody: "{" }],
  ["ordinary provider substituted", { fields: { provider: "demo" } }],
  ["ordinary Company URL supplied", { fields: { url: company } }],
  [
    "ordinary answer supplied",
    { fields: { message: undefined, answer: { company } } },
  ],
  ["ordinary Direct action supplied", { fields: { direct: "say" } }],
] satisfies [string, NonNullable<Parameters<typeof post>[0]>][])(
  "rejects %s at the browser facade without falling through to ordinary chat",
  (_label, input) =>
    withLocalRuntime(async () => {
      const { owner, send } = await browserConversation();
      const response = await send(input);
      await refused(response, 409, { code: "local_selection_required" });
      expect(response.headers.has("x-poppy-conversation")).toBe(false);
      expect(owner.set).not.toHaveBeenCalled();
      expect(nativeTurn).not.toHaveBeenCalled();
    }),
);

it.each([
  ["test", "false"],
  ["production", "false"],
  ["development", "true"],
  ["production", "true"],
])(
  "refuses local controls in %s with public mode %s",
  async (env, isPublic) => {
    vi.stubEnv("NODE_ENV", env);
    vi.stubEnv("POPPY_PUBLIC", isPublic);
    vi.stubEnv("AGENT_PUBLIC_ORIGIN", "https://agent.example");
    for (const input of [
      {},
      { query: contextQuery },
      { query: "", disclosure: "fixture-disclosure" },
    ]) {
      const response = await chat(post(input), anonymous);
      await refused(response, 400, { error: "Local action unavailable." });
      expect(response.headers.has("x-poppy-conversation")).toBe(false);
    }
    expect(anonymous.set).not.toHaveBeenCalled();
    expect(nativeTurn).not.toHaveBeenCalled();
  },
);

const operation = "prepare_checkout";
const schema = {
  type: "object",
  properties: { day: { type: "string" } },
  required: ["day"],
};
const spec = {
  openapi: "3.0.0",
  paths: {
    "/checkout": {
      post: {
        operationId: operation,
        "x-poppy-proposal": true,
        responses: { "403": { description: "Approval required" } },
        requestBody: {
          required: true,
          content: { "application/json": { schema } },
        },
      },
    },
  },
};

const withLocalRuntime = (
  test: () => Promise<void>,
  localOrigins: readonly string[] = [company],
) => runWithAgentRuntime({ storage: memoryBackend(), localOrigins }, test);

type Connections = Run["connections"];

async function browserConversation(
  connections: (
    signed: Connections[number] & { visitor: string },
  ) => Connections = (signed) => [signed],
  seed?: (run: Run) => void,
) {
  const passkey = {
    id: opaqueId(),
    credentialId: "fixture",
    publicKey: "fixture",
    counter: 0,
    transports: [],
    backedUp: false,
    name: "Fixture",
    created: Date.now(),
  };
  const user = opaqueId();
  const account = await createAccount({ id: opaqueId(), user, passkey });
  const browser = async (device: string): Promise<CookieStore> => {
    const session = await startSession(account, {
      kind: "browser",
      device,
      passkey,
    });
    if (session?.kind !== "browser")
      throw new Error("Fixture browser session unavailable");
    return {
      get: (name) =>
        name === accountCookie() ? { value: session.cookie } : undefined,
      set: vi.fn(),
    };
  };
  const owner = await browser("First browser");
  const other = await browser("Second browser");
  const held = await createRun(user, company);
  held.run.connections = connections({
    ...connected(company, "Juniper", "poppy:read poppy:write"),
    visitor: user,
    incarnation: "fixture-connection",
    companyAccount: "fixture-account",
    consentVersion: 1,
  });
  seed?.(held.run);
  await saveRun(user, held);
  return {
    owner,
    other,
    visitor: user,
    id: held.id,
    send: (input: Parameters<typeof post>[0], cookies = owner) =>
      chat(post({ conversation: held.id, ...input }), cookies),
    readRun: () => loadRun(user, held.id),
  };
}

const fixtureNativeReply = (): Awaited<ReturnType<typeof nativeTurn>> =>
  json({
    text: "Fixture Native reply",
    spoken: "Fixture Native reply",
    mode: "own",
    language: "en",
    trace: [],
  });

function expectNativeRead() {
  expect(nativeTurn).toHaveBeenCalledTimes(1);
  expect(vi.mocked(nativeTurn).mock.calls[0]?.[1]).toMatchObject({
    kind: "read",
    target: { company },
  });
}

async function expectContextRefused(
  { send, readRun }: Awaited<ReturnType<typeof browserConversation>>,
  fields: NonNullable<Parameters<typeof post>[0]>["fields"] = {},
  tag?: string | null,
) {
  const before = (await readRun())?.run;
  expect(before).toBeDefined();
  const response = await send({
    query: contextQuery,
    fields,
    ...(tag !== undefined ? { tag } : {}),
  });
  expect(response.status).toBeGreaterThanOrEqual(400);
  expect(response.status).toBeLessThan(500);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(nativeTurn).not.toHaveBeenCalled();
  const after = (await readRun())?.run;
  expect(after?.transcript).toEqual(before?.transcript);
  expect(after?.connections).toEqual(before?.connections);
  expect(after?.asking).toEqual(before?.asking);
  expect(after?.waiting).toEqual(before?.waiting);
}

it("admits context as a Native read for the sole connected Company with a matching local grant", () =>
  withLocalRuntime(async () => {
    const { send } = await browserConversation();
    vi.mocked(nativeTurn).mockResolvedValue(fixtureNativeReply());
    expect((await send({ query: contextQuery })).status).toBe(200);
    expectNativeRead();
  }));

it.each([
  ["no connected Company", () => []],
  [
    "a sole connected Company without a grant",
    () => [connected(company, "Juniper")],
  ],
] satisfies [string, () => Connections][])(
  "refuses context with %s without falling back",
  (_label, connections) =>
    withLocalRuntime(async () => {
      await expectContextRefused(await browserConversation(connections));
    }),
);

it.each([
  ["missing", undefined],
  ["different", otherCompany],
])(
  "does not auto-select the sole Company when the body company is %s",
  (_label, requested) =>
    withLocalRuntime(async () => {
      await expectContextRefused(await browserConversation(), {
        company: requested,
      });
    }, [company, otherCompany]),
);

it("refuses context if the sole granted Company is not enabled for local transport", () =>
  withLocalRuntime(async () => {
    await expectContextRefused(await browserConversation());
  }, [otherCompany]));

it.each([
  ["signed in", "poppy:read poppy:write"],
  ["signed out", undefined],
])(
  "refuses context when a second connected Company is %s, but still permits selected",
  (_label, scopes) =>
    withLocalRuntime(async () => {
      const conversation = await browserConversation((signed) => [
        signed,
        {
          ...connected(otherCompany, "Lantern", scopes),
          visitor: signed.visitor,
          incarnation: "fixture-other-connection",
          ...(scopes
            ? { companyAccount: "fixture-other-account", consentVersion: 1 }
            : {}),
        },
      ]);
      vi.mocked(nativeTurn).mockResolvedValue(fixtureNativeReply());
      expect((await conversation.send({})).status).toBe(200);
      expectNativeRead();
      vi.mocked(nativeTurn).mockClear();
      await expectContextRefused(conversation);
      expect((await conversation.send({})).status).toBe(200);
      expectNativeRead();
    }, [company, otherCompany]),
);

const reviewRef = {
  company,
  proposal: "fixture-checkout",
  revision: "fixture-revision",
};
const reviewFields = {
  message: "What would I approve?",
  noDecisions: true,
};

const tag = reviewTag(company, {
  operation_id: reviewRef.proposal,
  revision: reviewRef.revision,
});
async function reviewConversation(change?: (run: Run, op: Operation) => void) {
  const fixture = await browserConversation(undefined, (run) => {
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
    change?.(run, op);
  });
  return {
    ...fixture,
    send: (input: Parameters<typeof post>[0], cookies = fixture.owner) =>
      fixture.send(
        { ...(input?.query === contextQuery ? { tag } : {}), ...input },
        cookies,
      ),
  };
}

it.each([null, "stale"])("rejects contextual review with tag %s", (value) =>
  withLocalRuntime(async () => {
    await expectContextRefused(await reviewConversation(), reviewFields, value);
  }),
);
it("never converts a stale review into an idle read", () =>
  withLocalRuntime(async () => {
    await expectContextRefused(await browserConversation(), reviewFields, tag);
  }));

function finishedManualConversation(
  state: "declined" | "succeeded",
  change?: (run: Run, op: Operation) => void,
) {
  return reviewConversation((run, op) => {
    op.state = state;
    change?.(run, op);
  });
}

const idleReadFields = { message: "What are the store hours today?" };

it("projects exact residual eligibility after a browser decline and upon reload", () =>
  withLocalRuntime(async () => {
    const { id, owner, readRun } = await reviewConversation();
    const response = await account(
      new Request(`${LOCAL_AGENT_ORIGIN}/api/account`, {
        method: "POST",
        headers: {
          Origin: LOCAL_AGENT_ORIGIN,
          "Content-Type": "application/json",
          "X-Poppy-Conversation": id,
          "X-PAP-Company": company,
        },
        body: JSON.stringify({
          action: "decline",
          id: reviewRef.proposal,
          revision: reviewRef.revision,
        }),
      }),
      owner,
    );
    expect(await response.json()).toMatchObject({
      operation: { state: "declined", answeredPrompt: true },
    });
    const run = (await readRun())!.run;
    const shown = () => shownOperations(run.connections[0], run)[0];
    expect(shown()?.answeredPrompt).toBe(true);
    expect(shown()?.reviewTag).toBeUndefined();
    run.asking = { approve: [{ ...reviewRef, revision: "wrong" }] };
    expect(shown()?.answeredPrompt).toBeUndefined();
    run.asking = { approve: [reviewRef] };
    run.waiting = "Another request";
    expect(shown()?.answeredPrompt).toBeUndefined();
  }));

it.each(["declined", "succeeded"] as const)(
  "admits a contextual read and clears only the exact approval question after a manual card is %s",
  (state) =>
    withLocalRuntime(async () => {
      const { send, readRun } = await finishedManualConversation(state);
      const before = (await readRun())!.run;
      expect(before.asking).toEqual({ approve: [reviewRef] });
      expect(before.connections[0]?.operations).toMatchObject({
        [reviewRef.proposal]: { state, revision: reviewRef.revision },
      });
      vi.mocked(nativeTurn).mockResolvedValue(fixtureNativeReply());

      const response = await send({
        query: contextQuery,
        fields: idleReadFields,
        tag: null,
      });
      expect(response.status).toBe(200);
      expectNativeRead();
      const after = (await readRun())!.run;
      expect(after.asking).toBeUndefined();
      expect(after.connections[0]?.operations).toEqual(
        before.connections[0]?.operations,
      );
    }),
);

it.each([
  ["matching", tag],
  ["stale", "stale"],
])(
  "never converts a %s review tag on a finished manual card into an idle read",
  (_label, finishedTag) =>
    withLocalRuntime(async () => {
      await expectContextRefused(
        await finishedManualConversation("succeeded"),
        reviewFields,
        finishedTag,
      );
    }),
);

it.each([
  [
    "a stale approval revision",
    (run) => {
      run.asking = { approve: [{ ...reviewRef, revision: "older-revision" }] };
    },
  ],
  [
    "an unrelated approval prompt",
    (run) => {
      run.asking = { approve: [{ ...reviewRef, proposal: "other-checkout" }] };
    },
  ],
  [
    "a waiting request",
    (run) => {
      run.waiting = "Continue my other request";
    },
  ],
  [
    "another pending proposal",
    (run, op) => {
      run.connections[0]!.operations!["other-checkout"] = {
        ...op,
        operation_id: "other-checkout",
        state: "proposed",
      };
    },
  ],
  [
    "another uncertain operation",
    (run, op) => {
      run.connections[0]!.operations!["other-checkout"] = {
        ...op,
        operation_id: "other-checkout",
        state: "uncertain",
        request: { url: `${company}/checkout`, body: { day: "Saturday" } },
      };
    },
  ],
] satisfies [string, (run: Run, op: Operation) => void][])(
  "does not clear the approval question or start a contextual read with %s after a manual decline",
  (_label, change) =>
    withLocalRuntime(async () => {
      await expectContextRefused(
        await finishedManualConversation("declined", change),
        idleReadFields,
        null,
      );
    }),
);

it.each([
  ["context", contextQuery, reviewFields],
  ["explicit selection", "?action=selected", { message: reviewFields.message }],
] as const)(
  "admits %s review of the exact stored manual card under the run lease",
  (_label, query, fields) =>
    withLocalRuntime(async () => {
      const { send, readRun } = await reviewConversation();
      const before = (await readRun())!.run;
      let storedDuringReview: Run | undefined;
      let lockDuringReview: string | undefined;
      const execute = vi.mocked(nativeTurn);
      execute.mockImplementation(async (turn) => {
        lockDuringReview = turn.conversation.lockId;
        storedDuringReview = (await readRun())?.run;
        return fixtureNativeReply();
      });

      expect((await send({ query, fields })).status).toBe(200);
      expect(execute).toHaveBeenCalledTimes(1);
      const [turn, plan] = execute.mock.calls[0]!;
      expect(storedDuringReview).toMatchObject({
        busy: true,
        lockId: expect.any(String),
      });
      expect(storedDuringReview?.busyUntil).toBeGreaterThan(Date.now());
      expect(lockDuringReview).toBe(storedDuringReview?.lockId);
      expect(turn.noDecisions).toBe(true);
      expect(plan).toMatchObject({
        kind: "review",
        target: { company },
        review: reviewRef,
      });
      const after = (await readRun())!.run;
      expect(after.asking).toEqual(before.asking);
      expect(after.connections[0]?.operations).toEqual(
        before.connections[0]?.operations,
      );
    }),
);

it.each([
  [
    "a second connection",
    (run) => {
      run.connections.push(connected(otherCompany, "Lantern"));
    },
  ],
  [
    "a signed-out Company",
    (run) => {
      delete run.connections[0]!.token;
      delete run.connections[0]!.accountToken;
    },
  ],
  [
    "a competing proposal",
    (run, op) => {
      run.connections[0]!.operations!["fixture-competing"] = {
        ...op,
        operation_id: "fixture-competing",
      };
    },
  ],
  [
    "a competing waiting request",
    (run) => {
      run.waiting = "Continue my other request";
    },
  ],
  [
    "a stale question revision",
    (_run, op) => {
      op.revision = "fixture-new-revision";
    },
  ],
  [
    "expired terms",
    (_run, op) => {
      op.expires_at = new Date(Date.now() - 1).toISOString();
    },
  ],
  [
    "a non-manual proposal",
    (_run, op) => {
      delete op.tapOnly;
    },
  ],
  [
    "a missing stored question",
    (run) => {
      delete run.asking;
    },
  ],
  [
    "an ambiguous stored question",
    (run) => {
      run.asking = { approve: [reviewRef], which: true };
    },
  ],
] satisfies [string, (run: Run, op: Operation) => void][])(
  "refuses contextual review with %s without falling back",
  (_label, change) =>
    withLocalRuntime(async () => {
      await expectContextRefused(
        await reviewConversation(change),
        reviewFields,
      );
    }, [company, otherCompany]),
);

it.each([undefined, false, "true"])(
  "refuses contextual review when noDecisions is %s",
  (noDecisions) =>
    withLocalRuntime(async () => {
      await expectContextRefused(await reviewConversation(), {
        ...reviewFields,
        noDecisions,
      });
    }),
);

it("does not let a client review ref substitute for a missing saved question", () =>
  withLocalRuntime(async () => {
    const conversation = await reviewConversation((run) => {
      delete run.asking;
    });
    await expectContextRefused(conversation, {
      ...reviewFields,
      nativeReview: reviewRef,
    });
  }));

it("refuses a client approval answer even for the exact saved review card", () =>
  withLocalRuntime(async () => {
    await expectContextRefused(await reviewConversation(), {
      ...reviewFields,
      message: undefined,
      answer: { approve: reviewRef },
    });
  }));

const local = {
  query: "?action=local",
  fields: { company: undefined, companies: true, noDecisions: true },
};

it("offers only local tools and public discovery after deselection", () =>
  withLocalRuntime(async () => {
    const { send } = await browserConversation();
    vi.mocked(nativeTurn).mockResolvedValue(fixtureNativeReply());
    expect((await send(local)).status).toBe(200);
    expect(vi.mocked(nativeTurn).mock.calls[0]?.[1]).toEqual({
      kind: "local",
      navigation: "optional",
      discovery: true,
      window: undefined,
    });
  }));

it.each([
  { company },
  { noDecisions: false },
  { companies: false },
  { nativeRead: true },
  { url: company },
])("refuses altered unselected input %o without ordinary routing", (fields) =>
  withLocalRuntime(async () => {
    const { send } = await browserConversation();
    expect(
      (await send({ ...local, fields: { ...local.fields, ...fields } })).ok,
    ).toBe(false);
    expect(nativeTurn).not.toHaveBeenCalled();
  }),
);

it("rejects unselected discovery when a connected origin is disabled", () =>
  withLocalRuntime(async () => {
    const { send } = await browserConversation((signed) => [
      signed,
      connected(otherCompany, "Other"),
    ]);
    expect((await send(local)).ok).toBe(false);
    expect(nativeTurn).not.toHaveBeenCalled();
  }));

async function stagedDisclosure() {
  const conversation = await browserConversation();
  const { send } = conversation;
  vi.mocked(nativeTurn).mockImplementation(async (turn, plan, draft) => {
    if (plan.kind === "read" && typeof plan.target === "object") {
      const url = `${company}/openapi.json`;
      const contract = apiContract(url, spec);
      Object.assign(readHints(plan.target)!, {
        inspected: contract,
        proposals: {
          url,
          contract,
          json: JSON.stringify(spec),
          options: [{ operation, schema, description: "Prepare checkout" }],
        },
      });
    } else if (plan.kind === "prepare" && plan.preparation.kind === "draft") {
      turn.scope.connection = turn.conversation.connections[0]!;
      plan.preparation.operation = operation;
      plan.preparation.optionalSchema = schema;
      draft(JSON.stringify({ day: "Saturday" }));
    } else if (
      plan.kind !== "prepare" ||
      plan.preparation.kind !== "disclosed"
    ) {
      throw new Error("Unexpected fixture plan");
    }
    return fixtureNativeReply();
  });

  const selected = await send({});
  expect(selected.status).toBe(200);
  const response = await send({ query: "?action=draft" });
  expect(response.status).toBe(200);
  const { disclosure } = await response.json();
  expect(disclosure).toEqual({
    id: expect.any(String),
    company,
    operation,
    url: `${company}/checkout`,
    body: '{"day":"Saturday"}',
  });
  vi.mocked(nativeTurn).mockClear();
  return { ...conversation, token: disclosure.id as string };
}

it.each(["intervening read", "premature disclosure", "expiry"])(
  "never publishes a late preview after %s",
  (reason) =>
    withLocalRuntime(async () => {
      const { send, token } = await stagedDisclosure();
      const preview = NativeWorkspace.prototype.previewDraft;
      let intervened = false;
      const spy = vi
        .spyOn(NativeWorkspace.prototype, "previewDraft")
        .mockImplementationOnce(async function (this: NativeWorkspace, card) {
          const result = await preview.call(this, card);
          if (reason === "expiry") vi.setSystemTime(Date.now() + 121000);
          else if (reason === "intervening read")
            expect((await send({})).status).toBe(200);
          else
            expect(
              (await send({ query: "?action=disclose", disclosure: token })).ok,
            ).toBe(false);
          intervened = true;
          return result;
        });
      try {
        const response = await send({ query: "?action=draft" });
        expect(intervened).toBe(true);
        expect(response.status).toBe(409);
        expect(await response.json()).not.toHaveProperty("disclosure");
        expect(
          (await send({ query: "?action=disclose", disclosure: token })).ok,
        ).toBe(false);
      } finally {
        spy.mockRestore();
      }
    }),
);

it("retires the selected workspace on an unselected local turn", () =>
  withLocalRuntime(async () => {
    const { send, token } = await stagedDisclosure();
    vi.mocked(nativeTurn).mockResolvedValueOnce(fixtureNativeReply());
    expect((await send(local)).status).toBe(200);
    vi.mocked(nativeTurn).mockClear();
    await refused(
      await send({ query: "?action=disclose", disclosure: token }),
      400,
      {
        code: "unsupported_native_turn",
      },
    );
    await refused(await send({ query: "?action=draft" }), 400, {
      code: "unsupported_native_turn",
    });
    expect(nativeTurn).not.toHaveBeenCalled();
  }));

it("does not let a second browser session for the same account use the first session's disclosure", () =>
  withLocalRuntime(async () => {
    const { send, other, token, readRun } = await stagedDisclosure();
    const before = (await readRun())?.run.transcript;
    const input = { query: "?action=disclose", disclosure: token };
    await refused(await send(input, other), 400, {
      code: "unsupported_native_turn",
    });
    expect(nativeTurn).not.toHaveBeenCalled();
    expect((await readRun())?.run.transcript).toEqual(before);
    expect((await send(input)).status).toBe(200);
    expect(nativeTurn).toHaveBeenCalledTimes(1);
  }));

it.each([
  ["a changed token", (token: string) => ({ disclosure: `${token}-altered` })],
  ["a duplicate header", (token: string) => ({ disclosure: [token, token] })],
  [
    "changed model settings",
    (token: string) => ({
      disclosure: token,
      fields: { model: "other-model" },
    }),
  ],
] as const)(
  "does not use an issued disclosure with %s or fall back to ordinary chat",
  (_label, change) =>
    withLocalRuntime(async () => {
      const { send, token, readRun } = await stagedDisclosure();
      const before = (await readRun())?.run.transcript;
      await refused(
        await send({ query: "?action=disclose", ...change(token) }),
        400,
        { code: "unsupported_native_turn" },
      );
      expect(
        (await send({ query: "?action=disclose", disclosure: token })).ok,
      ).toBe(false);
      expect(nativeTurn).not.toHaveBeenCalled();
      expect((await readRun())?.run.transcript).toEqual(before);
    }),
);

const forgetQuery = "?action=forget";
const prepareForget = '{"prepare":true}';
type BrowserConversation = Awaited<ReturnType<typeof browserConversation>>;
type ForgetRequest = Omit<NonNullable<Parameters<typeof post>[0]>, "fields">;

function sendForget(
  conversation: BrowserConversation,
  input: ForgetRequest = {},
  cookies = conversation.owner,
) {
  return conversation.send(
    { query: forgetQuery, rawBody: prepareForget, ...input },
    cookies,
  );
}

const confirmForget = (challenge: string) => ({
  rawBody: JSON.stringify({ confirm: challenge }),
});

async function forgetChallenge(conversation: BrowserConversation) {
  const response = await sendForget(conversation);
  expect(response.status).toBe(200);
  const reply = await response.json();
  expect(reply).toEqual({
    challenge: expect.any(String),
    turns: expect.any(Number),
  });
  expect(reply.challenge).not.toHaveLength(0);
  return reply.challenge as string;
}

async function expectForgetRefused(
  conversation: BrowserConversation,
  input?: ForgetRequest,
  cookies?: CookieStore,
) {
  const before = (await conversation.readRun())?.run;
  expect((await sendForget(conversation, input, cookies)).ok).toBe(false);
  expect((await conversation.readRun())?.run).toEqual(before);
  expect(nativeTurn).not.toHaveBeenCalled();
}

function seedForgetMemory(run: Run) {
  run.calls = 1;
  run.memoryGeneration = "fixture-memory-generation";
  run.history = [{ role: "user", content: "Private model context." }];
  run.transcript = [{ role: "user", content: "Visible checkout request." }];
  run.summary = {
    text: "Earlier private model context.",
    through: 1,
    at: Date.now(),
    companies: [company],
    accounts: [],
    held: {},
  };
  run.connections[0]!.publicHistory = [
    { role: "user", content: "Earlier signed-out model context." },
  ];
}

it("forgets only model memory after explicit preparation and confirmation, and denies replay", () =>
  withLocalRuntime(async () => {
    const conversation = await finishedManualConversation(
      "succeeded",
      (run) => {
        delete run.asking;
        seedForgetMemory(run);
      },
    );
    const before = (await conversation.readRun())!.run;
    expect(before.connections[0]?.operations).toMatchObject({
      [reviewRef.proposal]: { state: "succeeded" },
    });
    const challenge = await forgetChallenge(conversation);
    expect((await conversation.readRun())?.run).toEqual(before);

    const response = await sendForget(conversation, confirmForget(challenge));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ forgotten: true });
    const after = (await conversation.readRun())!.run;
    expect(after.memoryGeneration).toEqual(expect.any(String));
    expect(after.memoryGeneration).not.toBe(before.memoryGeneration);
    expect(after.history).toEqual([]);
    expect(after.summary).toBeUndefined();
    expect(after.connections).toEqual(
      before.connections.map(
        ({ publicHistory: _memory, ...connection }) => connection,
      ),
    );
    expect(after.transcript).toEqual(before.transcript);
    expect(after.calls).toBe(before.calls);
    await expectForgetRefused(conversation, confirmForget(challenge));
  }));

it.each([
  ["no Origin", { origin: null }],
  ["a foreign Origin", { origin: "https://elsewhere.example" }],
  [
    "an alternate loopback host",
    { at: LOCAL_AGENT_ORIGIN.replace("localhost", "127.0.0.1") },
  ],
  ["no conversation header", { conversation: null }],
  ["an unknown conversation", { conversation: "unknown-conversation" }],
  ["a second action", { query: `${forgetQuery}&action=forget` }],
  ["an encoded action", { query: "?action=%66orget" }],
  ["an additional query parameter", { query: `${forgetQuery}&extra=1` }],
  ["a disclosure header", { disclosure: "" }],
  ["a review header", { tag: "fixture-review" }],
  ["malformed JSON", { rawBody: "{" }],
  ["an array body", { rawBody: '[{"prepare":true}]' }],
  ["a nonliteral prepare value", { rawBody: '{"prepare":"true"}' }],
  ["an extra field", { rawBody: '{"prepare":true,"message":"Forget"}' }],
  [
    "both prepare and confirm",
    { rawBody: '{"prepare":true,"confirm":"fixture"}' },
  ],
  ["a non-string confirmation", { rawBody: '{"confirm":true}' }],
  ["an unissued challenge", confirmForget("never-issued")],
] satisfies [string, ForgetRequest][])(
  "refuses forget with %s without changing the run",
  (_label, input) =>
    withLocalRuntime(async () => {
      const conversation = await browserConversation(
        undefined,
        seedForgetMemory,
      );
      await expectForgetRefused(conversation, input);
    }),
);

it.each([
  ["production", "false"],
  ["test", "false"],
  ["development", "true"],
])("refuses forget in %s with public mode %s", (env, isPublic) => {
  vi.stubEnv("NODE_ENV", env);
  vi.stubEnv("POPPY_PUBLIC", isPublic);
  vi.stubEnv("AGENT_PUBLIC_ORIGIN", "https://agent.example");
  return withLocalRuntime(async () => {
    const conversation = await browserConversation(undefined, seedForgetMemory);
    await expectForgetRefused(conversation);
  });
});

it.each([
  ["no connections", () => []],
  [
    "a connected Company outside the enabled origins",
    (signed) => [signed, connected(otherCompany, "Lantern")],
  ],
] satisfies [string, (signed: Connections[number]) => Connections][])(
  "refuses forget with %s",
  (_label, connections) =>
    withLocalRuntime(async () => {
      await expectForgetRefused(await browserConversation(connections));
    }),
);

it("refuses forget when local Company origins are disabled", () =>
  withLocalRuntime(async () => {
    await expectForgetRefused(
      await browserConversation(undefined, seedForgetMemory),
    );
  }, []));

it("refuses forget without an existing visitor or with another account's cookie", () =>
  withLocalRuntime(async () => {
    const conversation = await browserConversation(undefined, seedForgetMemory);
    const foreign = await browserConversation();
    await expectForgetRefused(conversation, {}, anonymous);
    expect(anonymous.set).not.toHaveBeenCalled();
    await expectForgetRefused(conversation, {}, foreign.owner);
  }));

it("refuses forget while a proposal awaits approval", () =>
  withLocalRuntime(async () => {
    const conversation = await reviewConversation(seedForgetMemory);
    await expectForgetRefused(conversation);
  }));

it.each(["expiry", "a stored version change"])(
  "refuses to confirm forget after %s",
  (reason) =>
    withLocalRuntime(async () => {
      const conversation = await browserConversation(
        undefined,
        seedForgetMemory,
      );
      const challenge = await forgetChallenge(conversation);
      if (reason === "expiry") {
        vi.setSystemTime(Date.now() + 120_001);
      } else {
        const before = (await conversation.readRun())!;
        const held = await acquireRun(conversation.visitor, conversation.id);
        if (!held || held === "busy")
          throw new Error("Expected to hold the fixture");
        await saveRun(conversation.visitor, held);
        const after = (await conversation.readRun())!;
        expect(after.run).toEqual(before.run);
        expect(after.version).toBeGreaterThan(before.version);
      }
      await expectForgetRefused(conversation, confirmForget(challenge));
    }),
);

it("refuses to prepare or confirm forget while competing work holds the run", () =>
  withLocalRuntime(async () => {
    const conversation = await browserConversation(undefined, seedForgetMemory);
    const challenge = await forgetChallenge(conversation);
    const held = await acquireRun(conversation.visitor, conversation.id);
    if (!held || held === "busy")
      throw new Error("Expected to hold the fixture");
    try {
      await expectForgetRefused(conversation);
      await expectForgetRefused(conversation, confirmForget(challenge));
    } finally {
      await saveRun(conversation.visitor, held);
    }
  }));

it("replaces a cancelled preparation without accepting its challenge", () =>
  withLocalRuntime(async () => {
    const conversation = await browserConversation(undefined, seedForgetMemory);
    const first = await forgetChallenge(conversation);
    const next = await forgetChallenge(conversation);
    await expectForgetRefused(conversation, confirmForget(first));
    expect((await sendForget(conversation, confirmForget(next))).status).toBe(
      200,
    );
  }));

it("refuses a live forget challenge in a confirmation with extra fields", () =>
  withLocalRuntime(async () => {
    const conversation = await browserConversation(undefined, seedForgetMemory);
    const challenge = await forgetChallenge(conversation);
    await expectForgetRefused(conversation, {
      rawBody: JSON.stringify({ confirm: challenge, message: "Forget" }),
    });
  }));

it("binds forget confirmation to its browser session, visitor and conversation", () =>
  withLocalRuntime(async () => {
    const conversation = await browserConversation(undefined, seedForgetMemory);
    const bystander = await browserConversation();
    const sibling = await createRun(conversation.visitor, company);
    sibling.run.connections = structuredClone(
      (await conversation.readRun())!.run.connections,
    );
    seedForgetMemory(sibling.run);
    await saveRun(conversation.visitor, sibling);
    const challenge = await forgetChallenge(conversation);
    const input = confirmForget(challenge);
    await expectForgetRefused(conversation, input, conversation.other);
    await expectForgetRefused(conversation, input, bystander.owner);

    const beforeSibling = (await loadRun(conversation.visitor, sibling.id))!
      .run;
    await expectForgetRefused(conversation, {
      ...input,
      conversation: sibling.id,
    });
    expect((await loadRun(conversation.visitor, sibling.id))?.run).toEqual(
      beforeSibling,
    );
    expect((await sendForget(conversation, input)).status).toBe(200);
  }));

it.each(["local", "context", "selected", "draft"] as const)(
  "propagates request abort to HeldTurn.modelSignal for non-mutating local action %s",
  (action) =>
    withLocalRuntime(async () => {
      const conversation =
        action === "draft"
          ? await stagedDisclosure()
          : await browserConversation();
      const before = (await conversation.readRun())!.run;
      const controller = new AbortController();
      let seenSignal: AbortSignal | undefined;
      vi.mocked(nativeTurn).mockImplementationOnce(async (turn) => {
        seenSignal = turn.modelSignal;
        expect(seenSignal).toBeDefined();
        expect(seenSignal?.aborted).toBe(false);
        controller.abort();
        expect(seenSignal?.aborted).toBe(true);
        seenSignal?.throwIfAborted();
        return fixtureNativeReply();
      });

      const request =
        action === "local"
          ? { ...local, signal: controller.signal }
          : action === "context"
            ? { query: contextQuery, signal: controller.signal }
            : action === "draft"
              ? { query: "?action=draft", signal: controller.signal }
              : { signal: controller.signal };
      const response = await conversation.send(request);
      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({
        code: "turn_interrupted",
        error: "The turn was interrupted.",
      });
      expect(seenSignal?.aborted).toBe(true);
      const after = (await conversation.readRun())!.run;
      expect(after.transcript).toEqual(before.transcript);
      expect(after.busy).toBeFalsy();

      vi.mocked(nativeTurn).mockResolvedValueOnce(fixtureNativeReply());
      const next = await conversation.send(
        action === "local" ? local : { query: "?action=selected" },
      );
      expect(next.status).toBe(200);
    }),
);

it("never propagates request abort into action=disclose", () =>
  withLocalRuntime(async () => {
    const { send, token } = await stagedDisclosure();
    const controller = new AbortController();
    let seenSignal: AbortSignal | undefined = controller.signal;
    vi.mocked(nativeTurn).mockImplementationOnce(async (turn) => {
      seenSignal = turn.modelSignal;
      controller.abort();
      return fixtureNativeReply();
    });

    const response = await send({
      query: "?action=disclose",
      disclosure: token,
      signal: controller.signal,
    });
    expect(seenSignal).toBeUndefined();
    expect(response.status).toBe(200);
  }));

it("discards a late provider response after request abort, publishes no transcript or events, and releases the run lease", () =>
  withLocalRuntime(async () => {
    const { send, readRun } = await browserConversation();
    const before = (await readRun())!.run;
    const controller = new AbortController();
    let providerSignal: AbortSignal | undefined;
    askModel.mockImplementationOnce(async (...args) => {
      const config = args[3] as { signal?: AbortSignal } | undefined;
      providerSignal = config?.signal;
      expect(providerSignal).toBeDefined();
      expect(providerSignal?.aborted).toBe(false);
      controller.abort();
      expect(providerSignal?.aborted).toBe(true);
      // Provider double deliberately ignores cancellation and resolves late.
      return "Late discarded answer.";
    });
    vi.mocked(nativeTurn).mockImplementationOnce(async (turn) => {
      const text = await answerConversation(turn, {
        prepare: () => ({ instructions: "Answer briefly.", tools: {} }),
        unanswered: () => "No answer.",
      });
      recordOwnTurn(
        turn.conversation,
        turn.conversation.connections[0]!,
        turn.asked,
        text,
      );
      return fixtureNativeReply();
    });

    const response = await send({
      accept: "text/event-stream",
      signal: controller.signal,
    });
    expect(askModel).toHaveBeenCalledTimes(1);
    askModel.mockClear();
    expect(providerSignal?.aborted).toBe(true);
    expect(response.status).toBe(409);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(await response.json()).toEqual({
      code: "turn_interrupted",
      error: "The turn was interrupted.",
    });

    const after = (await readRun())!.run;
    expect(after.transcript).toEqual(before.transcript);
    expect(JSON.stringify(after)).not.toContain("Late discarded answer.");
    expect(after.busy).toBeFalsy();

    vi.mocked(nativeTurn).mockResolvedValueOnce(fixtureNativeReply());
    expect((await send({})).status).toBe(200);
  }));

it("preserves scope-loss precedence over request abort on local Native turns", () =>
  withLocalRuntime(async () => {
    const { send, readRun } = await browserConversation();
    const controller = new AbortController();
    vi.mocked(nativeTurn).mockImplementationOnce(async (turn) => {
      signalScopeLoss(turn.conversation, turn.conversation.connections[0]!);
      controller.abort();
      turn.modelSignal?.throwIfAborted();
      return fixtureNativeReply();
    });

    const response = await send({ signal: controller.signal });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      code: "account_scope_reduced",
    });
    const after = (await readRun())!.run;
    expect(after.busy).toBeFalsy();
  }));

function signedOutConnection(
  signed: ReturnType<typeof connected> & {
    visitor?: string;
    incarnation?: string;
    companyAccount?: string;
    consentVersion?: number;
  },
) {
  const copy = { ...signed };
  delete copy.accountToken;
  delete copy.token;
  delete copy.companyAccount;
  delete copy.scopes;
  delete copy.consentVersion;
  return copy;
}

it.each(["selected", "context"] as const)(
  "admits signed-out local demo %s read via publicBinding (including active public conversation)",
  (action) =>
    withLocalRuntime(async () => {
      const conversation = await browserConversation((signed) => [
        {
          ...signedOutConnection(signed),
          conversation: {
            endpoint: `${company}/agent/conversations`,
            id: "conv_public_1",
            seen: [],
          },
        },
      ]);
      vi.mocked(nativeTurn).mockResolvedValueOnce(fixtureNativeReply());
      const response = await conversation.send({
        query: `?action=${action}`,
        fields: { message: "What is on the menu?" },
      });
      expect(response.status).toBe(200);
      expect(nativeTurn).toHaveBeenCalledTimes(1);
      const plan = vi.mocked(nativeTurn).mock.calls[0]?.[1];
      expect(plan).toMatchObject({ kind: "read", target: { company } });
      expect(
        plan &&
          "target" in plan &&
          isPublicSelection(plan.target as NativeSelection),
      ).toBe(true);
    }),
);

it("invalidates publicBinding on sign-in and requires fresh signed-in selection before drafting", () =>
  withLocalRuntime(async () => {
    const conversation = await browserConversation((signed) => [
      signedOutConnection(signed),
    ]);
    let publicSelection: NativeSelection | undefined;
    vi.mocked(nativeTurn).mockImplementationOnce(async (_turn, plan) => {
      if (plan.kind === "read") publicSelection = plan.target;
      return fixtureNativeReply();
    });
    expect(
      (await conversation.send({ query: "?action=selected" })).status,
    ).toBe(200);
    expect(publicSelection).toBeDefined();
    expect(isPublicSelection(publicSelection!)).toBe(true);

    // Sign the connection in between turns.
    const held = await acquireRun(conversation.visitor, conversation.id);
    if (!held || held === "busy") throw Error("No lease");
    Object.assign(held.run.connections[0]!, {
      accountToken: "fixture-account-token",
      token: "fixture-access-token",
      companyAccount: "fixture-account",
      scopes: "poppy:read poppy:write",
      consentVersion: 1,
    });
    expect(currentSelection(publicSelection!, held)).toBe(false);
    await saveRun(conversation.visitor, held);

    // Draft cannot reuse the invalidated public selection.
    await refused(await conversation.send({ query: "?action=draft" }), 400, {
      code: "unsupported_native_turn",
    });
    expect(nativeTurn).toHaveBeenCalledTimes(1);

    // Next selected read opens a fresh signed-in account selection.
    let accountSelection: NativeSelection | undefined;
    vi.mocked(nativeTurn).mockImplementationOnce(async (_turn, plan) => {
      if (plan.kind === "read") accountSelection = plan.target;
      return fixtureNativeReply();
    });
    expect(
      (await conversation.send({ query: "?action=selected" })).status,
    ).toBe(200);
    expect(accountSelection).toBeDefined();
    expect(accountSelection).not.toBe(publicSelection);
    expect(isPublicSelection(accountSelection!)).toBe(false);
  }));

it("refuses draft, disclose, and review when signed out, and blocks NativeWorkspace mutations on public selections", () =>
  withLocalRuntime(async () => {
    const conversation = await browserConversation((signed) => [
      signedOutConnection(signed),
    ]);
    vi.mocked(nativeTurn).mockResolvedValueOnce(fixtureNativeReply());
    expect(
      (await conversation.send({ query: "?action=selected" })).status,
    ).toBe(200);
    vi.mocked(nativeTurn).mockClear();

    await refused(await conversation.send({ query: "?action=draft" }), 400, {
      code: "unsupported_native_turn",
    });
    await refused(
      await conversation.send({
        query: "?action=disclose",
        disclosure: "fixture-token",
      }),
      400,
      { code: "unsupported_native_turn" },
    );
    await refused(
      await conversation.send({
        query: contextQuery,
        tag: "fixture-review-tag",
        fields: { noDecisions: true },
      }),
      400,
      { code: "unsupported_native_turn" },
    );
    expect(nativeTurn).not.toHaveBeenCalled();

    const saved = (await conversation.readRun())!;
    const workspace = new NativeWorkspace("direct");
    const selection = workspace.selectPublic(
      { id: conversation.id, run: saved.run },
      company,
    );
    expect(isPublicSelection(selection)).toBe(true);
    expect(() =>
      workspace.draft("place_order", { type: "object" }, "Order"),
    ).toThrow();
    expect(() => workspace.draftFromContract("Order")).toThrow();
    const fakeCard = Object.freeze({
      company,
      operation: "place_order",
      payload: "{}",
    });
    expect(() => workspace.previewDraft(fakeCard)).toThrow();
    await expect(
      workspace.previewPost(fakeCard, `${company}/poppy/openapi.json`, {}),
    ).rejects.toThrow();
    expect(() => workspace.disclose(fakeCard, "Confirm")).toThrow();
    expect(() => workspace.redraft(fakeCard, "Change")).toThrow();
    expect(() =>
      workspace.draftRevision(
        { company, proposal: "op_1", revision: "rev_1" },
        "Revise",
      ),
    ).toThrow();
    expect(() =>
      workspace.aside(null, "get_menu", "Check menu", "contract"),
    ).toThrow();
  }));

it("signInButtonQuestion produces a sign-in button for sign_in_required without setting run.asking or connection.resume", () =>
  withLocalRuntime(async () => {
    const conversation = await browserConversation((signed) => [
      signedOutConnection(signed),
    ]);
    const saved = (await conversation.readRun())!;
    const { run } = saved;
    const connection = run.connections[0]!;
    const question = signInButtonQuestion(
      run,
      connection,
      { kind: "signin", read: true },
      [{ url: company, name: "Juniper" }],
    );
    expect(question).toBeDefined();
    expect(question!.choices).toHaveLength(1);
    expect(question!.choices[0]!.answer).toEqual({
      signin: { company, access: "read" },
    });
    expect(run.asking).toBeUndefined();
    expect(connection.resume).toBeUndefined();
    expect(canContinueRead(run)).toBe(true);
  }));

async function resumeConversation(
  {
    asked = "Show my deliveries",
    connections,
    seed,
  }: {
    asked?: string;
    connections?: Parameters<typeof browserConversation>[0];
    seed?: (run: Run) => void;
  } = {},
  localOrigins: readonly string[] = [company],
) {
  let resumeId = "";
  const conversation = await browserConversation(connections, (run) => {
    const target = run.connections[0]!;
    keepRequest(run, target, asked, { access: "read" });
    askToResume(run, target);
    resumeId = target.resume!.resumeId!;
    seed?.(run);
  });
  return {
    ...conversation,
    resumeId,
    localOrigins,
    sendResume: (
      fields: NonNullable<Parameters<typeof post>[0]>["fields"] = {},
      override: Omit<Parameters<typeof post>[0], "fields"> = {},
    ) =>
      conversation.send({
        query: "",
        ...override,
        fields: {
          company: undefined,
          message: undefined,
          companies: true,
          answer: { resume: company, resumeId },
          ...fields,
        },
      }),
  };
}

it("executes a validated single-Company local demo resume through Native with local transport and clears resume state", () =>
  withLocalRuntime(async () => {
    const conversation = await resumeConversation();
    let transportDuringTurn: string | undefined;
    let askedDuringTurn: string | undefined;
    let typedDuringTurn: string | null | undefined;
    let askingDuringTurn: Run["asking"];
    let resumeDuringTurn: Run["connections"][number]["resume"];
    let selectionPublic: boolean | undefined;
    vi.mocked(nativeTurn).mockImplementationOnce(async (turn, plan) => {
      transportDuringTurn = localNativeTransportOrigin();
      askedDuringTurn = turn.asked;
      typedDuringTurn = turn.typed;
      askingDuringTurn = turn.conversation.asking;
      resumeDuringTurn = turn.conversation.connections[0]?.resume;
      if (plan.kind === "read")
        selectionPublic = isPublicSelection(plan.target);
      recordOwnTurn(
        turn.conversation,
        turn.conversation.connections[0]!,
        turn.asked,
        "Your deliveries arrive Thursday.",
        { typed: turn.typed },
      );
      return fixtureNativeReply();
    });

    const response = await conversation.sendResume();
    expect(response.status).toBe(200);
    expect(nativeTurn).toHaveBeenCalledTimes(1);
    expect(vi.mocked(nativeTurn).mock.calls[0]?.[1]).toMatchObject({
      kind: "read",
      target: { company },
      window: undefined,
    });
    expect(transportDuringTurn).toBe(company);
    expect(selectionPublic).toBe(false);
    expect(askedDuringTurn).toBe("Show my deliveries");
    expect(typedDuringTurn).toBe("Yes, go on");
    expect(askingDuringTurn).toBeUndefined();
    expect(resumeDuringTurn).toBeUndefined();

    const after = (await conversation.readRun())!.run;
    expect(after.asking).toBeUndefined();
    expect(after.connections[0]?.resume).toBeUndefined();
    expect(after.busy).toBeFalsy();
    expect(after.history.at(-2)).toMatchObject({
      role: "user",
      content: "Show my deliveries",
    });
    expect(shownTranscript(after).at(-2)).toMatchObject({
      role: "user",
      content: "Yes, go on",
    });
  }));

it("admits a local demo resume with server OPENAI_API_KEY when body apiKey is omitted", () =>
  withLocalRuntime(async () => {
    vi.stubEnv("OPENAI_API_KEY", "fixture-server-key");
    const conversation = await resumeConversation();
    vi.mocked(nativeTurn).mockResolvedValueOnce(fixtureNativeReply());
    const response = await conversation.sendResume({ apiKey: undefined });
    expect(response.status).toBe(200);
    expect(nativeTurn).toHaveBeenCalledTimes(1);
  }));

it("never falls back to Current if Native fails after resume admission", () =>
  withLocalRuntime(async () => {
    const conversation = await resumeConversation();
    vi.mocked(nativeTurn).mockRejectedValueOnce(new Error("Native failure"));
    const response = await conversation.sendResume();
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(nativeTurn).toHaveBeenCalledTimes(1);
    const after = (await conversation.readRun())!.run;
    expect(after.asking).toBeUndefined();
    expect(after.connections[0]?.resume).toBeUndefined();
    expect(after.busy).toBeFalsy();
  }));

it.each([
  [
    "mismatched resumeId",
    () => {},
    () => ({
      answer: {
        resume: company,
        resumeId: "00000000-0000-4000-8000-000000000000",
      },
    }),
  ],
  [
    "missing run.asking",
    (run: Run) => {
      delete run.asking;
    },
    () => ({}),
  ],
  [
    "expired resume wait",
    (run: Run) => {
      run.connections[0]!.resume!.at = Date.now() - 31 * 60_000;
    },
    () => ({}),
  ],
])(
  "preserves deterministic obsolete resume rejection for %s without calling Native",
  (_label, seed, fields) =>
    withLocalRuntime(async () => {
      const conversation = await resumeConversation({ seed });
      const before = (await conversation.readRun())!.run;
      const response = await conversation.sendResume(fields());
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ mode: "own" });
      expect(nativeTurn).not.toHaveBeenCalled();
      const after = (await conversation.readRun())!.run;
      expect(after.asking).toEqual(before.asking);
      expect(after.connections[0]?.resume).toEqual(
        before.connections[0]?.resume,
      );
    }),
);

it("keeps demo provider resume on Current without calling Native", () =>
  withLocalRuntime(async () => {
    const conversation = await resumeConversation();
    const response = await conversation.sendResume({
      provider: "demo",
      apiKey: undefined,
      model: undefined,
    });
    expect(response.status).toBe(200);
    expect(nativeTurn).not.toHaveBeenCalled();
    const after = (await conversation.readRun())!.run;
    expect(after.asking).toBeUndefined();
    expect(after.connections[0]?.resume).toBeUndefined();
  }));

it("keeps non-local origin resume on Current without calling Native", () =>
  withLocalRuntime(async () => {
    const remote = "https://bank.example";
    const conversation = await resumeConversation({
      connections: (signed) => [
        {
          ...connected(remote, "Bank", "poppy:read"),
          visitor: signed.visitor,
          incarnation: "fixture-remote",
          companyAccount: "fixture-remote-account",
          consentVersion: 1,
        },
      ],
    });
    const response = await conversation.sendResume({
      answer: { resume: remote, resumeId: conversation.resumeId },
    });
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(nativeTurn).not.toHaveBeenCalled();
    expect(lookup).toHaveBeenCalled();
    lookup.mockClear();
  }));

it("keeps multi-company resume on Current without calling Native", () =>
  withLocalRuntime(async () => {
    const conversation = await resumeConversation({
      connections: (signed) => [
        signed,
        {
          ...connected(otherCompany, "Lantern", "poppy:read"),
          visitor: signed.visitor,
          incarnation: "fixture-other",
          companyAccount: "fixture-other-account",
          consentVersion: 1,
        },
      ],
      seed: (run) => {
        run.connections[0]!.resume!.companies = [company, otherCompany];
        run.taskMemory!.tasks[0]!.companies = [company, otherCompany];
      },
    });
    const response = await conversation.sendResume();
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(nativeTurn).not.toHaveBeenCalled();
    expect(lookup).toHaveBeenCalled();
    lookup.mockClear();
  }, [company, otherCompany]));

it("keeps resume with pending work blocking canContinueRead on Current without calling Native", () =>
  withLocalRuntime(async () => {
    const conversation = await resumeConversation({
      seed: (run) => {
        const connection = run.connections[0]!;
        connection.operations = {
          pending_op: {
            operation_id: "pending_op",
            revision: "rev_1",
            state: "proposed",
            expires_at: new Date(Date.now() + 60_000).toISOString(),
            terms: checkoutTerms(1200),
            account: connection.companyAccount!,
          },
        };
      },
    });
    const response = await conversation.sendResume();
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(nativeTurn).not.toHaveBeenCalled();
    expect(lookup).toHaveBeenCalled();
    lookup.mockClear();
  }));

it.each([
  ["production", "false"],
  ["development", "true"],
])(
  "keeps resume on Current in %s with public mode %s without calling Native",
  (env, isPublic) =>
    withLocalRuntime(async () => {
      const conversation = await resumeConversation();
      vi.stubEnv("NODE_ENV", env);
      vi.stubEnv("POPPY_PUBLIC", isPublic);
      vi.stubEnv("AGENT_PUBLIC_ORIGIN", "https://agent.example");
      const response = await conversation.sendResume(
        {},
        { at: "https://agent.example" },
      );
      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(nativeTurn).not.toHaveBeenCalled();
      expect(lookup).toHaveBeenCalled();
      lookup.mockClear();
    }),
);
