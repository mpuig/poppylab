import { abortable, composeAbortSignals } from "@poppy-lab/pap-channel";

export const CHAT_POST_TIMEOUT = 60_000;
export const ACCOUNT_POST_TIMEOUT = 30_000;

export class PostTimeout extends Error {
  constructor() {
    super("The request timed out.");
  }
}

/** One deadline covers dispatch and body consumption, not the readback. */
export async function withPostDeadline<T>(
  scope: AbortSignal,
  ms: number,
  post: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const deadline = new AbortController();
  const request = composeAbortSignals([scope, deadline.signal]);
  const timer = setTimeout(() => deadline.abort(new PostTimeout()), ms);
  try {
    return await abortable(request.signal, () => post(request.signal));
  } finally {
    clearTimeout(timer);
    request.dispose();
  }
}
