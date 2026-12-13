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
