/** Streaming sentence boundaries; pieces retain the original text and spaces. */
import { writtenAmounts } from "./amounts";
import { localeHint, supportsLocale } from "./locale";

/** A sentence longer than this can be cut at a clause or word boundary. */
export const LONGEST = 220;

/** Words whose stop ends no sentence. */
const ABBREVIATIONS =
  /(?:^|[\s(])(?:e\.g|i\.e|vs|approx|incl|Mr|Mrs|Ms|Dr|St)\.$/;
const STOP = /[.!?…。！？؟۔]+["'”’)\]»›」』】）》〕］]*/gu;
const NO_SPACE_STOP = /[。！？؟۔]/u;
const UNSPACED =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;

/** A presentation boundary must not separate digits from their group or currency. */
function withinAmount(before: string, after: string) {
  return (
    (/\p{Nd}$/u.test(before) &&
      /^(?:\p{Nd}|\p{Sc}|US\$|[A-Z]{3}\b)/u.test(after)) ||
    (/(?:\p{Sc}|\b[A-Z]{3}|\$ ?US)$/u.test(before) &&
      /^[-−]?\p{Nd}/u.test(after))
  );
}

/** The last whitespace boundary before `upTo` that does not split an amount. */
export function lastSpace(text: string, upTo = text.length) {
  const amounts = writtenAmounts(text);
  let last = -1;
  for (const { index } of text.slice(0, upTo).matchAll(/[^\S\r\n]+/g)) {
    if (index === 0) continue;
    if (amounts.some((amount) => amount.index < index && index < amount.end))
      continue;
    if (!withinAmount(text.slice(0, index), text.slice(index).trimStart()))
      last = index;
  }
  return last;
}

/** Intl may be absent or have no data for the requested locale. */
function segmenter(
  locale: string | undefined,
  granularity: "word" | "grapheme",
) {
  const tag = localeHint(locale);
  if (!Intl.Segmenter) return undefined;
  const supported = tag && supportsLocale(Intl.Segmenter, tag) ? tag : "en";
  return new Intl.Segmenter(supported, { granularity });
}

/** Last complete word boundary usable for presentation, including unspaced scripts. */
function lastWordBoundary(text: string, upTo: number, locale?: string) {
  let best = lastSpace(text, upTo);
  if (!UNSPACED.test(text)) return best;
  for (const { index, isWordLike } of segmenter(locale, "word")?.segment(
    text,
  ) ?? []) {
    if (index > upTo) break;
    // Only add boundaries between unspaced words, never inside mixed numbers or IDs.
    const left = /.$/su.exec(text.slice(0, index))?.[0] ?? "";
    if (
      isWordLike &&
      index > best &&
      UNSPACED.test(left) &&
      UNSPACED.test(/^./su.exec(text.slice(index))?.[0] ?? "")
    )
      best = index;
  }
  return best;
}

/** A hard speech limit for unbreakable text; prefer dropping a number to saying half. */
export function speechCut(text: string, upTo: number, locale?: string) {
  const word = lastWordBoundary(text, upTo, locale);
  if (word > 0) return word;
  const graphemes = segmenter(locale, "grapheme")?.segment(text);
  const at = graphemes
    ? (graphemes.containing(upTo)?.index ?? text.length)
    : // At least keep surrogate pairs together when Intl.Segmenter is absent.
      /[\uDC00-\uDFFF]/.test(text[upTo] ?? "")
      ? upTo - 1
      : upTo;
  // Recognize a numeric span for boundaries only, without interpreting its value.
  for (const { index, 0: number } of text.matchAll(
    /[-−+]?\p{Nd}+(?:[.,:/’'٫٬\p{Zs}−-]\p{Nd}+)*/gu,
  )) {
    if (index >= at) break;
    if (at < index + number.length) return 0;
  }
  return withinAmount(
    text.slice(0, at).trimEnd(),
    text.slice(at).trimStart(),
  ) || writtenAmounts(text).some(({ index, end }) => index < at && at < end)
    ? 0
    : at;
}

/** `at`, past the spaces and line ends after it. */
function spaced(text: string, at: number) {
  while (at < text.length && /\s/.test(text[at]!)) at++;
  return at;
}

/** Where the first sentence ends, or -1 when it may go on. */
function end(
  text: string,
  locale: string | undefined,
  longest: number,
  final: boolean,
): number {
  // Leading space belongs to the sentence after it.
  const start = text.length - text.trimStart().length;
  if (text.startsWith("```", start)) {
    const close = text.indexOf("```", start + 3);
    if (close < 0) return -1;
    const line = text.indexOf("\n", close);
    return line < 0 ? -1 : line + 1;
  }
  const line = text.indexOf("\n", start);
  const limit = start + longest;
  let natural = line;
  STOP.lastIndex = start;
  for (let stop = STOP.exec(text); stop; stop = STOP.exec(text)) {
    const at = stop.index + stop[0].length;
    if (line >= 0 && line < at) break;
    const next = text[at];
    // A stop at the end may still gain punctuation or closing quotes.
    if (
      next === undefined ||
      (at + 1 === text.length && /[\uD800-\uDBFF]/.test(next))
    )
      break;
    if (!/\s/u.test(next) && !NO_SPACE_STOP.test(stop[0])) continue;
    if (
      /\p{Nd}$/u.test(text.slice(start, stop.index)) &&
      /^\p{Nd}/u.test(text.slice(at))
    )
      continue;
    const before = text.slice(start, at);
    if (/^\d+[.)]$/.test(before) || ABBREVIATIONS.test(before)) continue;
    natural = at;
    break;
  }
  if (natural >= 0 && natural <= limit) return spaced(text, natural);
  // Fixed lookahead: later chunks cannot change the choice of a word break.
  // It must include the currency code or digit just past a candidate space.
  if (text.length >= limit + 8) {
    const head = text.slice(0, limit);
    const clause = Math.max(
      ...[", ", "; ", ": ", "، ", "؛ "].map((mark) => {
        const at = head.lastIndexOf(mark);
        return at < 0 ? -1 : at + mark.length - 1;
      }),
      head.lastIndexOf(" — ") + 2,
    );
    if (clause > start + longest / 3) return spaced(text, clause);
    const word = lastWordBoundary(
      text.slice(start, limit + 8),
      longest,
      locale,
    );
    if (word > 0) return spaced(text, start + word);
  }
  // An unbreakable token is kept whole, even past the soft limit.
  if (natural >= 0 && (final || text.length >= limit + 8))
    return spaced(text, natural);
  return -1;
}

/** A splitter that only emits a stop once what follows confirms the boundary. */
export function sentenceSplitter(locale?: string, longest = LONGEST) {
  let pending = "";
  const take = (final: boolean) => {
    const done: string[] = [];
    for (;;) {
      const at = end(pending, locale, longest, final);
      if (at < 0) break;
      done.push(pending.slice(0, at));
      pending = pending.slice(at);
    }
    if (final && pending.trim()) done.push(pending);
    if (final) pending = "";
    return done;
  };
  return {
    push(text: string) {
      pending += text;
      return take(false);
    },
    end() {
      return take(true);
    },
  };
}

/** A whole text's sentences, as a splitter answers them. */
export function sentencesOf(text: string, locale?: string, longest = LONGEST) {
  const splitter = sentenceSplitter(locale, longest);
  return [...splitter.push(text), ...splitter.end()];
}
