import { expect, it } from "vitest";
import type { ChatRequest } from "./chat-body";
import { modelUseFor } from "./chat-model-policy";
import { MAX_CONNECTIONS, newConnection } from "./connections";
import type { Run } from "./runtime";

const at = "https://company.example";
const other = "https://other.example";
const runOf = (state: Partial<Run> = {}): Run => ({
  protocol: "1.0",
  busy: true,
  expires: 1,
  calls: 0,
  history: [],
  connections: [newConnection({}, at)],
  ...state,
});
const requestOf = (state: Partial<ChatRequest> = {}): ChatRequest => ({
  body: {},
  direct: undefined,
  pressed: undefined,
  written: "What's on the menu?",
  example: false,
  modelConfig: { apiKey: undefined, model: undefined },
  provider: "free",
  turnstile: undefined,
  ...state,
});

it("does not admit a model for Direct Conversation actions or scripted demo buttons", () => {
  const run = runOf();
  expect(modelUseFor(requestOf({ direct: "say" }), run, undefined)).toBe(
    "action-only",
  );
  expect(modelUseFor(requestOf({ example: true }), run, undefined)).toBe(
    "scripted-example",
  );
  expect(modelUseFor(requestOf(), run, undefined)).toBe("model");
});

it("distinguishes a decision from continuing a held typed message after it", () => {
  const button = requestOf({ pressed: { signout: at } });
  const open = { signout: [at] };
  const run = runOf({ waiting: "Read my balance", waitingTyped: true });
  expect(modelUseFor(button, run, open)).toBe("decision-continuation");
  expect(modelUseFor(button, run, undefined)).toBe("action-only");
  delete run.waitingTyped;
  expect(modelUseFor(button, run, open)).toBe("action-only");
});

it("admits routing and connection answers only when they continue a request", () => {
  const run = runOf();
  for (const pressed of [{ company: at }, { together: [at, other] }]) {
    const request = requestOf({ pressed });
    expect(modelUseFor(request, run, undefined)).toBe("action-only");
    expect(
      modelUseFor(request, runOf({ waiting: "Compare prices" }), undefined),
    ).toBe("model");
  }
  const connect = requestOf({ pressed: { connect: `${at}/company` } });
  const open = {
    connect: { company: at, name: "Company", asked: "Get prices" },
  };
  expect(modelUseFor(connect, run, open)).toBe("model");
  expect(
    modelUseFor(connect, run, { connect: { ...open.connect, company: other } }),
  ).toBe("action-only");
  expect(modelUseFor(connect, run, undefined)).toBe("action-only");
  expect(
    modelUseFor(requestOf({ pressed: { resume: at } }), run, undefined),
  ).toBe("model");
});

it("does not admit a model to ask which company to remove from a full conversation", () => {
  const run = runOf({
    connections: Array.from({ length: MAX_CONNECTIONS }, (_, i) =>
      newConnection({}, `https://company-${i}.example`),
    ),
    removing: { remove: [at], connect: other, rest: "Get prices" },
  });
  const swap = (remove?: string) =>
    requestOf({ pressed: { swap: { connect: other, remove } } });
  expect(modelUseFor(swap(), run, undefined)).toBe("action-only");
  expect(modelUseFor(swap(at), run, undefined)).toBe("model");
  const remove = (origin: string) =>
    requestOf({ pressed: { remove: [origin] } });
  expect(modelUseFor(remove(at), run, undefined)).toBe("model");
  expect(modelUseFor(remove(other), run, undefined)).toBe("action-only");
});
