/**
 * A chat answer that comes as it is written: the chat route streams the
 * model's sentences (`message.delta`) and ends with `answer`, the
 * response the request would have had without the stream. Plain data, so
 * the page's reading of it can be checked without a page.
 */
import { abortable } from "@poppy-lab/pap-channel";
import type { ChatReply } from "./playground-state";
import type { Message } from "./companies";

/** One sentence of the answer, as the route sends it. */
export type AnswerDelta = {
  message: string;
  index: number;
  text: string;
  /** Iris's own line from before the answer, which comes whole. */
  own?: boolean;
};

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isDelta(value: unknown): value is AnswerDelta {
  return (
    record(value) &&
    typeof value.message === "string" &&
    !!value.message.trim() &&
    typeof value.index === "number" &&
    Number.isSafeInteger(value.index) &&
    value.index >= 0 &&
    typeof value.text === "string" &&
    (value.own === undefined || typeof value.own === "boolean") &&
    (value.spoken === undefined || typeof value.spoken === "string")
  );
}

const string = (value: unknown): value is string => typeof value === "string";
const optional = (value: unknown, check: (item: unknown) => boolean) =>
  value === undefined || check(value);
const list = (value: unknown, check: (item: unknown) => boolean) =>
  Array.isArray(value) && value.every(check);
const company = (value: unknown) =>
  record(value) && string(value.origin) && string(value.name);
const choices = (value: unknown) =>
  list(
    value,
    (choice) => record(choice) && string(choice.label) && record(choice.answer),
  );

/** Validate the fields used by the chat renderer before adopting a reply. */
export function isChatReply(value: unknown): value is ChatReply {
  return (
    record(value) &&
    (string(value.text) ||
      string(value.error) ||
      string(value.code) ||
      record(value.question)) &&
    ["text", "mode", "before", "code", "error", "scopes"].every((field) =>
      optional(value[field], string),
    ) &&
    optional(value.from, company) &&
    optional(value.using, (v) => list(v, company)) &&
    optional(value.choices, choices) &&
    optional(
      value.question,
      (v) =>
        record(v) &&
        string(v.text) &&
        optional(v.choices, choices) &&
        optional(v.proposals, (p) => list(p, record)),
    ) &&
    optional(value.trace, (v) => list(v, string)) &&
    optional(value.traces, (v) =>
      list(
        v,
        (group) =>
          record(group) && company(group.from) && list(group.trace, string),
      ),
    ) &&
    optional(value.company, (v) =>
      list(
        v,
        (entry) =>
          record(entry) &&
          string(entry.author) &&
          optional(entry.text, string) &&
          optional(entry.from, company),
      ),
    ) &&
    optional(value.history, (v) =>
      list(
        v,
        (entry) =>
          record(entry) &&
          string(entry.role) &&
          string(entry.content) &&
          optional(entry.choices, choices),
      ),
    ) &&
    optional(value.connections, (v) => list(v, company)) &&
    optional(
      value.signIn,
      (v) =>
        record(v) &&
        string(v.company) &&
        (v.access === "read" || v.access === "write") &&
        string(v.url) &&
        /^https?:\/\//i.test(v.url),
    ) &&
    [
      "steps",
      "operations",
      "proposals",
      "former",
      "log",
      "excludedTasks",
      "skills",
    ].every((field) => optional(value[field], (v) => list(v, record)))
  );
}

function answerResponse(event: Record<string, unknown>): Response {
  const { status, headers, body } = event;
  if (
    typeof status !== "number" ||
    !Number.isInteger(status) ||
    status < 200 ||
    status > 599 ||
    !record(headers) ||
    !Object.values(headers).every((value) => typeof value === "string") ||
    !isChatReply(body)
  )
    throw new Error("Invalid answer frame");
  const responseHeaders = new Headers(headers as Record<string, string>);
  responseHeaders.set("Content-Type", "application/json");
  return Response.json(body, { status, headers: responseHeaders });
}

/**
 * The response to a chat request, read to its end. A stream gives each
 * sentence to `onDelta` as it comes and answers the response its last
 * event holds; an answer that isn't a stream is answered as it is.
 * `undefined` when the stream stopped before its answer.
 */
export async function readAnswer(
  response: Response,
  onDelta: (delta: AnswerDelta) => void,
  signal?: AbortSignal,
): Promise<Response | undefined> {
  if (
    response.headers
      .get("content-type")
      ?.split(";", 1)[0]
      ?.trim()
      .toLowerCase() !== "text/event-stream"
  )
    return response;
  if (!response.body) return undefined;
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let buffered = "";
  const messages = new Map<string, { index: number; own: boolean }>();
  const take = (block: string) => {
    let type = "message";
    const data: string[] = [];
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith("event:")) type = line.slice(6).trim();
      else if (line.startsWith("data:"))
        data.push(line.slice(5).replace(/^ /, ""));
    }
    if (type !== "message.delta" && type !== "answer") return;
    const event: unknown = JSON.parse(data.join("\n"));
    if (!record(event) || (event.type !== undefined && event.type !== type))
      throw new Error("Invalid answer event");
    if (type === "answer") return answerResponse(event);
    if (!isDelta(event)) throw new Error("Invalid delta frame");
    const previous = messages.get(event.message);
    if (
      event.index !== (previous ? previous.index + 1 : 0) ||
      (previous && previous.own !== !!event.own)
    )
      throw new Error("Invalid delta sequence");
    messages.set(event.message, { index: event.index, own: !!event.own });
    onDelta(event);
  };
  try {
    for (;;) {
      const { done, value } = await (signal
        ? abortable(signal, () => reader.read())
        : reader.read());
      buffered += decoder.decode(value, { stream: !done });
      const blocks = buffered.split(/\r?\n\r?\n/);
      buffered = blocks.pop() ?? "";
      for (const block of blocks) {
        const answer = take(block);
        if (answer) return answer;
      }
      if (done) break;
    }
  } catch {
    signal?.throwIfAborted();
  } finally {
    void reader.cancel().catch(() => {});
  }
}

/**
 * The page's messages with one more sentence of a streamed answer: in
 * the message it is writing, or in a new one after the rest.
 */
export function withDelta(messages: Message[], delta: AnswerDelta): Message[] {
  if (!isDelta(delta)) return messages;
  const at = messages.findIndex((m) => m.streaming === delta.message);
  if (at < 0)
    return [
      ...messages,
      {
        role: delta.own ? "Own" : "Agent",
        text: delta.text.trimStart(),
        streaming: delta.message,
      },
    ];
  const next = messages.slice();
  next[at] = { ...next[at]!, text: next[at]!.text + delta.text };
  return next;
}

/** The page's messages without what was streamed: the answer takes its place. */
export const withoutStreamed = (messages: Message[]) =>
  messages.filter((m) => !m.streaming);
