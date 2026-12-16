import { expect, it } from "vitest";
import type { ChatRequest } from "./chat-body";
import { newConnection } from "./connections";
import { captureNative, type NativeInput } from "./native-admission";
import type { Run } from "./runtime";
import type { Held } from "./runs";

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

it("captures discovery as a frozen, untargeted Native plan", () => {
  const submitted: NativeInput = { ...input };
  const admit = captureNative(submitted);
  delete submitted.nativeDiscovery;
  const plan = admit(request, heldRun());
  expect(plan).toStrictEqual({ kind: "discovery", window: undefined });
  expect(plan && Object.isFrozen(plan)).toBe(true);
});

it("leaves the existing default and restricted navigation plans unchanged", () => {
  const { read } = input;
  const held = heldRun();
  expect(captureNative({ read })(request, held)).toStrictEqual({
    kind: "local",
    navigation: "optional",
    window: undefined,
  });
  expect(
    captureNative({ read, nativeTaskNavigation: true })(request, held),
  ).toStrictEqual({
    kind: "local",
    navigation: "restricted",
    window: undefined,
  });
});

it.each([false, undefined, "true"])(
  "refuses discovery control %s rather than admitting a default Native plan",
  (value) => {
    const submitted = { ...input, nativeDiscovery: value } as NativeInput;
    expect(captureNative(submitted)(request, heldRun())).toBeNull();
  },
);

it.each([
  "nativeTaskNavigation",
  "nativeRead",
  "nativeReview",
  "nativeWindow",
  "nativeAside",
  "nativePrepare",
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
  ])
    expect(admit(request, held)).toBeNull();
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
