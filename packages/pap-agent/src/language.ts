/**
 * The languages the agent's own lines are written in, and what the model
 * is told of the language to answer in. Nothing here reads a language
 * from words: the User's language is read by the conversation's model
 * (`message-reading.ts`), and kept with the conversation (`Run.language`)
 * once that reading names one of these four. Before it does, the hint
 * the last request gave (`languageHint`), kept apart from it (`Run.hinted`),
 * and English for both. `localeHint` and `localeOf` keep a full format
 * locale without treating it as a translation or a reading of the text.
 *
 * Plain data and no I/O, so a page can use the same helpers.
 */
import { HINT_LONGEST, localeHint } from "./locale";

export { HINT_LONGEST, localeHint, localeOf } from "./locale";

/** Languages with deterministic UI translations, not a limit on conversation. */
export const LANGUAGES = ["en", "es", "ca", "fr"] as const;
export type Language = (typeof LANGUAGES)[number];

export const isLanguage = (value: unknown): value is Language =>
  typeof value === "string" && (LANGUAGES as readonly string[]).includes(value);

/**
 * The language of a conversation's lines: the one a reading of the User's
 * words found (`language`); while there is none, the one the last request's
 * hint gave (`hinted`); and English for both.
 */
export function languageOf(
  run: { language?: unknown; hinted?: unknown } | undefined,
): Language {
  if (isLanguage(run?.language)) return run.language;
  if (isLanguage(run?.hinted)) return run.hinted;
  return "en";
}

/**
 * Keep the formatting preference apart from the lines' fallback and the
 * language read from the User's words. An unusable hint keeps the previous
 * preference for that field.
 */
export function hintFor(
  run: { hinted?: Language; locale?: string },
  value: unknown,
) {
  const hint = languageHint(value);
  if (hint) run.hinted = hint;
  const locale = localeHint(value);
  if (locale) run.locale = locale;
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

/** Select deterministic UI copy without changing the conversation's locale. */
export function uiLanguageFor(locale: unknown): Language {
  const primary = localeHint(locale)?.split("-")[0];
  return isLanguage(primary) ? primary : "en";
}

/**
 * A request's language hint, as a page or an app sends it (`es`,
 * `ca-ES`, `fr_CA`, `en_US.UTF-8`, `ca-ES-u-nu-latn`): the language the
 * agent's own lines are in while the conversation has none of its own
 * yet. Read leniently: only its first part counts, in any case, and only
 * for one of the four. Anything it can't use is no hint, never an error.
 */
export function languageHint(value: unknown): Language | undefined {
  if (typeof value !== "string" || value.length > HINT_LONGEST)
    return undefined;
  const first = value
    .trim()
    .split(/[-_.@\s]/)[0]!
    .toLowerCase();
  return isLanguage(first) ? first : undefined;
}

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
