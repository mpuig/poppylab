/** A save error alone says nothing about whether the Company was called. */
export function confirmedPreDispatch(data: {
  code?: unknown;
  dispatchState?: unknown;
  operationState?: unknown;
}) {
  return (
    data.dispatchState === "not_dispatched" &&
    (data.operationState === undefined || data.operationState === "proposed") &&
    (data.code === "conversation_not_saved" ||
      data.code === "conversation_too_large" ||
      data.code === "conversation_save_conflict")
  );
}

export function decisionRetryAt(response: Response): number | undefined {
  if (response.status !== 429) return;
  const retryAfter = response.headers.get("Retry-After")?.trim();
  if (!retryAfter) return;
  const deadline = /^\d+$/.test(retryAfter)
    ? Date.now() + Number(retryAfter) * 1000
    : Date.parse(retryAfter);
  if (Number.isSafeInteger(deadline)) return deadline;
}
