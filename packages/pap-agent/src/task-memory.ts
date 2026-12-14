import { MAX_TURN_COMPANIES, originOf } from "./connections";
import type { Connection, Run } from "./run-types";
import {
  implicitFollowUp,
  isTaskCorrection,
  scanTasks,
  topicOf,
  type RoutingTask,
} from "./task-routing-context";

export const RESUME_MS = 30 * 60_000;
export const TASK_IDLE_MS = 24 * 60 * 60_000;
const RETAINED_TASKS = 3;

type TaskRun = Pick<
  Run,
  "connections" | "history" | "transcript" | "taskMemory"
>;
type Transition = "new" | "continuation" | "correction" | "resume";
type Task = RoutingTask & {
  id: string;
  accounts: string[];
  touched: number;
  transition: Transition;
  state: "active" | "suspended" | "waiting-login";
};

/** Only routing labels and provenance. The existing consent record owns the request text. */
export type TaskMemory = {
  tasks: Task[];
  ended?: { id: string; state: "cancelled" | "completed"; at: number };
};

// Same-turn correlation for account tools that can stop a request before or
// after its answer is recorded. The association stored in the run is the ID.
const recording = new WeakMap<
  TaskRun,
  { asked: string; id: string; waiting?: true }
>();
export const clearTaskRecording = (run: TaskRun) => recording.delete(run);

const focus = (memory: TaskMemory) =>
  memory.tasks.find((t) => t.state !== "suspended");
const sameGroup = (a: RoutingTask, companies: readonly string[]) =>
  a.companies.length === companies.length &&
  a.companies.every((c, i) => c === companies[i]);
const requestKey = (text: string) => text.trim().slice(0, 2000);
const liveWait = (c: Connection, now: number) =>
  c.resume && c.resume.at + RESUME_MS >= now;
const makeTask = (
  hint: RoutingTask,
  accounts: string[],
  now: number,
): Task => ({
  ...hint,
  id: crypto.randomUUID(),
  accounts,
  touched: now,
  transition: "new",
  state: "active",
});

function migrate(
  run: TaskRun,
  connected: Set<string>,
  now: number,
): TaskMemory {
  const { context, requests } = scanTasks(
    run.history,
    connected,
    run.transcript,
  );
  // Old turns don't identify which prior request their answers derived from.
  // Treat recovered hints as tainted by any account in the retained context.
  const accounts = [
    ...new Set(
      run.history.flatMap(
        (t) =>
          t.accounts ??
          (t.company &&
          run.connections.some(
            (c) => originOf(c) === t.company && c.accountToken,
          )
            ? [t.company]
            : []),
      ),
    ),
  ].filter((c) => connected.has(c));
  const hints = [
    ...(context.active ? [context.active] : []),
    ...context.suspended,
  ];
  const tasks = hints.map((hint) => ({
    ...makeTask(hint, accounts, now),
    state:
      hint === context.active ? ("active" as const) : ("suspended" as const),
  }));
  const memory: TaskMemory = { tasks };
  if (context.cancelled)
    memory.ended = { id: crypto.randomUUID(), state: "cancelled", at: now };
  for (const c of run.connections) {
    const pending = c.resume;
    if (!pending || pending.taskId) continue;
    const origin = originOf(c);
    const matches = hints.flatMap((hint, index) =>
      hint.companies.includes(origin) &&
      requests.get(hint)?.some((text) => requestKey(text) === pending.asked)
        ? [tasks[index]!]
        : [],
    );
    if (matches.length === 1) pending.taskId = matches[0]!.id;
    else if (
      matches.length ||
      context.cancelled ||
      hints.some((hint) => hint.companies.includes(origin))
    ) {
      // A missing or ambiguous anchor must not replay an old request.
      delete c.resume;
    } else if (!focus(memory) && liveWait(c, now)) {
      // A legacy sign-in prompt may be the only thing ever recorded.
      const task = makeTask(
        { companies: [origin], topic: topicOf(pending.asked) },
        c.accountToken ? [origin] : [],
        now,
      );
      memory.tasks.unshift(task);
      pending.taskId = task.id;
    } else delete c.resume;
  }
  return memory;
}

