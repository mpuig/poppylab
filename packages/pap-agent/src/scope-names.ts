/**
 * A Company's scope identifiers ("transfers:request", "fdx:TRANSACTIONS")
 * are protocol words, not the User's. A model's answer that shows one set
 * apart, where the sentence needs no word of it, loses it, in the stream
 * and in the answer alike, and so in what is read aloud:
 *
 * - a parenthetical that holds only identifiers, perhaps after a label
 *   ("(`transfers:request`)", "(scope: `x`, `y`)"), goes whole, with the
 *   space before it; or the space after it when it starts a line or
 *   follows a sentence's end, since a stream sent that sentence's space
 *   as it ended and nothing is ever taken back (so a line can end in a
 *   space no client shows or says);
 * - a list item that is only identifiers goes, line and all; one that
 *   starts with one as its label ("- `x`: see your balance") keeps the
 *   rest.
 *
 * Nothing else is touched: an identifier in running prose ("you need
 * `transfers:request`") is a word the sentence needs, and taking it out
 * would leave it broken; no Company publishes a short readable form to
 * put in its place (a scope's description is a sentence or more). The
 * prompt asks the model never to write them. Code fences are never
 * touched. Only the identifiers the conversation's Companies list count,
 * and only those shaped as one (`IDENTIFIER`): a Company that lists
 * "pending" or "USD 15.00" as a scope takes no word out of any answer.
 *
 * Plain data and no I/O.
 */
import type { Run } from "./runtime";

/**
 * What a scope identifier looks like, as Companies write them: a
 * lowercase namespace and a name after a colon, perhaps one more segment
 * ("orders:read", "fdx:ACCOUNT_BASIC", "poppy:browser-sign-in"), or a
 * lowercase name joined by underscores ("offline_access"). A plain word,
 * a phrase, a domain or an abbreviation ("pending", "USD 15.00",
 * "harborline.com", "e.g") is none.
 */
const IDENTIFIER =
  /^(?:[a-z][a-z0-9-]*:[A-Za-z0-9_-]+(?::[A-Za-z0-9_-]+)?|[a-z]+(?:_[a-z]+)+)$/;

/** The identifiers the conversation's Companies list, identifier-shaped. */
export function listedScopes(run: Pick<Run, "connections">): string[] {
  const scopes = new Set<string>();
  for (const connection of run.connections) {
    const company = connection.company;
    for (const scope of [
      ...Object.keys(company?.document.auth?.scopes ?? {}),
      ...(company?.profile?.scopes ?? []),
    ])
      if (scope.length <= 64 && IDENTIFIER.test(scope)) scopes.add(scope);
  }
  return [...scopes];
}

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The patterns for one set of identifiers. */
function patterns(scopes: readonly string[]) {
  const names = [...scopes]
    .sort((a, b) => b.length - a.length)
    .map(escaped)
    .join("|");
  const space = "[^\\S\\n]*";
  // One identifier, bare or in backticks of its own, whole.
  const one = `(?:\`(?:${names})\`|(?<![\\w:.\`-])(?:${names})(?![\\w:.\`-]))`;
  // Several, with commas, semicolons or slashes between them.
  const join = `${space}[,;/]${space}`;
  const list = `${one}(?:${join}${one})*`;
  // A label before them: "scope:", "permiso:".
  const label = `(?:[\\p{L}][\\p{L}\\p{M}' -]{0,24}:${space})?`;
  return {
    parenthetical: new RegExp(
      `(${space})\\(${space}${label}${list}${space}\\)(${space})`,
      "gu",
    ),
    item: new RegExp(
      `^(${space}(?:[-*+•]|\\d{1,3}[.)])[^\\S\\n]+)${list}${space}(?:[.,;:]?${space}$|(?:[:—–]|-(?=\\s))${space}(?=\\S))`,
      "u",
    ),
  };
}

/** Text that ends a sentence, as what comes before a space. */
const ENDS = /[.!?…:;]$/;

