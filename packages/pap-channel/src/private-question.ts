import { abortable } from "./cancellation.ts";
import type { ChannelWork } from "./lifecycle.ts";

/** Internal pilot, not a PAP wire type. The authenticated host binds the port
 * to one service, project and recipient. Neither a model nor an inbox item
 * supplies the destination, actor or callback. */
export type QuestionPort = {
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

export function privateProjection(raw: unknown) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return;
  const row = raw as Record<string, unknown>;
  const { questionId, conversationId, createdAtIso, question, options } = row;
  if (
    row.confirmation !== false ||
    "sharedSessionId" in row ||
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
    new Set(
      options.map((label: string) =>
        label.normalize().trim().replace(/\s+/gu, " "),
      ),
    ).size !== options.length
  )
    return;
  const card: PrivateQuestion = Object.freeze({
    questionId,
    conversationId,
    createdAtIso,
    question,
    options: Object.freeze([...options]),
  });
  if (
    row.status === "pending" &&
    row.answer === null &&
    row.answeredAtIso === null
  )
    return { card, answer: null, answeredAtIso: null };
  if (
    row.status === "answered" &&
    typeof row.answer === "string" &&
    card.options.includes(row.answer) &&
    typeof row.answeredAtIso === "string" &&
    row.answeredAtIso.length <= 64 &&
    Number.isFinite(Date.parse(row.answeredAtIso))
  )
    return { card, answer: row.answer, answeredAtIso: row.answeredAtIso };
}

function pending(raw: unknown) {
  const view = privateProjection(raw);
  return view?.answer === null ? view.card : undefined;
}

/** Read one user-private question. Render text as untrusted data; only a
 * deliberate selection on this card may call choose. Never resend after a
 * lost acknowledgement. A fresh delivery requires a new authorized read. */
export async function privateQuestion(
  session: ChannelWork,
  port: QuestionPort,
  initialRead = session.signal,
  generation = session.signal,
) {
  const current = () => {
    try {
      return session.isCurrent() && port.current();
    } catch {
      return false;
    }
  };
  // Refresh cancels preflight, not an already dispatched reply or its evidence.
  const io = <T>(
    task: (signal: AbortSignal) => Promise<T>,
    lifecycle = session.signal,
  ) => {
    const signal = AbortSignal.any([
      session.signal,
      lifecycle,
      AbortSignal.timeout(10_000),
    ]);
    return abortable(signal, () => {
      if (!current()) throw Error("Binding lost");
      return task(signal);
    });
  };
  if (!current()) return;
  const card = pending(await port.read(initialRead));
  if (!card || !current()) return;
  let consumed = false;
  let uncertain: string | undefined;
  return {
    card,
    // Evidence about the current record, not proof that this client won a
    // race or that the task performed any subsequent action. Never resend.
    async readback(): Promise<"matching" | "different" | "unresolved"> {
      if (!uncertain || !current()) return "unresolved";
      try {
        const view = privateProjection(await io((signal) => port.read(signal)));
        if (
          !current() ||
          !view?.answer ||
          JSON.stringify(view.card) !== JSON.stringify(card)
        )
          return "unresolved";
        return view.answer === uncertain ? "matching" : "different";
      } catch {
        return "unresolved";
      }
    },
    async choose(
      index: number,
    ): Promise<"accepted" | "stale" | "unavailable" | "unknown"> {
      if (
        consumed ||
        generation.aborted ||
        !current() ||
        !Number.isInteger(index) ||
        index < 0 ||
        index >= card.options.length
      )
        return "stale";
      consumed = true;
      let latest;
      try {
        latest = pending(await io((signal) => port.read(signal), generation));
      } catch {
        // The port was never asked to send anything. Require a fresh card.
        return generation.aborted || !current() ? "stale" : "unavailable";
      }
      if (
        generation.aborted ||
        !current() ||
        !latest ||
        JSON.stringify(card) !== JSON.stringify(latest)
      )
        return "stale";
      const choice = card.options[index]!;
      let dispatched = false;
      try {
        const result = await io((signal) => {
          generation.throwIfAborted();
          dispatched = true;
          return port.answer(card, choice, signal);
        });
        if (!current()) return "unknown";
        if (result === "accepted" || result === "stale") return result;
      } catch {
        // Failure after dispatch does not establish non-delivery.
      }
      if (!dispatched) return "stale";
      uncertain = choice;
      return "unknown";
    },
  };
}
