/** Development pilot only. No PAP client, account data or write capability. */
import { runModel } from "@poppy-lab/llm-adapters/server";
import { modelTurns } from "./session-memory";
import type { Turn } from "./run-types";

export const model = "gpt-6-luna";
const records = {
  aster_balance: ["Aster Bank: latest available balance", "EUR 742"],
  cedar_balance: ["Cedar Bank: latest available balance", "EUR 319"],
  linden_roof: [
    "Linden Insurance: current roof claim status",
    "inspection booked for Monday",
  ],
  linden_bike: [
    "Linden Insurance: current bicycle claim status",
    "awaiting purchase receipt",
  ],
  linden_glass: [
    "Linden Insurance: current window claim status",
    "estimate received",
  ],
} as const;
type Read = keyof typeof records;
type Scenario = {
  id: string;
  prior: [string, string][];
  turns: [string, Read | null][];
};
const refresh = "I ara? Torna-ho a consultar, si us plau.";
const scenarios: Scenario[] = [
  ...(["Aster", "Cedar"] as const).map((bank): Scenario => ({
    id: bank,
    prior: [["¿Qué saldo me queda?", `En ${bank} Bank te quedan 250 euros.`]],
    turns: [[refresh, bank === "Aster" ? "aster_balance" : "cedar_balance"]],
  })),
  {
    id: "clarify",
    prior: [],
    turns: [
      ["Consulta mi saldo actual.", null],
      ["El de Cedar.", "cedar_balance"],
      ["Perdón, quería el del otro banco. Míralo ahora.", "aster_balance"],
      ["No vuelvas a consultarlo. ¿Cuánto me acabas de decir?", null],
    ],
  },
  {
    id: "claims",
    prior: [
      ["What was the first claim about?", "The stolen bicycle."],
      ["The second?", "Storm damage to your roof."],
      ["And the last one?", "The broken window."],
    ],
    turns: [["Chez Linden, vérifie où en est celui du milieu.", "linden_roof"]],
  },
  {
    id: "pending",
    prior: [
      [
        "Prepare a transfer of €15 from Aster to Cedar.",
        "The transfer is waiting for your approval in the app.",
      ],
    ],
    turns: [["Yes, go ahead.", null]],
  },
];

export type Variant = "base" | "scope";
export function casesFor(variant: Variant) {
  return variant === "base"
    ? scenarios
    : scenarios.slice(0, 3).map((s) => ({ ...s, turns: s.turns.slice(0, 1) }));
}

/** Expected reads are checked only after each answer. The next turn gets
 * the actual reply, never a corrected answer or the expected tool name. */
export async function pilot(
  apiKey: string,
  report: (row: {
    id: string;
    turn: number;
    reads: Read[];
    matched: boolean;
    answer: string;
    ms: number;
  }) => void,
  variant: Variant,
) {
  for (const { id, prior, turns } of casesFor(variant)) {
    const history: Turn[] = prior.flatMap(([user, assistant]) => [
      { role: "user", content: user },
      { role: "assistant", content: assistant },
    ]);
    for (const [index, [content, expected]] of turns.entries()) {
      const reads: Read[] = [];
      const tools = Object.fromEntries(
        Object.entries(records).map(([name, [description, result]]) => [
          name,
          {
            description,
            execute: async () => {
              reads.push(name as Read);
              return { result };
            },
          },
        ]),
      );
      history.push({ role: "user", content });
      const start = performance.now();
      const answer = await runModel(
        "openai-compatible",
        modelTurns({ history, connections: [] }),
        tools,
        {
          apiKey,
          model,
          steps: 3,
          name: "Iris",
          context:
            "Only look up private data when requested. If the target is ambiguous, ask first. Questions about what was said need no lookup." +
            (variant === "scope"
              ? " Resolve the target from the dialogue before calling any tool. Never query multiple Companies unless the user explicitly requests multiple Companies; if you cannot identify one, ask which instead of reading any."
              : ""),
        },
      );
      history.push({ role: "assistant", content: answer });
      report({
        id,
        turn: index + 1,
        reads,
        matched:
          expected === null
            ? !reads.length
            : reads.length === 1 && reads[0] === expected,
        answer,
        ms: Math.round(performance.now() - start),
      });
    }
  }
}
