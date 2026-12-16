/** Internal, user-initiated pull. No ambient polling or model invocation. */
import { abortable } from "./cancellation.ts";
import type { ChannelWork } from "./lifecycle.ts";
import { privateQuestion, type QuestionPort } from "./private-question.ts";

/** Each binding is chosen by the authenticated host, never the sender's text.
 * It represents one service and workspace in this account generation. */
type Source = {
  readonly binding: string;
  current(): boolean;
  pending(signal: AbortSignal): Promise<readonly QuestionPort[]>;
};

/** Do not let two overlapping pulls publish out of order. Replacing a pull
 * retires old reply handles, not the user's other chats or the host tasks. */
export class PrivateInbox {
  private active?: AbortController;
  constructor(private readonly session: ChannelWork) {}

  async pull(
    sources: readonly Source[],
    deadline = AbortSignal.timeout(10000),
  ) {
    const previous = this.active;
    const generation = (this.active = new AbortController());
    previous?.abort();
    const current = () =>
      generation === this.active && this.session.isCurrent();
    const signal = AbortSignal.any([
      this.session.signal,
      generation.signal,
      deadline,
    ]);
    if (!current()) return;
    const bindings = sources.map((source) => source.binding);
    if (
      sources.length > 8 ||
      bindings.some((id) => !id.trim()) ||
      new Set(bindings).size !== sources.length
    )
      throw Error("Expected up to eight distinct service bindings");
    const batches = await Promise.all(
      sources.map(async (source, i) => {
        const binding = bindings[i]!;
        const authorized = () => source.binding === binding && source.current();
        const live = () => current() && authorized();
        const unavailable = { binding, available: false as const, items: [] };
        try {
          if (!live()) return () => unavailable;
          const ports = await abortable(signal, () => source.pending(signal));
          if (!live() || ports.length > 20) return () => unavailable;
          const cards = await abortable(signal, () =>
            Promise.all(
              ports.map(async (port) => {
                const valid = () => live() && port.current();
                const item = await privateQuestion(
                  this.session,
                  {
                    current: () => authorized() && port.current(),
                    read: (signal) => port.read(signal),
                    answer: (expected, choice, signal) =>
                      port.answer(expected, choice, signal),
                  },
                  signal,
                  generation.signal,
                );
                return item && { item, valid };
              }),
            ),
          );
          // A question ID is unique only inside its service binding. Reject an
          // ambiguous batch rather than routing by text or taking the first.
          return () => {
            if (!live()) return unavailable;
            const items = cards.flatMap((entry) =>
              entry?.valid() ? [entry.item] : [],
            );
            if (
              new Set(items.map(({ card }) => card.questionId)).size !==
              items.length
            )
              return unavailable;
            return { binding, available: true as const, items };
          };
        } catch {
          return () => unavailable;
        }
      }),
    );
    if (!current()) return;
    const result = batches.map((publish, i) => {
      try {
        return publish();
      } catch {
        return { binding: bindings[i]!, available: false as const, items: [] };
      }
    });
    return current() ? result : undefined;
  }
}
