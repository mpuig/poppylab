/**
 * Words a model's answer puts inside quotation marks, and whether a source
 * of the turn holds them as written. The page shows a Company's words as
 * that Company's, in its own message (§10.1); an answer that quotes them
 * says they are its exact words. A quotation no source holds as written
 * (a translation, a reworded line, words added) loses its quotation
 * marks, and keeps every word: what is left reads as the agent's own
 * telling, which is what it is. Nothing is ever dropped.
 *
 * - A quotation is the text between an opening mark and its closing one,
 *   as the four languages and the models write them: “…”, «…», „…“ or
 *   „…”, and "…". Single marks are left alone: they are apostrophes as
 *   often as quotes ("don't"). A quotation never runs past a blank line,
 *   and nothing in code (`…`, a ``` block) is one.
 * - Who said the words can't be read reliably from the prose ("Lantern
 *   says", "según Lantern", "the note reads"), so every quotation is held
 *   to every source of the turn: the User's words, each tool's result, the
 *   turns and notes the model was sent. A quotation of the User, or of a
 *   Company's name for a thing, keeps its marks. What this can't tell is a
 *   source's exact words put in the mouth of the wrong one.
 * - Held means each part of it, between the ellipses that leave words
 *   out, appears in one source in order, compared without case, without
 *   markdown emphasis, with spaces and apostrophes folded, and without the
 *   punctuation at its ends.
 *
 * Plain data and no I/O.
 */

/** Each opening mark and the marks that close it. */
const CLOSES: Record<string, string> = {
  "“": "”",
  "„": "“”",
  "«": "»",
  '"': '"',
};

type Quotation = { open: number; close: number };

/**
 * The quotations of `text`, and whether it ends inside one, or inside
 * code: what follows may still close it.
 */
export function quotationsIn(text: string): {
  quotations: Quotation[];
  open: boolean;
} {
  const quotations: Quotation[] = [];
  for (let at = 0; at < text.length;) {
    if (text.startsWith("```", at)) {
      const end = text.indexOf("```", at + 3);
      if (end < 0) return { quotations, open: true };
      at = end + 3;
      continue;
    }
    const mark = text[at]!;
    if (mark === "`") {
      const end = text.indexOf("`", at + 1);
      if (end < 0) return { quotations, open: true };
      at = end + 1;
      continue;
    }
    const closes = CLOSES[mark];
    if (!closes) {
      at++;
      continue;
    }
    let close = at + 1;
    while (close < text.length && !closes.includes(text[close]!)) {
      if (text.startsWith("\n\n", close) || text[close] === "`") break;
      close++;
    }
    if (close >= text.length) return { quotations, open: true };
    if (closes.includes(text[close]!)) {
      quotations.push({ open: at, close });
      at = close + 1;
    } else at++; // A mark nothing closes before the paragraph ends.
  }
  return { quotations, open: false };
}

/** Text as it is compared: case, spaces, apostrophes and emphasis folded. */
const fold = (text: string) =>
  text
    .normalize("NFKC")
    .replace(/[’‘]/g, "'")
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
 * them: `quotes(text)` answers `text` with the marks taken off each
 * quotation none of them holds, and how many were.
 */
export function quoteCheck(sources: readonly string[]) {
  let folded: string[] = [];
  let count = -1;
  const known = () => {
    // Sources are added as the turn goes; only the new ones are folded.
    if (count !== sources.length) {
      folded = [
        ...folded,
        ...sources.slice(Math.max(count, 0)).map((s) => fold(textOf(s))),
      ];
      count = sources.length;
    }
    return folded;
  };
  return (text: string) => {
    const { quotations } = quotationsIn(text);
    const unheld = quotations.filter(
      ({ open, close }) => !held(text.slice(open + 1, close), known()),
    );
    if (!unheld.length) return { text, unquoted: 0 };
    let out = "";
    let from = 0;
    for (const { open, close } of unheld) {
      // The marks and the spaces they hold inside them (« Bonjour »).
      let inner = open + 1;
      while (inner < close && /[^\S\n]/.test(text[inner]!)) inner++;
      let end = close;
      while (end > inner && /[^\S\n]/.test(text[end - 1]!)) end--;
      out += text.slice(from, open) + text.slice(inner, end);
      from = close + 1;
    }
    return { text: out + text.slice(from), unquoted: unheld.length };
  };
}
