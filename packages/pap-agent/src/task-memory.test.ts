import { describe, expect, it } from "vitest";
import { signedOutLocally } from "./account-sign-in";
import { askToResume, keepRequest } from "./chat-questions";
import { currentResume, matchesResumeAnswer } from "./chat-resume";
import { recordCompanyTurn } from "./chat-turn";
import { connected } from "./company-fixture";
import { readRun } from "./run-record";
import type { Run } from "./run-types";
import { forgetEarlier } from "./session-memory";
import {
  beginRoutedTask,
  changeTask,
  recordTaskTurn,
  rememberedTasks,
  RESUME_MS,
  TASK_IDLE_MS,
} from "./task-memory";
import { TASK_CANCELLED, TASK_RESUMED } from "./task-routing-context";
import {
  beginTurn,
  endTurn,
  recordTurn,
  removeConnection,
  shownTranscript,
} from "./transcript";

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
    recordTurn(run, at, "Actually, yesterday", "OK", {
      continuingTopic: "balance",
    });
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

  it("starts a separate task for a correction prefix without continuity evidence", () => {
    const run = conversation();
    const at = run.connections[0]!;
    recordTurn(run, at, "My balance", "OK");
    const first = rememberedTasks(run).active!;

    recordTurn(run, at, "Actually, my insurance claim", "OK");

    const second = rememberedTasks(run).active!;
    expect(second.id).not.toBe(first.id);
    expect(run.history.at(-2)?.taskId).toBe(second.id);
    expect(second).toMatchObject({ topic: "other", transition: "new" });
    expect(rememberedTasks(run).suspended).toMatchObject([{ id: first.id }]);
  });

  it.each([false, true])(
    "keeps a fresh pre-answer correction wait across reload (multi: %s)",
    (multi) => {
      const run = conversation();
      const group = multi ? run.connections : run.connections.slice(0, 1);
      const at = group[0]!;
      recordTurn(run, group.at(-1)!, "Check my balance", "OK", { turn: group });
      const correction = "Actually, yesterday";
      beginRoutedTask(run, correction, multi ? [bank, power] : [bank]);
      expect(keepRequest(run, at, correction, { access: "read" }, true)).toBe(
        correction,
      );
      const restored = readRun(JSON.parse(JSON.stringify(run)))!;
      const account = restored.connections[0]!;
      account.accountToken = "granted";
      expect(askToResume(restored, account)?.text).toContain(correction);
      expect(account.resume?.resumeId).toBe(at.resume?.resumeId);
    },
  );

  it("uses workspace identity rather than bill, balance or control words", () => {
    const run = conversation();
    const selection = {};
    const record = (asked: string) => {
      beginRoutedTask(run, asked, [bank], { selection });
      return recordTaskTurn(run, [bank], [], asked);
    };
    const id = record("Show my balance");
    expect(id).toBeDefined();
    expect(record("Mejor, la factura")).toBe(id);
    expect(record("Olvídalo")).toBe(id);
    expect(rememberedTasks(run)).toMatchObject({
      active: { id, topic: "other", transition: "continuation", revision: 3 },
      suspended: [],
      cancelled: false,
    });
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
    expect(at.resume?.asked).toBe(asked);
    recordTurn(run, at, "Actually, Wednesday", "Noted");
    expect(rememberedTasks(run).active?.transition).toBe("new");
    at.accountToken = "granted";
    expect(askToResume(run, at)).toBeUndefined();
    expect(at.resume).toBeUndefined();
  });

  describe.each([
    ["English", "I meant Wednesday, not Tuesday"],
    ["Spanish", "Quería decir el miércoles, no el martes"],
    ["French", "En fait, mercredi"],
    ["Catalan", "De fet, dimecres"],
  ])("new input in %s", (_language, correction) => {
    it.each([0, 1])(
      "disarms a wait at participant %i when an answer is recorded",
      (index) => {
        const run = conversation();
        const at = run.connections[index]!;
        const primary = run.connections[1]!;
        const asked = "Compare my balances as of Tuesday";
        recordTurn(run, primary, asked, "Sign in first", {
          turn: run.connections,
        });
        keepRequest(run, at, asked, { access: "read" }, index === 0);
        at.accountToken = "granted";
        const question = askToResume(run, at);
        const stale = question?.choices[0]?.answer;
        if (!stale || !("resume" in stale))
          throw new Error("Expected Continue");
        expect(shownTranscript(run).at(-1)?.goOn?.auto).toBe(
          index === 0 ? true : undefined,
        );
        const open = run.asking;
        expect(currentResume(run, open)?.connection).toBe(at);
        const previousTask = rememberedTasks(run).active?.id;

        recordCompanyTurn(
          {
            written: correction,
            asked: correction,
            typed: undefined,
            conversation: run,
            reading: {
              language: null,
              kind: "request",
              answer: null,
              besides: null,
              command: null,
              mentions: [],
              follows_on: true,
              outcome: null,
              only_acknowledges: null,
              because: null,
            },
          },
          primary,
          "Noted",
          { turn: run.connections },
        );
        expect(rememberedTasks(run).active?.id).toBe(previousTask);
        expect(at.resume).toBeUndefined();
        expect(currentResume(run, open)).toBeUndefined();
        expect(askToResume(run, at)).toBeUndefined();
        expect(shownTranscript(run).some((entry) => entry.goOn)).toBe(false);

        keepRequest(run, at, correction, { access: "read" }, index === 0);
        expect(at.resume?.companies).toEqual([bank, power]);
        expect(askToResume(run, at)?.text).toContain(correction);
        expect(matchesResumeAnswer(run.asking, stale)).toBe(false);
        expect(currentResume(run, run.asking)?.connection).toBe(at);
      },
    );
  });

  it("clears every wait on the focused group at dispatch, even before an answer, but not a suspended wait", () => {
    const run = conversation();
    const [secondary, primary] = run.connections;
    const shop = connected("https://shop.example", "Shop");
    run.connections.push(shop);
    const unrelated = "Show my orders";
    recordTurn(run, shop, unrelated, "Sign in first");
    keepRequest(run, shop, unrelated, { access: "read" });
    const suspendedId = shop.resume!.taskId;
    const group = [secondary!, primary!];
    const asked = "Compare balances as of Tuesday";
    recordTurn(run, primary!, asked, "Sign in first", { turn: group });
    keepRequest(run, secondary!, asked, { access: "read" }, true);
    keepRequest(run, primary!, asked, { access: "read" });
    const staleId = secondary!.resume!.resumeId;
    const turn = beginTurn(run);
    beginRoutedTask(run, asked, [bank, power]);
    expect(group.map((at) => at.resume)).toEqual([undefined, undefined]);
    expect(shop.resume?.taskId).toBe(suspendedId);
    keepRequest(run, secondary!, asked, { access: "read" }, true);
    const freshId = secondary!.resume!.resumeId;
    expect(freshId).not.toBe(staleId);
    recordTurn(run, primary!, asked, "Sign in again", { turn: group });
    expect(secondary!.resume?.resumeId).toBe(freshId);
    endTurn(run, turn);
    shop.accountToken = "granted";
    changeTask(run, "resumed", suspendedId);
    expect(askToResume(run, shop)?.text).toContain(unrelated);
  });

  it("preserves a suspended wait even when a newer task shares its sign-in Company", () => {
    const run = conversation();
    const [at, primary] = run.connections;
    const asked = "Compare my balances";
    recordTurn(run, primary!, asked, "Sign in first", {
      turn: run.connections,
    });
    keepRequest(run, at!, asked, { access: "read" });
    const taskId = at!.resume!.taskId;
    const turn = beginTurn(run);
    beginRoutedTask(run, "Show invoices", [bank]);
    recordTurn(run, at!, "Show invoices", "OK");
    endTurn(run, turn);
    at!.accountToken = "granted";
    expect(askToResume(run, at!)).toBeUndefined();
    expect(at!.resume?.taskId).toBe(taskId);
    changeTask(run, "resumed", taskId);
    expect(askToResume(run, at!)?.text).toContain(asked);
    expect(at!.resume?.companies).toEqual([bank, power]);
  });

  it.each([true, false])(
    "rejects an older persisted anchor after a newer task turn (task ID: %s)",
    (hasTaskId) => {
      const run = conversation();
      const [at, primary] = run.connections;
      const asked = "Compare my balances";
      recordTurn(run, primary!, asked, "Sign in first", {
        turn: run.connections,
      });
      keepRequest(run, at!, asked, { access: "read" }, true);
      const wait = at!.resume!;
      recordTurn(run, primary!, "En fait, mercredi", "OK", {
        turn: run.connections,
        continuingTopic: "balance",
      });
      if (!hasTaskId) {
        delete run.taskMemory;
        delete wait.taskId;
        delete wait.companies;
        delete wait.resumeId;
      }
      at!.resume = wait;
      const restored = readRun(JSON.parse(JSON.stringify(run)))!;
      const account = restored.connections[0]!;
      account.accountToken = "granted";
      expect(askToResume(restored, account)).toBeUndefined();
      expect(account.resume).toBeUndefined();
    },
  );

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
