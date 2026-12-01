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
 *   answered with its sentences that state no amount without a source,
 *   followed by the agent's own line that it couldn't work out a figure
 *   reliably. The least bad of what code can do without reading the
 *   prose for its meaning: a wrong figure is never shown, and what the
 *   answer said from its sources is kept. What is left is a sentence that
 *   draws on the dropped figure without stating it ("so you can afford
 *   it"), which the agent's line after it puts in doubt. The line comes
 *   last so that a client that heard those sentences as they were written
 *   hears only the line added.
 * - Whether an answer asked again left out a figure the User asked for,
 *   or one they never asked for, is a question of meaning, which code
 *   can't read in four languages: an answer that states the right figure
 *   now, or drops an aside nobody asked for, needs no line. So the
 *   question asks the model to mark, on a line of its own, a figure the
 *   User asked for that it still can't work out (`LEFT_OUT`), and the
 *   agent's same line follows the answer for that mark, in the User's
 *   language; the mark itself never reaches them.
 * - The User's message names an amount that no source of this turn holds
 *   besides their own words, and the answer states other amounts: it may
 *   offer those in place of the one named ("none of 125; the nearest is
 *   86.42"). It is asked once more, in the same bounds, with the agent's
 *   instruction to say the amount isn't there and offer no other in its
 *   place unless the User asked for one. Only asked, never dropped: the
 *   model judges, since "you have 12,345, enough for 125" answers the
 *   User, and the answer after that stands. An amount the User names is
 *   one an answer's would be, a number with a currency's name ("125
 *   dólares", `namedAmounts`), or a bare number of theirs ("125") that
 *   the answer states as an amount ("125,00 €").
 *
 * - A quotation in the answer that no source holds as written loses its
 *   quotation marks, in the stream and in the answer alike (`quotes.ts`):
 *   a Company's words are quoted exactly or told without quotes.
 * - A scope identifier a Company of the conversation lists, set apart in
 *   backticks or parentheses by itself, is taken out, in the stream and
 *   in the answer alike (`scope-names.ts`).
 *
 * The sources are what the turn holds: the User's words, every tool's
 * result this turn (`calculate`'s and the agent's own tools' among
 * them), the turns and the context the model was sent.
 */
import {
  amountsIn,
  heldBy,
  hundredths,
  namedAmounts,
  unsourcedAmounts,
} from "./amounts";
import { keyOf } from "./chat-decisions";
import type { Language } from "./language";
import { say } from "./lines";
import { quoteCheck } from "./quotes";
import type { Run } from "./runtime";
import { listedScopes, scopeStream, withoutScopes } from "./scope-names";
import { sentenceSplitter, sentencesOf } from "./sentences";

/** The agent's own tools that change something when they run. */
const CHANGING = new Set([
  "connect_company",
  "record_outcome",
  "decline_proposal",
  "ask_user_for_access",
]);

/**
 * The model's mark, on a line of its own, for a figure the User asked for
 * that it still couldn't work out: replaced by the agent's line.
 */
export const LEFT_OUT = "[[FIGURE_LEFT_OUT]]";

/** What the model is asked once more with, in the agent's own words. */
export const RECHECK = (amounts: readonly string[]) =>
  `(The agent's check, not the user's words: your answer states ${amounts.join(", ")}, which no message, tool result or calculation of this turn holds. Work out every amount you derive with calculate and quote its result, then answer the user again in full, in the same language. If a figure the user asked for still can't be worked out, leave it out and write ${LEFT_OUT} on a line of its own; never for a figure they didn't ask for.)`;

/** What the model is asked once more with, for an amount the User named. */
export const NAMED_MISSING =
  "(The agent's check, not the user's words: The user named an amount that nothing here holds. Say it isn't there; don't offer other amounts in its place unless the user asked for them. Then answer the user again in full, in the same language.)";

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

/** The nonzero money amounts a text states. */
const stated = (text: string) =>
  amountsIn(text).filter(({ value }) => value !== 0);

/**
 * The check for one model turn. `words` are the User's words this turn,
 * and `asked` the message of theirs the model answers. `sources` takes
 * what else the turn holds as it is known; `tools` wraps the turn's
 * tools so each result is a source and a changing one is known;
 * `recheck` is for `runModel`; `final` gives the answer the User gets.
 */
export function amountCheck(
  run: Run,
  trace: string[],
  words: readonly string[],
  asked = "",
) {
  const sources = [...words];
  const quotes = quoteCheck(sources);
  const scopes = listedScopes(run);
  const before = operationsNow(run);
  let changedBy = false;
  // The answer's stream stopped at an amount with no source.
  let stopped = false;
  // The model was asked once more this turn.
  let again = false;
  // The model was asked once more to work out amounts with no source.
  let askedToWork = false;
  const named = namedAmounts(asked).filter(({ value }) => value !== 0);
  // The User's bare numbers ("the one for 125"), in hundredths.
  const bare = new Set(
    [...asked.matchAll(/\d+(?:[.,]\d+)*/g)].flatMap(([token]) => {
      const value = hundredths(token);
      return value ? [value] : [];
    }),
  );
  /**
   * The amounts the User named that no source besides their own words
   * holds: those `named`, and their bare numbers `answer` states as
   * amounts.
   */
  const namedMissing = (answer: string) => {
    const amounts = [
      ...named,
      ...stated(answer).filter(({ value }) => bare.has(value)),
    ];
    if (!amounts.length) return [];
    const held = heldBy(sources.slice(words.length));
    return amounts.filter((amount) => !held(amount));
  };
  /** Whether `answer` states amounts besides one the User named that nothing holds. */
  const inPlace = (answer: string) => {
    const missing = namedMissing(answer);
    return (
      !!missing.length &&
      stated(answer).some(
        ({ value }) => !missing.some((m) => m.value === value),
      )
    );
  };
  /** The answer, amounts and quotations checked. */
  const checked = (written: string, language: Language) => {
    // The model's word that it left out a figure the User asked for,
    // which only an answer asked again to work one out can give.
    const marked = written.includes(LEFT_OUT);
    const left = askedToWork && marked;
    const { text: answer, unquoted } = quotes(
      marked
        ? written
            .replaceAll(LEFT_OUT, "\n")
            .replace(/[^\S\n]*\n[^\S\n]*\n\s*/g, "\n\n")
            .trim()
        : written,
    );
    if (unquoted)
      trace.push(
        `Checked the answer's quotations: ${unquoted} that no source holds as written · took off ${unquoted > 1 ? "their" : "its"} quotation marks`,
      );
    const missing = unsourcedAmounts(answer, sources, words);
    const line = (count: number) => say(language, "figureUnsure", { count });
    if (!missing.length) {
      if (!left) return answer;
      trace.push(
        "Checked the answer's amounts: the answer asked again left out a figure the user asked for · said so",
      );
      return answer ? `${answer}\n\n${line(1)}` : line(1);
    }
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
    // The line after what is kept: a client that heard the kept
    // sentences as they were written hears only the line added.
    const said = line(missing.length);
    return kept ? `${kept}\n\n${said}` : said;
  };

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
     * delta ever carries it, and nothing after it is sent either. So does
     * a sentence with any amount once the User named one that nothing
     * holds, since the answer may be asked again. The answer then goes on
     * as one that isn't streamed (asked once more, or the agent's line),
     * and the client gets it whole at the end.
     *
     * What follows an opening mark, a backtick or a brace waits until its
     * paragraph (a straight mark's line) settles it, and then goes with
     * the marks taken off a quotation no source holds (`quotes.ts`),
     * exactly as `final` takes them off the answer.
     */
    streamed(sendOut: (sentence: string) => void) {
      const scrubbed = scopeStream(sendOut, scopes);
      const send = scrubbed.push;
      const splitter = sentenceSplitter();
      let sent = "";
      // The sentences passed, and how much of them went out.
      let passed = "";
      let out = 0;
      const settle = (final: boolean) => {
        const seen = quotes(passed, final);
        if (seen.settled <= out) return;
        send(seen.from(out));
        out = seen.settled;
      };
      const pass = (sentences: readonly string[]) => {
        for (const sentence of sentences) {
          if (stopped) return;
          if (unsourcedAmounts(sentence, sources, words).length) {
            stopped = true;
            trace.push(
              "Checked the answer's amounts as it was written: one with no source · stopped streaming it",
            );
            return;
          }
          if (
            stated(sentence).length &&
            namedMissing(`${sent}${sentence}`).length
          ) {
            stopped = true;
            trace.push(
              "Checked the answer's amounts as it was written: the user named one no source holds · stopped streaming it",
            );
            return;
          }
          sent += sentence;
          passed += sentence;
          settle(false);
        }
      };
      return {
        push: (piece: string) => {
          if (stopped) return;
          pass(splitter.push(piece));
          // What passed before a stop goes out as it was checked.
          if (stopped) scrubbed.end();
        },
        end: () => {
          if (!stopped) pass(splitter.end());
          // Marks nothing closed stay, as in `final`.
          if (!stopped) settle(true);
          scrubbed.end();
        },
      };
    },
    recheck(answer: string) {
      // Once a turn: the answer after it stands, as `runModel` keeps it.
      if (again) return undefined;
      const missing = unsourcedAmounts(answer, sources, words);
      const substitutes = inPlace(answer);
      if (!missing.length && !substitutes) return undefined;
      // Whatever follows, this answer is no longer the one streamed.
      stopped = true;
      const found = [
        ...(missing.length
          ? [`${missing.length} with no source in this turn`]
          : []),
        ...(substitutes
          ? ["the user named one no source holds, and it states others"]
          : []),
      ].join("; ");
      if (changedBy || operationsNow(run) !== before) {
        trace.push(
          `Checked the answer's amounts: ${found} · not asked again after a change`,
        );
        return undefined;
      }
      const asks = [
        ...(missing.length
          ? [`to work ${missing.length > 1 ? "them" : "it"} out with calculate`]
          : []),
        ...(substitutes ? ["to say the one named isn't there"] : []),
      ];
      trace.push(
        `Checked the answer's amounts: ${found} · asked the model once more ${asks.join(" and ")}`,
      );
      again = true;
      if (missing.length) askedToWork = true;
      return {
        instruction: [
          ...(missing.length ? [RECHECK(missing)] : []),
          ...(substitutes ? [NAMED_MISSING] : []),
        ].join("\n\n"),
        tools: missing.length ? ["calculate"] : [],
      };
    },
    /**
     * The answer the User gets: amounts and quotations checked, then the
     * scope identifiers that stand alone taken out, in the stream's order.
     */
    final(written: string, language: Language) {
      return withoutScopes(checked(written, language), scopes);
    },
  };
}
