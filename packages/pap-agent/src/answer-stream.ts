/**
 * A turn's answer as it is written, for a client that asked for it with
 * `Accept: text/event-stream`: each of the agent's sentences as a
 * `message.delta` event, with its spoken form, then the turn's result as
 * it is without the stream. A voice client says each sentence as it
 * comes, so the User hears the first while the model writes the rest.
 *
 * Only the agent's own words are streamed. A Company's content keeps its
 * own message (§10.1), which comes whole with the result; a model that
 * quotes it quotes it exactly ("Lantern says: “…”"), and a quotation no
 * source holds as written comes without its marks (`quotes.ts`).
 */
import { opaqueId } from "./account-store";
import { hasAnswerText, requestObserver } from "./observe";
import { sentenceSplitter, sentencesOf } from "./sentences";
import type { Language } from "./language";
import { spokenText } from "./spoken";

/** One sentence of one of the agent's messages, as it is written. */
export type MessageDelta = {
  type: "message.delta";
  /** The message's ID, which the result's message carries as `id`. */
  message: string;
  /** Its place in the message: 0, 1, 2… */
  index: number;
  /**
   * The sentence as written, with the space before it: joined, the
   * message's text, exactly. Space after a sentence comes with the next.
   */
  text: string;
  /** The sentence to say aloud (`spokenText`); empty when it holds nothing to say. */
  spoken: string;
};

/**
 * Where a turn's words go while it runs: the model's answer piece by
 * piece, and a line of the agent's own said before it (Iris connected a
 * Company for the request, say).
 */
export type TurnStream = {
  text(piece: string): void;
  line(text: string): void;
  /**
   * The languages the turn's sentences are said in, once the turn knows
   * them: the agent's own lines before the answer in the conversation's
   * (`lines`); the answer and what follows it in the one it is known to
   * be written in (`answer`: the conversation's for the demo's rules, the
   * one the reading of the User's message found for a model's), or, with
   * none known, with their amounts left as written. The formatting locale
   * is independent of these languages and is only used for presentation.
   */
  language?(lines: Language, answer?: Language, locale?: string): void;
};

type Said = {
  id: string;
  /** What the turn wrote to it. */
  text: string;
  /** The model's answer as it was written, not a line said whole. */
  streamed: boolean;
  /** One of the agent's own lines before the answer (`line`). */
  own: boolean;
  /** Its deltas' texts, joined. */
  sent: string;
  /** Space after the last sentence sent, held back until words follow. */
  held: string;
  index: number;
  locale: string | undefined;
  split: ReturnType<typeof sentenceSplitter>;
};

/**
 * The agent's messages of one turn, each sent as its sentences. `stream`
 * is for the turn to write to; `finish` takes the turn's result and gives
 * each of the agent's messages in it the ID its sentences went under,
 * sending whole, in their place, those the turn didn't stream: demo
 * mode's answers and the agent's own lines, which are there at once.
 *
 * The texts of a message's deltas, joined, are its text, exactly: a
 * message of the result carries an ID only when they are. A sentence's
 * trailing space goes with the sentence after it, so a message never
 * ends in space its text doesn't have. The answer's last sentence waits
 * for the result, since what the turn keeps can still differ from what
 * the model wrote: the agent's line after it, a sentence cut. A kept text
 * that goes on from what was sent gets the rest as more sentences of the
 * same message, so nothing is said twice; one the result holds in other
 * words (asked once more and rewritten) is sent again, whole, under an
 * ID of its own: what the first ID named was taken back.
 */
