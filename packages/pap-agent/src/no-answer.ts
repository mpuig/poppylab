/**
 * What Iris says when the model wrote no answer to a turn, even asked once
 * more from what its tools returned (`runModel`): what was done, in the
 * conversation's language, and what the User can do next. It is worked out
 * from the calls the turn made, never from what a Company said in them.
 *
 * Plain data and no I/O.
 */
import { operationNotice } from "@poppy-lab/llm-adapters/operation-notice";
import type { Language } from "./language";
import { say } from "./lines";

/** One call the turn made: the Company's name, the tool, what it answered. */
export type MadeCall = { company: string; tool: string; output: unknown };

export function noAnswer(language: Language, calls: readonly MadeCall[]) {
  const at = (kept: readonly MadeCall[]) => [
    ...new Set(kept.map((c) => c.company)),
  ];
  const operations = calls.map((c) => ({
    call: c,
    status: operationNotice(c.output)?.status,
  }));
  const namesFor = (status: "approval_required" | "outcome_unknown") =>
    at(operations.filter((op) => op.status === status).map((op) => op.call));
  const uncertain = namesFor("outcome_unknown");
  const proposed = namesFor("approval_required");
  if (uncertain.length || proposed.length)
    return [
      ...(uncertain.length
        ? [say(language, "noAnswerUncertain", { names: uncertain })]
        : []),
      ...(proposed.length
        ? [say(language, "noAnswer", { names: proposed, did: "proposed" })]
        : []),
    ].join(" ");
  const own = calls.filter((c) => !c.tool.endsWith("connect_company"));
  if (!own.length)
    return say(language, "noAnswer", { names: [], did: "nothing" });
  const asked = own.filter((c) => /company_agent_/.test(c.tool));
  return asked.length === own.length
    ? say(language, "noAnswer", { names: at(asked), did: "agent" })
    : say(language, "noAnswer", { names: at(own), did: "read" });
}
