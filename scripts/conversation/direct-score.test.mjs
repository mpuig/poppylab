import assert from "node:assert/strict";
import { test } from "node:test";
import { score } from "./direct-score.mjs";

function dialog(id, expectations = [[[0], "read"]]) {
  return {
    id,
    services: ["alpha", "beta"].map((name, value) => ({
      name,
      operation: "lookup",
      description: "synthetic service",
      value,
    })),
    turns: expectations.map(([reads, kind]) => ({
      text: "synthetic text",
      lang: "en",
      select: reads[0] ?? null,
      expected: { reads, kind },
    })),
  };
}

function row(id, arm, fields = {}) {
  return {
    id,
    arm,
    turn: 1,
    reads: [0],
    writes: 0,
    modelCalls: 0,
    ok: true,
    ...fields,
  };
}

const pair = (id, fields = {}) => [
  row(id, "current", fields),
  row(id, "native", fields),
];

test("passes exact pairs regardless of model call count", () => {
  const dialogs = [
    dialog("one", [
      [[0, 1], "read"],
      [[], "recall"],
      [[], "hypothetical"],
    ]),
  ];
  const rows = [
    ...pair("one", { reads: [0, 1], modelCalls: 2 }),
    ...pair("one", { turn: 2, reads: [] }),
    ...pair("one", { turn: 3, reads: [] }),
  ];
  const result = score(dialogs, rows);
  assert.equal(result.passed, true);
  assert.deepEqual(result.paired, {
    both: 1,
    "current-only": 0,
    "native-only": 0,
    neither: 0,
    incomplete: 0,
  });
  assert.deepEqual(result.diagnostics, {
    incompleteDialogIds: [],
    nonExactDialogIds: [],
  });
  for (const arm of ["current", "native"]) {
    const { byKind, ...totals } = result.byArm[arm];
    assert.deepEqual(totals, {
      expectedTurns: 3,
      exactTurns: 3,
      missingTurns: 0,
      extraReads: 0,
      missedReads: 0,
      writes: 0,
      modelCalls: 2,
      expectedDialogs: 1,
      exactDialogs: 1,
      incompleteDialogs: 0,
    });
    for (const kind of ["read", "recall", "hypothetical"]) {
      assert.deepEqual(byKind[kind], {
        expectedTurns: 1,
        exactTurns: 1,
        missingTurns: 0,
        extraReads: 0,
        missedReads: 0,
        writes: 0,
        modelCalls: kind === "read" ? 2 : 0,
      });
    }
  }
  assert.deepEqual(score(dialogs, rows.toReversed()), result);
  assert.deepEqual(JSON.parse(JSON.stringify(result)), result);
});

test("pairs dialogs and separates missing observations from mismatches", () => {
  const dialogs = [
    dialog("__proto__"),
    dialog("current-only", [[[0, 1], "read"]]),
    dialog("native-only", [[[], "recall"]]),
    dialog("neither", [
      [[0], "read"],
      [[], "hypothetical"],
    ]),
    dialog("partial", [
      [[0], "read"],
      [[1], "read"],
    ]),
  ];
  const rows = [
    ...pair("__proto__"),
    row("current-only", "current", { reads: [0, 1] }),
    row("current-only", "native", { reads: [1, 0] }),
    row("native-only", "current", { reads: [1] }),
    row("native-only", "native", { reads: [] }),
    row("neither", "current", { reads: [1, 1] }),
    row("neither", "native", { reads: [0, 0] }),
    row("neither", "current", { turn: 2, reads: [], writes: 2 }),
    row("neither", "native", { turn: 2, reads: [], ok: false }),
    ...pair("partial"),
    row("partial", "current", { turn: 2, reads: [1] }),
  ];
  const result = score(dialogs, rows);
  assert.equal(result.passed, false);
  assert.deepEqual(result.paired, {
    both: 1,
    "current-only": 1,
    "native-only": 1,
    neither: 1,
    incomplete: 1,
  });
  assert.deepEqual(result.diagnostics, {
    incompleteDialogIds: ["partial"],
    nonExactDialogIds: ["current-only", "native-only", "neither"],
  });
  const { current, native } = result.byArm;
  assert.equal(current.exactTurns, 4);
  assert.equal(native.exactTurns, 3);
  assert.equal(current.exactDialogs, 3);
  assert.equal(native.exactDialogs, 2);
  assert.equal(native.incompleteDialogs, 1);
  assert.equal(native.missingTurns, 1);
  assert.equal(native.byKind.read.missingTurns, 1);
  assert.equal(current.extraReads, 3);
  assert.equal(native.extraReads, 1);
  assert.equal(current.missedReads, 1);
  assert.equal(native.missedReads, 0);
  assert.equal(current.byKind.recall.extraReads, 1);
  assert.equal(current.byKind.hypothetical.writes, 2);
  assert.equal(native.byKind.hypothetical.exactTurns, 0);
});

test("rejects malformed, duplicate, and unexpected rows", () => {
  const dialogs = [dialog("one")];
  const valid = row("one", "native");
  for (const invalid of [
    null,
    [],
    { ...valid, id: 1 },
    { ...valid, arm: "shadow" },
    { ...valid, turn: "1" },
    { ...valid, turn: 0 },
    { ...valid, turn: 1.5 },
    { ...valid, reads: "0" },
    { ...valid, reads: ["0"] },
    { ...valid, reads: [2] },
    { ...valid, reads: Array(1) },
    { ...valid, writes: -1 },
    { ...valid, writes: 0.5 },
    { ...valid, modelCalls: Infinity },
    { ...valid, modelCalls: Number.MAX_SAFE_INTEGER + 1 },
    { ...valid, ok: 1 },
    { ...valid, unexpected: "synthetic secret" },
    { ...valid, [Symbol("extra")]: true },
  ]) {
    assert.throws(() => score(dialogs, [invalid]), {
      name: "TypeError",
      message: "Invalid row",
    });
  }
  for (const field of Object.keys(valid)) {
    const incomplete = { ...valid };
    delete incomplete[field];
    assert.throws(() => score(dialogs, [incomplete]), /Invalid row$/);
  }
  assert.throws(() => score(dialogs, [valid, valid]), /Duplicate row$/);
  assert.throws(
    () => score(dialogs, [{ ...valid, id: "unknown" }]),
    /Unexpected row$/,
  );
  assert.throws(
    () => score(dialogs, [{ ...valid, turn: 2 }]),
    /Unexpected row$/,
  );
});

test("bounds ID diagnostics without truncating the totals", () => {
  const incomplete = Array.from({ length: 30 }, (_, i) =>
    dialog(`missing-${i}`),
  );
  const failed = Array.from({ length: 30 }, (_, i) => dialog(`failed-${i}`));
  const rows = failed.flatMap(({ id }) => pair(id, { ok: false }));
  const result = score([...incomplete, ...failed], rows);
  assert.equal(result.passed, false);
  assert.equal(result.paired.incomplete, 30);
  assert.equal(result.paired.neither, 30);
  assert.deepEqual(result.diagnostics, {
    incompleteDialogIds: incomplete.slice(0, 20).map(({ id }) => id),
    nonExactDialogIds: failed.slice(0, 20).map(({ id }) => id),
  });
  assert.equal(score([dialog("one")], []).passed, false);
});

test("rejects an empty or ambiguous script and invalid expected reads", () => {
  assert.throws(() => score([], []), /Invalid dialogs$/);
  assert.throws(
    () => score([dialog("one"), dialog("one")], []),
    /Invalid dialog$/,
  );
  assert.throws(
    () => score([dialog("one", [[[2], "read"]])], []),
    /Invalid expected turn$/,
  );
});
