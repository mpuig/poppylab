/** A small transition oracle for one task, independent of the production
 * branch order. Every edge starts on a copied record with no WeakMap hints. */
import { expect, it, vi } from "vitest";
import { connected } from "./company-fixture";
import type { Run } from "./run-types";
import { localTaskRoute } from "./routing";
import {
  beginRoutedTask,
  changeTask,
  isCurrentWaitingRequest,
  keepWaitingRequest,
  recordTaskTurn,
  rememberedTasks,
  resetCompanyTasks,
  RESUME_MS,
  TASK_IDLE_MS,
} from "./task-memory";

type State =
  | "empty"
  | "active"
  | "waiting"
  | "paused"
  | "pausedWait"
  | "cancelled"
  | "completed";
type Event =
  | "start"
  | "follow"
  | "correct"
  | "login"
  | "pause"
  | "resume"
  | "cancel"
  | "complete"
  | "waitExpires"
  | "idle"
  | "forget";
const focused = {
  follow: "active",
  correct: "active",
  login: "waiting",
  cancel: "cancelled",
  complete: "completed",
  idle: "empty",
  forget: "empty",
} as const;
const transitions: Record<State, Partial<Record<Event, State>>> = {
  empty: { start: "active" },
  active: { ...focused, pause: "paused" },
  waiting: { ...focused, pause: "pausedWait", waitExpires: "active" },
  paused: { resume: "active", idle: "empty", forget: "empty" },
  pausedWait: {
    resume: "waiting",
    waitExpires: "paused",
    idle: "empty",
    forget: "empty",
  },
  cancelled: { start: "active", idle: "empty" },
  completed: { start: "active", idle: "empty" },
};
const origin = "https://aster.example";
type Snapshot = Pick<Run, "connections" | "history" | "taskMemory">;
function workspaceRecord(run: Snapshot, selection: object, asked: string) {
  beginRoutedTask(run, asked, [origin], { selection });
  return recordTaskTurn(run, [origin], [origin], asked);
}

it.each(["ordinary revision", "resume", "cancel", "idle", "forget"] as const)(
  "does not relink a workspace after %s",
  (boundary) => {
    const selection = {};
    const first: Snapshot = {
      connections: [connected(origin, "Aster")],
      history: [],
    };
    const id = workspaceRecord(first, selection, "Balance");
    const run = structuredClone(first);
    expect(id).toBeTruthy();
    switch (boundary) {
      case "ordinary revision": {
        const asked = "Actually, tomorrow";
        beginRoutedTask(run, asked, [origin]);
        // A workspace's coarse topic is "other". Supply the same-group
        // follow-on evidence an ordinary turn would have to record.
        expect(recordTaskTurn(run, [origin], [], asked, "other")).toBe(id);
        expect(rememberedTasks(run).active).toMatchObject({
          id,
          revision: 2,
          transition: "correction",
        });
        break;
      }
      case "resume":
        changeTask(run, "suspended");
        changeTask(run, "resumed", id);
        break;
      case "cancel":
        changeTask(run, "cancelled");
        break;
      case "idle":
        run.taskMemory!.tasks[0]!.touched = Date.now() - TASK_IDLE_MS - 1;
        break;
      case "forget":
        resetCompanyTasks(run, run.connections[0]!);
        break;
    }
    const next = workspaceRecord(
      structuredClone(run),
      selection,
      "And tomorrow?",
    );
    expect(next).toBeTruthy();
    expect(next).not.toBe(id);
  },
);

it.each(["before", "after"])(
  "correlates a login wait %s a Native answer only within that revision",
  (order) => {
    const selection = {};
    const run: Snapshot = {
      connections: [connected(origin, "Aster")],
      history: [],
    };
    const id = workspaceRecord(run, selection, "My balance");
    const current = structuredClone(run);
    const c = current.connections[0]!;
    const asked = "Consulta la factura";
    beginRoutedTask(current, asked, [origin], { selection });
    const record = () =>
      expect(recordTaskTurn(current, [origin], [], asked)).toBe(id);
    if (order === "after") record();
    expect(
      keepWaitingRequest(
        current,
        c,
        { asked, at: Date.now(), access: "read", read: true },
        [],
      ),
    ).toBe(true);
    if (order === "before") record();
    expect(c.resume).toMatchObject({
      taskId: id,
      taskRevision: 2,
      companies: [origin],
    });
    expect(current.taskMemory!.tasks[0]).toMatchObject({
      revision: 2,
      state: "waiting-login",
      accounts: [origin],
    });
    const next = structuredClone(current);
    // Lower-level supersession guard. Native chat itself refuses pending work.
    expect(workspaceRecord(next, selection, "明細を確認して")).toBe(id);
    expect(next.connections[0]!.resume).toBeUndefined();
    expect(next.taskMemory!.tasks[0]).toMatchObject({
      revision: 3,
      state: "active",
    });
  },
);

