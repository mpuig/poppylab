/** Ordinary chat routed to no Company: a note, a greeting, a request to
 * forget, or a question about earlier messages. No Company tools. */
import { calculateTool } from "./calculate-tool";
import {
  answerLanguage,
  ownAnswer,
  readingOf,
  turnInstructions,
  type HeldTurn,
} from "./chat-turn";
import { forgetTool, keepForgotten, type Forgot } from "./forget-tool";
import { languageOf, localeOf } from "./language";
import { answerConversation } from "./model-conversation";
import { noAnswer } from "./no-answer";
import { boundHistory } from "./session-memory";
import { spokenText } from "./spoken";
import { recordOwnTurn } from "./transcript";
import type { Reply } from "./web";

export const OWN_TURN_NOTE =
  "Turn note: the user's message asks nothing of any company, so no company's tools are offered and nothing is sent to any company this turn. Answer it yourself, from the conversation; don't connect, suggest or ask about a company for it.";

export async function ownTurn(turn: HeldTurn): Promise<Reply> {
  const { scope, conversation: run } = turn;
  await readingOf(turn);
  scope.trace.push(
    "About no Company: the model answers with the agent's own tools · nothing is sent to any Company",
  );
  const forgot: Forgot = { done: false };
  const text = await answerConversation(turn, {
    prepare() {
      const forget = forgetTool(turn, forgot);
      return {
        instructions: turnInstructions(turn, OWN_TURN_NOTE),
        tools: {
          calculate: calculateTool(),
          ...(forget ? { forget_earlier: forget } : {}),
        },
      };
    },
    unanswered: () => noAnswer(languageOf(run), []),
  });
  const spokenIn = answerLanguage(turn);
  recordOwnTurn(run, undefined, turn.asked, text, {
    context: scope.context,
    typed: turn.typed,
    spokenIn: spokenIn ?? null,
  });
  boundHistory(run);
  keepForgotten(turn, forgot);
  return ownAnswer(turn, text, [], {
    spoken: spokenText(text, spokenIn, localeOf(run)),
  });
}
