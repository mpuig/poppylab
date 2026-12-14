import { MAX_TURN_COMPANIES, originOf } from "./connections";
import type { Reading } from "./message-reading";
import type { Run, Turn } from "./run-types";

const HISTORY_LIMIT = 12;
const SUSPENDED_LIMIT = 2;

type Topic = "bill" | "balance" | "other";
const isTopic = (topic: unknown): topic is Topic =>
  topic === "bill" || topic === "balance" || topic === "other";
export type RoutingTask = { companies: readonly string[]; topic: Topic };
export type TaskRoutingContext = {
  active: RoutingTask | undefined;
  suspended: RoutingTask[];
  cancelled: boolean;
};

export type TaskControl =
  { cancel: true } | { resume: Topic | "previous" | "any" };

const BILL = /\b(?:bills?|invoices?|facturas?|recibos?)\b/;
const BALANCE = /\b(?:balances?|saldos?)\b/;

function topicOf(content: string): Topic {
  const words = content.slice(0, 512).toLowerCase();
  const bill = BILL.test(words);
  const balance = BALANCE.test(words);
  return bill === balance ? "other" : bill ? "bill" : "balance";
}

/** Standalone conversation controls, never requests to cancel a Company order or payment. */
export function taskControlOf(content: string): TaskControl | undefined {
  if (content.length > 120) return undefined;
  const words = content
    .toLowerCase()
    .trim()
    .replace(/[.!¡]+$/u, "")
    .replace(/^¡/u, "")
    .trim();
  if (
    /^(?:never mind|nevermind|forget it|cancel (?:this|the current) task|olvídalo|olvidalo|déjalo|dejalo|cancela (?:esta|la) tarea)$/u.test(
      words,
    )
  )
    return { cancel: true };
  const resume =
    /^(?:resume|continue|(?:let['’]s )?(?:go )?back to|retomemos|retoma|reanuda|volvamos a)(?: (.+))?$/u.exec(
      words,
    );
  if (!resume) return undefined;
  const target = resume[1];
  if (!target && !/^(?:resume|retomemos|retoma|reanuda)$/u.test(words))
    return undefined;
  if (!target || /^(?:it|(?:the |this )?task|la tarea|eso)$/u.test(target))
    return { resume: "any" };
  if (
    /^(?:the previous (?:task|topic)|(?:la tarea|el tema) anterior|lo anterior)$/u.test(
      target,
    )
  )
    return { resume: "previous" };
  if (
    /^(?:(?:the|my|la|mi|el) )?(?:bill|invoice|factura|recibo)$/u.test(target)
  )
    return { resume: "bill" };
  if (/^(?:(?:the|my|el|mi) )?(?:balance|saldo)$/u.test(target))
    return { resume: "balance" };
  return undefined;
}

const normalized = (message: string) =>
  message
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .trim()
    .replace(/^[¿¡]+|[.!?…]+$/gu, "")
    .replace(/\s+/gu, " ");

/** Bare continuations whose object or action needs an earlier request. */
export function isBareTaskFollowUp(message: string): boolean {
  const request = normalized(message)
    .replace(
      /^(?:(?:yes|ok(?:ay)?|sure|please|then|so|si|vale|pues|entonces|por favor)[, ]+)+/u,
      "",
    )
    .replace(/^(?:go ahead and|(?:can|could|would) you) /u, "")
    .replace(/(?:[, ]+(?:please|now|por favor|ahora))+$/u, "");
  return (
    /^(?:yes|ok(?:ay)?|sure|go ahead|continue|proceed|try again|(?:do|pay|send|order|book|buy|cancel|check|show me) (?:it|that|them)|how much (?:is (?:it|that)|would be left))$/u.test(
      request,
    ) ||
    /^(?:si|vale|adelante|continua|hazl[oa]|pag(?:a|ue)l[oa]s?|(?:paga|cancela) (?:eso|esto))$/u.test(
      request,
    )
  );
}

const temporalFragments = new Set([
  "today",
  "yesterday",
  "tomorrow",
  "last night",
  "last week",
  "last month",
  "hoy",
  "ayer",
  "anteayer",
  "manana",
  "anoche",
  "la semana pasada",
  "el mes pasado",
]);

/** Without routing evidence, only inherit for wording that supplies no new task. */
function implicitFollowUp(message: string): boolean {
  if (message.length > 120) return false;
  const words = normalized(message);
  const detail = words.replace(
    /^(?:and |what about |how about |que tal |y el de |y la de |y )/u,
    "",
  );
  return isBareTaskFollowUp(message) || temporalFragments.has(detail);
}

export const isTaskCorrection = (message: string) =>
  /^(?:(?:no|actually|rather|en realidad|mejor|perdón|perdon)\s*[,;:]|(?:actually|instead|mejor)\s)/iu.test(
    message.trim(),
  );

const primary = (task: RoutingTask) => task.companies.at(-1)!;
const sameTask = (a: RoutingTask, b: RoutingTask) =>
  a.topic === b.topic &&
  a.companies.length === b.companies.length &&
  a.companies.every((origin, index) => origin === b.companies[index]);

/** Preserve the reading only when routing kept the same ordered task group. */
export function readContinuingTopic(
  run: Pick<Run, "connections" | "history" | "transcript">,
  companies: readonly string[],
  message: string,
  reading: Reading | null | undefined,
): Topic | undefined {
  if (
    reading?.follows_on !== true ||
    reading.kind !== "request" ||
    reading.answer ||
    reading.command ||
    reading.outcome ||
    reading.mentions.some((origin) => !companies.includes(origin))
  )
    return undefined;
  const { active } = taskRoutingContext(
    run.history,
    new Set(run.connections.map(originOf)),
    run.transcript,
  );
  const topic = topicOf(message);
  return active &&
    (topic === "other" || topic === active.topic) &&
    sameTask(active, { companies, topic: active.topic })
    ? active.topic
    : undefined;
}

export function resumeTask(
  context: TaskRoutingContext,
  resume: Extract<TaskControl, { resume: unknown }>["resume"],
): RoutingTask | undefined {
  const { active, suspended } = context;
  if (resume === "previous") return suspended[0];
  if (resume === "any")
    return suspended.length === 1
      ? suspended[0]
      : suspended.length
        ? undefined
        : active;
  const matching = [...suspended, ...(active ? [active] : [])].filter(
    (task) => task.topic === resume,
  );
  return matching.length === 1 ? matching[0] : undefined;
}

// Fixed model-facing lines for local controls. Resume routing relies on
// the local reply's metadata, never on these words alone.
export const TASK_CANCELLED =
  "The user dropped the current conversation topic. Do not continue that task unless they ask for it again. No company action or approval changed.";
export const TASK_RESUMED: Record<Topic, string> = {
  bill: "The user resumed the bill topic only. They have not requested or approved an action.",
  balance:
    "The user resumed the balance topic only. They have not requested or approved an action.",
  other:
    "The user resumed an earlier topic only. They have not requested or approved an action.",
};

function eligible(turn: Turn | undefined): turn is Turn {
  return !!turn && !turn.direct && !turn.outcome && !turn.summary;
}

/** Old history has no using. Recover it only from one exact recorded user/answer pair. */
function legacyUsing(
  user: Turn,
  answer: Turn | undefined,
  shown: NonNullable<Run["transcript"]>,
): string[] | undefined {
  if (
    !eligible(answer) ||
    answer.role !== "assistant" ||
    answer.company !== user.company
  )
    return undefined;
  const matches = shown.flatMap((entry, index) => {
    if (
      entry.role !== "user" ||
      entry.earlier ||
      entry.direct ||
      entry.company !== user.company ||
      entry.content !== user.content
    )
      return [];
    const next = shown
      .slice(index + 1)
      .find((candidate) => candidate.role !== "company");
    return next?.role === "assistant" &&
      !next.earlier &&
      !next.direct &&
      next.company === user.company &&
      next.content === answer.content
      ? [next]
      : [];
  });
  return matches.length === 1 ? matches[0]?.using : undefined;
}

function confirmedResume(
  answer: Turn,
  resume: Extract<TaskControl, { resume: unknown }>["resume"],
  connected: ReadonlySet<string>,
): RoutingTask | undefined {
  const { topic, companies } = answer.resumedTask ?? {};
  if (
    !isTopic(topic) ||
    (resume !== "any" && resume !== "previous" && resume !== topic) ||
    answer.content !== TASK_RESUMED[topic] ||
    !Array.isArray(companies) ||
    companies.length === 0 ||
    companies.length > MAX_TURN_COMPANIES ||
    new Set(companies).size !== companies.length
  )
    return undefined;
  for (const origin of companies)
    if (typeof origin !== "string" || !connected.has(origin)) return undefined;
  return { topic, companies };
}

/** Only retained user turns or confirmed local resumes seed coarse routing labels. */
export function taskRoutingContext(
  history: readonly Turn[],
  connected: ReadonlySet<string>,
  transcript?: Run["transcript"],
): TaskRoutingContext {
  return scanTasks(history, connected, transcript).context;
}

/** Discard consent continuations for the active request, not the sign-ins themselves. */
export function dropActiveTaskResumes(run: Run) {
  const { context, activeRequests } = scanTasks(
    run.history,
    new Set(run.connections.map(originOf)),
    run.transcript,
  );
  for (const connection of run.connections) {
    const waiting = connection.resume;
    if (
      waiting &&
      context.active?.companies.includes(originOf(connection)) &&
      activeRequests.some(
        (request) => request.trim().slice(0, 2000) === waiting.asked,
      )
    )
      delete connection.resume;
  }
}

function scanTasks(
  history: readonly Turn[],
  connected: ReadonlySet<string>,
  transcript: Run["transcript"] = [],
) {
  const context: TaskRoutingContext = {
    active: undefined,
    suspended: [],
    cancelled: false,
  };
  let activeRequests: string[] = [];
  // Keep request text local to this scan. Only a confirmed resume restores
  // the suspended request set, never a new request with the same coarse topic.
  const requests = new Map<RoutingTask, string[]>();
  const activate = (task: RoutingTask) => {
    activeRequests = requests.get(task) ?? [];
    requests.set(task, activeRequests);
    context.suspended = [
      ...(context.active ? [context.active] : []),
      ...context.suspended,
    ]
      .filter((previous) => !sameTask(previous, task))
      .slice(0, SUSPENDED_LIMIT);
    context.active = task;
    context.cancelled = false;
  };
  const turns = history.slice(-HISTORY_LIMIT);
  const shown = transcript.slice(-HISTORY_LIMIT * 4);
  for (const [index, turn] of turns.entries()) {
    if (!eligible(turn) || turn.role !== "user") continue;
    const answer = turns[index + 1];
    if (!turn.company) {
      if (eligible(answer) && answer.role === "assistant" && !answer.company) {
        const control = taskControlOf(turn.content);
        if (
          control &&
          "cancel" in control &&
          answer.content === TASK_CANCELLED
        ) {
          context.active = undefined;
          activeRequests = [];
          context.cancelled = true;
        } else if (control && "resume" in control) {
          const task = confirmedResume(answer, control.resume, connected);
          if (task) {
            const suspended = context.suspended.find((t) => sameTask(t, task));
            activate(suspended ?? task);
          }
        }
      }
      continue;
    }
    const companies = turn.using ??
      legacyUsing(turn, answer, shown) ?? [turn.company];
    if (
      companies.length > MAX_TURN_COMPANIES ||
      new Set(companies).size !== companies.length ||
      companies.at(-1) !== turn.company ||
      !companies.every((origin) => connected.has(origin))
    )
      continue;
    let topic = topicOf(turn.content);
    const previous = context.active;
    if (topic === "other" && !context.cancelled) {
      // This label was saved only after routing to the same ordered group.
      // It remains evidence when the earlier request leaves the window.
      if (isTopic(turn.continuingTopic)) topic = turn.continuingTopic;
      else if (
        previous &&
        sameTask({ companies, topic: previous.topic }, previous) &&
        (isTaskCorrection(turn.content) || implicitFollowUp(turn.content))
      )
        topic = previous.topic;
    }
    const task = { companies, topic };
    if (!previous || !sameTask(previous, task)) activate(task);
    activeRequests.push(turn.content);
  }
  return { context, activeRequests };
}

/** The compatible single-origin projection consumed by the Jev classifier. */
export const taskHint = (task: RoutingTask) => ({
  company: primary(task),
  topic: task.topic,
});