function prune(
  run: TaskRun,
  memory: TaskMemory,
  connected: Set<string>,
  now: number,
) {
  memory.tasks = memory.tasks
    .filter(
      (t) =>
        t.touched + TASK_IDLE_MS >= now &&
        t.companies.every((c) => connected.has(c)) &&
        t.accounts.every((c) => connected.has(c)),
    )
    .slice(0, RETAINED_TASKS);
  if (memory.ended && memory.ended.at + TASK_IDLE_MS < now) delete memory.ended;
  for (const c of run.connections) {
    if (
      c.resume &&
      (!liveWait(c, now) ||
        (c.resume.taskId &&
          !memory.tasks.some(
            (t) =>
              t.id === c.resume?.taskId && t.companies.includes(originOf(c)),
          )))
    )
      delete c.resume;
  }
  const active = focus(memory);
  if (active)
    active.state = run.connections.some((c) => c.resume?.taskId === active.id)
      ? "waiting-login"
      : "active";
}

function memoryOf(run: TaskRun, now = Date.now()) {
  const connected = new Set(run.connections.map(originOf));
  const memory = (run.taskMemory ??= migrate(run, connected, now));
  prune(run, memory, connected, now);
  return memory;
}

export function rememberedTasks(run: TaskRun, now = Date.now()) {
  const memory = memoryOf(run, now);
  return {
    active: focus(memory),
    suspended: memory.tasks.filter((t) => t.state === "suspended"),
    cancelled: memory.ended !== undefined,
  };
}

function activate(memory: TaskMemory, task: Task) {
  for (const t of memory.tasks) if (t !== task) t.state = "suspended";
  memory.tasks = [task, ...memory.tasks.filter((t) => t !== task)];
  task.state = "active";
  delete memory.ended;
}

export function recordTaskTurn(
  run: TaskRun,
  companies: readonly string[],
  accounts: readonly string[],
  asked: string,
  continuingTopic?: RoutingTask["topic"],
) {
  const now = Date.now();
  const memory = memoryOf(run, now);
  const connected = new Set(run.connections.map(originOf));
  if (
    !companies.length ||
    companies.length > MAX_TURN_COMPANIES ||
    new Set(companies).size !== companies.length ||
    !companies.every((c) => connected.has(c))
  )
    return undefined;
  const active = focus(memory);
  const current = recording.get(run);
  const topic = topicOf(asked);
  const correction = isTaskCorrection(asked);
  const continues =
    active &&
    ((current?.id === active.id &&
      current.waiting &&
      current.asked === requestKey(asked) &&
      companies.every((origin) => active.companies.includes(origin))) ||
      (sameGroup(active, companies) &&
        (topic === "other" || topic === active.topic) &&
        (continuingTopic === active.topic ||
          correction ||
          implicitFollowUp(asked))));
  const task = continues ? active : makeTask({ companies, topic }, [], now);
  if (continues && !current?.waiting)
    task.transition = correction ? "correction" : "continuation";
  task.touched = now;
  task.accounts = [...new Set([...task.accounts, ...accounts])].filter((c) =>
    connected.has(c),
  );
  activate(memory, task);
  recording.set(run, { id: task.id, asked: requestKey(asked) });
  prune(run, memory, connected, now);
  return task.id;
}

function taskWaitingForLogin(
  run: TaskRun,
  c: Connection,
  asked: string,
  accounts: readonly string[],
): string | undefined {
  const origin = originOf(c);
  if (!run.connections.includes(c)) return undefined;
  const active = focus(memoryOf(run));
  const current = recording.get(run);
  if (
    active?.companies.includes(origin) &&
    current?.id === active.id &&
    current.asked === requestKey(asked)
  )
    return active.id;
  if (
    active &&
    c.resume?.taskId === active.id &&
    c.resume.asked === requestKey(asked)
  )
    return active.id;
  const id = recordTaskTurn(run, [origin], accounts, asked);
  if (id) recording.set(run, { id, asked: requestKey(asked), waiting: true });
  return id;
}

