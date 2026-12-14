import { activeAgentRuntime } from "./runtime-snapshot";
import {
  conversationMetrics,
  latencyBucket,
  type ConversationMetric,
  type ConversationObserver,
} from "./conversation-metrics";

const allowed = new Set(conversationMetrics);

export function hasAnswerText(body: unknown) {
  return (
    !!body &&
    typeof body === "object" &&
    "text" in body &&
    typeof body.text === "string" &&
    body.text.trim().length > 0
  );
}

export function observe(metric: ConversationMetric, started?: number): void {
  emit(activeAgentRuntime()?.observe, metric, started);
}

/** Stream cancellation may be initiated outside the request's async scope. */
export function requestObserver(): typeof observe {
  const sink = activeAgentRuntime()?.observe;
  return (metric, started) => emit(sink, metric, started);
}

/** Never wait for an exporter or let its failure change a turn. */
function emit(
  sink: ConversationObserver | undefined,
  metric: ConversationMetric,
  started?: number,
): void {
  if (!sink || !allowed.has(metric)) return;
  try {
    const result: unknown = sink({
      schema: "poppy.conversation.v1",
      metric,
      ...(started === undefined
        ? {}
        : { ms: latencyBucket(performance.now() - started) }),
    });
    if (result) void Promise.resolve(result).catch(() => undefined);
  } catch {
    // A broken exporter must not affect storage, consent or model calls.
  }
}
