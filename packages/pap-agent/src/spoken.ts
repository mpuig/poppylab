/**
 * What the agent says, in a form fit to be read aloud by a voice client:
 * one or two short sentences, with no table, list or markdown, no
 * identifier ("your order", not `ord_LNB1001`) and amounts as they are
 * said ("88 dollars"). It is made here, by fixed rules, from the same
 * words or facts as the text, and never by a model: a model rewriting a
 * Company's content could make it say something the Company didn't.
 *
 * Amounts are read as the agent's check reads them (`amounts.ts`), in
 * the formats of the four languages, and said in the language the text
 * is known to be in: the conversation's for the agent's own lines, the
 * one the reading of the User's message found for a model's answer
 * (`message-reading.ts`). With none known, amounts are left as written,
 * never put into another language's words for numbers. A sentence never
 * ends at a separator between digits: "12.345,00", "12.30" and
 * "12.05.2026" are said whole.
 *
 * Plain data and no I/O.
 */
import {
  CURRENCY_NAMES,
  isCurrencyCode,
  wholeWrittenAmount,
  writtenAmounts,
} from "./amounts";
import { isLanguage, type Language } from "./language";
import { localeHint, supportsLocale } from "./locale";
import { sentencesOf, speechCut } from "./sentences";

/** At most this many sentences, and about this many characters. */
const SENTENCES = 2;
const LONGEST = 280;

/** Each currency's names: one, many, and its hundredth. */
const UNITS = CURRENCY_NAMES;
const MINUS: Record<Language, string> = {
  en: "minus",
  es: "menos",
  ca: "menys",
  fr: "moins",
};
/** What joins the hundredths to the whole: "12 dólares con 50". */
const AND: Record<Language, string> = {
  en: "",
  es: "con ",
  ca: "amb ",
  fr: "",
};

/** How each language groups thousands and writes the hundredths. */
const GROUP: Record<Language, string> = {
  en: ",",
  es: ".",
  ca: ".",
  // A narrow no-break space, which never ends a line or a sentence.
  fr: "\u202f",
};
const DECIMAL: Record<Language, string> = {
  en: ".",
  es: ",",
  ca: ",",
  fr: ",",
};

/** A whole number as the language writes it: "12,345", "12.345", "12 345". */
const grouped = (whole: number, language: Language) =>
  supportsLocale(Intl.NumberFormat, language)
    ? new Intl.NumberFormat(language, { useGrouping: true }).format(whole)
    : String(whole).replace(/\B(?=(?:\d{3})+$)/g, GROUP[language]);

/** Format a known value, never infer a currency or decimal from prose. */
function formattedAmount(cents: number, currency: string, locale: string) {
  const part = Math.abs(cents) % 100;
  const whole = Math.floor(Math.abs(cents) / 100);
  const signed = `${cents < 0 ? "-" : ""}${whole}`;
  const exact = `${signed}${part ? `.${String(part).padStart(2, "0")}` : ""}`;
  const tag = localeHint(locale);
  if (!Number.isSafeInteger(cents)) return `${cents / 100} ${currency}`;
  if (!tag || !supportsLocale(Intl.NumberFormat, tag))
    return `${exact} ${currency}`;
  const formatter = new Intl.NumberFormat(tag, {
    minimumFractionDigits: part ? 2 : 0,
    maximumFractionDigits: 2,
  });
  // Intl accepts decimal strings; passing cents / 100 can lose a cent at safe-integer limits.
  return `${Reflect.apply(formatter.format, undefined, [exact])} ${currency}`;
}

/**
 * An amount as it is said, in the language: "88 dollars", "12 dollars
 * 50", "1,000 dollars", "12.345 dólares con 50".
 */
export function spokenAmount(cents: number, currency = "USD", language = "en") {
  if (!isLanguage(language)) return formattedAmount(cents, currency, language);
  const unit = UNITS[language][currency];
  const minus = cents < 0 ? `${MINUS[language]} ` : "";
  const whole = Math.floor(Math.abs(cents) / 100);
  const part = Math.abs(cents) % 100;
  const number = grouped(whole, language);
  if (!unit)
    return `${minus}${number}${part ? `${DECIMAL[language]}${String(part).padStart(2, "0")}` : ""} ${currency}`;
  if (!whole && part) return `${minus}${part} ${unit[2]}`;
  return `${minus}${number} ${whole === 1 ? unit[0] : unit[1]}${part ? ` ${AND[language]}${part}` : ""}`;
}

/**
 * A text's amounts with a currency in words, read as `amounts.ts` reads
 * them in every language's format ("$88.00", "-$6.00", "12.345,00 USD",
 * "12 345,00 €", "EUR 5"). A number with no currency, a time or a date
 * stays as written.
 */
function sayAmounts(text: string, language: Language) {
  let said = "";
  let at = 0;
  for (const amount of writtenAmounts(text)) {
    if (
      !amount.currency ||
      amount.index < at ||
      !wholeWrittenAmount(text, amount)
    )
      continue;
    // A currency written twice ("$55,345.00 USD", "USD $5", "$88
    // dollars") is said once: its code, when a sign stood for it.
    const before = codeBefore(text.slice(at, amount.index));
    const after = markAfter(text, amount.end);
    const signed = /[$€£¥₹]/u.test(amount.text);
    const currency =
      (signed && (after?.code ?? before?.code)) || amount.currency;
    said += `${text.slice(at, amount.index - (before?.length ?? 0))}${spokenAmount(
      amount.minus ? -amount.value : amount.value,
      currency,
      language,
    )}`;
    at = after?.end ?? amount.end;
  }
  return `${said}${text.slice(at)}`;
}

