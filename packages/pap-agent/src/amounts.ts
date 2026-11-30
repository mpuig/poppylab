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

/** Currency signs, and three capital letters a currency code could be. */
const SIGN = String.raw`[$€£¥₹]`;
const CODE = String.raw`\b[A-Z]{3}\b`;
/** Digits with thousands separators, or without, and up to two decimals. */
const GROUPED = String.raw`\d{1,3}(?:[.,\u00a0\u202f ]\d{3})+(?:[.,]\d{1,2})?`;
const PLAIN = String.raw`\d+(?:[.,]\d{1,2})?`;
const NUMBER = `(?:${GROUPED}|${PLAIN})`;
/** A number with exactly two decimals and nothing beside it. */
const BARE = String.raw`(?:\d{1,3}(?:[.,\u00a0\u202f ]\d{3})+|\d+)[.,]\d{2}`;
/** Not run into another number (a date, a time, a version), nor an hour. */
const BEFORE = String.raw`(?<![\d.,:/])`;
const AFTER = String.raw`(?![\d%]|[.,:/]\d|\s?(?:h|hrs?|am|pm)\b)`;

const AMOUNT = new RegExp(
  [
    `(?:${SIGN}|${CODE})\\s?-?${BEFORE}(${NUMBER})${AFTER}`,
    `${BEFORE}(${NUMBER})${AFTER}\\s?(?:${SIGN}|${CODE})`,
    `${BEFORE}(${BARE})${AFTER}`,
  ].join("|"),
  "gu",
);

/** ISO 4217 codes this runtime knows, for what three capitals could be. */
const CODES: ReadonlySet<string> = (() => {
  try {
    return new Set(Intl.supportedValuesOf("currency"));
  } catch {
    return new Set(["USD", "EUR", "GBP", "JPY", "CHF", "CAD", "AUD", "MXN"]);
  }
})();

/** A number as an amount is written, in hundredths of its unit. */
export function hundredths(written: string): number | undefined {
  const text = written.replace(/[\u00a0\u202f ]/gu, "");
  const last = Math.max(text.lastIndexOf("."), text.lastIndexOf(","));
  const tail = last >= 0 ? text.slice(last + 1) : "";
  const decimal = last >= 0 && tail.length >= 1 && tail.length <= 2;
  const whole = (decimal ? text.slice(0, last) : text).replace(/[.,]/g, "");
  if (!/^\d+$/.test(whole) || (decimal && !/^\d+$/.test(tail)))
    return undefined;
  const value =
    Number(whole) * 100 + (decimal ? Number(tail.padEnd(2, "0")) : 0);
  return Number.isSafeInteger(value) ? value : undefined;
}

/** The money amounts an answer states: each as written, and its value. */
export function amountsIn(text: string) {
  const found: Array<{ text: string; value: number }> = [];
  for (const match of text.matchAll(AMOUNT)) {
    const number = match[1] ?? match[2] ?? match[3];
    if (number === undefined) continue;
    // Three capitals are a currency only when they are one ("ORD 12").
    const code = /[A-Z]{3}/u.exec(match[0])?.[0];
    if (code && !match[3] && !/[$€£¥₹]/u.test(match[0]) && !CODES.has(code))
      continue;
    const value = hundredths(number);
    if (value !== undefined) found.push({ text: match[0].trim(), value });
  }
  return found;
}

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
 * The amounts an answer states that no source holds, as written, each
 * once. Zero is never one: "nothing to pay" needs no source.
 */
export function unsourcedAmounts(answer: string, sources: readonly string[]) {
  const held = sourceValues(sources);
  return [
    ...new Set(
      amountsIn(answer)
        .filter(({ value }) => value !== 0 && !held.has(value))
        .map(({ text }) => text),
    ),
  ];
}
