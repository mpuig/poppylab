/**
 * TEST ONLY: the reading of the User's message (`message-reading.ts`) as
 * a scripted model answers it.
 */
import { READING_INTRO } from "./message-reading";

export { READING_INTRO };

/** Whether a question to the model, or its system text, is the reading. */
export const isReading = (question: { system?: unknown } | string) =>
  (typeof question === "string"
    ? question
    : String(question.system ?? "")
  ).includes(READING_INTRO);

/** What the reading was sent: its data and the message, as JSON. */
export const readingSent = (question: { prompt: string }) =>
  JSON.parse(question.prompt) as {
    question: { kind: string } | null;
    companies: Array<{ name: string }>;
    outcomes: Array<{
      id: string;
      company: string;
      kind: string;
      state: string;
    }>;
    language_so_far: string | null;
    waiting_request: string | null;
    message: string;
  };

/** The reading's answer, as a model writes it: nothing read, but `fields`. */
export const readingAnswer = (
  fields: {
    language?: string | null;
    command?: "forget" | "try_again" | null;
    outcome?: {
      about: string;
      kind: "asks" | "reports";
      found: "done" | "not_done" | null;
    } | null;
    only_acknowledges?: "ok" | "thanks" | null;
    because?: string | null;
  } = {},
) =>
  JSON.stringify({
    language: null,
    command: null,
    outcome: null,
    only_acknowledges: null,
    because: null,
    ...fields,
  });
