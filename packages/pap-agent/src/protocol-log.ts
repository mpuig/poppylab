import {
  bareUrl,
  protocolEvent,
  readTraceEvent,
  traceEventAt,
  redactTrace,
  type ProtocolEvent,
} from "./protocol-event";
export { protocolEvent } from "./protocol-event";
export type { ProtocolEvent, TraceEvent } from "./protocol-event";
import { apiSection } from "./spec-sections";

/** What the exchange recorded about its outcome. */
export type ProtocolOutcome = "ok" | "error" | "refused" | "waiting" | "info";

/**
 * One exchange in the session, stamped when the page received it, or when
 * the server kept it if the page was loaded since (`inspector-log.ts`).
 */
export type ProtocolEntry = {
  at: number;
  /** The spec section it meets; empty when none is known. */
  section: string;
  method?: string;
  /** Origin and path only: never a query string or fragment. */
  url?: string;
  text: string;
  outcome: ProtocolOutcome;
  event?: ProtocolEvent;
};

const request = /^(GET|POST|PUT|PATCH|DELETE|HEAD) (\S+)/;

/**
 * The line for a request the Company answered with an error: its status and
 * its error code (the protocol's, or one short token of the Company's own),
 * never its words, its body or a header. Below 500 the Company refused the
 * request; from 500 on, the request failed.
 */
export function refusedLine(
  method: string,
  path: string,
  status: number,
  code?: string,
) {
  return `${method} ${path} · ${status < 500 ? "refused by the Company" : "request failed"} · HTTP ${status}${code ? ` ${code}` : ""}`;
}

/**
 * A number the Company put in its refusal under a key we know, in our own
 * words: the balance available, or a limit, in cents (Harborline's
 * `insufficient_funds` and `recipient_limit_exceeded`). Only a whole number
 * under such a key is shown, never the Company's free text. It is written
 * as money when the same answer names its currency as a three-letter code;
 * without one the number stands alone, since no currency is assumed. The
 * chat's error and the approval card both say a refusal with these.
 */
export function refusalFacts(body: unknown): string[] {
  if (!body || typeof body !== "object" || Array.isArray(body)) return [];
  const from = body as Record<string, unknown>;
  const currency =
    typeof from.currency === "string" && /^[A-Z]{3}$/.test(from.currency)
      ? from.currency
      : undefined;
  return (
    [
      ["available_cents", "available balance"],
      ["limit_cents", "limit"],
    ] as const
  ).flatMap(([key, label]) => {
    const cents = from[key];
    return typeof cents === "number" &&
      Number.isSafeInteger(cents) &&
      cents >= 0 &&
      cents <= 1e13
      ? [
          `${label}: ${(cents / 100).toLocaleString("en-US", {
            ...(currency ? { style: "currency", currency } : {}),
            minimumFractionDigits: 2,
            maximumFractionDigits: 2,
          })}`,
        ]
      : [];
  });
}

function outcomeOf(text: string): ProtocolOutcome {
  // Iris stopped before asking: nothing happened, whatever the address
  // it names says.
  if (/^Not sent\b/.test(text)) return "info";
  // A refusal or failure (`refusedLine`) takes precedence over words in
  // the error code: `payment_failed` can be a refusal, not a server error.
  if (/^ · refused by the Company\b/.test(text)) return "refused";
  if (/^ · request failed\b/.test(text)) return "error";
  if (/approval required/i.test(text)) return "waiting";
  // The User's own revocation went through: done, not declined.
  if (/consent revoked/i.test(text)) return "ok";
  if (/declin|refus|revoked/i.test(text)) return "refused";
  if (/fail|error|could not|unavailable|unknown/i.test(text)) return "error";
  if (/complet|succeed|started|loaded|signed in/i.test(text)) return "ok";
  return "info";
}

/** Turns a trace line the server wrote into an entry. */
export function logEntry(line: string, at = Date.now()): ProtocolEntry {
  const current = readTraceEvent(line);
  if (current) return eventEntry(redactTrace(current.text), current.event, at);
  const text = redactTrace(line);
  const match = request.exec(text);
  // The outcome comes from the event's own words: an address such as
  // /payments/failed says nothing about how the request went.
  const words = match ? text.slice(match[0].length) : text;
  return {
    at,
    section: apiSection(text),
    ...(match ? { method: match[1], url: bareUrl(match[2] ?? "") } : {}),
    text,
    outcome: outcomeOf(words),
  };
}

/** Decode an entry with metadata from the wire or the kept Inspector log. */
export function loggedEvent(
  text: string,
  event: unknown,
  at = Date.now(),
): ProtocolEntry {
  const safe = protocolEvent(event);
  return safe ? eventEntry(redactTrace(text), safe, at) : logEntry(text, at);
}

function eventEntry(
  text: string,
  event: ProtocolEvent,
  at: number,
): ProtocolEntry {
  const common = { at, text, event };
  switch (event.kind) {
    case "request":
      return {
        ...common,
        section: "§7",
        method: event.method,
        url: event.url,
        outcome: "info",
      };
    case "http-error":
      return {
        ...common,
        section: "§7",
        method: event.method,
        url: event.url,
        outcome: event.status < 500 ? "refused" : "error",
      };
    case "not-sent":
    case "mcp-initialized":
      return { ...common, section: "§7", outcome: "info" };
    case "mcp-read":
      return {
        ...common,
        section: "§7",
        outcome: event.failed ? "error" : "ok",
      };
    case "tools-loaded":
      return { ...common, section: "§7", outcome: "ok" };
    case "approval-required":
      return { ...common, section: "Operations §4–6", outcome: "waiting" };
    case "session":
      return {
        ...common,
        section: "§5.2",
        outcome: event.signedIn ? "ok" : "info",
      };
    case "company-agent":
      return { ...common, section: "§8.1", outcome: "info" };
  }
}

/** A sidecar is usable only when it identifies the same line in the same slot. */
export function logEntries(
  lines: readonly string[],
  events?: unknown,
  at = Date.now(),
) {
  const aligned =
    Array.isArray(events) && events.length === lines.length ? events : [];
  return lines.map((line, index) => {
    const candidate = aligned[index];
    return candidate?.index === index && candidate.text === line
      ? loggedEvent(line, candidate.event, at)
      : loggedEvent(line, traceEventAt(lines, index), at);
  });
}

export const httpStatus = (
  event: Extract<ProtocolEvent, { kind: "http-error" }>,
) => `HTTP ${event.status}${event.code ? ` ${event.code}` : ""}`;

export const outcomeLabel: Record<ProtocolOutcome, string> = {
  ok: "OK",
  error: "Error",
  refused: "Declined",
  waiting: "Needs you",
  info: "Note",
};

/** "14:05:09.123": a protocol log needs seconds. */
export function clock(at: number) {
  const d = new Date(at);
  const pad = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
}

/** A file name for a download: the Company's host and the date. */
export function traceFileName(company: string, at = new Date()) {
  const host = company
    .replace(/^https?:\/\//, "")
    .replace(/[^A-Za-z0-9.-]+/g, "-")
    .replace(/^-|-$/g, "");
  return `poppy-trace-${host || "company"}-${at.toISOString().slice(0, 10)}.txt`;
}
