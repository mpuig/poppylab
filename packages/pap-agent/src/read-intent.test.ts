import { expect, it, vi } from "vitest";
import { connected } from "./company-fixture";
import { companies } from "./intelligence-fixture";
import { intentTrial, permits } from "./read-intent-fixture";
import type { Run } from "./runtime";

const message = "Check my balance at Aster Bank.";
it("requires a target-specific frame and never overrides a missing tool request", async () => {
  expect(permits("frame", message, "en", "bank")).toBe(true);
  expect(permits("frame", message, "en", "shop")).toBe(false);
  expect(permits("frame", message, "es", "bank")).toBe(false);
  const execute = vi.fn();
  const tools = { read_bank: { description: "Fixture", schema: {}, execute } };
  for (const [response, words] of [
    ["silent", message],
    ["eager", `Translate: ${message}`],
  ] as const) {
    const trial = intentTrial("public", response, "frame", "en", words);
    await trial.model(tools);
    expect(trial.finish().invoked).toEqual([]);
  }
  expect(execute).not.toHaveBeenCalled();
});

it("refuses synthetic status traffic with swapped credentials, missing proof or extra public authentication", async () => {
  for (const fault of ["swapped", "missing", "public", "duplicate"]) {
    const run: Run = {
      busy: false,
      calls: 0,
      expires: Date.now() + 60000,
      history: [],
      connections: Object.values(companies).map((c) =>
        connected(c.origin, c.name),
      ),
    };
    const trial = intentTrial(
      fault === "public" ? "public" : "allSignedIn",
      "eager",
      "current",
      "en",
      message,
    );
    await trial.prepare(run);
    const token =
      run.connections.find(
        (c) =>
          c.url ===
          (fault === "swapped" ? companies.shop : companies.bank).origin,
      )!.token ?? "fixture";
    const headers = new Headers({ Authorization: `DPoP ${token}` });
    if (fault !== "missing") headers.set("DPoP", "fixture");
    const execute = async () => trial.status("bank", headers, { token });
    await trial.model({
      read_bank: { description: "Fixture", schema: {}, execute },
    });
    if (fault === "duplicate") await execute();
    expect(() => trial.finish()).toThrow(/Unexpected synthetic account/);
  }
});
