import { MAX_TURN_COMPANIES, originOf } from "./connections";
import type { Connection, Run } from "./run-types";
import {
  ordinaryTaskHints,
  isTaskCorrection,
  legacyRequestGroup,
  scanTasks,
  taskRequestKey,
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
  revision?: number;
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
  { asked: string; id: string; companies: readonly string[]; waiting?: true }
>();
// Only correlate a workspace task while the same selection and revision
// survive. This marker grants no access and is never stored on the run.
type NativeRoute = { selection: object | undefined; returnToCard?: true };
const workspaceTasks = new WeakMap<object, { id: string; revision: number }>();

// The routed group is known even if a Company stops the turn before an answer.
const routedGroup = new WeakMap<
  TaskRun,
  {
    asked: string;
    companies: readonly string[];
    native?: NativeRoute | undefined;
  }
>();
/** Supersede the focused group's wait before any participant can stop the turn. */
export function beginRoutedTask(
  run: TaskRun,
  asked: string,
  companies: readonly string[],
  native?: NativeRoute,
) {
  const active = focus(memoryOf(run));
  if (active && sameGroup(active, companies)) invalidateTaskWaits(run, active);
  routedGroup.set(run, { asked: taskRequestKey(asked), companies, native });
}
export function clearTaskRecording(run: TaskRun) {
  recording.delete(run);
  routedGroup.delete(run);
}

const focus = (memory: TaskMemory) =>
  memory.tasks.find((t) => t.state !== "suspended");
const sameGroup = (
  a: Pick<RoutingTask, "companies">,
  companies: readonly string[],
) =>
  a.companies.length === companies.length &&
  a.companies.every((c, i) => c === companies[i]);
const liveWait = (c: Connection, now: number) =>
  c.resume && c.resume.at + RESUME_MS > now;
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
  const { context, latestRequests } = scanTasks(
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
      latestRequests.get(hint) === pending.asked
        ? [tasks[index]!]
        : [],
    );
    const group = legacyRequestGroup(run, pending.asked);
    if (matches.length === 1 && group && sameGroup(matches[0]!, group))
      pending.taskId = matches[0]!.id;
    else if (
      matches.length ||
      group !== undefined ||
      context.cancelled ||
      hints.some((hint) => hint.companies.includes(origin))
    ) {
      // A missing or ambiguous anchor must not replay an old request.
      delete c.resume;
    } else if (
      !focus(memory) &&
      run.connections.length === 1 &&
      liveWait(c, now)
    ) {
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
    const waiting = c.resume;
    if (!waiting) continue;
    const task = memory.tasks.find((t) => t.id === waiting.taskId);
    if (
      !liveWait(c, now) ||
      (waiting.taskId && (!task || !waitingGroup(run, c, task, connected)))
    )
      delete c.resume;
  }
  const active = focus(memory);
  if (active)
    active.state = run.connections.some((c) => c.resume?.taskId === active.id)
      ? "waiting-login"
      : "active";
}

function waitingGroup(
  run: TaskRun,
  c: Connection,
  task: Task,
  connected: Set<string>,
) {
  const waiting = c.resume!;
  const origin = originOf(c);
  if (!waiting.companies && task.transition === "correction") return undefined;
  // A fresh wait can precede its answer, so the latest history entry may
  // still be the previous request. Only legacy waits need that heuristic.
  if (waiting.taskRevision !== undefined) {
    if (waiting.taskRevision !== task.revision) return undefined;
  } else {
    const latest = run.history
      .filter((turn) => turn.role === "user" && turn.taskId === task.id)
      .at(-1);
    if (latest && taskRequestKey(latest.content) !== waiting.asked)
      return undefined;
  }
  const companies = waiting.companies ?? legacyRequestGroup(run, waiting.asked);
  const group =
    companies === undefined && task.companies.length === 1
      ? task.companies
      : companies;
  if (!group || !validGroup(group, connected) || !group.includes(origin))
    return undefined;
  if (sameGroup(task, group)) return group;
  // A legacy topic can be wider than the request. Only accept a strict
  // subset with a unique historical anchor, including on later reloads
  // after waitingRequest has copied that anchor into the wait.
  if (
    group.length >= task.companies.length ||
    !group.every((at) => task.companies.includes(at))
  )
    return undefined;
  const anchor = waiting.companies
    ? legacyRequestGroup(run, waiting.asked)
    : group;
  return anchor && sameGroup({ companies: anchor }, group) ? group : undefined;
}

