/**
 * Words a model's answer puts inside quotation marks, and whether a source
 * of the turn holds them as written. The page shows a Company's words as
 * that Company's, in its own message (§10.1); an answer that quotes them
 * says they are its exact words. A quotation no source holds as written
 * (a translation, a reworded line, words added) loses its quotation
 * marks, and keeps every word: what is left reads as the agent's own
 * telling, which is what it is. Nothing is ever dropped.
 *
 * - A quotation is the text between an opening mark and the mark that
 *   closes it, as the four languages and the models write them: “…”,
 *   «…», „…“ or „…”, and "…". Single marks are left alone: they are
 *   apostrophes as often as quotes ("don't").
 * - Curly marks and guillemets nest: “Use code “SAVE10” at checkout.” is
 *   one quotation inside another. A quotation never runs past a blank
 *   line. Marks a paragraph leaves unpaired make the quotations around
 *   them ambiguous, and those keep all their marks: marks only ever go
 *   in pairs, so an even number never becomes odd.
 * - A straight mark pairs with the next one on the same line, and one
 *   right after a digit opens nothing (27" screens). A pair before a
 *   colon ("key":), or after a pair and a colon (: "value"), is code.
 * - Nothing in code is a quotation: `…` within a paragraph, a ``` block
 *   to the fence that closes it, or text in braces or brackets that reads
 *   as JSON or as keys and values ({"k": "v"}). A backtick or a brace
 *   nothing closes before its paragraph ends is a character like any
 *   other.
 * - Who said the words can't be read reliably from the prose ("Lantern
 *   says", "según Lantern", "the note reads"), so every quotation is held
 *   to every source of the turn: the User's words, each tool's result, the
 *   turns and notes the model was sent. A quotation of the User, or of a
 *   Company's name for a thing, keeps its marks. What this can't tell is a
 *   source's exact words put in the mouth of the wrong one.
 * - Held means each part of it, between the ellipses that leave words
 *   out, appears in one source in order, compared without case, without
 *   quotation marks or markdown emphasis, with spaces and apostrophes
 *   folded, and without the punctuation at its ends.
 *
 * For an answer as it is written, `settled` says how much of the text
 * nothing that follows can change: up to an opening mark, a backtick or
 * a brace whose paragraph (or, for a straight mark, line) hasn't ended.
 * What is settled is decided as it would be in the whole answer.
 *
 * Plain data and no I/O.
 */

type Quotation = { open: number; close: number };

/** Closing marks for each opening one; “ also closes „. */
const CLOSES: Record<string, string> = { "“": "”", "„": "“”", "«": "»" };
const CLOSING = "”“»";
const SPACE = /[^\S\n]/;

/** Where the bracket at `at` closes, before `end`, or -1. */
function closing(text: string, at: number, end: number) {
  const open = text[at]!;
  const close = open === "{" ? "}" : "]";
  let depth = 0;
  for (let i = at; i < end; i++) {
    if (text[i] === "\n" && text[i + 1] === "\n") return -1;
    if (text[i] === open) depth++;
    else if (text[i] === close && --depth === 0) return i;
  }
  return -1;
}
/** Whether bracketed text reads as code: JSON, or keys and values. */
const isCode = (span: string) => {
  if (span.startsWith("{") && /"[^"\n]*"\s*:/.test(span)) return true;
  try {
    const parsed: unknown = JSON.parse(span);
    return !!parsed && typeof parsed === "object";
  } catch {
    return false;
  }
};

/**
 * The quotations of `text` whose pairing nothing after them can change,
 * and how far the text is settled. With `final`, the text is all there.
 */