/** A fence line: three backticks or tildes, opening or closing a block. */
const FENCE = /^[^\S\n]*(?:```|~~~)/;

/**
 * The text without the identifiers that stand alone in it. With
 * `partial`, the text is the start of an answer still being written: its
 * last line isn't complete, so it is never dropped.
 */
export function withoutScopes(
  text: string,
  scopes: readonly string[],
  partial = false,
) {
  if (!scopes.length || !text) return text;
  const { parenthetical, item } = patterns(scopes);
  const lines = text.split("\n");
  const kept: string[] = [];
  let fenced = false;
  let dropped = false;
  lines.forEach((line, i) => {
    const complete = !partial || i < lines.length - 1;
    if (FENCE.test(line)) {
      fenced = !fenced;
      kept.push(line);
      return;
    }
    if (fenced) {
      kept.push(line);
      return;
    }
    // A blank line after one dropped between blank lines goes too.
    if (dropped && !line.trim() && complete && !kept.at(-1)?.trim()) {
      dropped = false;
      return;
    }
    dropped = false;
    let out = line;
    const label = item.exec(out);
    if (label) {
      const rest = out.slice(label[0].length);
      // Only identifiers: the item goes, once its line is complete.
      if (!rest.trim()) {
        if (complete) {
          dropped = kept.length > 0;
          return;
        }
      } else out = label[1] + rest;
    }
    out = out.replace(
      parenthetical,
      (
        match: string,
        before: string,
        after: string,
        at: number,
        all: string,
      ) => {
        // At a line's start, or after a sentence's end, the space after it
        // goes; else the one before, so "permiso (`x`)." is "permiso.".
        if (at === 0) return "";
        // After a sentence's end, its space stays, wherever the line goes
        // on: a stream sent it the moment the sentence ended.
        if (before && ENDS.test(all.slice(0, at))) return before;
        if (!all.slice(at + match.length).trim()) return "";
        return after ? " " : "";
      },
    );
    // A line that held only identifiers goes too.
    if (!out.trim() && line.trim() && complete) {
      dropped = kept.length > 0;
      return;
    }
    kept.push(out);
  });
  return kept.join("\n");
}

/**
 * Text without the space at its end that what follows could still take:
 * all of it but a space after a sentence's end, on the same line.
 */
const held = (text: string) =>
  text.replace(/\s+$/, (space, at: number) =>
    !space.includes("\n") && /[.!?…]$/.test(text.slice(0, at)) ? space : "",
  );

/**
 * The same, for an answer sent as it is written: `send` gets what nothing
 * after it can change, so that what it got, joined, is always the start
 * of the answer's text once that is whole. A line that may be a list
 * item or a fence waits for its end; within any other, the words up to
 * the last word's end with no parenthesis open go, and any space after
 * them waits with what follows.
 */
export function scopeStream(
  send: (text: string) => void,
  scopes: readonly string[],
) {
  let raw = "";
  let sent = "";
  /** How much of `raw` nothing that follows can change. */
  const settled = () => {
    const start = raw.lastIndexOf("\n") + 1;
    const line = raw.slice(start);
    // A list item or a fence is read as a whole line.
    if (/^[^\S\n]*(?:[-*+•`~]|\d)/.test(line)) return start;
    let depth = 0;
    let last = start;
    for (let i = start; i < raw.length; i++) {
      const c = raw[i]!;
      if (c === "(") depth++;
      else if (c === ")" && depth > 0) depth--;
      // Up to a word's end with nothing open: what follows may take the
      // space after it, never the word.
      if (!depth && !/\s/.test(c) && /\s|^$/.test(raw[i + 1] ?? ""))
        last = i + 1;
    }
    // The space after a sentence's end goes too: what follows never takes
    // it (`withoutScopes`), and a sentence goes out the moment it ends.
    if (!depth && last === raw.trimEnd().length && /[.!?…][^\S\n]+$/.test(raw))
      return raw.length;
    return last;
  };
  const out = (text: string) => {
    if (!text.startsWith(sent) || text.length <= sent.length) return;
    send(text.slice(sent.length));
    sent = text;
  };
  return {
    push(piece: string) {
      if (!scopes.length) return send(piece);
      raw += piece;
      out(held(withoutScopes(raw.slice(0, settled()), scopes, true)));
    },
    end() {
      if (!scopes.length) return;
      out(withoutScopes(raw, scopes));
    },
  };
}