function advance(run: Snapshot, event: Event) {
  const c = run.connections[0]!;
  const task = run.taskMemory?.tasks[0];
  switch (event) {
    case "start":
      return recordTaskTurn(run, [origin], [], "My balance");
    case "follow":
      return recordTaskTurn(run, [origin], [], "More detail", "balance");
    case "correct":
      return recordTaskTurn(run, [origin], [], "Actually, Tuesday", "balance");
    case "login": {
      const asked = "And yesterday?";
      beginRoutedTask(run, asked, [origin]);
      expect(
        keepWaitingRequest(
          run,
          c,
          { asked, at: Date.now(), access: "read", read: true },
          [],
        ),
      ).toBe(true);
      // A wait and its answer in a single turn share one revision.
      return recordTaskTurn(run, [origin], [], asked);
    }
    case "pause":
      return changeTask(run, "suspended");
    case "resume":
      return changeTask(run, "resumed", task!.id);
    case "cancel":
      return changeTask(run, "cancelled");
    case "complete":
      return changeTask(run, "completed");
    case "forget":
      return resetCompanyTasks(run, c);
    case "waitExpires":
      vi.setSystemTime(c.resume!.at + RESUME_MS);
      break;
    case "idle":
      vi.setSystemTime(
        (task?.touched ?? run.taskMemory!.ended!.at) + TASK_IDLE_MS + 1,
      );
      break;
  }
  rememberedTasks(run);
}

function check(run: Snapshot, state: State, before: Snapshot, event: Event) {
  const memory = run.taskMemory!;
  const previous = before.taskMemory?.tasks[0];
  const c = run.connections[0]!;
  const waiting = state === "waiting" || state === "pausedWait";
  const paused = state === "paused" || state === "pausedWait";
  const ended = state === "cancelled" || state === "completed";
  expect(memory.tasks).toHaveLength(state === "empty" || ended ? 0 : 1);
  expect(memory.ended?.state).toBe(ended ? state : undefined);
  if (ended) expect(memory.ended?.id).toBe(previous!.id);
  expect(!!c.resume).toBe(waiting);
  expect(isCurrentWaitingRequest(run, c, Date.now())).toBe(state === "waiting");
  const current = memory.tasks[0];
  if (current) {
    expect(current.companies).toEqual([origin]);
    expect(current.state).toBe(
      paused ? "suspended" : waiting ? "waiting-login" : "active",
    );
    if (event === "start") {
      expect(current.id).not.toBe(before.taskMemory?.ended?.id);
      expect(current.revision).toBe(1);
    } else {
      expect(current.id).toBe(previous!.id);
      const nextInput =
        event === "follow" || event === "correct" || event === "login";
      expect(current.revision).toBe(previous!.revision! + Number(nextInput));
      if (event === "correct") expect(current.transition).toBe("correction");
    }
    if (c.resume) {
      expect(c.resume.taskId).toBe(current.id);
      expect(c.resume.taskRevision).toBe(current.revision);
      expect(c.resume.companies).toEqual([origin]);
      if (event === "login")
        expect(c.resume.resumeId).not.toBe(
          before.connections[0]!.resume?.resumeId,
        );
      else expect(c.resume).toEqual(before.connections[0]!.resume);
    }
  }
  if (paused || ended)
    expect(localTaskRoute(structuredClone(run), "And yesterday?")).toEqual({
      taskControl: "needRequest",
    });
}

it("checks every declared task edge and its successors after reload", () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    const seen = new Set<string>();
    let paths = 0;
    function walk(run: Snapshot, state: State, path: string[], now: number) {
      if (path.length === 5) return;
      for (const [key, next] of Object.entries(transitions[state])) {
        const event = key as Event;
        const after = structuredClone(run);
        vi.setSystemTime(now + 1);
        const trace = [...path, event];
        try {
          advance(after, event);
          check(after, next, run, event);
        } catch (cause) {
          throw new Error(trace.join(" → "), { cause });
        }
        seen.add(`${state}:${event}`);
        paths++;
        walk(after, next, trace, Date.now());
      }
    }
    walk(
      { history: [], connections: [connected(origin, "Aster")] },
      "empty",
      [],
      Date.UTC(2031, 0, 1),
    );
    expect(seen.size).toBe(
      Object.values(transitions).reduce(
        (sum, row) => sum + Object.keys(row).length,
        0,
      ),
    );
    // Nonempty traces of lengths 1..5: 1 + 8 + 34 + 155 + 705.
    expect(paths).toBe(903);
  } finally {
    vi.useRealTimers();
  }
});
