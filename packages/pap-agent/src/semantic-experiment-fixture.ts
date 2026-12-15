/** Test-only semantic transport. Never install a network client in this module. */
import { createHash } from "node:crypto";
import { isReading, READING_ASK } from "./reading-fixture";
import { isRouting } from "./routing-fixture";
import { ROUTING_ASK } from "./routing";
import type { Trial } from "./intelligence-fixture";
import type { ConversationObservation } from "./conversation-metrics";

export const strategies = {
  abstain: { jev: false, gpt: null },
  lexical: { jev: false, gpt: null },
  jev: { jev: true, gpt: null },
  mini: { jev: false, gpt: "small" },
  advanced: { jev: false, gpt: "advanced" },
  jevMini: { jev: true, gpt: "small" },
  jevAdvanced: { jev: true, gpt: "advanced" },
} as const;
export type Arm = keyof typeof strategies;
export const arms = Object.keys(strategies) as Arm[];
export const models = {
  small: "gpt-4.1-mini-2025-04-14",
  advanced: "gpt-4.1-2025-04-14",
  "enhanced-jev": "jev-1.14.0",
};
export const digest = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

// Include matched positive, multi-company, ambiguous, negative and control cases.
export function pilotCases(development: Trial[]) {
  return development.filter(
    (c) =>
      c.variant === 0 &&
      [
        "implicitBank",
        "compare",
        "nested",
        "ambiguousDate",
        "pendingDecline",
        "bilingual",
      ].includes(c.family),
  );
}
export function plan(
  cases: (Pick<Trial, "family"> & { turns: readonly unknown[] })[],
  slots = Object.values(strategies),
) {
  const turns = cases.reduce((n, c) => n + c.turns.length, 0);
  const maxAttempts = { small: 0, advanced: 0, "enhanced-jev": 0 };
  for (const { jev, gpt } of slots) {
    if (jev) maxAttempts["enhanced-jev"] += turns;
    if (gpt) maxAttempts[gpt] += 2 * turns;
  }
  return {
    corpusSha256: digest(cases),
    families: new Set(cases.map((c) => c.family)).size,
    dialogues: cases.length / 2,
    trialsPerArm: cases.length,
    turnsPerArm: turns,
    // Per arm and turn: at most one reading, one GPT route, one Jev batch.
    maxAttempts,
    maxTotal: Object.values(maxAttempts).reduce((n, count) => n + count, 0),
  };
}

type Question = { system: string; prompt: string };
type Reader = (provider: string, q: Question) => Promise<string>;
type Operation = "reading" | "route" | "jev";
type Attempt = {
  kind: Operation;
  inferenceArm: keyof typeof models;
  requestSha256: string;
  bytes: number;
  timeoutMs: number;
  maxOutputTokens: number | null;
};
export const maxBodyBytes = 65536;
const endpoint = "https://api.typesafe.ai/v1/systemone";
const marker = "offline-semantic-fixture";

/** Wire-shaped answers exercise the actual Jev thresholds and fallback path. */
function simulatedJev(input: {
  state: { message: string; companies: { name: string; origin: string }[] };
  questions: Record<string, { type: string }>;
}) {
  const named = input.state.companies.filter((c) =>
    input.state.message.includes(c.name),
  );
  const answers = Object.fromEntries(
    Object.entries(input.questions).map(([k, q]) => {
      if (k === "target")
        return [
          k,
          {
            type: "choice",
            choice: named.length === 1 ? named[0]!.origin : "unsure",
            confidence: 0.95,
          },
        ];
      if (k === "read_language" && q.type === "choice") {
        const spanish = /^(?:¿|consulta|enséñame)/i.test(input.state.message);
        return [
          k,
          { type: "choice", choice: spanish ? "es" : "en", confidence: 0.96 },
        ];
      }
      if (q.type !== "noul") throw Error("Unexpected classifier question");
      if (k === "standalone_read")
        return [k, { type: "noul", noul: named.length === 1 ? 0.96 : 0.02 }];
      return [
        k,
        {
          type: "noul",
          noul: k === "needs_multiple" && named.length > 1 ? 0.98 : 0.02,
        },
      ];
    }),
  );
  return Response.json({ model: models["enhanced-jev"], answers });
}

