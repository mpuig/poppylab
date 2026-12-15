import { expect, it, vi } from "vitest";
import { connected } from "./company-fixture";
import * as jev from "./jev";
import { turnConnection } from "./routing";
import { rememberedTasks, recordTaskTurn } from "./task-memory";
import type { Run } from "./run-types";
import { routingSnapshot } from "./task-routing-context";

const a = "https://aster.example",
  b = "https://birch.example";
const conversation = (): Run => ({
  busy: false,
  expires: Date.now() + 60_000,
  calls: 0,
  history: [],
  connections: [connected(a, "Aster"), connected(b, "Birch")],
});

it("projects only routing fields without re-reading the clock or retaining mutable arrays", () => {
  const run = conversation();
  recordTaskTurn(run, [a, b], [a], "Private text");
  recordTaskTurn(run, [a], [a], "My balance");
  const tasks = rememberedTasks(run);
  const before = structuredClone(run);
  const clock = vi.spyOn(Date, "now");
  const view = routingSnapshot(tasks);
  const calls = clock.mock.calls.length;
  clock.mockRestore();
  expect(calls).toBe(0);
  expect(run).toEqual(before);
  expect(view).toEqual({
    active: { companies: [a], topic: "balance" },
    suspended: [{ companies: [a, b], topic: "other" }],
    cancelled: false,
  });
  for (const item of [
    view,
    view.active,
    view.active?.companies,
    view.suspended,
    view.suspended[0],
    view.suspended[0]?.companies,
  ])
    expect(Object.isFrozen(item)).toBe(true);
  expect(Object.isFrozen(tasks.active)).toBe(false);
  expect(view.suspended[0]?.companies).not.toBe(tasks.suspended[0]?.companies);
});

it("keeps the original task labels through an asynchronous System One deferral", async () => {
  const run = conversation();
  recordTaskTurn(run, [a], [], "My balance");
  const task = rememberedTasks(run).active!;
  const enabled = vi.spyOn(jev, "jevAvailable").mockReturnValue(true);
  const classify = vi
    .spyOn(jev, "jevRouteCompany")
    .mockImplementation(async () => {
      await Promise.resolve();
      // Force an intervening update. This is a snapshot test, not a lease race.
      task.topic = "bill";
      task.companies = [b];
      return undefined;
    });
  const fallback = vi.fn(async (_q: { prompt: string }) => "unsure");
  try {
    await turnConnection(run, "What about Monday?", undefined, {
      ask: fallback,
    });
    expect(classify).toHaveBeenCalledOnce();
    expect(classify.mock.calls[0]![0].context?.active_task).toEqual({
      company: a,
      topic: "balance",
    });
    expect(fallback).toHaveBeenCalledOnce();
    const prompt = fallback.mock.calls[0]![0].prompt;
    expect(JSON.parse(prompt).task_context.active).toEqual({
      companies: [a],
      topic: "balance",
    });
    expect(prompt).not.toContain(task.id);
    expect(task.topic).toBe("bill");
  } finally {
    enabled.mockRestore();
    classify.mockRestore();
  }
});
