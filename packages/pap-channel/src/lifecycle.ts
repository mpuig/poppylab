import { abortable, composeAbortSignals } from "./cancellation.ts";

export type ChannelWork = {
  readonly signal: AbortSignal;
  isCurrent(): boolean;
};

export type ConversationPhase = "opening" | "restore-failed" | "open" | "ended";
export type RestoreWork = ChannelWork & {
  /** Consume the read ticket. Only a complete opening snapshot unlocks mutations. */
  finish(complete: boolean): boolean;
};
export type ConversationWork = ChannelWork & {
  readonly id: string | undefined;
  readonly phase: ConversationPhase;
  beginRestore(): RestoreWork | undefined;
  beginMutation(): boolean;
  enqueue<T>(
    task: (signal: AbortSignal) => T | Promise<T>,
  ): Promise<T | undefined>;
};
export type ConversationReplacement = ChannelWork & {
  cancel(): void;
  commit(
    id: string,
    phase?: "opening" | "open" | "ended",
  ): ConversationWork | undefined;
};

function work(signal: AbortSignal): ChannelWork {
  return { signal, isCurrent: () => !signal.aborted };
}

class Conversation implements ConversationWork {
  private readonly controller = new AbortController();
  private restore: AbortController | undefined;
  private tail = Promise.resolve();
  readonly signal = this.controller.signal;
  readonly isCurrent = () => !this.signal.aborted;

  constructor(
    readonly id: string | undefined,
    private status: ConversationPhase,
  ) {}

  get phase(): ConversationPhase {
    return this.status;
  }

  invalidate(): void {
    this.controller.abort();
    this.restore?.abort();
  }

  beginRestore(): RestoreWork | undefined {
    if (!this.isCurrent()) return;
    const preceding = this.restore;
    const read = (this.restore = new AbortController());
    if (this.status === "restore-failed") this.status = "opening";
    preceding?.abort();
    return {
      signal: read.signal,
      isCurrent: () => this.isCurrent() && this.restore === read,
      finish: (complete) => {
        if (this.restore !== read || !this.isCurrent()) return false;
        this.restore = undefined;
        if (this.status === "opening")
          this.status = complete ? "open" : "restore-failed";
        read.abort();
        return true;
      },
    };
  }

  beginMutation(): boolean {
    if (!this.isCurrent() || this.status !== "open") return false;
    const read = this.restore;
    this.restore = undefined;
    read?.abort();
    return this.isCurrent();
  }

  async enqueue<T>(
    task: (signal: AbortSignal) => T | Promise<T>,
  ): Promise<T | undefined> {
    if (!this.isCurrent() || this.status !== "open") return;
    const next = this.tail.then(() => {
      if (!this.beginMutation()) return;
      return task(this.signal);
    });
    this.tail = next.then(
      () => undefined,
      () => undefined,
    );
    try {
      const value = await abortable(this.signal, () => next);
      if (this.isCurrent()) return value;
    } catch (error) {
      if (this.isCurrent()) throw error;
    }
  }
}

/** One local account/target and the conversation currently shown under it. */
export class ChannelSession {
  private account = new AbortController();
  private shown = new Conversation(undefined, "open");
  private replacement: AbortController | undefined;

  get session(): ChannelWork {
    return work(this.account.signal);
  }

  get conversation(): ConversationWork {
    return this.shown;
  }

  resetSession(id?: string): ConversationWork {
    const old = this.account;
    this.account = new AbortController();
    const scope = this.switchConversation(
      id,
      id === undefined ? "open" : "opening",
    );
    old.abort();
    return scope;
  }

  switchConversation(
    id?: string,
    phase: "opening" | "open" | "ended" = "open",
  ): ConversationWork {
    const old = this.shown;
    const replacement = this.replacement;
    this.replacement = undefined;
    const next = (this.shown = new Conversation(id, phase));
    old.invalidate();
    replacement?.abort();
    return next;
  }

  endConversation(expected: ConversationWork): ConversationWork | undefined {
    if (this.shown !== expected) return;
    if (expected.phase === "ended") return expected;
    return this.switchConversation(expected.id, "ended");
  }

  /** Transfer the successful response to its new scope, never another response from the old one. */
  adopt(
    expected: ConversationWork,
    id: string,
    phase: "opening" | "open" = "open",
  ): ConversationWork | undefined {
    if (this.shown !== expected || expected.phase !== "open" || !id) return;
    return expected.id === id ? expected : this.switchConversation(id, phase);
  }

  /** Load without clearing what's shown. Only the latest successful load may commit. */
  beginReplacement(parent?: AbortSignal): ConversationReplacement {
    const old = this.replacement;
    const active = this.shown;
    const attempt = (this.replacement = new AbortController());
    const signal = parent
      ? composeAbortSignals([attempt.signal, parent]).signal
      : attempt.signal;
    old?.abort();
    const isCurrent = () =>
      !signal.aborted && this.replacement === attempt && this.shown === active;
    return {
      signal,
      isCurrent,
      cancel: () => {
        if (this.replacement === attempt) this.replacement = undefined;
        attempt.abort();
      },
      commit: (id, phase) => {
        if (!isCurrent() || !id) return;
        return this.switchConversation(id, phase);
      },
    };
  }
}
