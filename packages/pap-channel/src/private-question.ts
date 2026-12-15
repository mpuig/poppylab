import type { ChannelWork } from "./lifecycle.ts";

/** Internal pilot, not a PAP wire type. The authenticated host binds the port
 * to one service, project and recipient. Neither a model nor an inbox item
 * supplies the destination, actor or callback. */
type QuestionPort = {
  current(): boolean;
  read(signal: AbortSignal): Promise<unknown>;
  /** Host must reauthorize and compare the exact pending question atomically. */
  answer(
    expected: PrivateQuestion,
    choice: string,
    signal: AbortSignal,
  ): Promise<"accepted" | "stale">;
};

type PrivateQuestion = Readonly<{
  questionId: string;
  conversationId: string;
  createdAtIso: string;
  question: string;
  options: readonly string[];
}>;

function pending(raw: unknown): PrivateQuestion | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return;
  const row = raw as Record<string, unknown>;
  const { questionId, conversationId, createdAtIso, question, options } = row;
  if (
    row.status !== "pending" ||
    row.confirmation !== false ||
    "sharedSessionId" in row ||
    row.answer !== null ||
    row.answeredAtIso !== null ||
    typeof questionId !== "string" ||
    !questionId ||
    questionId.length > 256 ||
    typeof conversationId !== "string" ||
    !conversationId ||
    conversationId.length > 256 ||
    typeof createdAtIso !== "string" ||
    createdAtIso.length > 64 ||
    !Number.isFinite(Date.parse(createdAtIso)) ||
    typeof question !== "string" ||
    !question.trim() ||
    question.length > 2000 ||
    !Array.isArray(options) ||
    options.length < 2 ||
    options.length > 12 ||
    !Array.from(options).every(
      (v) => typeof v === "string" && v.trim() && v.length <= 256,
    ) ||
    new Set(options).size !== options.length
  )
    return;
  return Object.freeze({
    questionId,
    conversationId,
    createdAtIso,
    question,
    options: Object.freeze([...options]),
  });
}

/** Read one user-private question. Render text as untrusted data; only a
 * deliberate selection on this card may call choose. Never resend after a
 * lost acknowledgement. A fresh delivery requires a new authorized read. */
export async function privateQuestion(
  session: ChannelWork,
  port: QuestionPort,
) {
  const current = () => session.isCurrent() && port.current();
  if (!current()) return;
  const card = pending(await port.read(session.signal));
  if (!card || !current()) return;
  let consumed = false;
  return {
    card,
    async choose(index: number): Promise<"accepted" | "stale" | "unknown"> {
      if (
        consumed ||
        !current() ||
        !Number.isInteger(index) ||
        index < 0 ||
        index >= card.options.length
      )
        return "stale";
      consumed = true;
      const latest = pending(await port.read(session.signal));
      if (
        !current() ||
        !latest ||
        JSON.stringify(card) !== JSON.stringify(latest)
      )
        return "stale";
      try {
        const result = await port.answer(
          card,
          card.options[index]!,
          session.signal,
        );
        if (!current()) return "unknown";
        return result === "accepted" || result === "stale" ? result : "unknown";
      } catch {
        return "unknown";
      }
    },
  };
}
