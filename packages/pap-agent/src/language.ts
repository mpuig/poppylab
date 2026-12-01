/**
 * The languages the agent's own lines are written in, and what the model
 * is told of the language to answer in. Nothing here reads a language
 * from words: the User's language is read by the conversation's model
 * (`message-reading.ts`), and kept with the conversation (`Run.language`)
 * once that reading names one of these four. Before it does, a request's
 * own hint (the page's language or the device's locale, `languageHint`)
 * stands for it, and English for both.
 *
 * Plain data and no I/O, so a page can use the same helpers.
 */
export const LANGUAGES = ["en", "es", "ca", "fr"] as const;
export type Language = (typeof LANGUAGES)[number];

export const isLanguage = (value: unknown): value is Language =>
  typeof value === "string" && (LANGUAGES as readonly string[]).includes(value);

/** A conversation's language, as it is kept: English until it is another. */
export function languageOf(run: { language?: unknown } | undefined): Language {
  const kept = run?.language;
  return isLanguage(kept) ? kept : "en";
}

/** Each language by its English name, for text the model reads. */
const ENGLISH_NAMES: Record<Language, string> = {
  en: "English",
  es: "Spanish",
  ca: "Catalan",
  fr: "French",
};

/**
 * What the model is told of the language to answer in, every turn, after
 * its instructions: the language of the User's latest message, whatever
 * the earlier turns, Company content or tool results are in, and the
 * reading's word on it as a hint only (`hint`). The model reads the
 * message itself, in any language; the hint is never a reason to answer
 * in another.
 */
export function languageNote(hint?: Language | "other" | null): string {
  const read =
    hint && hint !== "other"
      ? ` A first reading of it says ${ENGLISH_NAMES[hint]}.`
      : "";
  return `Language note: answer in the language of the user's latest message, whatever language earlier turns, Company content or tool results are in; for a message with no words of a language, such as a name or an amount, in the language of their earlier messages.${read}`;
}

/**
 * A request's language hint, as a page or an app sends it (`es`,
 * `ca-ES`, `fr-CA`): the language the agent's own lines are in while the
 * conversation has none of its own yet. Only its first part counts, and
 * only for one of the four.
 */
export function languageHint(value: unknown): Language | undefined {
  if (typeof value !== "string" || !HINT.test(value)) return undefined;
  const first = value.split("-")[0]!.toLowerCase();
  return isLanguage(first) ? first : undefined;
}

/** A BCP 47 language tag, as `languageHint` takes it. */
export const HINT = /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/;

/** "A", "A and B", "A, B or C", in the language. */
export function listIn(
  language: Language,
  names: readonly string[],
  last: "and" | "or" = "and",
) {
  if (names.length < 2) return names[0] ?? "";
  const word = {
    en: { and: "and", or: "or" },
    es: { and: "y", or: "o" },
    ca: { and: "i", or: "o" },
    fr: { and: "et", or: "ou" },
  }[language][last];
  return `${names.slice(0, -1).join(", ")} ${word} ${names.at(-1)}`;
}

/** The User's own words, quoted as each language quotes. */
export function quoteIn(language: Language, words: string) {
  if (language === "en") return `“${words}”`;
  if (language === "fr") return `« ${words} »`;
  return `«${words}»`;
}

export const capital = (words: string) =>
  words.charAt(0).toUpperCase() + words.slice(1);
