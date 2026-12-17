import { describe, expect, it, vi } from "vitest";
import { noteNeed, takeNeed } from "./account-needs";
import { connected } from "./company-fixture";
import {
  evidenceValues,
  rememberEvidence,
  retainedEvidence,
} from "./native-evidence";
import { grounding, unverifiable } from "./native-grounding";
import type { Connection, Run } from "./run-types";
import { forgetEarlier, modelTurns } from "./session-memory";
import {
  forgetCompany,
  record,
  recordTurn,
  shownTranscript,
} from "./transcript";

const origin = "https://company.example";
function account(url = origin): Connection {
  return {
    ...connected(url, "Example", "poppy:read"),
    incarnation: "connection-1",
    companyAccount: "local-account-1",
    consentVersion: 1,
  };
}

function setup(content = "The service returned 42.") {
  const at = account();
  const run: Run = {
    visitor: "visitor-hash",
    expires: Date.now() + 60_000,
    calls: 0,
    busy: false,
    connections: [at],
    history: [],
  };
  at.url = "https://COMPANY.example:443/entry";
  recordTurn(run, at, "What did the service return?", content);
  return { run, at };
}

const results = [{ tool: "read_value", output: { value: 42 } }];

it("binds a private projected source to the saved quantity after restore", () => {
  const { run, at } = setup("height: 42 m");
  const read = { tool: "read_height", output: { height: 42, unit: "m" } };
  rememberEvidence(run, at, [read, read], "a".repeat(43));
  expect(retainedEvidence(run, run.history)).toEqual([]);
  rememberEvidence(run, at, [read], "a".repeat(43));
  const copy = JSON.parse(JSON.stringify(run)) as Run;
  expect(grounding(copy, "").render("42", copy.history)).toContain(
    "height: 42 m",
  );
  const item = copy.history.at(-1)!.nativeReadEvidence!.reads[0]!;
  item.sourceRef = "b".repeat(43);
  expect(retainedEvidence(copy, copy.history)).toEqual([]);
  item.sourceRef = "a".repeat(43);
  item.values[0] = 41;
  expect(retainedEvidence(copy, copy.history)).toEqual([]);
});

it.each([42, 43])(
  "never uses the amount to choose a different record (%i)",
  (height) => {
    const { run, at } = setup("height: 42 m");
    rememberEvidence(
      run,
      at,
      [{ tool: "read_height", output: { height: 42, unit: "m" } }],
      "a".repeat(43),
    );
    recordTurn(run, at, "Another record?", `height: ${height} m`);
    rememberEvidence(
      run,
      at,
      [{ tool: "read_height", output: { height, unit: "m" } }],
      "b".repeat(43),
    );
    expect(retainedEvidence(run, run.history)).toHaveLength(2);
    expect(grounding(run, "").render("42", run.history)).toBe(
      unverifiable(run),
    );
  },
);

it("retains displayed service numbers after serialization without publishing the metadata", () => {
  const { run, at } = setup(
    "The service returned 42 and 863. Its text says 612 and the status was 200.",
  );
  const transcript = shownTranscript(run);
  const before = Date.now();
  rememberEvidence(run, at, [
    {
      tool: "read_value",
      output: {
        value: 42,
        details: [{ value: 10.25, text: "612" }],
        status: 200,
        secret: 863,
      },
    },
  ]);
  const restored = JSON.parse(JSON.stringify(run)) as Run;
  expect(retainedEvidence(restored, modelTurns(restored))).toEqual([
    {
      origin,
      tool: "read_value",
      at: expect.any(Number),
      values: [42],
      scalar: false,
    },
  ]);
  const [observation] = retainedEvidence(restored, modelTurns(restored));
  expect(observation!.at).toBeGreaterThanOrEqual(before);
  expect(observation!.at).toBeLessThanOrEqual(Date.now());
  expect(
    JSON.stringify(restored.history.at(-1)!.nativeReadEvidence),
  ).not.toMatch(/local-account|visitor-hash|access-|refresh-|10\.25|863|612/);
  expect(shownTranscript(restored)).toEqual(transcript);
  delete restored.transcript;
  expect(JSON.stringify(shownTranscript(restored))).not.toContain(
    "nativeReadEvidence",
  );
  record(restored, restored.connections[0]!, restored.history.at(-1)!);
  expect(JSON.stringify(restored.transcript)).not.toContain(
    "nativeReadEvidence",
  );
});

