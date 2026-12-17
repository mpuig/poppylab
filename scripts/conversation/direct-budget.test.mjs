import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  unlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createBudget } from "./direct-budget.mjs";

const model = "synthetic-model-fixture";
const prices = { input: 2_000_000, cached: 500_000, output: 8_000_000 };
const meta = {
  arm: "current",
  stratum: "selected",
  id: "synthetic dialogue",
  turn: 1,
};

function fixture(t, rates = prices, contextWindow = 52_096) {
  const root = mkdtempSync(join(tmpdir(), "direct-budget-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const config = {
    directory: join(root, "run"),
    model,
    prices: rates,
    contextWindow,
  };
  const journal = join(config.directory, "budget.ndjson");
  return { config, journal, create: () => createBudget(config) };
}

function usage(input = 6, cached = 2, output = 4, reasoning = 3) {
  return {
    input_tokens: input,
    input_tokens_details: { cached_tokens: cached },
    output_tokens: output,
    output_tokens_details: { reasoning_tokens: reasoning },
    total_tokens: input + output,
  };
}

function records(journal) {
  return readFileSync(journal, "utf8").trimEnd().split("\n").map(JSON.parse);
}

test("reserve journals the full uncached context window and all output before returning a ticket", (t) => {
  const { create, journal } = fixture(t);
  const budget = create();
  const ticket = budget.reserve(meta, Buffer.byteLength("é".repeat(24_000)));
  assert.equal(ticket.maxOutputTokens, 512);
  const [start, reservation] = records(journal);
  assert.equal(start.event, "start");
  assert.equal(reservation.event, "reserve");
  assert.equal(reservation.bytes, 48_000);
  assert.equal(reservation.maxInputTokens, 52_096);
  assert.equal(
    reservation.heldPicoUsd,
    52_096 * prices.input + 512 * prices.output,
  );
  const text = readFileSync(journal, "utf8");
  assert.ok(!text.includes(model));
  assert.ok(!text.includes(meta.id));

  budget.settle(ticket, usage(52_096, 2, 512, 512));
  const actual =
    52_094 * prices.input + 2 * prices.cached + 512 * prices.output;
  assert.deepEqual(budget.summary(), {
    attempts: 1,
    settled: 1,
    tokens: { input: 52_096, cached: 2, output: 512, reasoning: 512 },
    spentPicoUsd: actual,
    heldPicoUsd: 0,
    stopped: null,
  });
  assert.equal(records(journal)[2].costPicoUsd, actual);
});

test("all attempt stages share the three-attempt limit per arm, stratum, dialogue and turn", (t) => {
  const budget = fixture(t).create();
  for (const turn of [
    meta,
    { ...meta, arm: "native" },
    { ...meta, stratum: "unselected" },
    { ...meta, id: "other" },
    { ...meta, turn: 2 },
  ]) {
    for (let i = 0; i < 3; i++) budget.settle(budget.reserve(turn, 1), usage());
  }
  assert.throws(() => budget.reserve(meta, 1), /turn attempt limit/);
  assert.throws(
    () => budget.reserve({ ...meta, turn: 3 }, 1),
    /turn attempt limit/,
  );
  assert.equal(budget.summary().attempts, 15);
});

test("the 433rd overall attempt is refused", (t) => {
  const budget = fixture(t).create();
  for (let i = 0; i < 432; i++) {
    budget.settle(budget.reserve({ ...meta, id: String(i) }, 1), usage());
  }
  assert.throws(
    () => budget.reserve({ ...meta, id: "extra" }, 1),
    /overall attempt limit/,
  );
  assert.equal(budget.summary().attempts, 432);
});

test("the full $15 can be reserved exactly, with no room for another call after spending it", (t) => {
  const budget = fixture(
    t,
    { input: 2_500_000_000, cached: 0, output: 0 },
    6000,
  ).create();
  const ticket = budget.reserve(meta, 1_904);
  assert.equal(budget.summary().heldPicoUsd, 15_000_000_000_000);
  budget.settle(ticket, usage(6_000, 0, 0, 0));
  assert.equal(budget.summary().spentPicoUsd, 15_000_000_000_000);
  assert.throws(() => budget.reserve(meta, 1), /spending limit/);
});

test("spending refusal includes the full output allowance and uses exact arithmetic", (t) => {
  const budget = fixture(t, {
    input: 0,
    cached: 0,
    output: Number.MAX_SAFE_INTEGER,
  }).create();
  assert.throws(() => budget.reserve(meta, 1), /spending limit/);
  assert.equal(budget.summary().attempts, 0);
});

test("settled actual cost releases unused reservation for a later explicit attempt", (t) => {
  const budget = fixture(
    t,
    { input: 2_500_000_000, cached: 0, output: 0 },
    6000,
  ).create();
  budget.settle(budget.reserve(meta, 1_904), usage(1, 1, 0, 0));
  assert.equal(budget.summary().spentPicoUsd, 0);
  budget.reserve(meta, 1_904);
  assert.equal(budget.summary().attempts, 2);
});

test("a second reservation while one is in flight halts without releasing the hold", (t) => {
  const { create, journal } = fixture(t);
  const budget = create();
  const ticket = budget.reserve(meta, 1);
  const { heldPicoUsd } = budget.summary();
  assert.throws(() => budget.reserve(meta, 1), /already in flight/);
  assert.throws(() => budget.settle(ticket, usage()), /already in flight/);
  assert.equal(budget.summary().heldPicoUsd, heldPicoUsd);
  assert.deepEqual(
    records(journal).map(({ event }) => event),
    ["start", "reserve", "stop"],
  );
});

test("only the exact in-flight ticket can be settled, and it cannot be reused", async (t) => {
  await t.test("forged", (t) => {
    const budget = fixture(t).create();
    const ticket = budget.reserve(meta, 1);
    assert.throws(
      () => budget.settle({ ...ticket }, usage()),
      /invalid ticket/,
    );
    assert.ok(budget.summary().heldPicoUsd > 0);
  });
  await t.test("duplicate", (t) => {
    const budget = fixture(t).create();
    const ticket = budget.reserve(meta, 1);
    budget.settle(ticket, usage());
    assert.throws(() => budget.settle(ticket, usage()), /invalid ticket/);
    assert.equal(budget.summary().settled, 1);
  });
});

const noWrites = {
  cached_tokens: 0,
  cache_write_tokens: 0,
  cache_write_tokens_details: { ttl_12h_tokens: 0, ttl_30m_tokens: 0 },
};

test("settles Responses usage with an explicit zero-write breakdown", (t) => {
  const budget = fixture(t, {
    input: 400000,
    cached: 100000,
    output: 1600000,
  }).create();
  for (const cached_tokens of [0, 512]) {
    budget.settle(budget.reserve(meta, 4861), {
      ...usage(1049, cached_tokens, 85, 0),
      input_tokens_details: { ...noWrites, cached_tokens },
    });
    if (!cached_tokens) assert.equal(budget.summary().spentPicoUsd, 555600000);
  }
  assert.equal(budget.summary().spentPicoUsd, 957600000);
  assert.equal(budget.summary().heldPicoUsd, 0);
});

test("ambiguous or out-of-bounds usage halts and leaves the attempt charged against the ceiling", async (t) => {
  const cases = {
    missing: undefined,
    "input overflow": usage(52_097),
    "output overflow": usage(6, 2, 513, 3),
    "cached overflow": usage(6, 7),
    "reasoning overflow": usage(6, 2, 4, 5),
    "mismatched total": { ...usage(), total_tokens: 11 },
    "missing cached count": { ...usage(), input_tokens_details: {} },
    ...Object.fromEntries(
      Object.entries({
        "unpriced cache writes": { ...noWrites, cache_write_tokens: 1 },
        "partial breakdown": {
          ...noWrites,
          cache_write_tokens_details: { ttl_12h_tokens: 0 },
        },
        "nonzero TTL": {
          ...noWrites,
          cache_write_tokens_details: { ttl_12h_tokens: 0, ttl_30m_tokens: 1 },
        },
        "unexpected TTL": {
          ...noWrites,
          cache_write_tokens_details: {
            ...noWrites.cache_write_tokens_details,
            ttl_1d_tokens: 0,
          },
        },
        "non-numeric writes": { ...noWrites, cache_write_tokens: "0" },
        "null breakdown": { ...noWrites, cache_write_tokens_details: null },
      }).map(([name, input_tokens_details]) => [
        name,
        { ...usage(), input_tokens_details },
      ]),
    ),
    "missing reasoning details": {
      ...usage(),
      output_tokens_details: undefined,
    },
    "nonintegral tokens": usage(6.5),
    "string tokens": { ...usage(), input_tokens: "6" },
    "unknown usage field": { ...usage(), additional_tokens: 1 },
  };
  for (const [name, raw] of Object.entries(cases)) {
    await t.test(name, (t) => {
      const { create, journal } = fixture(t);
      const budget = create();
      const ticket = budget.reserve(meta, 1);
      const { heldPicoUsd } = budget.summary();
      assert.throws(
        () => budget.settle(ticket, raw),
        /unknown or out-of-bounds usage/,
      );
      assert.throws(
        () => budget.reserve(meta, 1),
        /unknown or out-of-bounds usage/,
      );
      assert.equal(budget.summary().heldPicoUsd, heldPicoUsd);
      assert.equal(budget.summary().settled, 0);
      assert.equal(records(journal).at(-1).event, "stop");
    });
  }
});

test("invalid byte counts cannot obtain a ticket", async (t) => {
  for (const bytes of [48_001, 0, -1, 1.5, "2"]) {
    await t.test(String(bytes), (t) => {
      const budget = fixture(t).create();
      assert.throws(() => budget.reserve(meta, bytes), /request byte limit/);
      assert.equal(budget.summary().attempts, 0);
    });
  }
});

test("invalid metadata and unknown prices fail closed without recording supplied data", (t) => {
  const { config, create, journal } = fixture(t);
  for (const rates of [
    undefined,
    { ...prices, output: 0.5 },
    { ...prices, input: -1 },
    { ...prices, cached: prices.input + 1 },
    { input: prices.input, output: prices.output },
  ]) {
    assert.throws(
      () => createBudget({ ...config, prices: rates }),
      /unknown pricing/,
    );
  }
  const budget = create();
  assert.throws(
    () => budget.reserve({ ...meta, arm: "unknown arm" }, 1),
    /invalid turn metadata/,
  );
  assert.ok(!readFileSync(journal, "utf8").includes("unknown arm"));
});

test("an existing directory never starts or resumes a budget", (t) => {
  const empty = fixture(t);
  mkdirSync(empty.config.directory);
  assert.throws(empty.create, /cannot create fresh durable budget journal/);
  const { create, journal } = fixture(t);
  create().reserve(meta, 1);
  const before = readFileSync(journal, "utf8");
  assert.throws(create, /cannot create fresh durable budget journal/);
  assert.equal(readFileSync(journal, "utf8"), before);
});

test("journal append failure returns no reservation and halts the budget", (t) => {
  const { create, journal } = fixture(t);
  const budget = create();
  unlinkSync(journal);
  assert.throws(() => budget.reserve(meta, 1), /journal failure/);
  assert.throws(() => budget.reserve(meta, 1), /journal failure/);
  assert.equal(budget.summary().attempts, 0);
});

test("journal append failure during settlement retains the reservation", (t) => {
  const { create, journal } = fixture(t);
  const budget = create();
  const ticket = budget.reserve(meta, 1);
  const { heldPicoUsd } = budget.summary();
  unlinkSync(journal);
  assert.throws(() => budget.settle(ticket, usage()), /journal failure/);
  assert.throws(() => budget.reserve(meta, 1), /journal failure/);
  assert.equal(budget.summary().heldPicoUsd, heldPicoUsd);
  assert.equal(budget.summary().settled, 0);
});
