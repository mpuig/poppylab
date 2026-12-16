import { MAX_TURN_COMPANIES } from "./connections";
import type { Reading } from "./message-reading";
import type { Run, Turn } from "./run-types";

const HISTORY_LIMIT = 12;
const SUSPENDED_LIMIT = 2;

export type Topic = "bill" | "balance" | "other";
const isTopic = (topic: unknown): topic is Topic =>
  topic === "bill" || topic === "balance" || topic === "other";
export type RoutingTask = { companies: readonly string[]; topic: Topic };
export type TaskRoutingContext = {
  active: RoutingTask | undefined;
  suspended: readonly RoutingTask[];
  cancelled: boolean;
};

/** Project an already maintained view once for both routing interpreters.
 * Copy only the fields in the routing contract. Never freeze the live task,
 * carry account provenance or make an interpreter responsible for pruning. */
export function routingSnapshot(context: TaskRoutingContext) {
  const label = ({ companies, topic }: RoutingTask) =>
    Object.freeze({ companies: Object.freeze([...companies]), topic });
  return Object.freeze({
    active: context.active && label(context.active),
    suspended: Object.freeze(context.suspended.map(label)),
    cancelled: context.cancelled,
  });
}

export type TaskControl =
  | { cancel: true }
  | { complete: true }
  | { suspend: true }
  | { resume: Topic | "previous" | "any" };

const BILL = /\b(?:bills?|invoices?|facturas?|recibos?)\b/;
const BALANCE = /\b(?:balances?|saldos?)\b/;

