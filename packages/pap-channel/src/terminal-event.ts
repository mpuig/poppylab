import { abortable } from "./cancellation.ts";

export type TerminalEvent<T> =
  { kind: "result"; value: T } | { kind: "error"; error: unknown };

/** The adapter decodes frames and stops/cancels when its callback returns false. */
export function readTerminalEvent<E, T>(
  signal: AbortSignal,
  read: (consume: (event: E) => false | undefined) => Promise<void>,
  classify: (event: E) => TerminalEvent<T> | undefined,
): Promise<T | undefined> {
  return abortable(
    signal,
    () =>
      new Promise<T | undefined>((resolve, reject) => {
        let finished = false;
        void read((event) => {
          if (finished || signal.aborted) return false;
          const end = classify(event);
          if (!end) return;
          finished = true;
          if (end.kind === "result") resolve(end.value);
          else reject(end.error);
          return false;
        }).then(
          () => {
            finished = true;
            resolve(undefined);
          },
          (error) => {
            finished = true;
            reject(error);
          },
        );
      }),
  );
}
