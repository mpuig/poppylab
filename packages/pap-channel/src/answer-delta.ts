export type AnswerDelta = {
  message: string;
  index: number;
  text: string;
  own?: boolean;
  spoken?: string;
};

export function isAnswerDelta(value: unknown): value is AnswerDelta {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const delta = value as Record<string, unknown>;
  return (
    (delta.type === undefined || delta.type === "message.delta") &&
    typeof delta.message === "string" &&
    !!delta.message.trim() &&
    typeof delta.index === "number" &&
    Number.isSafeInteger(delta.index) &&
    delta.index >= 0 &&
    typeof delta.text === "string" &&
    (delta.own === undefined || typeof delta.own === "boolean") &&
    (delta.spoken === undefined || typeof delta.spoken === "string")
  );
}

/** One instance per stream. Never advance on a gap, replay or role change. */
export function deltaSequence() {
  const messages = new Map<string, { index: number; own: boolean }>();
  return (event: AnswerDelta) => {
    const previous = messages.get(event.message);
    if (
      event.index !== (previous ? previous.index + 1 : 0) ||
      (previous && previous.own !== !!event.own)
    )
      return false;
    messages.set(event.message, { index: event.index, own: !!event.own });
    return true;
  };
}