function validGroup(companies: readonly string[], connected: Set<string>) {
  return (
    companies.length > 0 &&
    companies.length <= MAX_TURN_COMPANIES &&
    new Set(companies).size === companies.length &&
    companies.every((at) => connected.has(at))
  );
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

/** A workspace groups reads, not semantic goals. The legacy topic is
 * deliberately uninformative. This path has no message input. */
function workspaceHints(route: NativeRoute, focused: Task | undefined) {
  const prior = route.selection && workspaceTasks.get(route.selection);
  return {
    topic: "other" as const,
    correction: false,
    continues:
      !!focused &&
      prior?.id === focused.id &&
      prior.revision === focused.revision &&
      focused.transition !== "resume",
  };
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
  if (!validGroup(companies, connected)) return undefined;
  const active = focus(memory);
  const current = recording.get(run);
  const key = taskRequestKey(asked);
  const route = routedGroup.get(run);
  if (route?.native && !sameGroup(route, companies)) return undefined;
  const native = route?.native;
  // Only a separately admitted exact card can return to a suspended task.
  // Never infer a return from text, a matching origin, or a prior wait.
  const prior =
    native?.returnToCard &&
    native.selection &&
    workspaceTasks.get(native.selection);
  const returning =
    prior &&
    memory.tasks.find(
      (t) =>
        t.state === "suspended" &&
        t.id === prior.id &&
        t.revision === prior.revision &&
        t.transition !== "resume" &&
        sameGroup(t, companies),
    );
  const focused =
    returning ?? (active && sameGroup(active, companies) ? active : undefined);
  const hints = native
    ? workspaceHints(native, focused)
    : ordinaryTaskHints(asked, focused, continuingTopic);
  const { topic, correction } = hints;
  const sameWait =
    current?.waiting && current.id === focused?.id && current.asked === key;
  if (active && !sameWait && (correction || focused === active))
    invalidateTaskWaits(run, active);
  const continues = focused && (sameWait || hints.continues);
  const task = continues ? focused : makeTask({ companies, topic }, [], now);
  if (!sameWait) task.revision = (task.revision ?? 0) + 1;
  if (continues && !sameWait)
    task.transition = correction ? "correction" : "continuation";
  if (native?.selection && task.revision !== undefined)
    workspaceTasks.set(native.selection, {
      id: task.id,
      revision: task.revision,
    });
  task.touched = now;
  task.accounts = [...new Set([...task.accounts, ...accounts])].filter((c) =>
    connected.has(c),
  );
  activate(memory, task);
  recording.set(run, { id: task.id, asked: key, companies });
  prune(run, memory, connected, now);
  return task.id;
}

export function keepWaitingRequest(
  run: TaskRun,
  c: Connection,
  pending: Omit<
    NonNullable<Connection["resume"]>,
    "taskId" | "taskRevision" | "resumeId" | "companies"
  >,
  accounts: readonly string[],
) {
  if (!run.connections.includes(c)) return false;
  const memory = memoryOf(run);
  const active = focus(memory);
  const origin = originOf(c);
  const connected = new Set(run.connections.map(originOf));
  const current = recording.get(run);
  const routed = routedGroup.get(run);
  const existing =
    c.resume?.taskId === active?.id && c.resume?.asked === pending.asked;
  const companies = (current?.id === active?.id &&
  current?.asked === pending.asked
    ? current.companies
    : undefined) ??
    (routed?.asked === pending.asked ? routed.companies : undefined) ??
    (active && existing
      ? waitingGroup(run, c, active, connected)
      : undefined) ?? [origin];
  if (!companies.includes(origin) || !validGroup(companies, connected))
    return false;
  const provenance = [
    ...accounts,
    ...run.connections.flatMap((at) =>
      at.accountToken && companies.includes(originOf(at)) ? [originOf(at)] : [],
    ),
  ];
  const taskId =
    active &&
    sameGroup(active, companies) &&
    (existing || (current?.id === active.id && current.asked === pending.asked))
      ? active.id
      : recordTaskTurn(run, companies, provenance, pending.asked);
  const task = focus(memory);
  if (!taskId || task?.id !== taskId) return false;
  task.revision ??= 1;
  c.resume = {
    ...pending,
    companies: [...companies],
    taskId,
    taskRevision: task.revision,
    resumeId: crypto.randomUUID(),
  };
  recording.set(run, {
    id: taskId,
    asked: pending.asked,
    companies,
    waiting: true,
  });
  task.accounts = [...new Set([...task.accounts, ...provenance])].filter((at) =>
    connected.has(at),
  );
  prune(run, memory, connected, Date.now());
  return c.resume?.taskId === taskId;
}

/** The correction is a new input, not an answer to the old continuation. */
export function invalidateLoginContinuation(run: TaskRun, asked: string) {
  if (!isTaskCorrection(asked) || !run.connections.some((c) => c.resume))
    return false;
  const active = focus(memoryOf(run));
  return !!active && invalidateTaskWaits(run, active);
}

function invalidateTaskWaits(run: TaskRun, task: Task) {
  let invalidated = false;
  for (const c of run.connections) {
    if (c.resume?.taskId === task.id) {
      delete c.resume;
      invalidated = true;
    }
  }
  if (invalidated) task.state = "active";
  return invalidated;
}

export function dropWaitingRequest(run: TaskRun, c: Connection) {
  delete c.resume;
  memoryOf(run);
}

export function waitingRequest(run: TaskRun, c: Connection, now = Date.now()) {
  const active = focus(memoryOf(run, now));
  const waiting = c.resume;
  if (!waiting?.taskId || active?.id !== waiting.taskId) return undefined;
  const companies = waitingGroup(
    run,
    c,
    active,
    new Set(run.connections.map(originOf)),
  );
  return companies ? Object.assign(waiting, { companies }) : undefined;
}

/** Rendering a question cannot bind or consume its continuation. */
export function isCurrentWaitingRequest(
  run: TaskRun,
  c: Connection,
  now: number,
): boolean {
  if (!c.resume || !liveWait(c, now)) return false;
  if (!run.taskMemory) {
    const connections = run.connections.map((at) => ({
      ...at,
      ...(at.resume ? { resume: { ...at.resume } } : {}),
    }));
    const copy = connections[run.connections.indexOf(c)];
    const migrated = { ...run, connections };
    memoryOf(migrated, now);
    return !!copy && isCurrentWaitingRequest(migrated, copy, now);
  }
  const active = focus(run.taskMemory);
  if (
    !active ||
    active.id !== c.resume.taskId ||
    active.touched + TASK_IDLE_MS < now
  )
    return false;
  const connected = new Map(run.connections.map((at) => [originOf(at), at]));
  const companies = waitingGroup(run, c, active, new Set(connected.keys()));
  return (
    !!companies &&
    active.companies.every((at) => connected.has(at)) &&
    active.accounts.every((at) => connected.has(at)) &&
    companies.every((at) => {
      const participant = connected.get(at)!;
      return (
        participant === c ||
        (!participant.accountUnavailable &&
          (!active.accounts.includes(at) || !!participant.accountToken))
      );
    })
  );
}

export function continueLoginTask(
  run: TaskRun,
  taskId: string,
  asked: string,
  companies: readonly string[],
) {
  const active = focus(memoryOf(run));
  if (active?.id !== taskId || !sameGroup(active, companies)) return;
  active.transition = "resume";
  recording.set(run, {
    id: taskId,
    asked: taskRequestKey(asked),
    companies,
    waiting: true,
  });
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
            t.taskId === active.id &&
            taskRequestKey(t.content) === c.resume?.asked,
        )
      )
        delete c.resume;
    }
  }
  clearTaskRecording(run);
  prune(run, memory, new Set(run.connections.map(originOf)), now);
}

/** Only the validated navigation frame calls this; do not migrate or prune waits here. */
export function applyTaskNavigation(
  memory: TaskMemory,
  task: Task,
  action: "pause" | "resume",
  now: number,
) {
  if (action === "pause") task.state = "suspended";
  else {
    const active = focus(memory);
    if (active?.revision !== undefined) active.revision++;
    task.transition = "resume";
    activate(memory, task);
  }
  task.revision = (task.revision ?? 0) + 1;
  task.touched = now;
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
