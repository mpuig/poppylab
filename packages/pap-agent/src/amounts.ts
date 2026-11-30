/**
 * Money amounts in a model's answer, and whether each comes from a
 * source the turn holds: the User's words, a tool's result this turn
 * (`calculate`'s among them), the turns the model was sent, or the
 * agent's notes. A model that subtracts in its head is right most of the
 * time: 12,345.00 − 183.78 came out as 12,164.22 in one real run. The
 * prompt and `calculate` offer it the exact sum; this checks the answer.
 *
 * - An amount is a number with a currency sign or code beside it
 *   ("$12.50", "12,50 €", "USD 1,234"), or a number with two decimals
 *   ("12.164,22"), in the formats the four languages write: 1,234.56,
 *   1.234,56 and 1 234,56. A separator followed by one or two digits at
 *   the end is the decimal one; one followed by three is a thousands one.
 *   Every amount is compared in hundredths of its unit.
 * - Dates, times, percentages and plain counts are left alone: no
 *   currency and no two decimals, or a number run into another by a
 *   colon, a slash or a further separator ("12.05.2026", "18:30").
 * - A source is read leniently: every number in it, in each way it could
 *   be read (as written, as whole units, as cents). An amount wrongly
 *   taken as sourced is the cost of never calling a right one unsourced.
 *
 * Plain data and no I/O.
 */
import type { Language } from "./language";

/** Currency signs, and three capital letters a currency code could be. */
const SIGN = String.raw`[$€£¥₹]`;
const CODE = String.raw`\b[A-Z]{3}\b`;
/** Digits with thousands separators, or without, and up to two decimals. */
const GROUPED = String.raw`\d{1,3}(?:[.,\u00a0\u202f ]\d{3})+(?:[.,]\d{1,2})?`;
const PLAIN = String.raw`\d+(?:[.,]\d{1,2})?`;
const NUMBER = `(?:${GROUPED}|${PLAIN})`;
/** A number with exactly two decimals and nothing beside it. */
const BARE = String.raw`(?:\d{1,3}(?:[.,\u00a0\u202f ]\d{3})+|\d+)[.,]\d{2}`;
/**
 * Not run into another number (a date, a time, a version), nor an hour
 * or a percentage.
 */
const BEFORE = String.raw`(?<![\d.,:/])`;
const AFTER = String.raw`(?![\d]|\s?%|[.,:/]\d|\s?(?:h|hrs?|am|pm)\b)`;
/** Thousands or millions, as "$12.3k" says them. */
const SCALE = String.raw`(?:\s?([kKM])\b)?`;

const AMOUNT = new RegExp(
  [
    `(?:${SIGN}|${CODE})\\s?[-−]?${BEFORE}(${NUMBER})${SCALE}${AFTER}`,
    `${BEFORE}(${NUMBER})${SCALE}${AFTER}\\s?(?:${SIGN}|${CODE})`,
    `${BEFORE}(${BARE})${AFTER}`,
  ].join("|"),
  "gu",
);

/** "12.05" alone reads as a day and a month as much as an amount. */
const DOTTED_DATE = /^(\d{1,2})\.(\d{2})$/;

/** ISO 4217 codes this runtime knows, for what three capitals could be. */
const CODES: ReadonlySet<string> = (() => {
  try {
    return new Set(Intl.supportedValuesOf("currency"));
  } catch {
    return new Set(["USD", "EUR", "GBP", "JPY", "CHF", "CAD", "AUD", "MXN"]);
  }
})();

/** A number as an amount is written: its value in hundredths, and its decimals. */
function parsed(written: string) {
  const text = written.replace(/[\u00a0\u202f ]/gu, "");
  const last = Math.max(text.lastIndexOf("."), text.lastIndexOf(","));
  const tail = last >= 0 ? text.slice(last + 1) : "";
  const decimal = last >= 0 && tail.length >= 1 && tail.length <= 2;
  const whole = (decimal ? text.slice(0, last) : text).replace(/[.,]/g, "");
  if (!/^\d+$/.test(whole) || (decimal && !/^\d+$/.test(tail)))
    return undefined;
  const value =
    Number(whole) * 100 + (decimal ? Number(tail.padEnd(2, "0")) : 0);
  return Number.isSafeInteger(value)
    ? { value, decimals: decimal ? tail.length : 0, whole }
    : undefined;
}

