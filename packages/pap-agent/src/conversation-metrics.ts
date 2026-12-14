/** Closed vocabulary shared by the runtime and the offline report. No free-form labels. */
export const conversationMetrics = [
  "system_one.company",
  "system_one.none",
  "system_one.defer",
  "system_one.unavailable",
  "system_one.timeout",
  "system_two.answer",
  "system_two.answer_error",
  "system_two.question",
  "system_two.question_error",
  "system_two.summary",
  "system_two.summary_error",
  "tool.success",
  "tool.error",
  "recovery.continue",
  "recovery.answer",
  "recovery.recheck",
  "recovery.empty",
  "recovery.tool_timeout",
  "recovery.stream_fallback",
  "turn.success",
  "turn.refused",
  "turn.error",
  "first_text.delta",
  "first_text.final",
  "stream.cancelled",
  "storage.busy",
  "storage.guard_changed",
  "storage.read_conflict",
  "storage.save_conflict",
  "storage.reset_conflict",
  "storage.merge",
  "storage.cas_retry",
  "storage.failed",
  "storage.too_large",
  "operation.checkpoint",
  "operation.outcome_unsaved",
  "operation.blocked",
  "operation.authority_full",
  "operation.reservation_recovered",
  "operation.uncertain",
  "operation.retry",
  "operation.retry_unresolved",
  "operation.retry_confirmed",
  "operation.retry_refused",
  "operation.retry_superseded",
  "operation.settled_done",
  "operation.settled_not_done",
] as const;
export type ConversationMetric = (typeof conversationMetrics)[number];
export type ConversationObservation = Readonly<{
  schema: "poppy.conversation.v1";
  metric: ConversationMetric;
  /** Inclusive upper bound. The last bucket saturates at two minutes. */
  ms?: number;
}>;
export type ConversationObserver = (sample: ConversationObservation) => void;

export const latencyBuckets = [
  0, 1, 2, 5, 10, 20, 30, 50, 75, 100, 125, 150, 175, 200, 250, 300, 350, 400,
  450, 500, 600, 700, 800, 900, 1000, 1100, 1200, 1300, 1400, 1500, 1600, 1800,
  2000, 2250, 2500, 2750, 3000, 3500, 4000, 4500, 5000, 6000, 7500, 10000,
  15000, 20000, 30000, 45000, 60000, 90000, 120000,
] as const;
export function latencyBucket(ms: number): number {
  return latencyBuckets.find((limit) => ms <= limit) ?? 120000;
}
