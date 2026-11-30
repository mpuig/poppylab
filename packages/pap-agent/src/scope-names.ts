/**
 * A Company's scope identifiers ("transfers:request", "fdx:TRANSACTIONS")
 * are protocol words, not the User's: a model's answer that shows one,
 * set apart in backticks or in parentheses by itself ("falta el permiso
 * para solicitar transferencias (`transfers:request`)"), loses it, in the
 * stream and in the answer alike, and so in what is read aloud. No
 * Company publishes a short readable form of a scope (its description is
 * a sentence or more), so the identifier is taken out, never replaced.
 *
 * Only an identifier one of the conversation's Companies lists counts,
 * and only where it stands alone: in backticks of its own, or in
 * parentheses that hold nothing else (several, with commas or "and"
 * between them, too). Other code spans, and a scope's name in a sentence's
 * own words, are left as written.
 *
 * Plain data and no I/O.
 */
import type { Run } from "./runtime";

/** The scope identifiers the conversation's Companies list. */
export function listedScopes(run: Pick<Run, "connections">): string[] {
  const scopes = new Set<string>();
  for (const connection of run.connections) {
    const company = connection.company;
    for (const scope of Object.keys(company?.document.auth?.scopes ?? {}))
      scopes.add(scope);
    for (const scope of company?.profile?.scopes ?? []) scopes.add(scope);
  }
  return [...scopes];
}

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** What joins two identifiers in one pair of parentheses. */
const JOIN = String.raw`\s*(?:,|/|;|\band\b|\bor\b|\by\b|\bo\b|\bi\b|\bet\b|\bou\b)\s*`;

/**
 * The text without the listed scope identifiers that stand alone in it,
 * with the space before each one taken too.
 */
export function withoutScopes(text: string, scopes: readonly string[]) {
  if (!scopes.length || !text) return text;
  const names = [...scopes]
    .sort((a, b) => b.length - a.length)
    .map(escaped)
    .join("|");
  // One identifier, bare or in backticks of its own.
  const one = `(?:\`(?:${names})\`|(?:${names}))`;
  const inParentheses = new RegExp(
    String.raw`[^\S\n]*\(\s*${one}(?:${JOIN}${one})*\s*\)`,
    "g",
  );
  const inBackticks = new RegExp(
    String.raw`(^|[^\S\n]*)(?<!\`)\`(?:${names})\`(?!\`)([^\S\n]*)`,
    "gm",
  );
  return text
    .replace(inParentheses, "")
    .replace(inBackticks, (_match, before: string, after: string) =>
      // Between two words, one space stays; at a line's start, none.
      before && after ? " " : "",
    );
}

/**
 * The same, for an answer sent as it is written: `send` gets each part
 * once nothing after it can make an identifier of it, that is, once its
 * parentheses and backticks have closed or its line has ended.
 */
export function scopeStream(
  send: (text: string) => void,
  scopes: readonly string[],
) {
  let held = "";
  /** How much of `held` is settled: no parenthesis or backtick open. */
  const settled = () => {
    let depth = 0;
    let tick = false;
    let last = 0;
    for (let i = 0; i < held.length; i++) {
      const c = held[i]!;
      if (c === "\n") {
        depth = 0;
        tick = false;
      } else if (c === "`") tick = !tick;
      else if (!tick && c === "(") depth++;
      else if (!tick && c === ")" && depth > 0) depth--;
      // Up to a space with nothing open: the space waits with what
      // follows, which may take it.
      if (!depth && !tick && /\s/.test(held[i + 1] ?? "")) last = i + 1;
    }
    // All of it, when nothing is open at its end: what follows starts
    // anew, and takes out what it holds by itself.
    return !depth && !tick ? held.length : last;
  };
  return {
    push(piece: string) {
      if (!scopes.length) return send(piece);
      held += piece;
      const at = settled();
      if (!at) return;
      const out = withoutScopes(held.slice(0, at), scopes);
      held = held.slice(at);
      if (out) send(out);
    },
    end() {
      if (!held) return;
      const out = withoutScopes(held, scopes);
      held = "";
      if (out) send(out);
    },
  };
}
