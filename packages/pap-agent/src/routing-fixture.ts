/**
 * TEST ONLY: the routing question (`routing.ts`) as a scripted model
 * answers it.
 */
import { ROUTING_INTRO } from "./routing";

export { ROUTING_INTRO };

/** Whether a question to the model, or its system text, is the routing question. */
export const isRouting = (question: { system?: unknown } | string) =>
  (typeof question === "string"
    ? question
    : String(question.system ?? "")
  ).includes(ROUTING_INTRO);

/** What the routing question was sent: the catalog, what each Company says, the message. */
export type RoutingSent = {
  catalog: Array<{
    origin: string;
    name: string;
    kind?: string;
    for?: string[];
    connected: boolean;
  }>;
  company_says: Array<{ origin: string; name: string; signed_in: boolean }>;
  last_turn_company: string | null;
  last_turn_companies?: string[];
  message: string;
};

export const routingSent = (prompt: string) =>
  JSON.parse(prompt) as RoutingSent;

/**
 * The routing question's answer, as a model writes it: the Companies by
 * origin, `[]` for unsure, or `"none"` for a message about no Company.
 */
export const routingAnswer = (companies: string[] | "none") =>
  companies === "none"
    ? '{"companies": [], "none": true}'
    : JSON.stringify({ companies });

/**
 * A scripted routing answer: the conversation's only connected Company,
 * or the last turn's, or unsure. What a model that weighs nothing but
 * where the conversation is would answer.
 */
export function routingAsBefore(prompt: string) {
  const sent = routingSent(prompt);
  const connected = sent.catalog.filter((c) => c.connected);
  const only = connected.length === 1 ? connected[0]!.origin : undefined;
  return routingAnswer(
    only ? [only] : sent.last_turn_company ? [sent.last_turn_company] : [],
  );
}
