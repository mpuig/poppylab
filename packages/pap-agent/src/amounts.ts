/**
 * Money amounts in a model's answer, and whether each comes from a
 * source the turn holds: the User's words, a tool's result this turn
 * (`calculate`'s among them), the turns the model was sent, or the
 * agent's notes. A model that subtracts in its head is right most of the
 * time: 12,345.00 − 183.78 came out as 12,164.22 in one real run. The
 * prompt and `calculate` offer it the exact sum; this checks the answer.
 *
 * - An amount is a number with a currency sign or code beside it
 *   ("$12.50", "12,50 €", "USD 1,234", "12,50 $ US"), or a number with two decimals
 *   ("12.164,22"), in the formats the four languages write: 1,234.56,
 *   1.234,56 and 1 234,56. A separator followed by one or two digits at
 *   the end is the decimal one; one followed by three is a thousands one.
 *   Every amount is compared in hundredths of its unit.
 * - Dates, times, percentages and plain counts are left alone: no
 *   currency and no two decimals, or a number run into another by a
 *   colon, a slash or a further separator ("12.05.2026", "18:30").
 * - A source's amounts are its typed numbers (a tool result's JSON, read
 *   as units or as cents), its strings that are a number, the amounts it
 *   writes, and the User's bare numbers (`sourceValues`). Never digits
 *   inside a date, a time, an ID, a revision or an address: read every
 *   way, they held invented amounts ("$56.00" from an `expires_at`
 *   minute of 56). A typed number may still be read as units or as
 *   cents: that leniency is over what it means, never over which digits
 *   are one.
 *
 * Plain data and no I/O.
 */
import type { Language } from "./language";

/**
 * Currency signs, and three capital letters a currency code could be. The
 * dollar sign with "US" beside it, as French and other languages write the
 * US dollar ("12,50 $ US", "US$ 12.50", "$US12.50"), is one sign: a
 * format, like a code, so it is read whole and stands for USD. Structural
 * only: "US" written right beside a dollar sign is read as part of it even
 * where it names the country, a trade-off kept for a rule with no words.
 */
const SIGN = String.raw`(?:(?<!\p{L})US\$|\$\s?US(?!\p{L})|[$€£¥₹])`;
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

/** Whether three capitals are a currency's code ("USD"), not a word. */
export const isCurrencyCode = (code: string) => CODES.has(code);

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
    const inside = /^(?:US\$|\$\s?US|[$€£¥₹]|[A-Z]{3})\s?[-−]/u.test(written);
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
  writtenAmounts(text).map(({ text, value, step, currency }) => ({
    text,
    value,
    step,
    ...(currency ? { currency } : {}),
  }));

/** An amount as `heldBy` compares it: a bare one has no currency. */
type Stated = { value: number; step: number; currency?: string };

/**
 * A JSON key whose number or digits name a thing or a moment, not an
 * amount: an ID, a revision, a reference, a code, a time or a date.
 */
const NOT_AMOUNT_KEY =
  /(?:^|_)(?:id|ids|revision|rev|reference|ref|code|key|token|number|version|at|time|timestamp|date|expires|created|updated|changed|offered|seq|index|port)$/i;
/** A key whose number is in hundredths of its unit. */
const CENTS_KEY = /(?:cents|minor)$/i;
/** A time of day in text: what an answer may write as "18.30". */
const TIME = /(?<![\d.,:])([01]?\d|2[0-3]):([0-5]\d)(?![\d:])/g;

/**
 * The amounts a turn's sources hold, in hundredths, read strictly:
 *
 * - A source that is JSON (a tool's result) gives its typed numbers, a
 *   string that is a number and nothing else (`calculate`'s "12161.22"),
 *   and the amounts its other strings write (`writtenAmounts`: "USD
 *   55.00", "12.345,00 \u20ac"). A number is read as its unit, and a whole
 *   one as hundredths too, or as hundredths alone under a key in cents
 *   (`balance_cents`); a longer decimal rounded as an amount says it.
 *   Never one under a key that names an ID, a revision, a code, a time
 *   or a date (`order_id`, `revision`, `expires_at`).
 * - Any other source (a note, the turns the model was sent) gives the
 *   amounts it writes, a number with a currency's name among them ("100
 *   dollars", `namedAmounts`).
 * - Digits inside a date, a time, an ID, a revision or an address are
 *   never an amount: "56" from an `expires_at` minute holds no "$56.00".
 *   A time of day holds only a bare amount that writes it ("18.30", in
 *   `times`), never one with a currency.
 */
