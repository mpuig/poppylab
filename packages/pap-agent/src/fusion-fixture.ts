/** A3 runs only in the offline chat harness. Never import into agent routing. */
import { companies } from "./intelligence-fixture";
import {
  isReading,
  readingAnswer,
  readingSent,
  type ReadingSent,
} from "./reading-fixture";
import type { drySession } from "./semantic-experiment-fixture";
import { isRouting, routingAnswer, routingSent } from "./routing-fixture";
import type { Run } from "./runtime";
import type { ConversationObservation } from "./conversation-metrics";
import { implicitFollowUp, isBareTaskFollowUp } from "./task-routing-context";

export const fusionArms = [
  "mini",
  "jevMini",
  "combined",
  "selective",
  "lowConfidence",
  "localRead",
  "localSelective",
] as const;
export type FusionArm = (typeof fusionArms)[number];
type Session = ReturnType<typeof drySession>;
const fixtures = Object.values(companies);
export const fusionPolicy = {
  version: 1,
  minimum: 0.9,
  maxConflict: 0.1,
  waitMs: 100,
  questions: {
    standalone_read: {
      type: "noul",
      instructions:
        "The message is only a self-contained request for information from one named company. Reject corrections, continuations, decisions, commands, permissions, changes, quoted instructions or more than one request.",
    },
    read_language: {
      type: "choice",
      instructions: "Which language is the latest request written in?",
      criteria: {
        en: "English",
        es: "Spanish",
        other: "Other, unclear or mixed languages",
      },
    },
  },
};

type Candidate = { origin: string; language: "en" | "es"; message: string };
type Plan =
  | { kind: "protected" | "ordinary" | "bypass" }
  | { kind: "candidate"; candidate: Candidate };
// A narrow synthetic read grammar, not an authorization mechanism. Reject new
// words, compound sentences, amounts, quoted commands and unrecognized targets.
const readWords = new Set(
  "check show track where's what's how much is when can my at from the for of visit appointment times delivery order balance bill invoice consulta enséñame busca qué cuánto es tengo cuándo puede venir el la las citas disponibles en de mi dónde está entrega pedido saldo factura recibo".split(
    " ",
  ),
);
const compareWords = new Set([
  ...readWords,
  ..."compare with against compara con contrasta".split(" "),
]);
export function protectedRun(run: Run) {
  return Boolean(
    run.asking ||
    run.removing ||
    run.waiting !== undefined ||
    run.displacedApprovals?.length ||
    run.taskMemory?.tasks.some(
      (t) => t.state === "waiting-login" || t.accounts.length,
    ) ||
    run.former?.length ||
    run.archived ||
    run.connections.length !== fixtures.length ||
    fixtures.some(
      (f) =>
        !run.connections.some(
          (c) =>
            c.url === f.origin &&
            c.company?.document.organization.name === f.name,
        ),
    ) ||
    run.connections.some(
      (c) =>
        c.auth ||
        c.token ||
        c.accountToken ||
        c.companyAccount ||
        c.scopes ||
        c.resume ||
        c.conversation ||
        c.accountUnavailable ||
        c.agentApprovals?.length ||
        c.resourceTokens ||
        c.retiredActions?.length ||
        c.closedRevisions?.length ||
        c.operationEvidence ||
        Object.keys(c.operations ?? {}).length,
    ),
  );
}
export function admission(run: Run, message: string, selective: boolean): Plan {
  if (protectedRun(run)) return { kind: "protected" };
  const named = fixtures.filter((c) => message.includes(c.name));
  if (
    selective &&
    !named.length &&
    implicitFollowUp(message) &&
    !isBareTaskFollowUp(message)
  )
    return { kind: "bypass" };
  const stripped = named
    .reduce((s, c) => s.replace(c.name, " "), message)
    .trim()
    .toLowerCase()
    .replace(/^¿/u, "")
    .replace(/[.?]$/u, "")
    .trim();
  const words = stripped.split(/ +/u);
  if (
    selective &&
    named.length > 1 &&
    /^(?:compare|check|compara|contrasta) /u.test(stripped) &&
    words.every((w) => compareWords.has(w))
  )
    return { kind: "bypass" };
  const language = run.language;
  if (
    named.length !== 1 ||
    (language !== "en" && language !== "es") ||
    run.taskMemory?.tasks.some(
      (t) => t.state !== "suspended" && t.companies.length > 1,
    ) ||
    !/^(?:check|show|track|where's|what's|how|when|consulta|enséñame|busca|qué|cuánto|cuándo|dónde) /u.test(
      stripped,
    ) ||
    !words.every((w) => readWords.has(w))
  )
    return { kind: "ordinary" };
  return {
    kind: "candidate",
    candidate: { origin: named[0]!.origin, language, message },
  };
}

type Result = Record<
  string,
  | { type?: unknown; noul?: unknown; choice?: unknown; confidence?: unknown }
  | undefined
>;
const high = (v: unknown) =>
  typeof v === "number" && v >= fusionPolicy.minimum && v <= 1;
