export async function checkJev(
  endpoint: "turn-end" | "verify-approval",
  key: string,
  body: Record<string, string>,
  signal: AbortSignal,
): Promise<Record<string, unknown> | null> {
  try {
    const res = await fetch(`/api/jev/${endpoint}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(key.trim() ? { "x-typesafe-api-key": key.trim() } : {}),
      },
      body: JSON.stringify(body),
      signal,
    });
    if (!res.ok) return null;
    const data: unknown = await res.json();
    return data && typeof data === "object"
      ? (data as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export async function checkJevTurnEnd(
  key: string,
  text: string,
  signal: AbortSignal,
): Promise<number | undefined> {
  // Realtime's finalized transcription event does not report a turn locale.
  const result = await checkJev("turn-end", key, { text }, signal);
  return result?.enabled === true &&
    typeof result.complete === "number" &&
    Number.isFinite(result.complete) &&
    result.complete >= 0 &&
    result.complete <= 1
    ? result.complete
    : undefined;
}
