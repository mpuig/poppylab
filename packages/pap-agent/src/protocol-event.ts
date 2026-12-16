/** Facts already present in the Inspector; never include a query, body or header. */
export type RequestMethod =
  "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD";
export type UnsentReason = "signin" | "permission" | "notAsked";
export const unsentReason: Record<UnsentReason, string> = {
  signin: "sign-in needed",
  permission: "permission not granted",
  notAsked: "the user's request wasn't asked of this Company",
};

export type ProtocolEvent =
  | { kind: "request"; method: RequestMethod; url: string }
  | { kind: "not-sent"; reason: UnsentReason; target: string }
  | {
      kind: "http-error";
      method: RequestMethod;
      url: string;
      status: number;
      code?: string;
    }
  | { kind: "approval-required" }
  | { kind: "session"; signedIn: boolean }
  | { kind: "tools-loaded"; count: number; readOnly: boolean }
  | { kind: "mcp-initialized" }
  | { kind: "mcp-read"; tool: string; failed: boolean }
  | { kind: "company-agent"; url: string };

export const bareUrl = (value: string) => value.replace(/[?#].*$/, "");
export const redactTrace = (text: string) =>
  text.replace(/([/\w.-])[?#]\S*/g, "$1");

const method = (value: unknown): value is RequestMethod =>
  typeof value === "string" && /^(GET|POST|PUT|PATCH|DELETE|HEAD)$/.test(value);
const address = (value: unknown): value is string =>
  typeof value === "string" && /^\S{1,4096}$/.test(value);

/** Pick only the fields defined for each kind, including on restored data. */
export function protocolEvent(value: unknown): ProtocolEvent | undefined {
  if (!value || typeof value !== "object") return;
  const v = value as Record<string, unknown>;
  switch (v.kind) {
    case "request":
    case "http-error": {
      if (!method(v.method) || !address(v.url)) return;
      const request = { method: v.method, url: bareUrl(v.url) };
      if (!request.url) return;
      if (v.kind === "request") return { kind: v.kind, ...request };
      const { status, code } = v;
      if (
        typeof status !== "number" ||
        !Number.isInteger(status) ||
        status < 400 ||
        status > 599
      )
        return;
      return {
        kind: v.kind,
        ...request,
        status,
        ...(typeof code === "string" && /^[\w.-]{1,80}$/.test(code)
          ? { code }
          : {}),
      };
    }
    case "not-sent":
      if (
        (v.reason === "signin" ||
          v.reason === "permission" ||
          v.reason === "notAsked") &&
        address(v.target) &&
        bareUrl(v.target)
      )
        return { kind: v.kind, reason: v.reason, target: bareUrl(v.target) };
      return;
    case "session":
      if (typeof v.signedIn === "boolean")
        return { kind: v.kind, signedIn: v.signedIn };
      return;
    case "tools-loaded":
      if (
        typeof v.count === "number" &&
        Number.isSafeInteger(v.count) &&
        v.count >= 0 &&
        typeof v.readOnly === "boolean"
      )
        return { kind: v.kind, count: v.count, readOnly: v.readOnly };
      return;
    case "mcp-read":
      if (
        typeof v.tool === "string" &&
        /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(v.tool) &&
        typeof v.failed === "boolean"
      )
        return { kind: v.kind, tool: v.tool, failed: v.failed };
      return;
    case "company-agent":
      if (address(v.url) && bareUrl(v.url))
        return { kind: v.kind, url: bareUrl(v.url) };
      return;
    case "approval-required":
    case "mcp-initialized":
      return { kind: v.kind };
  }
}

type TraceFact = { text: string; event: ProtocolEvent };
export type TraceEvent = TraceFact & { index: number };

// Keep the event and its words together through internal string-array spread,
// slice, and PreparedTrace forwarding. Project back to plain trace strings at
// the reply boundary; this framing is not a wire or storage format.
const prefix = "\u001ePoppy trace 1 ";
export function eventLine(text: string, event: ProtocolEvent): string {
  const safe = protocolEvent(event);
  return safe
    ? prefix + JSON.stringify({ text: redactTrace(text), event: safe })
    : redactTrace(text);
}

export function readTraceEvent(line: string): TraceFact | undefined {
  if (!line.startsWith(prefix)) return;
  try {
    const { text, event } = JSON.parse(line.slice(prefix.length));
    const safe = protocolEvent(event);
    if (typeof text === "string" && safe) return { text, event: safe };
  } catch {
    // Old or unrecognized data stays a plain line.
  }
}

export const traceText = (line: string) => readTraceEvent(line)?.text ?? line;

/** Add metadata only when present; retain the public trace string arrays. */
export function traceReply<T>(body: T): T {
  if (!body || typeof body !== "object" || Array.isArray(body)) return body;
  const value = body as Record<string, unknown>;
  let projected = value;
  if (
    Array.isArray(value.trace) &&
    value.trace.every((line) => typeof line === "string")
  ) {
    const traceEvents = value.trace.map((line, index): TraceEvent | null => {
      const fact = readTraceEvent(line);
      return fact ? { ...fact, index } : null;
    });
    if (traceEvents.some(Boolean)) {
      projected = {
        ...projected,
        trace: value.trace.map((line, i) => traceEvents[i]?.text ?? line),
        traceEvents,
      };
    }
  }
  if (Array.isArray(value.traces)) {
    const traces = value.traces.map(traceReply);
    if (traces.some((group, i) => group !== (value.traces as unknown[])[i]))
      projected = { ...projected, traces };
  }
  return projected as T;
}