/** Without accents and in lower case, to compare a currency's name. */
const plainWord = (word: string) =>
  word.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** Every currency name a voice says, in every language, as plain words. */
const NAMES = new Set(
  Object.values(UNITS).flatMap((names) =>
    Object.values(names).flatMap(([one, many]) => [
      plainWord(one),
      plainWord(many),
    ]),
  ),
);

/** A currency's code right before an amount, as in "USD $5". */
function codeBefore(text: string) {
  const code = /(?<![\p{L}\p{N}])([A-Z]{3})\s?$/u.exec(text);
  return code && isCurrencyCode(code[1]!)
    ? { code: code[1]!, length: code[0].length }
    : undefined;
}

/**
 * A currency's sign, code or name right after an amount that already
 * says one ("$5 USD", "USD 5 $", "$5 dollars"), and where it ends; never
 * one that starts the next amount ("$5 USD 10").
 */
function markAfter(text: string, at: number) {
  const mark = /^\s?(?:([$€£¥₹])|([A-Z]{3})(?![\p{L}\p{N}])|(\p{L}+))/u.exec(
    text.slice(at),
  );
  if (!mark || /^\s?[-−]?\p{Nd}/u.test(text.slice(at + mark[0].length)))
    return undefined;
  const end = at + mark[0].length;
  if (mark[1]) return { end };
  if (mark[2])
    return isCurrencyCode(mark[2]) ? { end, code: mark[2] } : undefined;
  return NAMES.has(plainWord(mark[3]!)) ? { end } : undefined;
}

/**
 * Whether a word is an identifier, which a voice would only spell out: a
 * key (`delivery_001`, `amount_cents`), a code that mixes letters and
 * digits with a dash (`sun-1300`, `ord-LNB1001`), or a long token of mixed
 * case and digits (a revision). Flight numbers and plain numbers are words.
 */
const ID =
  /(?<![\w-])(?:[A-Za-z]+_[\w-]*|(?=[\w-]*\d)(?=[\w-]*[A-Za-z])[A-Za-z0-9]+(?:-[A-Za-z0-9]+)+|(?=\w*\d)(?=\w*[a-z])(?=\w*[A-Z])\w{12,})(?![\w-])/g;

/** Markdown and layout, as plain sentences. */
function unformatted(text: string) {
  return (
    text
      // Code blocks and tables are for reading, not for saying.
      .replace(/```[\s\S]*?```/g, " ")
      .split("\n")
      .filter((line) => !/^\s*\|/.test(line) && !/^\s*[-=:|\s]{3,}$/.test(line))
      .map((line) =>
        line
          .replace(/^\s*#{1,6}\s+/, "")
          .replace(/^\s*(?:[-*+•]|\d+[.)])\s+/, "")
          .trim(),
      )
      .filter(Boolean)
      // A line is a sentence of its own.
      .map((line) =>
        /[.!?:…。！？؟۔]["'”’)\]»›」』】）》〕］]*$/u.test(line)
          ? line
          : `${line}.`,
      )
      .join(" ")
      .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
      .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
      .replace(/`([^`]*)`/g, "$1")
      // Not a single "_", which joins the words of a key.
      .replace(/(\*\*|__|\*)(\S(?:.*?\S)?)\1/g, "$2")
      .replace(/https?:\/\/\S+/g, " ")
  );
}

/** Spaces and stops left right after words were taken out. */
const tidied = (text: string) =>
  text
    .replace(/\(\s*[,;:]?\s*\)/g, " ")
    .replace(/\s+([,.;:!?])/g, "$1")
    .replace(/([,;:])(?=[.!?])/g, "")
    .replace(/([,;:]){2,}/g, "$1")
    .replace(/\s{2,}/g, " ")
    .trim();

/** The first sentences, within the length a voice says at once. */
function opening(text: string, locale?: string) {
  const sentences = sentencesOf(text, locale, Infinity);
  let said = "";
  for (const sentence of sentences.slice(0, SENTENCES)) {
    const next = `${said}${sentence}`;
    if (said && next.trimEnd().length > LONGEST) break;
    said = next;
  }
  said = said.trim();
  if (said.length <= LONGEST) return said;
  const cut = said.slice(0, speechCut(said, LONGEST, locale));
  return `${cut.replace(/[,;:]$/, "")}…`;
}

/**
 * The spoken form of something the agent wrote: its first sentence or
 * two, plain, without identifiers, with amounts in words. Empty for words
 * that hold nothing to say. Amounts are said in `language`, the language
 * the text is known to be written in, only for the four deterministic
 * readings. Without one, preserve the written values rather than guessing
 * what separators and signs mean in a new locale. `locale` controls text
 * boundaries, not currency parsing or the language of the spoken words.
 */
export function spokenText(text: string, language?: string, locale = language) {
  const plainText = unformatted(
    text.replace(/^Protocol demo \(no LLM\)\.\s*/, ""),
  );
  const said = isLanguage(language)
    ? sayAmounts(plainText, language)
    : plainText;
  return opening(tidied(said.replace(ID, " ")), locale);
}
