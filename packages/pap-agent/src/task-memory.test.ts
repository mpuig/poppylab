import { describe, expect, it } from "vitest";
import { signedOutLocally } from "./account-sign-in";
import { askToResume, keepRequest } from "./chat-questions";
import { connected } from "./company-fixture";
import { readRun } from "./run-record";
import type { Run } from "./run-types";
import { forgetEarlier } from "./session-memory";
import {
  changeTask,
  rememberedTasks,
  RESUME_MS,
  TASK_IDLE_MS,
} from "./task-memory";
import { TASK_CANCELLED, TASK_RESUMED } from "./task-routing-context";
import { recordTurn, removeConnection, shownTranscript } from "./transcript";

const bank = "https://bank.example";
const power = "https://power.example";
const conversation = (): Run => ({
  expires: Date.now() + 2 * TASK_IDLE_MS,
  calls: 0,
  busy: false,
  connections: [connected(bank, "Bank"), connected(power, "Power")],
  history: [],
});

function balance(run: Run) {
  recordTurn(
    run,
    run.connections[0]!,
    "Check my balance PRIVATE",
    "PRIVATE RESULT",
  );
  return rememberedTasks(run).active!;
}

describe("persisted task memory", () => {
  it("keeps IDs through continuation, correction, explicit suspension and resume", () => {
    const run = conversation();
    const first = balance(run);
    const at = run.connections[0]!;
    recordTurn(run, at, "And today?", "OK");
    expect(run.history.at(-2)?.taskId).toBe(first.id);
    expect(first.transition).toBe("continuation");
    recordTurn(run, at, "Actually, yesterday", "OK");
    expect(run.history.at(-2)?.taskId).toBe(first.id);
    expect(first.transition).toBe("correction");
    changeTask(run, "suspended");
    expect(rememberedTasks(run)).toMatchObject({
      active: undefined,
      suspended: [{ id: first.id }],
    });
    const restored = readRun(JSON.parse(JSON.stringify(run)))!;
    changeTask(restored, "resumed", first.id);
    expect(rememberedTasks(restored).active).toMatchObject({
      id: first.id,
      transition: "resume",
    });
    changeTask(restored, "completed");
    changeTask(restored, "resumed", first.id);
    expect(rememberedTasks(restored).active).toBeUndefined();
    expect(restored.taskMemory?.ended).toMatchObject({
      id: first.id,
      state: "completed",
    });
    expect(balance(restored).id).not.toBe(first.id);
    expect(JSON.stringify(restored.taskMemory)).not.toContain("PRIVATE");
  });

  it("does not offer the signed-in continuation of a suspended task", () => {
    const run = conversation();
    const first = balance(run);
    const at = run.connections[0]!;
    keepRequest(run, at, "Check my balance PRIVATE", { access: "read" }, true);
    expect(rememberedTasks(run).active).toMatchObject({
      state: "waiting-login",
      id: first.id,
    });
    changeTask(run, "suspended");
    at.accountToken = "test-grant";
    expect(askToResume(run, at)).toBeUndefined();
    expect(at.resume?.taskId).toBe(first.id);
    changeTask(run, "resumed", first.id);
    expect(run.asking).toBeUndefined(); // Resuming a topic is not a consent answer.
    expect(askToResume(run, at)?.choices).toEqual([
      {
        label: "Yes, go on",
        answer: { resume: bank, resumeId: expect.any(String) },
      },
    ]);
  });

  it("prunes the oldest task and its waiting request, and expires an idle task", () => {
    const run = conversation();
    const first = balance(run);
    const at = run.connections[0]!;
    keepRequest(run, at, "Check my balance PRIVATE", { access: "read" });
    const other = run.connections[1]!;
    for (let i = 0; i < 3; i++)
      recordTurn(run, other, `Show invoice ${i}`, "OK");
    expect(run.taskMemory?.tasks).toHaveLength(3);
    expect(run.taskMemory?.tasks.map((task) => task.id)).not.toContain(
      first.id,
    );
    expect(at.resume).toBeUndefined();
    expect(
      rememberedTasks(run, Date.now() + TASK_IDLE_MS + 1000),
    ).toMatchObject({ active: undefined, suspended: [] });
    expect(rememberedTasks(run).active).toBeUndefined();
  });

  it("expires the waiting request independently of the task", () => {
    const run = conversation();
    const first = balance(run);
    const at = run.connections[0]!;
    keepRequest(run, at, "Check my balance PRIVATE", { access: "read" });
    at.accountToken = "test-grant";
    expect(askToResume(run, at, at.resume!.at + RESUME_MS + 1)).toBeUndefined();
    expect(at.resume).toBeUndefined();
    expect(rememberedTasks(run).active).toMatchObject({
      id: first.id,
      state: "active",
    });
  });

  it.each([signedOutLocally, removeConnection])(
    "clears task hints and waits derived from the reset account (%s)",
    (reset) => {
      const run = conversation();
      const [account, at] = run.connections;
      account!.accountToken = "test-grant";
      balance(run);
      recordTurn(run, at!, "Show my bill", "OK", { context: run.history });
      keepRequest(run, at!, "Show my bill", { access: "read" });
      reset(run, account!);
      expect(at!.resume).toBeUndefined();
      expect(rememberedTasks(run)).toMatchObject({
        active: undefined,
        suspended: [],
      });
    },
  );

  it("migrates a confirmed old local resume, once, without relying on visible history afterwards", () => {
    const run = conversation();
    run.history = [
      { role: "user", content: "Resume the previous task" },
      {
        role: "assistant",
        content: TASK_RESUMED.bill,
        resumedTask: { companies: [power, bank], topic: "bill" },
      },
    ];
    const task = rememberedTasks(run).active!;
    expect(task).toMatchObject({ companies: [power, bank], topic: "bill" });
    run.history = [];
    expect(rememberedTasks(run).active?.id).toBe(task.id);
    recordTurn(run, run.connections[0]!, "And today?", "OK", {
      turn: run.connections,
    });
    forgetEarlier(run);
    expect(shownTranscript(run)).not.toHaveLength(0);
    expect(rememberedTasks(run).active).toBeUndefined();
  });

  it("does not reinstate a legacy request with an ambiguous or cancelled anchor", () => {
    const run = conversation();
    const at = run.connections[0]!;
    run.history = [
      {
        role: "user",
        company: bank,
        content: "And today?",
        continuingTopic: "balance",
      },
      { role: "assistant", company: bank, content: "OK" },
      { role: "user", content: "Cancel this task" },
      { role: "assistant", content: TASK_CANCELLED },
    ];
    at.resume = {
      asked: "Check my balance",
      at: Date.now(),
      access: "read",
      read: true,
    };
    at.accountToken = "test-grant";
    expect(askToResume(run, at)).toBeUndefined();
    expect(at.resume).toBeUndefined();
    expect(rememberedTasks(run)).toMatchObject({
      active: undefined,
      cancelled: true,
    });
  });

  it("does not auto-continue an old request after a recorded same-scope correction", () => {
    const run = conversation();
    const at = run.connections[0]!;
    const asked = "Show my balance as of Tuesday";
    recordTurn(run, at, asked, "Sign in first");
    keepRequest(run, at, asked, { access: "read" }, true);
    recordTurn(run, at, "Actually, Wednesday", "Noted");
    expect(rememberedTasks(run).active?.transition).toBe("correction");
    at.accountToken = "granted";
    expect(askToResume(run, at)).toBeUndefined();
    expect(at.resume).toBeUndefined();
  });

  it("binds an exact legacy request with an unambiguous ordered group", () => {
    const run = conversation();
    const at = run.connections[0]!;
    const asked = "Show my balance and my power bill";
    run.history = [
      { role: "user", company: power, using: [bank, power], content: asked },
      { role: "assistant", company: power, content: "Sign in first" },
    ];
    at.resume = { at: Date.now(), access: "read", asked, read: true };
    at.accountToken = "granted";
    expect(askToResume(run, at)).toBeDefined();
    expect(at.resume?.companies).toEqual([bank, power]);
  });

  it("does not recover a legacy group from two indistinguishable transcript pairs", () => {
    const run = conversation();
    const at = run.connections[0]!;
    const asked = "Show my balance and my power bill";
    const answer = "Sign in first";
    run.history = [
      { role: "user", company: bank, content: asked },
      { role: "assistant", company: bank, content: answer },
    ];
    run.transcript = [
      ...run.history.map((entry) => ({ ...entry })),
      { ...run.history[0]! },
      { ...run.history[1]!, using: [power, bank] },
    ];
    at.resume = { at: Date.now(), access: "read", asked, read: true };
    at.accountToken = "granted";
    expect(askToResume(run, at)).toBeUndefined();
    expect(at.resume).toBeUndefined();
  });
});
