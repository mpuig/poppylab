import { expect, it, vi } from "vitest";
import { noteNeed } from "./account-needs";
import type { ChatRequest } from "./chat-body";
import { discovered } from "./company-fixture";
import { MAX_CONNECTIONS, newConnection } from "./connections";
import { captureNative, type NativeInput } from "./native-admission";
import { NativeWorkspace, type AsideTicket } from "./native-workspace";
import type { Connection, Run } from "./runtime";
import type { Held } from "./runs";
import { signalScopeLoss } from "./scope-loss";

const company = "https://company.example";
const written = "What can I do here?";
const request: ChatRequest = {
  body: { message: written },
  direct: undefined,
  pressed: undefined,
  written,
  example: false,
  provider: "openai-compatible",
  modelConfig: { apiKey: "fixture", model: undefined },
  turnstile: undefined,
};
const heldRun = (state: Partial<Run> = {}): Held => {
  const baseline: Run = {
    protocol: "1.0",
    busy: false,
    expires: Date.now() + 120_000,
    calls: 0,
    history: [],
    connections: [newConnection({}, company)],
  };
  const lockId = "fixture-lock";
  return {
    id: "fixture-conversation",
    version: 1,
    baseline,
    lockId,
    run: {
      ...baseline,
      busy: true,
      busyUntil: Date.now() + 120_000,
      lockId,
      ...state,
    },
  };
};
const input = {
  read: async () => request.body,
  nativeDiscovery: true,
} satisfies NativeInput;

it("allows local navigation and reads but not discovery past completed decisions across all connections", () => {
  const { read } = input;
  const held = heldRun({ visitor: "fixture-visitor" });
  const first = held.run.connections[0]!;
  Object.assign(first, {
    incarnation: "fixture-incarnation",
    company: discovered(company, "Company"),
    accountToken: "fixture-refresh-token",
    companyAccount: "fixture-account",
    consentVersion: 1,
    scopes: "poppy:read",
  });
  const second = newConnection({}, "https://other.example");
  held.run.connections.push(second);
  const fields = { revision: "r1", expires_at: "2031-01-01T00:00:00Z" };
  first.operations = {
    one: { ...fields, operation_id: "one", state: "succeeded" },
  };
  second.operations = {
    two: { ...fields, operation_id: "two", state: "declined" },
  };
  const selection = new NativeWorkspace().select(held, company);
  const local = captureNative({ read });
  const targeted = captureNative({ read, nativeRead: selection });
  const asked = { ...request, body: { ...request.body, company } };
  expect(local(request, held)).toStrictEqual({
    kind: "local",
    navigation: "optional",
    window: undefined,
  });
  expect(targeted(asked, held)).toMatchObject({
    kind: "read",
    target: selection,
  });
  expect(captureNative(input)(request, held)).toBeNull();
  const ref = { company, proposal: "one", revision: "r1" };
  held.run.asking = { approve: [ref] };
  expect(local(request, held)).toStrictEqual({
    kind: "local",
    window: undefined,
  });
  for (const wrong of [
    { revision: "r0" },
    { proposal: "two" },
    { company: "https://other.example" },
  ]) {
    held.run.asking = { approve: [{ ...ref, ...wrong }] };
    expect(targeted(asked, held)).toBeNull();
  }
  held.run.asking = { approve: [ref], which: true };
  expect(local(request, held)).toBeNull();
  held.run.asking = { approve: [ref, ref] };
  expect(local(request, held)).toBeNull();
  delete held.run.asking;
  const op = second.operations.two!;
  op.request = { url: company, body: {} };
  expect(targeted(asked, held)).toBeNull();
  delete op.request;
  for (const state of [
    "proposed",
    "uncertain",
    "expired",
    "refused",
    "superseded",
    "unknown",
  ]) {
    Object.assign(op, { state });
    expect(local(request, held), state).toBeNull();
    expect(targeted(asked, held), state).toBeNull();
  }
});

it("captures discovery as a frozen, untargeted Native plan", () => {
  const submitted: NativeInput = { ...input };
  const admit = captureNative(submitted);
  delete submitted.nativeDiscovery;
  const plan = admit(request, heldRun());
  expect(plan).toStrictEqual({ kind: "discovery", window: undefined });
  expect(plan && Object.isFrozen(plan)).toBe(true);
});

it("offers discovery alongside eligible ordinary navigation and refuses the retired navigation flag", () => {
  const { read } = input;
  const held = heldRun();
  expect(captureNative({ read })(request, held)).toStrictEqual({
    kind: "local",
    navigation: "optional",
    discovery: true,
    window: undefined,
  });
  for (const retired of [true, undefined])
    expect(
      captureNative({
        read,
        nativeTaskNavigation: retired,
      } as NativeInput)(request, held),
    ).toBeNull();
});