it("marks only direct safe integers or a single plain safe integer property as scalar", () => {
  const { run, at } = setup("42 and 10.25.");
  rememberEvidence(run, at, [
    { tool: "direct", output: 42 },
    { tool: "single", output: { n: 42 } },
    { tool: "array", output: [42] },
    { tool: "decimal", output: { n: 10.25 } },
  ]);
  expect(
    retainedEvidence(run, run.history).map(({ tool, scalar }) => [
      tool,
      scalar,
    ]),
  ).toEqual([
    ["direct", true],
    ["single", true],
    ["array", false],
    ["decimal", false],
  ]);
});

it("does not turn parts of displayed decimals, signed numbers, grouped numbers or IDs into evidence", () => {
  const { run, at } = setup(
    "Values: 142, -42, 42.5, 1,042, id42, 5e42, 42x, 42-17.",
  );
  rememberEvidence(run, at, results);
  expect(retainedEvidence(run, run.history)).toEqual([]);
});

it("uses only the exact unchanged assistant turns still in storage and visible in this attempt", () => {
  const { run, at } = setup();
  rememberEvidence(run, at, results);
  const history = modelTurns(run);
  expect(retainedEvidence(run, history)).toHaveLength(1);
  expect(retainedEvidence(run, history.slice(0, 1))).toEqual([]);
  expect(retainedEvidence(run, structuredClone(history))).toEqual([]);
  history[1]!.content = "The rewritten answer also says 42.";
  expect(retainedEvidence(run, history)).toEqual([]);
  history[1]!.content = "The service returned 42.";
  const cache = retainedEvidence(run, history);
  cache[0]!.values.push(1000);
  expect(retainedEvidence(run, history)[0]!.values).toEqual([42]);
  recordTurn(run, at, "Ask again", "The service returned 42.");
  run.history = run.history.slice(-2);
  expect(retainedEvidence(run, history)).toEqual([]);
  expect(retainedEvidence(run, run.history)).toEqual([]);
});

describe("Native read account binding", () => {
  it.each([
    [
      "permission",
      (run: Run) => {
        run.connections[0]!.scopes = "different";
      },
    ],
    [
      "consent",
      (run: Run) => {
        run.connections[0]!.consentVersion = 2;
      },
    ],
    [
      "account swap",
      (run: Run) => {
        run.connections[0]!.companyAccount = "other-account";
      },
    ],
    [
      "reconnect",
      (run: Run) => {
        run.connections[0]!.incarnation = "new-connection";
      },
    ],
    [
      "access loss",
      (run: Run) => {
        run.connections[0]!.accountUnavailable = true;
      },
    ],
    [
      "sign-out",
      (run: Run) => {
        delete run.connections[0]!.accountToken;
      },
    ],
    [
      "selection generation",
      (run: Run) => {
        run.selectionGeneration = "new-selection";
      },
    ],
    [
      "memory generation",
      (run: Run) => {
        run.memoryGeneration = "new-memory";
      },
    ],
    [
      "duplicate origin",
      (run: Run) => {
        run.connections.push(account());
      },
    ],
    [
      "removed connection",
      (run: Run) => {
        run.connections = [];
      },
    ],
    [
      "visitor swap",
      (run: Run) => {
        run.visitor = "different-visitor";
      },
    ],
    [
      "demo reset",
      (run: Run) => {
        run.epoch = "reset";
      },
    ],
    [
      "archive",
      (run: Run) => {
        run.archived = true;
      },
    ],
    [
      "expired run",
      (run: Run) => {
        run.expires = Date.now();
      },
    ],
  ] as const)("does not reuse observations after %s", (_change, invalidate) => {
    const { run, at } = setup();
    rememberEvidence(run, at, results);
    expect(retainedEvidence(run, run.history)).toHaveLength(1);
    invalidate(run);
    expect(retainedEvidence(run, run.history)).toEqual([]);
  });

  it("survives credential rotation but not sign-out or forgetting, even with an old attempt", () => {
    const { run, at } = setup();
    rememberEvidence(run, at, results);
    const history = modelTurns(run);
    at.accountToken = "rotated-refresh";
    at.token = "rotated-access";
    expect(retainedEvidence(run, history)).toHaveLength(1);
    const signedOut = structuredClone(run);
    forgetCompany(signedOut, signedOut.connections[0]!);
    expect(retainedEvidence(signedOut, modelTurns(signedOut))).toEqual([]);
    forgetEarlier(run);
    expect(retainedEvidence(run, history)).toEqual([]);
  });

  it("requires a live grant at the supplied connection and at every account on the turn", () => {
    const { run, at } = setup();
    rememberEvidence(run, structuredClone(at), results);
    expect(retainedEvidence(run, run.history)).toEqual([]);
    const other = account("https://other.example");
    run.connections.push(other);
    run.history.at(-1)!.accounts!.push(other.url);
    rememberEvidence(run, at, results);
    expect(retainedEvidence(run, run.history)).toHaveLength(1);
    other.companyAccount = "swapped";
    expect(retainedEvidence(run, run.history)).toEqual([]);
  });

  it("drops the observations when a read refusal reveals missing rights", () => {
    const { run, at } = setup();
    rememberEvidence(run, at, results);
    expect(retainedEvidence(run, run.history)).toHaveLength(1);
    noteNeed(at, { kind: "scopes", scopes: ["required"] });
    expect(retainedEvidence(run, run.history)).toEqual([]);
    recordTurn(run, at, "Read again", "42");
    rememberEvidence(run, at, results);
    takeNeed(at);
    expect(retainedEvidence(run, run.history)).toEqual([]);
    expect(run.history.some((turn) => turn.nativeReadEvidence)).toBe(false);
  });
});