function cleanInput(candidate: Candidate, input: ReadingSent) {
  return (
    input.message === candidate.message &&
    input.language_so_far === candidate.language &&
    input.question === null &&
    input.waiting_request === null &&
    input.proposals.length === 0 &&
    input.outcomes.length === 0
  );
}
function readRequest(language: Candidate["language"]) {
  // Construct, never forward, the reading. No option, command, outcome or approval.
  return readingAnswer({ language, kind: "request", follows_on: false });
}
export function safeReading(
  candidate: Candidate,
  input: ReadingSent,
  answers: Result,
) {
  if (!cleanInput(candidate, input)) return;
  for (const k of [
    "interruption",
    "correction",
    "continuation",
    "needs_multiple",
  ]) {
    const item = answers[k];
    if (
      item?.type !== "noul" ||
      typeof item.noul !== "number" ||
      !(item.noul >= 0 && item.noul <= fusionPolicy.maxConflict)
    )
      return;
  }
  const { target, standalone_read: read, read_language: lang } = answers;
  if (
    target?.type !== "choice" ||
    target.choice !== candidate.origin ||
    !high(target.confidence) ||
    read?.type !== "noul" ||
    !high(read.noul) ||
    lang?.type !== "choice" ||
    lang.choice !== candidate.language ||
    !high(lang.confidence)
  )
    return;
  return readRequest(candidate.language);
}

/** One rendezvous per turn. The routing code must independently accept the
 * same batch before we can replace the reading. No second Jev classification. */
export function rendezvous(candidate: Candidate, ms = fusionPolicy.waitMs) {
  let answers: Result | undefined;
  let settle!: (value: Result | undefined) => void;
  const ready = new Promise<Result | undefined>((resolve) => {
    settle = resolve;
  });
  return {
    message: candidate.message,
    received(result: Result) {
      answers = result;
    },
    routed(metric: string) {
      settle(metric === "system_one.company" ? answers : undefined);
    },
    async read(sent: ReadingSent) {
      const timer = setTimeout(() => settle(undefined), ms);
      try {
        const result = await ready;
        return result && safeReading(candidate, sent, result);
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

export function fusionSession(
  arm: FusionArm,
  base: Session,
  strictRead?: (run: Run, message: string) => Plan,
) {
  const decisions: {
    path: Plan["kind"] | "reference";
    fused: boolean;
    batch: boolean;
    local: boolean;
    origin?: string;
  }[] = [];
  let local: Candidate | undefined;
  let pending: ReturnType<typeof rendezvous> | undefined;
  return {
    beginTurn(run: Run, message: string) {
      base.beginTurn();
      const plan = strictRead
        ? strictRead(run, message)
        : arm === "mini" || arm === "jevMini"
          ? { kind: "reference" as const }
          : admission(
              run,
              message,
              arm === "selective" || arm === "localSelective",
            );
      local = undefined;
      pending = undefined;
      if (plan.kind === "candidate") {
        if (strictRead) local = plan.candidate;
        else if (arm === "localRead" || arm === "localSelective") {
          const language = /^(?:¿|consulta|enséñame|busca)/i.test(message)
            ? "es"
            : "en";
          if (language === plan.candidate.language) local = plan.candidate;
        } else pending = rendezvous(plan.candidate);
      }
      decisions.push({
        path: plan.kind,
        fused: false,
        batch: false,
        local: false,
      });
      return plan.kind === "bypass" || local ? "" : base.key;
    },
    async ask(...args: Parameters<Session["ask"]>) {
      const [, question] = args;
      const decision = decisions.at(-1)!;
      if (
        local &&
        isReading(question) &&
        cleanInput(local, readingSent(question))
      ) {
        decision.local = true;
        if (strictRead) decision.origin = local.origin;
        return readRequest(local.language);
      }
      // The ablation supplies no route itself. Exercise Poppy's name fallback.
      if (
        local &&
        decision.local &&
        isRouting(question) &&
        routingSent(question.prompt).message === local.message
      )
        return routingAnswer([]);
      if (pending && isReading(question)) {
        const text = await pending.read(readingSent(question));
        if (text) {
          decision.fused = true;
          return text;
        }
      }
      return base.ask(...args);
    },
    async fetch(url: unknown, init?: RequestInit) {
      const slot = pending;
      if (!slot || typeof init?.body !== "string") return base.fetch(url, init);
      const body = JSON.parse(init.body);
      if (body.state?.message !== slot.message) return base.fetch(url, init);
      Object.assign(body.questions, fusionPolicy.questions);
      decisions.at(-1)!.batch = true;
      const response = await base.fetch(url, {
        ...init,
        body: JSON.stringify(body),
      });
      const data = await response.json();
      if (arm === "lowConfidence") data.answers.standalone_read.noul = 0.5;
      slot.received(data.answers);
      return Response.json(data);
    },
    observe(event: ConversationObservation) {
      base.observe(event);
      if (event.metric.startsWith("system_one.")) pending?.routed(event.metric);
    },
    finish(length: number) {
      return base
        .finish(length)
        .map((trace, i) => ({ ...trace, ...decisions[i]! }));
    },
  };
}