it.each([false, undefined, "true"])(
  "refuses discovery control %s rather than admitting a default Native plan",
  (value) => {
    const submitted = { ...input, nativeDiscovery: value } as NativeInput;
    expect(captureNative(submitted)(request, heldRun())).toBeNull();
  },
);

it.each([true, false, null, undefined, company, 1])(
  "refuses non-object nativeRead %o",
  (value) => {
    const submitted = {
      read: input.read,
      nativeRead: value,
    } as unknown as NativeInput;
    expect(captureNative(submitted)(request, heldRun())).toBeNull();
    expect(
      captureNative(submitted)(
        { ...request, body: { ...request.body, company } },
        heldRun(),
      ),
    ).toBeNull();
  },
);

it("allows an extended window on an untargeted local turn only", () => {
  const admit = captureNative({
    read: input.read,
    nativeWindow: "extended",
  });
  expect(admit(request, heldRun())).toStrictEqual({
    kind: "local",
    window: "extended",
  });
  expect(
    admit({ ...request, body: { ...request.body, company } }, heldRun()),
  ).toBeNull();
});

it.each([false, null, "other"])("refuses an invalid window %s", (value) => {
  const submitted = {
    read: input.read,
    nativeWindow: value,
  } as unknown as NativeInput;
  expect(captureNative(submitted)(request, heldRun())).toBeNull();
});

it.each([
  "nativeRead",
  "nativeReview",
  "nativeWindow",
  "nativeAside",
  "nativePrepare",
  "nativeServiceRead",
] satisfies (keyof NativeInput)[])(
  "refuses discovery when %s is present even with an undefined value",
  (control) => {
    expect(
      captureNative({ ...input, [control]: undefined })(request, heldRun()),
    ).toBeNull();
  },
);

it("requires a matching, active held lease", () => {
  const admit = captureNative(input);
  expect(admit(request, undefined)).toBeNull();
  for (const held of [
    heldRun({ busy: false }),
    heldRun({ busyUntil: 0 }),
    heldRun({ busyUntil: Infinity }),
    heldRun({ lockId: "other-holder" }),
    { ...heldRun({ lockId: "" }), lockId: "" },
  ]) {
    expect(admit(request, held)).toBeNull();
    expect(captureNative({ read: input.read })(request, held)).toStrictEqual({
      kind: "local",
      navigation: "optional",
      window: undefined,
    });
  }
});

it("does not extend server-key fallback to explicit discovery", () => {
  const { read } = input;
  const keyless = {
    ...request,
    modelConfig: { ...request.modelConfig, apiKey: undefined },
  };
  const held = heldRun();
  expect(captureNative({ read }, true)(keyless, held)).toMatchObject({
    kind: "local",
    navigation: "optional",
    discovery: true,
  });
  expect(captureNative(input, true)(keyless, held)).toBeNull();
});

it.each<Partial<ChatRequest>>([
  { written: "" },
  { written: "  \n" },
  { body: { message: written, company } },
  { body: { message: written, company: undefined } },
  { body: { message: written, url: company } },
  { body: { message: written, companies: true } },
  { body: { answer: { company } } },
  { provider: "free" },
  { modelConfig: { apiKey: undefined, model: undefined } },
  { direct: "say" },
])("refuses a request outside conservative discovery: %o", (state) => {
  expect(captureNative(input)({ ...request, ...state }, heldRun())).toBeNull();
});

it.each<Partial<Run>>([
  { connections: [] },
  { archived: true },
  { waiting: "Continue my request" },
  { asking: { signout: [company] } },
  { removing: { remove: [company] } },
  { former: [{ url: company, name: "Former Company" }] },
  {
    displacedApprovals: [
      { origin: company, operation_id: "one", revision: "1" },
    ],
  },
])("refuses a run outside conservative discovery: %o", (state) => {
  expect(captureNative(input)(request, heldRun(state))).toBeNull();
});

function serviceReadFixture(count = 2) {
  const origins = Array.from(
    { length: count },
    (_, i) => `https://service-${i}.example`,
  );
  const held = heldRun({
    visitor: "fixture-visitor",
    connections: origins.map((origin) => ({
      ...newConnection({}, `${origin}/start`),
      company: discovered(origin, "Service"),
      accountToken: "fixture-refresh-token",
      companyAccount: "fixture-account",
      token: "fixture-access-token",
      tokenExpires: Date.now() + 120_000,
      scopes: "poppy:read",
      consentVersion: 1,
    })),
  });
  const ticket = (
    i: number,
    message = written,
    review: Parameters<NativeWorkspace["aside"]>[0] = null,
  ) => {
    const workspace = new NativeWorkspace("direct");
    workspace.select(held, origins[i]!);
    return workspace.aside(review, "lookup", message, "inspected-contract");
  };
  const admit = (tickets: unknown) =>
    captureNative({
      read: input.read,
      nativeServiceRead: tickets as readonly AsideTicket[],
    });
  return { origins, held, ticket, admit };
}