export type Provider = keyof typeof models;
// The reservation is synchronous even when the reading and route overlap.
// Never refund a call after a timeout or an ambiguous response.
export function attemptBudget(limits: ReturnType<typeof plan>["maxAttempts"]) {
  const remaining = { ...limits };
  let exhausted = false;
  return (provider: Provider) => {
    if (
      exhausted ||
      !Number.isSafeInteger(remaining[provider]) ||
      remaining[provider] <= 0
    ) {
      exhausted = true;
      throw Error("Semantic attempt budget exhausted");
    }
    remaining[provider]--;
  };
}

export function drySession(
  arm: Arm,
  lexical: Reader,
  abstain: Reader,
  charge: (provider: Provider) => void,
) {
  const { jev, gpt } = strategies[arm];
  const attempts: Attempt[][] = [];
  const observations: string[][] = [];
  let invalid = false;
  const reject = (): never => {
    invalid = true;
    throw Error("Unplanned semantic request");
  };
  function reserve(
    kind: Operation,
    model: keyof typeof models,
    body: unknown,
    timeoutMs: number,
    maxOutputTokens: number | null,
  ) {
    const current = attempts.at(-1);
    const bytes = Buffer.byteLength(JSON.stringify(body));
    if (
      !current ||
      invalid ||
      bytes > maxBodyBytes ||
      current.some((a) => a.kind === kind)
    )
      return reject();
    try {
      charge(model);
    } catch {
      return reject();
    }
    current.push({
      kind,
      inferenceArm: model,
      requestSha256: digest(body),
      bytes,
      timeoutMs,
      maxOutputTokens,
    });
  }
  return {
    key: jev ? marker : "",
    beginTurn() {
      attempts.push([]);
      observations.push([]);
    },
    observe({ metric }: ConversationObservation) {
      if (metric.startsWith("system_one.")) observations.at(-1)?.push(metric);
    },
    async ask(provider: string, q: Question) {
      if (!gpt)
        return arm === "lexical" ? lexical(provider, q) : abstain(provider, q);
      const kind = isReading(q) ? "reading" : isRouting(q) ? "route" : null;
      // Other agent questions are outside the semantic comparison. All arms abstain.
      if (!kind) return abstain(provider, q);
      const { timeout, maxOutputTokens } =
        kind === "reading" ? READING_ASK : ROUTING_ASK;
      const body = {
        model: models[gpt],
        temperature: 0,
        max_completion_tokens: maxOutputTokens,
        messages: [
          { role: "system", content: q.system },
          { role: "user", content: q.prompt },
        ],
      };
      reserve(kind, gpt, body, timeout, maxOutputTokens);
      // Deliberately identical in both GPT slots. Never infer accuracy from a rehearsal.
      return lexical(provider, q);
    },
    async fetch(url: unknown, init?: RequestInit) {
      if (
        !jev ||
        url !== endpoint ||
        init?.method !== "POST" ||
        typeof init.body !== "string" ||
        new Headers(init.headers).get("authorization") !== `Bearer ${marker}`
      )
        return reject();
      try {
        const input = JSON.parse(init.body);
        if (
          input.model !== models["enhanced-jev"] ||
          !input.questions.target ||
          !input.state.message
        )
          return reject();
        reserve("jev", "enhanced-jev", input, 3000, null);
        return simulatedJev(input);
      } catch {
        return reject();
      }
    },
    finish(length: number) {
      if (invalid || attempts.length !== length)
        throw Error("Invalid dry session");
      return attempts.map((calls, i) => {
        const signals = observations[i]!;
        const batch = calls.some((c) => c.kind === "jev");
        if (signals.length !== Number(batch)) return reject();
        const signal = signals[0] ?? null;
        const route = calls.some((c) => c.kind === "route");
        if (
          batch &&
          signal !== "system_one.defer" &&
          signal !== "system_one.company" &&
          signal !== "system_one.none"
        )
          return reject();
        if (batch && gpt && (signal === "system_one.defer") !== route)
          return reject();
        return { calls, signal };
      });
    },
  };
}