export function sourceValues(texts: readonly string[]) {
  const values = new Set<number>();
  const times = new Set<number>();
  const add = (value: number) => {
    if (Number.isSafeInteger(value)) values.add(value);
  };
  const number = (value: number, cents: boolean) => {
    if (!Number.isFinite(value)) return;
    const size = Math.abs(value);
    if (cents) return add(Math.round(size));
    add(Math.round(size * 100));
    if (Number.isInteger(size)) add(size);
  };
  const text = (source: string) => {
    // An address's digits are a path or a query, never an amount.
    const written = source.replace(/\b(?:https?:\/\/|www\.)\S+/gi, " ");
    for (const amount of namedAmounts(written)) add(amount.value);
    for (const [, hour, minute] of written.matchAll(TIME))
      times.add(Number(hour) * 100 + Number(minute));
  };
  const walk = (value: unknown, key: string, depth: number): void => {
    if (depth > 32 || NOT_AMOUNT_KEY.test(key)) return;
    if (typeof value === "number") number(value, CENTS_KEY.test(key));
    else if (typeof value === "string") {
      const trimmed = value.trim();
      if (/^-?\d+(?:\.\d+)?$/.test(trimmed))
        number(Number(trimmed), CENTS_KEY.test(key));
      else if (!json(trimmed, key, depth)) text(value);
    } else if (Array.isArray(value))
      for (const item of value) walk(item, key, depth + 1);
    else if (value && typeof value === "object")
      for (const [k, v] of Object.entries(value)) walk(v, k, depth + 1);
  };
  /** Text that is JSON, walked; false for any other. */
  const json = (written: string, key: string, depth: number) => {
    if (!/^[[{"]/.test(written)) return false;
    try {
      walk(JSON.parse(written), key, depth + 1);
      return true;
    } catch {
      return false;
    }
  };
  for (const source of texts) {
    const trimmed = source.trim();
    if (!json(trimmed, "", 0)) text(source);
  }
  return { values, times };
}

/**
 * The amounts the User's own words hold: those they write, and the
 * numbers they say bare ("how much is left after 125?"), never digits
 * run into a date, a time or another number.
 */
function saidValues(words: readonly string[]) {
  const values = new Set<number>();
  for (const said of words) {
    for (const amount of namedAmounts(said)) values.add(amount.value);
    for (const [token] of said.matchAll(
      /(?<![\d.,:/\-\p{L}_])\d+(?:[.,]\d+)?(?![\d:/\-\p{L}_]|[.,]\d)/gu,
    )) {
      const value = hundredths(token);
      if (value !== undefined) values.add(value);
    }
  }
  return values;
}

/**
 * Whether the sources, and the User's own words (`said`), hold an
 * amount: its value, or a sourced amount rounded to the precision it is
 * stated in ("about $12,000" for $11,987.34).
 */
export function heldBy(
  sources: readonly string[],
  said: readonly string[] = [],
) {
  const { values, times } = sourceValues(sources);
  for (const value of saidValues(said)) values.add(value);
  return ({ value, step, currency }: Stated) =>
    values.has(value) ||
    (!currency && times.has(value)) ||
    (step > 1 &&
      [...values].some((v) => Math.round(v / step) * step === value));
}

/**
 * The amounts an answer states that no source holds, as written, each
 * once. Zero is never one: "nothing to pay" needs no source. `said` are
 * the User's own words, whose bare numbers count too.
 */
export function unsourcedAmounts(
  answer: string,
  sources: readonly string[],
  said: readonly string[] = [],
) {
  const held = heldBy(sources, said);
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

/**
 * For speech only: a legacy match may be part of a number in a notation
 * that the amount check does not read. Do not pronounce that fragment.
 */
export function wholeWrittenAmount(
  text: string,
  { index, end, text: written }: WrittenAmount,
) {
  const before = text.slice(0, index);
  const after = text.slice(end);
  return (
    !/[\p{L}\p{N}]$/u.test(before) &&
    (!/^\d/.test(written) || !/\p{N}[.,٫٬'’\p{Zs}]$/u.test(before)) &&
    !/^(?:\p{N}|[.,٫٬'’\p{Zs}]\p{N})/u.test(after)
  );
}