export function quotationsIn(
  text: string,
  final = true,
): { quotations: Quotation[]; settled: number } {
  const quotations: Quotation[] = [];
  let settled = text.length;
  const hold = (at: number) => {
    if (at < settled) settled = at;
  };
  // A backtick or two at the end may still become a fence.
  if (!final) {
    const end = /`{1,2}$/.exec(text);
    if (end) hold(end.index);
  }
  /** One paragraph, from `start` to `end`; `done` when nothing follows in it. */
  const paragraph = (start: number, end: number, done: boolean) => {
    const stack: number[] = [];
    let group: Quotation[] = [];
    let straight = -1;
    let line = start;
    const stop = (at: number) => {
      hold(Math.min(at, stack[0] ?? at, straight >= 0 ? straight : at));
    };
    for (let i = start; i < end; i++) {
      const ch = text[i]!;
      if (ch === "\n") {
        // A straight mark nothing closed on its line opened nothing.
        straight = -1;
        line = i + 1;
        continue;
      }
      if (ch === "`") {
        const close = text.indexOf("`", i + 1);
        if (close >= 0 && close < end) {
          i = close;
          continue;
        }
        if (!done) return stop(i);
        continue;
      }
      if (ch === "{" || ch === "[") {
        const close = closing(text, i, end);
        if (close < 0) {
          if (!done) return stop(i);
          continue;
        }
        if (isCode(text.slice(i, close + 1))) i = close;
        continue;
      }
      const top = stack.at(-1);
      if (ch === "“" && top !== undefined && text[top] === "„") {
        // Closes „ below; handled with the other closing marks.
      } else if (CLOSES[ch]) {
        stack.push(i);
        continue;
      }
      if (CLOSING.includes(ch)) {
        // A closing mark with nothing open of its kind is left alone.
        if (top === undefined || !CLOSES[text[top]!]!.includes(ch)) continue;
        stack.pop();
        group.push({ open: top, close: i });
        if (!stack.length) {
          quotations.push(...group);
          group = [];
        }
        continue;
      }
      if (ch !== '"') continue;
      if (straight < 0) {
        if (!/\d/.test(text[i - 1] ?? "")) straight = i;
        continue;
      }
      const open = straight;
      straight = -1;
      // What follows the pair on its line: a colon makes it a key.
      let next = i + 1;
      while (next < end && SPACE.test(text[next]!)) next++;
      if (next >= end && !done) {
        straight = open;
        return stop(open);
      }
      const key = text[next] === ":";
      const value = /"[^\S\n]*:[^\S\n]*$/.test(text.slice(line, open));
      if (!key && !value) quotations.push({ open, close: i });
    }
    // Unpaired marks: the quotations around them are ambiguous, and keep
    // their marks; in a paragraph still being written, they wait.
    if (!done) stop(end);
    void group;
  };
  /** Prose from `start` to `end`, paragraph by paragraph. */
  const prose = (start: number, end: number, done: boolean) => {
    const blank = /\n[^\S\n]*\n/g;
    blank.lastIndex = start;
    let from = start;
    for (let gap = blank.exec(text); gap && gap.index < end;) {
      paragraph(from, gap.index, true);
      from = gap.index + gap[0].length;
      gap = blank.exec(text);
    }
    paragraph(from, end, done);
  };
  // Fenced code, to the fence that closes it or to the end, is skipped.
  for (let at = 0; ;) {
    const fence = text.indexOf("```", at);
    if (fence < 0) {
      prose(at, text.length, final);
      break;
    }
    prose(at, fence, true);
    const close = text.indexOf("```", fence + 3);
    if (close < 0) break;
    at = close + 3;
  }
  quotations.sort((a, b) => a.open - b.open);
  return { quotations, settled };
}

/** Text as it is compared: case, marks, spaces, apostrophes and emphasis folded. */
const fold = (text: string) =>
  text
    .normalize("NFKC")
    .replace(/[’‘]/g, "'")
    .replace(/[“”„«»"]/g, " ")
    .replace(/\*\*|__/g, "")
    .replace(/\s+/g, " ")
    .toLocaleLowerCase();
/** The punctuation and spaces at a quoted part's ends. */
const ENDS = /^[\s.,;:!?¡¿()[\]'"\-–—]+|[\s.,;:!?¡¿()[\]'"\-–—]+$/g;

/** A source as text: a tool's result is read as its strings. */
function textOf(source: string): string {
  const trimmed = source.trim();
  if (!/^[[{"]/.test(trimmed)) return source;
  try {
    const strings: string[] = [];
    const walk = (value: unknown) => {
      if (typeof value === "string") strings.push(value);
      else if (Array.isArray(value)) value.forEach(walk);
      else if (value && typeof value === "object")
        Object.values(value).forEach(walk);
    };
    walk(JSON.parse(trimmed));
    // A quotation never runs from one string into the next.
    return strings.join("\u0000");
  } catch {
    return source;
  }
}

/** Whether one source holds the words of a quotation, as written. */
function held(words: string, sources: readonly string[]) {
  const parts = fold(words)
    .split(/\.{3}|\[\.{3}\]/)
    .map((part) => part.replace(ENDS, ""))
    .filter(Boolean);
  if (!parts.length) return true;
  return sources.some((source) => {
    let from = 0;
    for (const part of parts) {
      const at = source.indexOf(part, from);
      if (at < 0) return false;
      from = at + part.length;
    }
    return true;
  });
}

/**
 * The sources of a turn, folded once for every quotation checked against
 * them. `quotes(text, final)` answers how far `text` is settled, the
 * settled text from any point with the marks taken off each quotation no
 * source holds (`from`), and, with `final`, the whole text so and how
 * many quotations lost their marks.
 */
export function quoteCheck(sources: readonly string[]) {
  let folded: string[] = [];
  let count = 0;
  const known = () => {
    // Sources are added as the turn goes; only the new ones are folded.
    if (count !== sources.length) {
      folded = [...folded, ...sources.slice(count).map((s) => fold(textOf(s)))];
      count = sources.length;
    }
    return folded;
  };
  return (text: string, final = true) => {
    const { quotations, settled } = quotationsIn(text, final);
    const gone = new Set<number>();
    let unquoted = 0;
    for (const { open, close } of quotations) {
      if (close >= settled || held(text.slice(open + 1, close), known()))
        continue;
      unquoted++;
      // The marks and the spaces they hold inside them (« Bonjour »).
      gone.add(open).add(close);
      for (let i = open + 1; i < close && SPACE.test(text[i]!); i++)
        gone.add(i);
      for (let i = close - 1; i > open && SPACE.test(text[i]!); i--)
        gone.add(i);
    }
    const from = (start: number, end = settled) => {
      let out = "";
      for (let i = start; i < end; i++) if (!gone.has(i)) out += text[i];
      return out;
    };
    return { text: from(0), settled, unquoted, from };
  };
}
