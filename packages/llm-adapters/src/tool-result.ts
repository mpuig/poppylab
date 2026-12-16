const TOOL_RESULT_BYTES = 16_000;
const encoder = new TextEncoder();
const OMITTED = "Tool result omitted: it exceeded the size limit.";

/** Keep the full result with the caller; only bound the model's copy. */
export function modelToolResult(result: unknown): string {
  const text = JSON.stringify(result) ?? "null";
  // UTF-8 cannot be shorter than the UTF-16 code-unit count. Avoid encoding
  // an already oversized string just to count its bytes.
  if (
    text.length <= TOOL_RESULT_BYTES &&
    encoder.encode(text).byteLength <= TOOL_RESULT_BYTES
  )
    return text;

  // Preserve approval state without exposing terms or implying completion.
  // A nested status is data, not the status of this tool result.
  if (
    text.includes('"status":"approval_required"') ||
    text.includes('"status":"outcome_unknown"')
  ) {
    const { status } = JSON.parse(text) as { status?: unknown };
    if (status === "approval_required")
      return JSON.stringify(
        `${OMITTED} Returned status: approval_required. Nothing was done; the exact terms are waiting for approval in chat.`,
      );
    if (status === "outcome_unknown")
      return JSON.stringify(
        `${OMITTED} Returned status: outcome_unknown. The previous approval's outcome is unknown; nothing new was proposed.`,
      );
  }
  return JSON.stringify(`${OMITTED} Its contents are not available.`);
}
