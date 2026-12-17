const MAX_TEXT = 16_000;
const MAX_CLAIMS = 256;
const MAX_TOKEN = 64;
const DECIMAL_DIGIT = /\p{Nd}/u;

function asciiDigit(digit: string): string {
  const code = digit.codePointAt(0)!;
  if (code <= 0x39) return digit;
  // Unicode Nd sets are ordered 0–9. Adjacent sets (e.g. mathematical
  // digits of different styles) form a run whose length is a multiple of 10.
  let start = code;
  while (DECIMAL_DIGIT.test(String.fromCodePoint(start - 1))) start--;
  return String((code - start) % 10);
}

const NUMBER =
  /(?:([+-])\p{Sc}?|\p{Sc}([+-])?)?([0-9]+(?:[.,٫][0-9]+)?|[.٫][0-9]+)/gu;
const ADJACENT_WORD = String.raw`(?:(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}])[\p{L}\p{M}_])`;
const WORD_BEFORE = new RegExp(`${ADJACENT_WORD}$`, "u");
const WORD_AFTER = new RegExp(`^${ADJACENT_WORD}`, "u");
const JOINER = String.raw`[\p{Pd}+±∓/⁄∕:：'’٬_×÷*^·]`;
const LEFTOVER_BEFORE = new RegExp(
  String.raw`(?:[0-9]\p{Zs}*(?:${JOINER}\p{Zs}*)?|[/⁄∕.,٫٬#])$`,
  "u",
);
const LEFTOVER_AFTER = new RegExp(
  String.raw`^(?:\p{Zs}*(?:${JOINER}\p{Zs}*)*\p{Sc}?[+-]?[0-9]|[.,٫٬]+[0-9]|[+±∓\p{Pd}])`,
  "u",
);

/** Read a decimal only if conversion does not change the written value. */
function decimal(raw: string, sign: string): number | null {
  const [whole = "", fraction = ""] = raw.split(/[.,٫]/u);
  if (/^0[0-9]/u.test(whole)) return null; // May be a zero-padded identifier.
  if (
    /[.,]/u.test(raw) &&
    /^[1-9][0-9]{0,2}$/u.test(whole) &&
    fraction.length === 3
  )
    return null; // Could be either a decimal or a grouped integer.
  const tail = fraction.replace(/0+$/u, "");
  const written = `${whole || "0"}${tail ? `.${tail}` : ""}`;
  const value = Number(written);
  if (!Number.isFinite(value) || value > Number.MAX_SAFE_INTEGER) return null;
  const shortest = value
    .toString()
    .replace(
      /^([1-9])(?:\.([0-9]+))?e-([0-9]+)$/u,
      (_, first: string, rest: string | undefined, places: string) =>
        `0.${"0".repeat(Number(places) - 1)}${first}${rest ?? ""}`,
    );
  if (shortest !== written) return null;
  return sign === "-" ? -value : value;
}

/**
 * Digit claims in order, or null when any cannot be read whole and safely.
 * This is a conservative notation check, not a locale or semantic parser.
 * Grouping, linked dates/times, attached Latin units or IDs, and other
 * compound forms can be refused. Percentages are checked as written (20%,
 * not 0.2); units, scale words, attribution, spelled-out numbers and bare
 * numeric IDs are not interpreted. A dotted pair that looks like a decimal
 * is read as one. Digit-bearing text, token size and claim count are bounded.
 */
export function numericClaims(text: string): number[] | null {
  if (!DECIMAL_DIGIT.test(text)) return /\p{N}/u.test(text) ? null : [];
  if (text.length > MAX_TEXT) return null;
  const normalized = text
    .replace(/\p{Nd}/gu, asciiDigit)
    .replace(/[−－﹣]/gu, "-")
    .replace(/[＋﹢]/gu, "+")
    .replace(/．/gu, ".")
    .replace(/[，﹐،]/gu, ",");
  // Don't partially read superscripts/fractions or digits split by controls.
  if (/(?![0-9])[\p{N}\p{Cf}]/u.test(normalized)) return null;

  const claims: number[] = [];
  for (const match of normalized.matchAll(NUMBER)) {
    const [token, signBefore, signAfter, raw] = match;
    const before = normalized.slice(0, match.index);
    const after = normalized.slice(match.index + token.length);
    const sign = signBefore ?? signAfter ?? "";
    if (
      !raw ||
      token.length > MAX_TOKEN ||
      claims.length === MAX_CLAIMS ||
      LEFTOVER_BEFORE.test(before) ||
      LEFTOVER_AFTER.test(after) ||
      WORD_BEFORE.test(before) ||
      WORD_AFTER.test(after) ||
      (sign !== "" && /[0-9][%％٪\p{Sc}]\p{Zs}*$/u.test(before)) ||
      /[+±∓\p{Pd}]\p{Zs}*\p{Sc}?\p{Zs}*$/u.test(before) ||
      (/\(\p{Zs}*\p{Sc}?\p{Zs}*$/u.test(before) &&
        /^\p{Zs}*\p{Sc}?\p{Zs}*\)/u.test(after) &&
        !sign)
    )
      return null;
    const value = decimal(raw, sign);
    if (value === null) return null;
    claims.push(value);
  }
  return claims.length ? claims : null;
}

/** Whether each written value occurs exactly in the caller's trusted numbers. */
export function supportedClaims(
  text: string,
  allowed: readonly number[],
): boolean {
  const claims = numericClaims(text);
  return (
    claims !== null &&
    claims.every((claim) =>
      allowed.some(
        (value) => Number.isFinite(value) && Object.is(claim, value),
      ),
    )
  );
}
