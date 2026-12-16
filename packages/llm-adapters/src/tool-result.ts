import { operationNotice } from "./operation-notice";

const TOOL_RESULT_BYTES = 16_000;
const encoder = new TextEncoder();
const OMITTED = JSON.stringify(
  "Tool result omitted: it exceeded the size limit. Its contents are not available.",
);

/** Keep the full result with the caller; only bound the model's copy. */
export function modelToolResult(result: unknown): string {
  const operation = operationNotice(result);
  // Company data always starts as JSON. Only the adapter can write the
  // preamble outside that JSON, using the agent's in-process notice.
  const preamble = operation
    ? `Agent-recorded operation: ${operation.status}. ${operation.note}\nTool data (JSON):\n`
    : "";
  const text = preamble + (JSON.stringify(result) ?? "null");
  // UTF-8 cannot be shorter than the UTF-16 code-unit count. Avoid encoding
  // an already oversized string just to count its bytes.
  if (
    text.length <= TOOL_RESULT_BYTES &&
    encoder.encode(text).byteLength <= TOOL_RESULT_BYTES
  )
    return text;
  return preamble + OMITTED;
}