export function keepWaitingRequest(
  run: TaskRun,
  c: Connection,
  pending: Omit<NonNullable<Connection["resume"]>, "taskId">,
  accounts: readonly string[],
) {
  const taskId = taskWaitingForLogin(run, c, pending.asked, accounts);
  if (!taskId) return false;
  c.resume = { ...pending, taskId };
  const task = focus(memoryOf(run));
  if (task?.id === taskId)
    task.accounts = [...new Set([...task.accounts, ...accounts])].filter(
      (origin) => run.connections.some((at) => originOf(at) === origin),
    );
  return true;
}

export function dropWaitingRequest(run: TaskRun, c: Connection) {
  delete c.resume;
  memoryOf(run);
}

export function waitingRequest(run: TaskRun, c: Connection, now = Date.now()) {
  const active = focus(memoryOf(run, now));
  const waiting = c.resume;
  return waiting?.taskId && active?.id === waiting.taskId ? waiting : undefined;
}

/** Rendering a question cannot bind or consume its continuation. */
export function isCurrentWaitingRequest(
  run: TaskRun,
  c: Connection,
  until: number,
  now: number,
) {
  if (!c.resume || c.resume.at + RESUME_MS !== until || until < now)
    return false;
  if (!run.taskMemory) {
    const connections = run.connections.map((at) => ({
      ...at,
      ...(at.resume ? { resume: { ...at.resume } } : {}),
    }));
    const copy = connections[run.connections.indexOf(c)];
    return !!copy && !!waitingRequest({ ...run, connections }, copy, now);
  }
  const active = focus(run.taskMemory);
  const connected = (origin: string) =>
    run.connections.some((at) => originOf(at) === origin);
  return (
    !!active &&
    active.id === c.resume.taskId &&
    active.touched + TASK_IDLE_MS >= now &&
    active.companies.includes(originOf(c)) &&
    active.companies.every(connected) &&
    active.accounts.every(connected)
  );
}

export function continueLoginTask(run: TaskRun, taskId: string, asked: string) {
  const active = focus(memoryOf(run));
  if (active?.id !== taskId) return;
  active.transition = "resume";
  recording.set(run, { id: taskId, asked: requestKey(asked), waiting: true });
}

export function changeTask(
  run: TaskRun,
  action: "cancelled" | "completed" | "suspended" | "resumed",
  id?: string,
) {
  const now = Date.now();
  const memory = memoryOf(run, now);
  const active = focus(memory);
  if (action === "resumed") {
    const task = memory.tasks.find((t) => t.id === id);
    if (!task) return;
    task.transition = "resume";
    task.touched = now;
    activate(memory, task);
  } else if (active && action === "suspended") {
    active.state = "suspended";
    active.touched = now;
  } else if (active && (action === "cancelled" || action === "completed")) {
    memory.tasks = memory.tasks.filter((t) => t !== active);
    memory.ended = { id: active.id, state: action, at: now };
    // Transitional records injected before a task ID was recorded are only
    // attributable by an exact retained request, never topic or company alone.
    for (const c of run.connections) {
      if (
        c.resume &&
        !c.resume.taskId &&
        active.companies.includes(originOf(c)) &&
        run.history.some(
          (t) =>
            t.taskId === active.id && requestKey(t.content) === c.resume?.asked,
        )
      )
        delete c.resume;
    }
  }
  clearTaskRecording(run);
  prune(run, memory, new Set(run.connections.map(originOf)), now);
}

/** Forget hints with their Company or account context. */
export function resetCompanyTasks(
  run: TaskRun,
  c: Connection,
  reason?: "first-login" | "lost-access",
) {
  const origin = originOf(c);
  const memory = memoryOf(run);
  // Only a new prompt explicitly issued by the turn that found the loss
  // can survive it, and the callback still has to prove account continuity.
  const current = recording.get(run);
  const recovery =
    reason === "lost-access" && current?.id === c.resume?.taskId
      ? c.resume?.taskId
      : undefined;
  memory.tasks = memory.tasks.filter(
    (t) =>
      t.id === recovery ||
      (!t.accounts.includes(origin) &&
        (reason === "first-login" || !t.companies.includes(origin))),
  );
  if (reason !== "first-login" && !recovery) delete c.resume;
  if (!recovery) clearTaskRecording(run);
  prune(run, memory, new Set(run.connections.map(originOf)), Date.now());
}
