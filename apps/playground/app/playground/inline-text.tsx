import { Fragment, type ReactNode } from "react";

/**
 * The model's own text with Markdown bold, inline code, and safe `https://`
 * links (`[label](https://...)` or bare `https://...`). Built from React
 * elements, never HTML, so the text can't inject markup. Company content
 * doesn't go through this: it's shown verbatim.
 */
const INLINE_TOKEN =
  /(\[[^\]\n]+\]\(https:\/\/[^\s)]+\)|https:\/\/[^\s<>"'`]+|\*\*[^\s*](?:[^*\n]*[^\s*])?\*\*|`[^`\n]+`)/g;

function safeHttpsUrl(raw: string): string | null {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "https:" ? parsed.href : null;
  } catch {
    return null;
  }
}

export function inlineText(text: string): ReactNode[] {
  return text.split(INLINE_TOKEN).map((part, i) => {
    if (part.length > 4 && part.startsWith("**") && part.endsWith("**")) {
      return <strong key={i}>{part.slice(2, -2)}</strong>;
    }
    if (part.length > 2 && part.startsWith("`") && part.endsWith("`")) {
      return <code key={i}>{part.slice(1, -1)}</code>;
    }
    const mdLink = /^\[([^\]\n]+)\]\((https:\/\/[^\s)]+)\)$/.exec(part);
    if (mdLink) {
      const href = safeHttpsUrl(mdLink[2]!);
      if (href) {
        return (
          <a key={i} href={href} target="_blank" rel="noopener noreferrer">
            {mdLink[1]}
          </a>
        );
      }
    }
    if (part.startsWith("https://")) {
      const trimmed = part.replace(/[.,;:!?)]+$/, "");
      const trailing = part.slice(trimmed.length);
      const href = safeHttpsUrl(trimmed);
      if (href) {
        return (
          <Fragment key={i}>
            <a href={href} target="_blank" rel="noopener noreferrer">
              {trimmed}
            </a>
            {trailing}
          </Fragment>
        );
      }
    }
    return <Fragment key={i}>{part}</Fragment>;
  });
}
