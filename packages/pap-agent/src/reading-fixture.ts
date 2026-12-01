/**
 * TEST ONLY: the reading of the User's message (`message-reading.ts`) as
 * a scripted model answers it.
 */
import { READING_ASK, READING_INTRO, type Means } from "./message-reading";

/**
 * The reading's bounds, which a test may shorten for a slow scripted
 * reading, and put back after.
 */
export { READING_ASK, READING_INTRO };

/** Whether a question to the model, or its system text, is the reading. */
export const isReading = (question: { system?: unknown } | string) =>
  (typeof question === "string"
    ? question
    : String(question.system ?? "")
  ).includes(READING_INTRO);

/** What the reading was sent: its data and the message, as JSON. */
export type ReadingSent = {
  question: {
    kind: string;
    access?: "read" | "change";
    options: Array<{
      id: string;
      means: Means;
      proposal?: string;
      companies?: string[];
    }>;
  } | null;
  proposals: Array<{
    id: string;
    kind: string;
    amount: string | null;
    company: string;
  }>;
  companies: Array<{ id: string; name: string; connected: boolean }>;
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

/** What the reading was sent: its data and the message, as JSON. */
export const readingSent = (question: { prompt: string }) =>
  JSON.parse(question.prompt) as ReadingSent;

/** The reading's answer, as a model writes it: nothing read, but `fields`. */
export const readingAnswer = (
  fields: {
    language?: string | null;
    kind?: "request" | "note" | "about_conversation" | null;
    answer?: { option: string } | { unclear: true } | null;
    besides?: string | null;
    command?:
      | "forget"
      | "connect"
      | "remove"
      | "sign_in"
      | "sign_out"
      | "change_permission"
      | "access"
      | null;
    /** The ids of the Companies a command is about (`companyId`). */
    companies?: string[];
    address?: string | null;
    /** The ids of the Companies the message names (`companyId`). */
    mentions?: string[];
    follows_on?: boolean;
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
    answer: null,
    besides: null,
    command: null,
    outcome: null,
    only_acknowledges: null,
    because: null,
    ...fields,
  });

/**
 * The id the reading was sent for the Company whose name holds `name`
 * (the catalog's name, or its host); none when it wasn't sent.
 */
export const companyId = (sent: ReadingSent, name: string) =>
  sent.companies.find((c) => c.name.includes(name))?.id;

/**
 * The id of the open question's option that means `means`: the first, or
 * the one about the Company or proposal `about` names (by the name the
 * reading was sent, or a proposal's amount). None when there is none.
 */
export function optionId(
  sent: ReadingSent,
  means: Means,
  about?: string,
): string | undefined {
  return sent.question?.options.find((option) => {
    if (option.means !== means) return false;
    if (about === undefined) return true;
    const proposal = sent.proposals.find((p) => p.id === option.proposal);
    return (
      !!option.companies?.some((name) => name.includes(about)) ||
      (!!proposal &&
        (proposal.company.includes(about) || proposal.amount === about))
    );
  })?.id;
}

/**
 * A scripted reading that answers the open question with the option
 * that means `means` (`optionId`), its words being `because`, in
 * `language`; nothing read when there is no such option.
 */
export function answering(
  question: { prompt: string },
  means: Means,
  because: string,
  more: { about?: string; besides?: string; language?: string } = {},
) {
  const sent = readingSent(question);
  const option = optionId(sent, means, more.about);
  return readingAnswer({
    language: more.language ?? sent.language_so_far,
    ...(option ? { answer: { option }, because } : {}),
    ...(more.besides ? { besides: more.besides } : {}),
  });
}
