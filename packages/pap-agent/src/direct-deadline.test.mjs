import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it } from "vitest";
import { directDispatch } from "../../../scripts/conversation/direct-dispatch.mjs";
import { runDirectProvider } from "./direct-provider-fixture";

// Exercise the real SDK signal, reader deadline, answer fallback and durable
// ledger together. The synthetic provider never acknowledges cancellation.
it("stops after one ambiguous reader without dispatching fallback or losing its hold", async () => {
  const root = mkdtempSync(join(tmpdir(), "poppy-reader-deadline-"));
  try {
    const model = "gpt-offline-2026-01-01";
    const rows = [];
    const events = [];
    const run = directDispatch(
      {
        directory: join(root, "journal"),
        model,
        contextWindow: 100000,
        prices: { input: 1000000, cached: 500000, output: 2000000 },
      },
      async (_, signal) => {
        events.push("send");
        signal.addEventListener("abort", () => events.push("abort"), {
          once: true,
        });
        return new Promise(() => {});
      },
    );
    await expect(
      runDirectProvider(
        async (...args) => {
          events.push("admission");
          return run.boundary(...args);
        },
        model,
        (row) => {
          rows.push(row);
        },
      ),
    ).rejects.toThrow(/boundary failed/);
    expect(events.slice(0, 3)).toEqual(["admission", "send", "abort"]);
    expect(events.filter((e) => e === "send")).toHaveLength(1);
    expect(rows).toMatchObject([
      { arm: "current", turn: 1, status: "aborted", reads: [], writes: 0 },
    ]);
    expect(run.summary()).toMatchObject({
      attempts: 1,
      settled: 0,
      stopped: "unconfirmed provider outcome",
      heldPicoUsd: 101024000000,
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 16000);
