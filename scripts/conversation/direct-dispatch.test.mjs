import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { directDispatch } from "./direct-dispatch.mjs";
const model = "gpt-offline-2026-01-01";
const url = "https://api.openai.com/v1/responses";
const meta = { id: "private-id", turn: 1, arm: "native", stratum: "selected" };
const body = { model, store: false, max_output_tokens: 512, input: [] };
const init = { method: "POST", body: JSON.stringify(body) };
const response = {
  model,
  status: "completed",
  output: [],
  usage: {
    input_tokens: 5,
    input_tokens_details: { cached_tokens: 1 },
    output_tokens: 2,
    output_tokens_details: { reasoning_tokens: 1 },
    total_tokens: 7,
  },
};
function fixture(t, send) {
  const dir = mkdtempSync(join(tmpdir(), "direct-dispatch-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return directDispatch(
    {
      directory: join(dir, "once"),
      model,
      contextWindow: 100000,
      prices: { input: 1000000, cached: 500000, output: 2000000 },
    },
    send,
  );
}
test("the exact body crosses once after a full-window hold, not the labels", async (t) => {
  const run = fixture(t, async (wire) => {
    assert.equal(wire, init.body);
    assert.equal(run.summary().heldPicoUsd, 101024000000);
    return globalThis.Response.json(response);
  });
  await run.boundary(url, init, meta);
  assert.equal(run.summary().heldPicoUsd, 0);
  assert.equal(run.summary().tokens.input, 5);
});
for (const change of [
  { max_output_tokens: 1800 },
  { store: true },
  { model: "alias" },
  { tools: [{ type: "web_search" }] },
])
  test("reject before spending: " + Object.keys(change)[0], async (t) => {
    let calls = 0;
    const run = fixture(t, () => {
      calls++;
    });
    await assert.rejects(
      run.boundary(
        url,
        { ...init, body: JSON.stringify({ ...body, ...change }) },
        meta,
      ),
      /Unapproved/,
    );
    assert.equal(calls, 0);
  });
for (const change of [
  { usage: null },
  { status: "incomplete" },
  { model: "unexpected" },
])
  test(
    "retain reservation and never replay: " + Object.keys(change)[0],
    async (t) => {
      let calls = 0;
      const run = fixture(t, async () => {
        calls++;
        return globalThis.Response.json({ ...response, ...change });
      });
      await assert.rejects(run.boundary(url, init, meta));
      await assert.rejects(run.boundary(url, init, meta), /halted/);
      assert.equal(calls, 1);
      assert.ok(run.summary().heldPicoUsd > 0);
    },
  );