it("requires exactly two distinct tickets and preserves only the host pair order", () => {
  const { ticket, held, admit, origins } = serviceReadFixture(3);
  for (const indices of [[0], [0, 0], [0, 1, 2]])
    expect(
      admit({ mode: "pair", tickets: indices.map((i) => ticket(i)) })(
        request,
        held,
      ),
    ).toBeNull();
  const tickets = [ticket(1), ticket(0)];
  const authorize = admit({ mode: "pair", tickets });
  tickets.reverse();
  const plan = authorize(request, held);
  expect(plan).toMatchObject({ kind: "serviceRead", pair: true });
  if (plan?.kind === "serviceRead")
    expect([...plan.choices.keys()]).toEqual([origins[1], origins[0]]);
  expect(admit(tickets)(request, held)).toBeNull();
});

it("requires an explicit local read envelope and consumes the batch before the body", () => {
  const { held, ticket, admit } = serviceReadFixture();
  const tickets = [ticket(0), ticket(1)];
  const local = { mode: "local", tickets };
  const getter = vi.fn(() => tickets);
  for (const invalid of [
    { ...local, mode: "auto" },
    { ...local, origin: company },
    new Proxy(local, {}),
    { ...local, tickets: new Proxy(tickets, {}) },
    { ...local, tickets: Object.assign([...tickets], { extra: true }) },
    Object.defineProperty({ mode: "local" }, "tickets", { get: getter }),
  ])
    expect(admit(invalid)(request, held)).toBeNull();
  expect(getter).not.toHaveBeenCalled();
  const authorize = admit(local);
  expect(admit(tickets)(request, held)).toBeNull();
  tickets.length = 0;
  expect(authorize(request, held)).toMatchObject({
    kind: "serviceRead",
    local: true,
  });
  expect(authorize(request, held)).toBeNull();
});

it.each([2, MAX_CONNECTIONS])(
  "snapshots and consumes %i untargeted tickets before reading the body",
  (count) => {
    const { origins, held, ticket, admit } = serviceReadFixture(count);
    const submitted = origins.map((_, i) => ticket(i)).reverse();
    const expected = [...submitted].reverse();
    const authorize = admit(submitted);
    expect(submitted).toEqual([...expected].reverse());
    expect(admit(submitted)(request, held)).toBeNull();
    submitted.length = 0;
    const plan = authorize(request, held);
    expect(plan).toStrictEqual({
      kind: "serviceRead",
      window: undefined,
      choices: new Map(
        origins.map((origin, i) => [
          origin,
          {
            selection: expected[i]!.selection,
            aside: {
              review: null,
              message: written,
              operation: "lookup",
              contract: "inspected-contract",
              current: expect.any(Function),
            },
          },
        ]),
      ),
    });
    if (plan?.kind !== "serviceRead") throw Error("Expected service read plan");
    expect([...plan.choices.keys()]).toEqual(origins);
    expect(authorize(request, held)).toBeNull();
  },
);

it.each([
  "nativeDiscovery",
  "nativeRead",
  "nativeReview",
  "nativeWindow",
  "nativeAside",
  "nativePrepare",
] satisfies (keyof NativeInput)[])(
  "refuses service reads mixed with %s by presence",
  (control) => {
    const { held, ticket } = serviceReadFixture();
    expect(
      captureNative({
        read: input.read,
        nativeServiceRead: [ticket(0), ticket(1)],
        [control]: undefined,
      })(request, held),
    ).toBeNull();
  },
);

it("does not take service-read authority from a JSON body", () => {
  const { ticket, held } = serviceReadFixture();
  const nativeServiceRead = JSON.parse(JSON.stringify([ticket(0), ticket(1)]));
  const injected = { ...request, body: { ...request.body, nativeServiceRead } };
  expect(captureNative({ read: input.read })(injected, held)).toStrictEqual({
    kind: "local",
    window: undefined,
  });
  expect(
    captureNative({
      read: input.read,
      nativeServiceRead: [ticket(0), ticket(1)],
    })(injected, held),
  ).toBeNull();
});

