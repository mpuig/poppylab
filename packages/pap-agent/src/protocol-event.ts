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

export const bareUrl = (value: string) => value.split(/[?#]/, 1)[0]!;
export function redactTrace(text: string) {
  // On older endpoint lines the URL runs to the end, even with raw spaces.
  if (text.startsWith("Company Agent conversations at ")) return bareUrl(text);
  return text.replace(/([^\s?#])[?#]\S*/gu, "$1");
}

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

// Live trace arrays are append-only. Evidence belongs to a slot; rewriting
// or reusing it with identical text is indistinguishable from the original.
// Start a new array instead. attachTrace clears facts when it drains a source.
const facts = new WeakMap<readonly string[], Map<number, TraceFact>>();
const destinations = new WeakMap<string[], string[]>();

export function traceEventAt(lines: readonly string[], index: number) {
  const slot = index < 0 ? lines.length + index : index;
  const fact = facts.get(lines)?.get(slot);
  return fact && fact.text === lines[slot] ? fact.event : undefined;
}

export function traceDestination(lines: string[]): string[] {
  const target = destinations.get(lines);
  return target ? traceDestination(target) : lines;
}

function publicText(text: string, event: ProtocolEvent | undefined) {
  // FDX's plain trace has historically shown numeric page controls. Keep
  // those, but not arbitrary query values, such as an opaque offset token.
  if (event?.kind === "request" && event.method === "GET") {
    const [, path, query, suffix] =
      /^GET ([^\s?#]+)\?([^\s#]+)( · FDX-shaped · .*)$/.exec(text) ?? [];
    if (path === event.url && query && suffix) {
      const page = query
        .split("&")
        .filter((part) => /^(?:limit|offset)=\d{1,16}$/.test(part))
        .join("&");
      return `GET ${path}${page ? `?${page}` : ""}${redactTrace(suffix)}`;
    }
  }
  return redactTrace(text);
}

export function pushTraceEvent(
  lines: string[],
  text: string,
  event: ProtocolEvent,
) {
  const target = traceDestination(lines);
  const safe = protocolEvent(event);
  const line = publicText(text, safe);
  const index = target.push(line) - 1;
  if (!safe) return;
  let sidecar = facts.get(target);
  if (!sidecar) facts.set(target, (sidecar = new Map()));
  sidecar.set(index, { text: line, event: safe });
}

export function appendTrace(
  target: string[],
  source: readonly string[],
  start = 0,
) {
  for (let i = start, end = source.length; i < end; i++) {
    const text = source[i]!;
    const event = traceEventAt(source, i);
    if (event) pushTraceEvent(target, text, event);
    else target.push(text);
  }
}

export function joinTrace(...groups: ReadonlyArray<readonly string[]>) {
  const lines: string[] = [];
  for (const group of groups) appendTrace(lines, group);
  return lines;
}

export function attachTrace(source: string[], target: string[]) {
  if (destinations.has(source) || traceDestination(target) === source)
    throw Error("Trace already attached");
  appendTrace(target, source);
  source.length = 0;
  facts.delete(source);
  destinations.set(source, target);
}

// Read older diagnostic lines, but never write framed strings.
const legacyPrefix = "\u001ePoppy trace 1 ";
export function readTraceEvent(line: string): TraceFact | undefined {
  if (!line.startsWith(legacyPrefix)) return;
  try {
    const { text, event } = JSON.parse(line.slice(legacyPrefix.length));
    const safe = protocolEvent(event);
    if (typeof text === "string" && safe) return { text, event: safe };
  } catch {
    // Leave unrecognized lines to the plain text parser.
  }
}
export const traceText = (line: string) => {
  const legacy = readTraceEvent(line);
  return legacy ? redactTrace(legacy.text) : line;
};

/** Add metadata only when present; retain the public trace string arrays. */
export function traceReply<T>(body: T): T {
  if (!body || typeof body !== "object" || Array.isArray(body)) return body;
  const value = body as Record<string, unknown>;
  let projected = value;
  if (
    Array.isArray(value.trace) &&
    value.trace.every((line) => typeof line === "string")
  ) {
    const lines = value.trace as string[];
    const traceEvents = lines.map((line, index): TraceEvent | null => {
      const event = traceEventAt(lines, index);
      if (event) return { text: line, event, index };
      const legacy = readTraceEvent(line);
      return legacy
        ? { text: redactTrace(legacy.text), event: legacy.event, index }
        : null;
    });
    if (traceEvents.some(Boolean)) {
      projected = { ...projected, traceEvents };
      if (traceEvents.some((fact, i) => fact && fact.text !== lines[i]))
        projected.trace = lines.map((line, i) => traceEvents[i]?.text ?? line);
    }
  }
  if (Array.isArray(value.traces)) {
    const traces = value.traces.map(traceReply);
    if (traces.some((group, i) => group !== (value.traces as unknown[])[i]))
      projected = { ...projected, traces };
  }
  return projected as T;
}
