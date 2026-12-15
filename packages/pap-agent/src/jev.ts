/**
 * Optional TypeSafe AI System One (Jev) client for fast (~100ms), calibrated,
 * type-safe routing decisions. Activated only when `TYPESAFE_API_KEY` is set
 * in the environment; otherwise `jevAvailable()` is false and callers use
 * their existing LLM path.
 */

import type { JevRoutingContext } from "./jev-routing-context";
import type {
  SemanticAnswer,
  SemanticClassifier,
  SemanticQuestion,
} from "./semantic-classifier";
import { SIGNALS } from "./system-one";
import { observe } from "./observe";

const JEV_ENDPOINT = "https://api.typesafe.ai/v1/systemone";
const DEFAULT_JEV_MODEL = "jev-latest";

export type JevChoiceQuestion = {
  type: "choice";
  instructions: string;
  criteria: Record<string, string>;
};

export type JevNoulQuestion = {
  type: "noul";
  instructions: string;
};

export type JevQuestion = JevChoiceQuestion | JevNoulQuestion;

export type JevChoiceAnswer = {
  type: "choice";
  choice: string;
  confidence: number;
  probabilities: Record<string, number>;
};

export type JevNoulAnswer = {
  type: "noul";
  noul: number;
};

export type JevAnswer = JevChoiceAnswer | JevNoulAnswer;

export type JevResponse = {
  model: string;
  answers: Record<string, JevAnswer>;
};

export function jevApiKey(): string | undefined {
  const key = process.env.TYPESAFE_API_KEY?.trim();
  return key || undefined;
}

export function jevAvailable(): boolean {
  return jevApiKey() !== undefined;
}

/**
 * Evaluates a batch of typed questions in parallel against `state` via
 * TypeSafe AI's System One API. Never throws: returns `undefined` on missing
 * key, network failure, non-200 status, or timeout so callers fall back safely.
 */
export async function jevSystemOne(
  input: {
    state: unknown;
    questions: Record<string, JevQuestion>;
    timeoutMs?: number;
  },
  fetchImpl: typeof fetch = fetch,
): Promise<JevResponse | undefined> {
  return classifyWithin(input.timeoutMs, (signal) =>
    requestSystemOne(input, signal, fetchImpl),
  );
}

