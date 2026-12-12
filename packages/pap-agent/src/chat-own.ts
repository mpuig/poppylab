/**
 * A turn about no Company: the User's message asks nothing of any of the
 * conversation's Companies (`Routed`'s `none`). It is about the
 * conversation itself or the User's own words: a greeting or thanks, a
 * note to keep in mind ("my restaurant budget is 300 a month"), what Iris
 * remembers, a request to forget what was said.
 *
 * The model answers it, from the conversation's turns, with Iris's own
 * tools only (`calculate`, `forget_earlier`): no Company's tool is offered,
 * no Company is asked anything, none is connected (there is no
 * `connect_company`) and the User isn't asked which Company it is for.
 * The answer is Iris's own, from no Company, kept with the accounts whose
 * words the turns it was sent could hold, as any model turn's.
 */
import { runModel } from "@poppy-lab/llm-adapters/server";
import { agentName } from "./agent";
import { amountCheck } from "./amount-check";
import { calculateTool } from "./calculate-tool";
import {
  answerLanguage,
  ownAnswer,
  readingOf,
  VOICE_STYLE_NOTE,
  type HeldTurn,
} from "./chat-turn";
import { forgetTool, keepForgotten, type Forgot } from "./forget-tool";
import { modelProvider } from "./free-model";
import { languageNote, languageOf } from "./language";
import { noAnswer } from "./no-answer";
import { boundHistory, watched, withMemory } from "./session-memory";
import { spokenText } from "./spoken";
import { recordOwnTurn } from "./transcript";
import type { Reply } from "./web";

/** What the model is told of such a turn, after its instructions. */
export const OWN_TURN_NOTE =
  "Turn note: the user's message asks nothing of any company, so no company's tools are offered and nothing is sent to any company this turn. Answer it yourself, from the conversation; don't connect, suggest or ask about a company for it.";

/** The turn, answered by the model with Iris's own tools only. */
export async function ownTurn(turn: HeldTurn): Promise<Reply> {
  const { scope, conversation: run } = turn;
  // The reading's language, for the note and the stream, before any word.
  await readingOf(turn);
  scope.stage = "provider";
  scope.trace.push(
    "About no Company: the model answers with the agent's own tools · nothing is sent to any Company",
  );
  if (scope.did.before) turn.stream?.line(scope.did.before);
  // Every amount the answer states has to come from what the turn holds.
  const check = amountCheck(
    run,
    scope.trace,
    [turn.message, turn.asked, turn.typed ?? ""],
    turn.asked,
  );
  check.sources.push(scope.did.before ?? "");
  const ran = { any: false };
  let wrote = false;
  const stream = turn.stream;
  const checked = stream ? check.streamed((s) => stream.text(s)) : undefined;
  const onText = checked
    ? (piece: string) => {
        wrote = true;
        checked.push(piece);
      }
    : undefined;
  const forgot: Forgot = { done: false };
  const answer = await withMemory(
    turn,
    scope.trace,
    (context) => {
      scope.context = context;
      const told = [
        OWN_TURN_NOTE,
        turn.voice ? VOICE_STYLE_NOTE : undefined,
        languageNote(turn.reading?.language),
      ]
        .filter(Boolean)
        .join("\n\n");
      check.sources.push(told, ...context.map(({ content }) => content));
      const forget = forgetTool(turn, forgot);
      return runModel(
        modelProvider(turn.provider),
        [
          ...context.map(({ role, content }) => ({ role, content })),
          { role: "user", content: turn.asked },
        ],
        check.tools(
          watched(
            {
              calculate: calculateTool(),
              ...(forget ? { forget_earlier: forget } : {}),
            },
            ran,
          ),
        ),
        {
          ...turn.modelConfig,
          name: agentName(),
          onText,
          unanswered: () => noAnswer(languageOf(run), []),
          recheck: (said) => check.recheck(said),
          context: told,
        },
      );
    },
    () => !ran.any && !wrote,
  );
  checked?.end();
  const text = check.final(answer, languageOf(run));
  // Said in the language the answer is in, and kept with it.
  const spokenIn = answerLanguage(turn);
  const spoken = spokenText(text, spokenIn);
  recordOwnTurn(run, undefined, turn.asked, text, {
    context: scope.context,
    typed: turn.typed,
    spokenIn: spokenIn ?? null,
  });
  boundHistory(run);
  keepForgotten(turn, forgot);
  return ownAnswer(turn, text, [], { spoken });
}
