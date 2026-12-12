/**
 * Optional TypeSafe AI System One (Jev) client for fast (~100ms), calibrated,
 * type-safe routing decisions. Activated only when `TYPESAFE_API_KEY` is set
 * in the environment; otherwise `jevAvailable()` is false and callers use
 * their existing LLM path.
 */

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
  const apiKey = jevApiKey();
  if (!apiKey) return undefined;

  const model = process.env.TYPESAFE_MODEL?.trim() || DEFAULT_JEV_MODEL;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), input.timeoutMs ?? 3000);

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
      signal: controller.signal,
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

export type JevRoutingResult =
  { chosen: string } | { chosen: "none" } | { chosen: "unsure" };

/**
 * Routes a user message across candidate Companies in one ~100ms parallel Jev
 * call using calibrated confidence thresholds. Returns `undefined` when Jev
 * isn't available, fails, or detects a multi-company task (so the caller falls
 * back to the generative LLM for ordered multi-company selection).
 */
export async function jevRouteCompany(
  input: {
    message: string;
    companies: readonly JevRoutingCompany[];
    connectedCount: number;
    lastCompany: string | null;
    recentTurns?: ReadonlyArray<{ role: "user" | "assistant"; text: string }>;
    timeoutMs?: number;
  },
  fetchImpl: typeof fetch = fetch,
): Promise<JevRoutingResult | undefined> {
  if (!jevAvailable() || input.companies.length === 0) return undefined;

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
    "Genuinely ambiguous between two or more companies and cannot be inferred from recent turns";

  const questions: Record<string, JevQuestion> = {
    target: {
      type: "choice",
      instructions:
        "Which single company (by origin) is the user's latest message for? Prefer a connected company and continue the thread of recent_turns when the user follows up on what was just discussed. Choose 'none' for general chat or greetings, or 'unsure' if genuinely ambiguous.",
      criteria,
    },
  };

  if (input.connectedCount >= 2) {
    questions.needs_multiple = {
      type: "noul",
      instructions:
        "The user's request clearly requires combining data or actions across two or more different connected companies in this single turn (for example reading a bill at one company and paying it from a bank).",
    };
  }

  const state = {
    message: input.message,
    last_turn_company: input.lastCompany,
    ...(input.recentTurns?.length ? { recent_turns: input.recentTurns } : {}),
    companies: input.companies.map((c) => ({
      origin: c.origin,
      name: c.name,
      ...(c.kind ? { kind: c.kind } : {}),
      connected: c.connected,
    })),
  };

  const res = await jevSystemOne(
    {
      state,
      questions,
      ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
    },
    fetchImpl,
  );
  if (!res) return undefined;

  const multi = res.answers.needs_multiple;
  if (multi?.type === "noul" && multi.noul >= 0.75) {
    // Let the generative LLM determine the exact ordered list of companies.
    return undefined;
  }

  const target = res.answers.target;
  if (!target || target.type !== "choice") return undefined;

  if (target.choice === "none") {
    return target.confidence >= 0.55
      ? { chosen: "none" }
      : { chosen: "unsure" };
  }
  if (target.choice === "unsure") {
    return { chosen: "unsure" };
  }
  if (
    input.companies.some((c) => c.origin === target.choice) &&
    target.confidence >= 0.6
  ) {
    return { chosen: target.choice };
  }
  return { chosen: "unsure" };
}