/** Coarse labels for ordinary task memory and legacy history only. */
export function topicOf(content: string): Topic {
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
    .trim()
    // Expand Spanish “al” only after the return command. The entire target
    // must still match a known topic, never a compound request or payment.
    .replace(/^volvamos al /u, "volvamos a el ");
  if (
    /^(?:never mind|nevermind|forget it|cancel (?:this|the current) task|olvídalo|olvidalo|déjalo|dejalo|cancela (?:esta|la) tarea)$/u.test(
      words,
    )
  )
    return { cancel: true };
  if (
    /^(?:finish (?:this|the current) task|i[’']m done with this task|termina (?:esta|la) tarea)$/u.test(
      words,
    )
  )
    return { complete: true };
  if (
    /^(?:pause (?:this|the current) task|suspend (?:this|the current) task|pausa (?:esta|la) tarea)$/u.test(
      words,
    )
  )
    return { suspend: true };
  const resume =
    /^(?:(?:resume|retomemos|retoma|reanuda)(?: (.+))?|(?:continue|(?:let['’]s )?(?:go )?back to|volvamos a) (.+))$/u.exec(
      words,
    );
  if (!resume) return undefined;
  const target = resume[1] ?? resume[2];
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
  return bareFollowUp(normalized(message));
}

function bareFollowUp(words: string): boolean {
  const request = words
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
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday",
  "hoy",
  "ayer",
  "anteayer",
  "manana",
  "anoche",
  "la semana pasada",
  "el mes pasado",
  "lunes",
  "martes",
  "miercoles",
  "jueves",
  "viernes",
  "sabado",
  "domingo",
]);

/** Without routing evidence, only inherit for wording that supplies no new task. */
export function implicitFollowUp(message: string): boolean {
  if (message.length > 120) return false;
  const words = normalized(message);
  return (
    bareFollowUp(words) ||
    temporalFragments.has(
      words
        .replace(
          /^(?:and |what about |how about |que tal |y el de |y la de |y )/u,
          "",
        )
        .replace(/^(?:on |el )/u, ""),
    )
  );
}

export const isTaskCorrection = (message: string) =>
  /^(?:(?:no|actually|rather|en realidad|mejor|perdón|perdon)\s*[,;:]|(?:actually|instead|mejor)\s)/iu.test(
    message.trim(),
  );

/** Ordinary routing hints only. Identity, revisions, account provenance and
 * continuation of a pending login are decided separately by task memory. */
export function ordinaryTaskHints(
  asked: string,
  focused: RoutingTask | undefined,
  continuingTopic?: Topic,
) {
  const topic = topicOf(asked);
  const correction = isTaskCorrection(asked);
  const continues =
    !!focused &&
    (topic === "other" || topic === focused.topic) &&
    (continuingTopic === focused.topic ||
      correction ||
      implicitFollowUp(asked));
  return { topic, correction, continues };
}

export const sameTaskGroup = (
  a: Pick<RoutingTask, "companies">,
  companies: readonly string[],
) =>
  a.companies.length === companies.length &&
  a.companies.every((origin, index) => origin === companies[index]);
const sameTask = (a: RoutingTask, b: RoutingTask) =>
  a.topic === b.topic && sameTaskGroup(a, b.companies);

/** Preserve the reading only when routing kept the same ordered task group. */
export function readContinuingTopic(
  active: RoutingTask | undefined,
  companies: readonly string[],
  message: string,
  reading: Reading | null | undefined,
): Topic | undefined {
  if (
    !active ||
    !sameTaskGroup(active, companies) ||
    reading?.follows_on !== true ||
    reading.kind !== "request" ||
    reading.answer ||
    reading.command ||
    reading.outcome ||
    reading.mentions.some((origin) => !companies.includes(origin))
  )
    return undefined;
  const topic = topicOf(message);
  if (topic === "other" || topic === active.topic) return active.topic;
}

export function resumeTask<T extends RoutingTask>(
  context: { active: T | undefined; suspended: readonly T[] },
  resume: Extract<TaskControl, { resume: unknown }>["resume"],
): T | undefined {
  const { active, suspended } = context;
  if (resume === "previous") return suspended[0];
  if (resume === "any")
    return suspended.length > 1 ? undefined : (suspended[0] ?? active);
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
  strict = false,
): string[] | null | undefined {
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
      next.company === user.company
      ? [next]
      : [];
  });
  const exact =
    eligible(answer) &&
    answer.role === "assistant" &&
    answer.company === user.company
      ? matches.filter((entry) => entry.content === answer.content)
      : [];
  if (exact.length === 1 && (!strict || matches.length === 1))
    return exact[0]?.using;
  return strict && matches.some((entry) => entry.using?.length)
    ? null
    : undefined;
}

export const taskRequestKey = (text: string) => text.trim().slice(0, 2000);

/** Legacy waits can use only an unambiguous request anchor, not a coarse topic. */
export function legacyRequestGroup(
  run: Pick<Run, "history" | "transcript">,
  asked: string,
) {
  const shown = run.transcript ?? [];
  for (let index = shown.length - 1; index >= 0; index--) {
    const entry = shown[index]!;
    if (entry.role !== "user" || entry.direct || entry.earlier) continue;
    if (taskRequestKey(entry.content) === asked) break;
    if (isTaskCorrection(entry.content)) return null;
  }
  let anchor: { turn: Turn; index: number } | undefined;
  let corrected = false;
  for (let index = run.history.length - 1; index >= 0; index--) {
    const turn = run.history[index];
    if (!eligible(turn) || turn.role !== "user") continue;
    if (turn.company && taskRequestKey(turn.content) === asked) {
      if (anchor || corrected) return null;
      anchor = { turn, index };
    } else if (!anchor) corrected ||= isTaskCorrection(turn.content);
  }
  if (!anchor) return undefined;
  const { turn, index } = anchor;
  const companies =
    turn.using ?? legacyUsing(turn, run.history[index + 1], shown, true);
  if (companies === null || (companies && companies.at(-1) !== turn.company))
    return null;
  return companies ?? [turn.company!];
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

export function scanTasks(
  history: readonly Turn[],
  connected: ReadonlySet<string>,
  transcript: Run["transcript"] = [],
) {
  const context: TaskRoutingContext = {
    active: undefined,
    suspended: [],
    cancelled: false,
  };
  // Only the latest request in a task can anchor a legacy login wait.
  const latestRequests = new Map<RoutingTask, string>();
  const activate = (task: RoutingTask) => {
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
      if (!eligible(answer) || answer.role !== "assistant" || answer.company)
        continue;
      if (answer.content !== TASK_CANCELLED && !answer.resumedTask) continue;
      const control = taskControlOf(turn.content);
      if (control && "cancel" in control && answer.content === TASK_CANCELLED) {
        context.active = undefined;
        context.cancelled = true;
      } else if (control && "resume" in control) {
        const task = confirmedResume(answer, control.resume, connected);
        if (!task) continue;
        const suspended = context.suspended.find((t) => sameTask(t, task));
        if (suspended || !context.cancelled) activate(suspended ?? task);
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
        sameTaskGroup(previous, companies) &&
        (isTaskCorrection(turn.content) || implicitFollowUp(turn.content))
      )
        topic = previous.topic;
    }
    const hint = { companies, topic };
    const task = previous && sameTask(previous, hint) ? previous : hint;
    if (task !== previous) activate(task);
    latestRequests.set(task, taskRequestKey(turn.content));
  }
  return { context, latestRequests };
}

/** The compatible single-origin projection consumed by the Jev classifier. */
export const taskHint = (task: RoutingTask) => ({
  company: task.companies.at(-1)!,
  topic: task.topic,
});
