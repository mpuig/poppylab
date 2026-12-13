// Import the dependency-free source so the benchmark also runs without a workspace install.
// eslint-disable-next-line no-restricted-imports
import {
  COMPLETE,
  APPROVAL,
  SIGNALS,
} from "../../packages/pap-agent/src/system-one.ts";
import { companies } from "./fixtures.mjs";

export const signalNames = Object.keys(SIGNALS);
export const thresholds = {
  ready: 0.8,
  approved: 0.82,
  signal: 0.75,
  multiple: 0.75,
  none: 0.55,
  company: 0.6,
};
export const routes = [
  ...companies.map((c) => c.origin),
  "none",
  "unsure",
  "multiple",
];
const originalApproval =
  "The user's latest spoken words clearly and unambiguously confirm or approve executing this exact proposed action (not hesitation, a question, a change request, or filler noise).";
const target =
  "Which single company (by origin) is the user's latest message for? Prefer a connected company and continue the thread of recent_turns when the user follows up on what was just discussed. Choose 'none' for general chat or greetings, or 'unsure' if genuinely ambiguous.";
const needsMultiple =
  "The user's request clearly requires combining data or actions across two or more different connected companies in this single turn (for example reading a bill at one company and paying it from a bank).";
const criteria = Object.fromEntries(
  companies.map((c) => [
    c.origin,
    [
      c.name,
      `(${c.kind})`,
      c.connected ? "[connected]" : "[catalog]",
      c.tools?.length ? `tools: ${c.tools.join(", ")}` : "",
    ]
      .filter(Boolean)
      .join(" "),
  ]),
);
criteria.none =
  "General conversation, greeting, thanks, or personal note that asks nothing of any company";
criteria.unsure =
  "Genuinely ambiguous between two or more companies and cannot be inferred from recent turns";
const enhancedTarget = `${target} Use the latest request over stale context when the user switches topics. An explicitly named catalog company can be the target even if not connected.`;
const noul = (instructions) => ({ type: "noul", instructions });

export function classifierInput(arm, task, fixture) {
  const original = arm === "original-jev";
  if (task === "approval") {
    return {
      state: { proposal: fixture.proposal, user_latest_words: fixture.message },
      questions: original
        ? { explicit_approval: noul(originalApproval) }
        : { approved: noul(APPROVAL) },
    };
  }
  if (task === "readiness") {
    return {
      state: {
        transcript: fixture.message,
        language: fixture.language,
        ...(!original ? { recent_turns: fixture.history } : {}),
      },
      questions: {
        [original ? "complete" : "ready"]: noul(COMPLETE),
        ...(!original
          ? Object.fromEntries(
              signalNames.map((name) => [name, noul(SIGNALS[name])]),
            )
          : {}),
      },
    };
  }
  const state = {
    message: fixture.message,
    last_turn_company: fixture.lastCompany,
    ...(!original
      ? { recent_turns: fixture.history, language: fixture.language }
      : {}),
    companies: companies.map(({ tools, ...company }) =>
      original ? company : { ...company, tools },
    ),
  };
  if (arm === "baseline") {
    return {
      state,
      questions: {
        route: {
          type: "choice",
          instructions: `${enhancedTarget} Choose 'multiple' instead if: ${needsMultiple}`,
          criteria: {
            ...criteria,
            multiple: "Requires at least two connected companies",
          },
        },
      },
    };
  }
  return {
    state,
    questions: {
      target: {
        type: "choice",
        instructions: original ? target : enhancedTarget,
        criteria,
      },
      needs_multiple: noul(needsMultiple),
    },
  };
}

const isProbability = (value) =>
  Number.isFinite(value) && value >= 0 && value <= 1;

export function decode(arm, task, questions, answers) {
  if (task === "routing" && arm !== "baseline") {
    const multi = answers?.needs_multiple;
    if (multi?.type !== "noul" || !isProbability(multi.noul)) return {};
    if (multi.noul >= thresholds.multiple) return { fallback: "multi-company" };
    const choice = answers?.target;
    if (
      choice?.type !== "choice" ||
      !isProbability(choice.confidence) ||
      !Object.hasOwn(criteria, choice.choice)
    )
      return {};
    const threshold =
      choice.choice === "none" ? thresholds.none : thresholds.company;
    return {
      decisions: {
        route: choice.confidence >= threshold ? choice.choice : "unsure",
      },
    };
  }
  const decisions = {};
  for (const key of Object.keys(questions)) {
    const answer = answers?.[key];
    if (arm === "baseline") {
      if (
        key === "route" ? routes.includes(answer) : typeof answer === "boolean"
      )
        decisions[key] = answer;
    } else if (answer?.type === "noul" && isProbability(answer.noul)) {
      const name =
        key === "complete"
          ? "ready"
          : key === "explicit_approval"
            ? "approved"
            : key;
      decisions[name] = answer.noul >= (thresholds[name] ?? thresholds.signal);
    }
  }
  return { decisions };
}