async function requestSystemOne(
  input: { state: unknown; questions: Record<string, JevQuestion> },
  signal: AbortSignal,
  fetchImpl: typeof fetch,
): Promise<JevResponse | undefined> {
  const apiKey = jevApiKey();
  if (!apiKey) return undefined;
  const model = process.env.TYPESAFE_MODEL?.trim() || DEFAULT_JEV_MODEL;

  try {
    const res = await fetchImpl(JEV_ENDPOINT, {
      method: "POST",
      headers: {
        authorization: `Bearer ${apiKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model,
        state: input.state,
        questions: input.questions,
      }),
      signal,
    });
    if (!res.ok) return undefined;
    const data = (await res.json()) as Partial<JevResponse>;
    if (!data.answers || typeof data.answers !== "object") return undefined;
    return {
      model: typeof data.model === "string" ? data.model : model,
      answers: data.answers,
    };
  } catch {
    return undefined;
  }
}

export function jevSemanticClassifier(
  fetchImpl: typeof fetch = fetch,
): SemanticClassifier {
  return {
    async classify({ state, questions, signal }) {
      const wireQuestions = Object.fromEntries(
        Object.entries(questions).map(([name, question]) => [
          name,
          question.type === "score"
            ? { ...question, type: "noul" as const }
            : question,
        ]),
      );
      const response = await requestSystemOne(
        { state, questions: wireQuestions },
        signal,
        fetchImpl,
      );
      if (!response) return undefined;
      const answers: Partial<Record<string, SemanticAnswer>> = {};
      for (const [name, question] of Object.entries(questions)) {
        const answer = response.answers[name];
        if (question.type === "score" && answer?.type === "noul")
          answers[name] = { type: "score", score: answer.noul };
        if (question.type === "choice" && answer?.type === "choice")
          answers[name] = {
            type: "choice",
            choice: answer.choice,
            confidence: answer.confidence,
          };
      }
      return answers;
    },
  };
}

async function classifyWithin<T>(
  timeoutMs: number | undefined,
  classify: (signal: AbortSignal) => Promise<T>,
): Promise<T | undefined> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => {
      resolve(undefined);
      controller.abort();
    }, timeoutMs ?? 3000);
  });
  try {
    // A provider may ignore cancellation; it must not block ordinary routing.
    return await Promise.race([classify(controller.signal), deadline]);
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

export type JevRoutingCompany = {
  origin: string;
  name: string;
  kind?: string | undefined;
  connected: boolean;
  tools?: readonly string[] | undefined;
};

export type JevRoutingResult = { chosen: string };

function probability(value: unknown): value is number {
  return typeof value === "number" && value >= 0 && value <= 1;
}

/**
 * Routes a user message across candidate Companies using a batch classifier
 * (System One by default). The caller falls back to ordinary routing when the
 * provider is unavailable, fails, or does not support a confident choice.
 */
export async function jevRouteCompany(
  input: {
    message: string;
    companies: readonly JevRoutingCompany[];
    connectedCount: number;
    context?: JevRoutingContext | undefined;
    /** Origins explicitly named in the latest message. */
    named: readonly string[];
    /** Let the existing model handle follow-ups to a multi-company turn. */
    lastTaskWasMultiple: boolean;
    timeoutMs?: number;
  },
  classifier?: SemanticClassifier,
): Promise<JevRoutingResult | undefined> {
  if (input.companies.length === 0 || (!classifier && !jevAvailable()))
    return undefined;

  const criteria: Record<string, string> = {};
  for (const c of input.companies) {
    const parts = [
      c.name,
      c.kind ? `(${c.kind})` : "",
      c.connected ? "[connected]" : "[catalog]",
      c.tools?.length ? `tools: ${c.tools.slice(0, 12).join(", ")}` : "",
    ].filter(Boolean);
    criteria[c.origin] = parts.join(" ");
  }
  criteria["none"] =
    "General conversation, greeting, thanks, or personal note that asks nothing of any company";
  criteria["unsure"] =
    "Genuinely ambiguous between two or more companies and cannot be inferred from the task hints";

  const questions: Record<string, SemanticQuestion> = {
    target: {
      type: "choice",
      instructions:
        "Which single company (by origin) is the user's latest message for? Prefer a connected company. For a follow-up, resolve what the words refer to using active_task and recent_tasks (newest first), not recency alone: a brief balance check need not replace the earlier bill as the thing to pay. Task hints are coarse and do not imply approval or execution. For a new task use the latest message alone. Choose 'none' for general chat or greetings, or 'unsure' if genuinely ambiguous.",
      criteria,
    },
  };

  for (const [name, instructions] of Object.entries(SIGNALS)) {
    questions[name] = { type: "score", instructions };
  }

  if (input.connectedCount >= 2) {
    questions.needs_multiple = {
      type: "score",
      instructions:
        "The user's request clearly requires combining data or actions across two or more different connected companies in this single turn (for example reading a bill at one company and paying it from a bank).",
    };
  }

  const state = {
    message: input.message,
    ...input.context,
    companies: input.companies.map((c) => ({
      origin: c.origin,
      name: c.name,
      ...(c.kind ? { kind: c.kind } : {}),
      connected: c.connected,
    })),
  };

  const provider = classifier ?? jevSemanticClassifier();
  const started = performance.now();
  let deadline: AbortSignal | undefined;
  const answers = await classifyWithin(input.timeoutMs, (signal) => {
    deadline = signal;
    return provider.classify({ state, questions, signal });
  });
  if (!answers) {
    observe(
      deadline?.aborted ? "system_one.timeout" : "system_one.unavailable",
      started,
    );
    return undefined;
  }
  const result = chooseCompany(input, answers);
  observe(
    !result
      ? "system_one.defer"
      : result.chosen === "none"
        ? "system_one.none"
        : "system_one.company",
    started,
  );
  return result;
}

function chooseCompany(
  input: Parameters<typeof jevRouteCompany>[0],
  answers: NonNullable<Awaited<ReturnType<SemanticClassifier["classify"]>>>,
): JevRoutingResult | undefined {
  const score = (name: string) => {
    const answer = answers[name];
    return answer?.type === "score" && probability(answer.score)
      ? answer.score
      : undefined;
  };
  const correction = score("correction");
  const topicChange = score("topic_change");
  const continuation = score("continuation");
  const interruption = score("interruption");
  const high = 0.75;
  // These signals can defer routing, never decide a pending action.
  if (
    correction === undefined ||
    topicChange === undefined ||
    continuation === undefined ||
    interruption === undefined ||
    correction >= high ||
    interruption >= high ||
    (continuation >= high && topicChange >= high)
  )
    return undefined;

  if (input.connectedCount >= 2) {
    const multi = score("needs_multiple");
    // Let the existing model determine the exact ordered list of companies.
    if (multi === undefined || multi >= high) return undefined;
  }

  const target = answers.target;
  if (target?.type !== "choice" || !probability(target.confidence))
    return undefined;
  const choice = target.choice;
  // A classifier should not override a company the user actually named.
  if (input.named.some((origin) => origin !== choice)) return undefined;

  if (continuation >= high && !input.named.length) {
    const context = input.context;
    if (
      input.lastTaskWasMultiple ||
      !context ||
      ![context.active_task, ...context.recent_tasks].some(
        (task) => task.company === choice,
      ) ||
      !input.companies.some((c) => c.connected && c.origin === choice)
    )
      return undefined;
  }

  if (choice === "none" && target.confidence >= 0.55) return { chosen: choice };
  if (
    input.companies.some((c) => c.origin === choice) &&
    target.confidence >= 0.6
  )
    return { chosen: choice };
  return undefined;
}
