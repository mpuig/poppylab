/**
 * The check of a model's answer for amounts no source holds
 * (`unsourcedAmounts`), and what follows from it, for a turn at one
 * Company or several:
 *
 * - An answer that states one is asked for once more, inside the same
 *   model call, after the turn's messages and tool results, with a short
 *   instruction of the agent's to work it out with `calculate` and quote
 *   its result, and only `calculate` to call (`runModel`'s `recheck`).
 *   Once a turn, and never after a tool that changed something ran (a
 *   proposal, a decline, a recorded outcome, a Company connected, an
 *   access asked for): the answer about that is not to be asked again.
 * - An answer that still states one, after that or with no retry, is
 *   answered with the agent's own line that it couldn't work out a figure
 *   reliably, followed by the answer's sentences that state no amount
 *   without a source. The least bad of what code can do without reading
 *   the prose for its meaning: a wrong figure is never shown, and what
 *   the answer said from its sources is kept. What is left is a sentence
 *   that draws on the dropped figure without stating it ("so you can
 *   afford it"), which the agent's line before it puts in doubt.
 *
 * The sources are what the turn holds: the User's words, every tool's
 * result this turn (`calculate`'s and the agent's own tools' among
 * them), the turns and the context the model was sent.
 */
import { unsourcedAmounts } from "./amounts";
import { keyOf } from "./chat-decisions";
import type { Language } from "./language";
import { say } from "./lines";
import type { Run } from "./runtime";
import { sentenceSplitter, sentencesOf } from "./sentences";

/** The agent's own tools that change something when they run. */
const CHANGING = new Set([
  "connect_company",
  "record_outcome",
  "decline_proposal",
  "ask_user_for_access",
]);

/** What the model is asked once more with, in the agent's own words. */
export const RECHECK = (amounts: readonly string[]) =>
  `(The agent's check, not the user's words: your answer states ${amounts.join(", ")}, which no message, tool result or calculation of this turn holds. Work out every amount you derive with calculate and quote its result, then answer the user again in full, in the same language.)`;

/** The operations of a conversation and their states, as a key. */
const operationsNow = (run: Run) =>
  run.connections
    .flatMap((c) =>
      Object.values(c.operations ?? {}).map(
        (op) => `${keyOf(c, op)} ${op.state}`,
      ),
    )
    .sort()
    .join("|");

/**
 * The check for one model turn. `sources` takes what the turn holds as it
 * is known; `tools` wraps the turn's tools so each result is a source and
 * a changing one is known; `recheck` is for `runModel`; `final` gives the
 * answer the User gets.
 */
export function amountCheck(run: Run, trace: string[], words: string[]) {
  const sources = [...words];
  const before = operationsNow(run);
  let changedBy = false;
  // The answer's stream stopped at an amount with no source.
  let stopped = false;
  return {
    sources,
    tools<T extends { execute: (...args: never[]) => Promise<unknown> }>(
      tools: Record<string, T>,
    ): Record<string, T> {
      return Object.fromEntries(
        Object.entries(tools).map(([name, tool]) => [
          name,
          {
            ...tool,
            execute: async (...args: never[]) => {
              if (CHANGING.has(name)) changedBy = true;
              const output = await tool.execute(...args);
              sources.push(JSON.stringify(output) ?? "");
              return output;
            },
          },
        ]),
      );
    },
    /**
     * The model's answer as it is written, to `send` a sentence at a time,
     * each checked first against the sources known by then: a sentence
     * with an amount none holds stops the stream of this answer, so no
     * delta ever carries it, and nothing after it is sent either. The
     * answer then goes on as one that isn't streamed (asked once more,
     * or the agent's line), and the client gets it whole at the end.
     */
    streamed(send: (sentence: string) => void) {
      const splitter = sentenceSplitter();
      const pass = (sentences: readonly string[]) => {
        for (const sentence of sentences) {
          if (stopped) return;
          if (unsourcedAmounts(sentence, sources).length) {
            stopped = true;
            trace.push(
              "Checked the answer's amounts as it was written: one with no source · stopped streaming it",
            );
            return;
          }
          send(sentence);
        }
      };
      return {
        push: (piece: string) => {
          if (!stopped) pass(splitter.push(piece));
        },
        end: () => {
          if (!stopped) pass(splitter.end());
        },
      };
    },
    recheck(answer: string) {
      const missing = unsourcedAmounts(answer, sources);
      if (!missing.length) return undefined;
      // Whatever follows, this answer is no longer the one streamed.
      stopped = true;
      if (changedBy || operationsNow(run) !== before) {
        trace.push(
          `Checked the answer's amounts: ${missing.length} with no source in this turn · not asked again after a change`,
        );
        return undefined;
      }
      trace.push(
        `Checked the answer's amounts: ${missing.length} with no source in this turn · asked the model once more to work ${missing.length > 1 ? "them" : "it"} out with calculate`,
      );
      return { instruction: RECHECK(missing), tools: ["calculate"] };
    },
    final(answer: string, language: Language) {
      const missing = unsourcedAmounts(answer, sources);
      if (!missing.length) return answer;
      trace.push(
        `Checked the answer's amounts: ${missing.length} still with no source · answered without ${missing.length > 1 ? "them" : "it"}`,
      );
      // Each sentence, and each line, with its spaces: joined, the answer.
      const pieces = sentencesOf(answer);
      const keep = pieces.map(
        (piece) => !missing.some((amount) => piece.includes(amount)),
      );
      // A lead-in ("What's left:") with nothing kept after it, to the end
      // of its paragraph, leads into nothing.
      for (let i = pieces.length - 1; i >= 0; i--) {
        if (!keep[i] || !/:\s*$/.test(pieces[i]!)) continue;
        const after: number[] = [];
        for (let j = i + 1; j < pieces.length; j++) {
          after.push(j);
          if (pieces[j]!.trim() && /\n\s*\n\s*$/.test(pieces[j]!)) break;
        }
        if (!after.some((j) => keep[j] && pieces[j]!.trim())) keep[i] = false;
      }
      const kept = pieces
        .filter((_, i) => keep[i])
        .join("")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
      const line = say(language, "figureUnsure", { count: missing.length });
      return kept ? `${line}\n\n${kept}` : line;
    },
  };
}