it("accepts plain service data and rejects errors, controls and malformed outputs without invoking code", () => {
  const getter = vi.fn(() => 99);
  const cyclic = { value: 42, self: {} };
  cyclic.self = cyclic;
  const ownKeys = vi.fn(() => [] as string[]);
  const proxy = new Proxy({}, { ownKeys });
  for (const body of [
    { error: "insufficient_scope", status: 403, value: 42 },
    { isError: true, content: [{ text: "42" }] },
    { isError: false, content: [{ text: '{"value":42}' }] },
    { status: 403, nested: { count: 5 } },
    { operation_id: "id", terms: { value: 42 } },
    { reads: [{ schema: { maximum: 42 } }] },
    {
      value: 42,
      get other() {
        return getter();
      },
    },
    { value: 42, other: proxy },
    { value: 42, other: new Date() },
    { value: 42, other: new Uint8Array([23]) },
    cyclic,
    '{"value":42}',
    { value: 42, other: undefined },
  ])
    expect(evidenceValues(body)).toEqual([]);
  expect(getter).not.toHaveBeenCalled();
  expect(ownKeys).not.toHaveBeenCalled();
  expect(
    evidenceValues({
      metadata: { count: 81 },
      access_token: 83,
      password: 84,
      values: [
        10.25,
        -3,
        0,
        NaN,
        Infinity,
        Number.MAX_SAFE_INTEGER + 1,
        "42",
        10.25,
      ],
    }),
  ).toEqual([10.25, -3, 0]);
});

it("bounds traversal, observations per read and history-wide retention", () => {
  expect(evidenceValues(Array.from({ length: 300 }, () => 42))).toEqual([]);
  let deep: unknown = 42;
  for (let i = 0; i < 20; i++) deep = { deep };
  expect(evidenceValues({ value: 42, deep })).toEqual([]);
  expect(
    evidenceValues(Array.from({ length: 40 }, (_, value) => value)),
  ).toHaveLength(16);
  const { run, at } = setup();
  for (let i = 0; i < 25; i++) {
    recordTurn(run, at, "Read again", "42");
    rememberEvidence(
      run,
      at,
      Array.from({ length: 10 }, () => results[0]!),
    );
  }
  expect(run.history.filter((turn) => turn.nativeReadEvidence)).toHaveLength(
    16,
  );
  expect(retainedEvidence(run, run.history)).toHaveLength(64);
});