/** A number as an amount is written, in hundredths of its unit. */
export const hundredths = (written: string) => parsed(written)?.value;

/** The currency each sign stands for. */
export const SIGNS: Readonly<Record<string, string>> = {
  $: "USD",
  "€": "EUR",
  "£": "GBP",
  "¥": "JPY",
  "₹": "INR",
};

/** An amount as a text writes it, and where. */
export type WrittenAmount = {
  /** Where it starts and ends in the text, its minus sign among it. */
  index: number;
  end: number;
  /** As written, without its minus sign. */
  text: string;
  /** In hundredths of its unit, without its sign. */
  value: number;
  /** The precision it is stated to, in hundredths (`amountsIn`). */
  step: number;
  /** Its currency code, from its sign or code; none for a bare number. */
  currency?: string;
  /** Written with a minus sign: "-$6.00", "$-6.00", "−6,00 €". */
  minus: boolean;
};

/**
 * The money amounts a text states, in the order it states them, with
 * where each is, its currency and its sign: every format `amountsIn`
 * reads. What a voice says of a text's amounts is read here too
 * (`spoken.ts`), so there is one reading of them.
 */
export function writtenAmounts(text: string) {
  const found: WrittenAmount[] = [];
  for (const match of text.matchAll(AMOUNT)) {
    const number = match[1] ?? match[3] ?? match[5];
    const scale = match[2] ?? match[4];
    if (number === undefined) continue;
    // Three capitals are a currency only when they are one ("ORD 12").
    const code = /[A-Z]{3}/u.exec(match[0])?.[0];
    if (code && !match[5] && !/[$€£¥₹]/u.test(match[0]) && !CODES.has(code))
      continue;
    // "12.05" with nothing beside it: a date as likely as money.
    const date = match[5] ? DOTTED_DATE.exec(number) : null;
    if (
      date &&
      Number(date[1]) >= 1 &&
      Number(date[1]) <= 31 &&
      Number(date[2]) >= 1 &&
      Number(date[2]) <= 12
    )
      continue;
    const read = parsed(number);
    if (!read) continue;
    const times = scale ? (scale === "M" ? 1e6 : 1e3) : 1;
    const zeros = /0*$/.exec(read.whole)![0].length;
    const step =
      read.decimals === 2
        ? 1
        : read.decimals === 1
          ? 10
          : !scale && zeros >= 3
            ? 100 * 10 ** Math.min(zeros, 9)
            : 100;
    const value = read.value * times;
    if (!Number.isSafeInteger(value)) continue;
    const written = match[0].trim();
    const sign = /[$€£¥₹]/u.exec(written)?.[0];
    // A minus inside ("$-6.00"), or right before, after no word or digit
    // ("-$6.00", not the dash of "$10-$12").
    const before = /(?<![\p{L}\p{N}])[-−]$/u.test(text.slice(0, match.index!));
    const inside = /^(?:[$€£¥₹]|[A-Z]{3})\s?[-−]/u.test(written);
    found.push({
      index: match.index! - (before ? 1 : 0),
      end: match.index! + match[0].length,
      text: written,
      value,
      step: step * times,
      ...(sign ? { currency: SIGNS[sign] } : code ? { currency: code } : {}),
      minus: before || inside,
    });
  }
  return found;
}

/**
 * The money amounts an answer states: each as written, its value, and the
 * precision it is stated to (`step`, in hundredths): 1 for "$12.34", 10
 * for "$12.3", a unit for "$12", and for a round figure ("about $12,000",
 * "$12.3k") its last nonzero place.
 */
export const amountsIn = (text: string) =>
  writtenAmounts(text).map(({ text, value, step }) => ({ text, value, step }));