it("refuses malformed, unbounded, duplicate, forged, and already consumed ticket sets", () => {
  const { held, ticket, admit } = serviceReadFixture();
  const repeated = ticket(0);
  const consumed = ticket(1);
  admit([ticket(0), consumed]);
  const sparse = new Array<AsideTicket>(2);
  sparse[0] = ticket(0);
  const accessor = [ticket(0), ticket(1)];
  Object.defineProperty(accessor, 1, {
    get: () => {
      throw Error("Must not read accessor");
    },
  });
  for (const submitted of [
    undefined,
    null,
    true,
    { 0: ticket(0), 1: ticket(1), length: 2 },
    [],
    [ticket(0)],
    [ticket(0), ...Array.from({ length: MAX_CONNECTIONS }, () => ticket(1))],
    sparse,
    accessor,
    [ticket(0), null],
    [ticket(0), "ticket"],
    [ticket(0), { ...ticket(1) }],
    [ticket(0), consumed],
    [repeated, repeated],
    [ticket(0), ticket(0)],
  ])
    expect(admit(submitted)(request, held)).toBeNull();
});

it("requires every ticket to be current, timely, review-free and for the exact message", () => {
  const { origins, held, ticket, admit } = serviceReadFixture();
  expect(
    admit([ticket(0), ticket(1, written + " ")])(request, held),
  ).toBeNull();
  expect(
    admit([
      ticket(0),
      ticket(1, written, { company, proposal: "card", revision: "1" }),
    ])(request, held),
  ).toBeNull();
  const workspace = new NativeWorkspace("direct");
  workspace.select(held, origins[1]!);
  const superseded = workspace.aside(null, "first", written, "contract");
  workspace.aside(null, "second", written, "contract");
  expect(admit([ticket(0), superseded])(request, held)).toBeNull();
  const expired = admit([ticket(0), ticket(1)]);
  vi.useFakeTimers();
  try {
    vi.setSystemTime(Date.now() + 120_001);
    held.run.busyUntil = held.run.expires = Date.now() + 120_000;
    expect(expired(request, held)).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

it.each<Partial<Connection>>([
  { accountToken: "" },
  { companyAccount: "" },
  { companyAccount: "changed-account" },
  { token: "" },
  { tokenExpires: 1 },
  { tokenExpires: Infinity },
  { scopes: "" },
  { scopes: "poppy:write" },
  { accountUnavailable: true },
  { incarnation: "reconnected" },
  { consentVersion: 2 },
])("refuses changes to a ticket's live binding: %o", (state) => {
  const { held, ticket, admit } = serviceReadFixture();
  const authorize = admit([ticket(0), ticket(1)]);
  Object.assign(held.run.connections[1]!, state);
  expect(authorize(request, held)).toBeNull();
});

it.each(["token", "tokenExpires"] as const)(
  "refuses admission when an authorized connection loses its %s",
  (key) => {
    const { held, ticket, admit } = serviceReadFixture();
    const authorize = admit([ticket(0), ticket(1)]);
    delete held.run.connections[1]![key];
    expect(authorize(request, held)).toBeNull();
  },
);

it("allows rotation of a live access token for the same account and consent", () => {
  const { held, ticket, admit } = serviceReadFixture();
  const authorize = admit([ticket(0), ticket(1)]);
  held.run.connections[1]!.token = "rotated-access-token";
  expect(authorize(request, held)?.kind).toBe("serviceRead");
});

it.each(["scopes", "consentVersion"] as const)(
  "requires a complete grant even when %s was missing at issue",
  (key) => {
    const { held, ticket, admit } = serviceReadFixture();
    delete held.run.connections[1]![key];
    expect(admit([ticket(0), ticket(1)])(request, held)).toBeNull();
  },
);

it("rejects access needs, reduced scopes, and non-idle requests and leases", () => {
  const { held, ticket, admit } = serviceReadFixture();
  const authorize = admit([ticket(0), ticket(1)]);
  expect(authorize(request, undefined)).toBeNull();
  expect(authorize(request, { ...held, lockId: "unrelated" })).toBeNull();
  expect(
    authorize(
      { ...request, body: { ...request.body, company: undefined } },
      held,
    ),
  ).toBeNull();
  held.run.asking = { signout: [company] };
  expect(authorize(request, held)).toBeNull();
  delete held.run.asking;
  const at = held.run.connections[1]!;
  at.operations = {
    one: {
      operation_id: "one",
      revision: "r1",
      expires_at: "2031-01-01T00:00:00Z",
      state: "succeeded",
    },
  };
  expect(authorize(request, held)).toBeNull();
  delete at.operations;
  noteNeed(at, { kind: "scopes", scopes: ["missing"] });
  expect(authorize(request, held)).toBeNull();
  const other = serviceReadFixture();
  const pending = other.admit([other.ticket(0), other.ticket(1)]);
  signalScopeLoss(other.held.run, other.held.run.connections[1]!);
  expect(pending(request, other.held)).toBeNull();
});