export function answerStream(send: (delta: MessageDelta) => void) {
  const said: Said[] = [];
  let open: Said | undefined;
  let lines: Language = "en";
  let answer: Language | undefined;
  let locale: string | undefined;
  const begin = (text = "", streamed = false, own = false) => {
    const message: Said = {
      id: opaqueId(),
      text,
      streamed,
      own,
      sent: "",
      held: "",
      index: 0,
      locale,
      split: sentenceSplitter(locale),
    };
    said.push(message);
    return message;
  };
  /** `pieces` of `message`; with `whole`, the last of them, space and all. */
  const say = (message: Said, pieces: string[], whole = false) => {
    pieces.forEach((piece, i) => {
      const pending = message.held + piece;
      const last = whole && i === pieces.length - 1;
      const text = last ? pending : pending.trimEnd();
      // Space waits for words, unless it is how the text ends.
      if (!text.trim() && !(last && text)) {
        message.held = pending;
        return;
      }
      message.held = pending.slice(text.length);
      message.sent += text;
      send({
        type: "message.delta",
        message: message.id,
        index: message.index++,
        text,
        spoken: spokenText(text, message.own ? lines : answer, message.locale),
      });
    });
  };
  const stream: Required<TurnStream> = {
    text(piece) {
      open ??= begin("", true);
      open.text += piece;
      say(open, open.split.push(piece));
    },
    line(text) {
      // What the model wrote before it keeps its last sentence for the
      // result, as at the end.
      open = undefined;
      say(begin(text, false, true), sentencesOf(text, locale), true);
    },
    language(own, model, format) {
      lines = own;
      answer = model;
      locale = format;
    },
  };
  return {
    stream,
    /** Whether a sentence has been sent. */
    get started() {
      return said.some((message) => message.index > 0);
    },
    finish<M extends { from: string; text: string }>(
      messages: M[],
    ): Array<M & { id?: string }> {
      open = undefined;
      const left = said.filter((s) => s.index > 0);
      return messages.map((message) => {
        if (message.from !== "agent" || !message.text.trim()) return message;
        const at = left.findIndex((s) => s.sent === message.text);
        if (at >= 0) return { ...message, id: left.splice(at, 1)[0]!.id };
        // The model's answer, kept as it was sent and then some: the rest,
        // its last sentence or the agent's line after it, follows.
        const on = left.findIndex(
          (s) => s.streamed && message.text.startsWith(s.sent),
        );
        if (on >= 0) {
          const [going] = left.splice(on, 1);
          const rest = message.text.slice(going!.sent.length);
          going!.held = "";
          say(
            going!,
            rest.trim() ? sentencesOf(rest, going!.locale) : [rest],
            true,
          );
          if (going!.sent === message.text)
            return { ...message, id: going!.id };
        }
        const whole = begin(message.text);
        say(whole, sentencesOf(message.text, locale), true);
        return whole.index > 0 ? { ...message, id: whole.id } : message;
      });
    },
  };
}

/** Whether a request asked for its answer as it is written. */
export const wantsEvents = (request: Request) =>
  /\btext\/event-stream\b/.test(request.headers.get("accept") ?? "");

type Event = { type: string };

/**
 * A turn's events as Server-Sent Events. `run` sends them as the turn
 * goes and answers the last one, or, when it sent none, the response to
 * answer in place of a stream (`instead`). The response waits for the
 * first event, so a turn refused before it said anything is answered
 * with its own status and body, as it would be without the stream. The
 * turn goes on to its end if the client goes away: it holds the
 * conversation, and its answer is kept for a reload.
 */
export async function turnEvents(
  run: (
    send: (event: Event) => void,
  ) => Promise<{ last: Event; instead?: (() => Response) | undefined }>,
): Promise<Response> {
  const observe = requestObserver();
  const started = performance.now();
  let measured = false;
  const queued: Event[] = [];
  let write: ((event: Event) => void) | undefined;
  let begin!: () => void;
  const begun = new Promise<undefined>((resolve) => {
    begin = () => resolve(undefined);
  });
  const send = (event: Event) => {
    if (write) write(event);
    else queued.push(event);
    begin();
  };
  const ended = run(send);
  const first = await Promise.race([begun, ended]);
  if (first?.instead && !queued.length) {
    // A non-streaming Playground answer may use the JSON response instead.
    if (
      first.last.type === "answer" &&
      "body" in first.last &&
      hasAnswerText(first.last.body)
    )
      observe("first_text.final", started);
    return first.instead();
  }
  const encoder = new TextEncoder();
  let gone = false;
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      const put = (event: Event) => {
        if (gone) return;
        try {
          controller.enqueue(
            encoder.encode(
              `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`,
            ),
          );
          if (
            !measured &&
            event.type === "message.delta" &&
            hasAnswerText(event)
          ) {
            measured = true;
            observe("first_text.delta", started);
          }
        } catch {
          gone = true;
        }
      };
      for (const event of queued.splice(0)) put(event);
      write = put;
      try {
        put((await ended).last);
      } catch {
        put({
          type: "error",
          status: 500,
          error: "The answer stopped. Read the conversation again to see it.",
        } as Event);
      }
      try {
        controller.close();
      } catch {
        // The client went away.
      }
    },
    cancel() {
      observe("stream.cancelled");
      gone = true;
    },
  });
  return new Response(body, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Accel-Buffering": "no",
    },
  });
}