/**
 * Every value a source's numbers could be, in hundredths: as an amount
 * is written, as whole units and as cents, and a longer decimal rounded,
 * so `"balance_cents": 1234500`, "12,345.00" and "12345" all hold
 * 12,345.00.
 */
export function sourceValues(texts: readonly string[]) {
  const values = new Set<number>();
  const add = (value: number) => {
    if (Number.isSafeInteger(value)) values.add(value);
  };
  for (const text of texts)
    for (const [token] of text.matchAll(/\d+(?:[.,:\u00a0\u202f ]\d+)*/gu)) {
      // A time ("18:30") is read as an answer could write it ("18.30").
      const as = hundredths(token.replace(/:/g, "."));
      if (as !== undefined) add(as);
      const digits = token.replace(/\D/g, "");
      add(Number(digits) * 100);
      add(Number(digits));
      for (const run of token.split(/[.,:\u00a0\u202f ]/u)) {
        add(Number(run) * 100);
        add(Number(run));
      }
      // A result with more decimals than an amount has: rounded as said.
      const dotted = /^\d+\.\d{3,}$/.test(token) ? Number(token) : undefined;
      if (dotted !== undefined) add(Math.round(dotted * 100));
    }
  return values;
}

/**
 * Whether the sources hold an amount: its value, or a sourced amount
 * rounded to the precision it is stated in ("about $12,000" for
 * $11,987.34).
 */
export function heldBy(sources: readonly string[]) {
  const held = sourceValues(sources);
  return ({ value, step }: { value: number; step: number }) =>
    held.has(value) ||
    (step > 1 && [...held].some((v) => Math.round(v / step) * step === value));
}

/**
 * The amounts an answer states that no source holds, as written, each
 * once. Zero is never one: "nothing to pay" needs no source.
 */
export function unsourcedAmounts(answer: string, sources: readonly string[]) {
  const held = heldBy(sources);
  return [
    ...new Set(
      amountsIn(answer)
        .filter((amount) => amount.value !== 0 && !held(amount))
        .map(({ text }) => text),
    ),
  ];
}

/** A currency's names in a language: one, many, and its hundredth. */
export type CurrencyNames = [one: string, many: string, cent: string];

/** The currencies a voice names, in each language. */
export const CURRENCY_NAMES: Record<Language, Record<string, CurrencyNames>> = {
  en: {
    USD: ["dollar", "dollars", "cents"],
    EUR: ["euro", "euros", "cents"],
    GBP: ["pound", "pounds", "pence"],
  },
  es: {
    USD: ["dólar", "dólares", "centavos"],
    EUR: ["euro", "euros", "céntimos"],
    GBP: ["libra", "libras", "peniques"],
  },
  ca: {
    USD: ["dòlar", "dòlars", "cèntims"],
    EUR: ["euro", "euros", "cèntims"],
    GBP: ["lliura", "lliures", "penics"],
  },
  fr: {
    USD: ["dollar", "dollars", "cents"],
    EUR: ["euro", "euros", "centimes"],
    GBP: ["livre", "livres", "pence"],
  },
};

const plain = (text: string) =>
  text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** A number followed by a currency's name, as a person says one. */
const NAMED = new RegExp(
  `${BEFORE}(${NUMBER})\\s?(?:${[
    ...new Set(
      Object.values(CURRENCY_NAMES).flatMap((names) =>
        Object.values(names).flatMap(([one, many]) => [
          plain(one),
          plain(many),
        ]),
      ),
    ),
  ].join("|")})\\b`,
  "gu",
);

/**
 * The money amounts a User's message names: every one an answer's would
 * be (`amountsIn`), and a number with a currency's name after it, as a
 * person writes it or a voice transcript does ("125 dólares", "125
 * euros"), in any of the four languages, with or without its accents.
 */
export function namedAmounts(text: string) {
  const found = amountsIn(text);
  for (const match of plain(text).matchAll(NAMED)) {
    const read = parsed(match[1]!);
    if (read)
      found.push({
        text: match[0],
        value: read.value,
        step: read.decimals === 2 ? 1 : read.decimals === 1 ? 10 : 100,
      });
  }
  return found;
}
