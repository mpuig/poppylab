import {
  ConsentContinuation,
  composeAbortSignals,
  type ChannelSession,
  type ConversationWork,
} from "@poppy-lab/pap-channel";
import type { AgentEvent, ConversationState } from "../../shared/types.ts";
import { VoiceConversationView } from "./voice-conversation-view.ts";

/** Owns the ordered view and dispatch gate for the currently displayed conversation. */
export class VoiceConversationCoordinator {
  private view: VoiceConversationView | null = null;
  private current: ConversationState | null = null;
  continuation: ConsentContinuation | null = null;

  constructor(
    readonly channel: ChannelSession,
    private readonly onState: (state: ConversationState | null) => void,
    private readonly onEnd: () => void,
  ) {}

  get state() {
    return this.current;
  }

  private publish(next: ConversationState | null) {
    this.current = next;
    this.onState(next);
  }

  setConversation = (next: ConversationState | null) => {
    this.view = next ? new VoiceConversationView(next) : null;
    this.continuation = new ConsentContinuation(this.channel.conversation);
    this.publish(next);
  };

  private closeConversation(scope: ConversationWork) {
    if (!this.channel.endConversation(scope)) return;
    this.continuation = null;
    this.onEnd();
  }

  observe(scope: ConversationWork, id: string) {
    const view = this.view;
    if (!view?.state.active || view.state.id !== id) return;
    const isCurrent = () => scope.isCurrent() && this.view === view;
    return {
      receive: (event: AgentEvent) => {
        if (!isCurrent()) return;
        const previous = view.state;
        const next = view.receive(event);
        if (!next) return;
        if (!next.active) this.closeConversation(scope);
        this.publish(next);
        return { previous, next, authoritative: view.authoritative };
      },
      unavailable: () => {
        if (!isCurrent()) return false;
        this.closeConversation(scope);
        this.view = null;
        this.publish(null);
        return true;
      },
    };
  }

  enqueueMutation = <T extends { state: ConversationState }>(
    task: (signal: AbortSignal) => Promise<T | undefined>,
    voiceTurn?: AbortSignal,
  ) => {
    const scope = this.channel.conversation;
    return scope.enqueue(async (scopeSignal) => {
      const view = this.view;
      if (!view?.state.active || voiceTurn?.aborted) return;
      const publish = view.beginMutation();
      const joined = voiceTurn
        ? composeAbortSignals([scopeSignal, voiceTurn])
        : undefined;
      const signal = joined?.signal ?? scopeSignal;
      let result: T | undefined;
      try {
        result = await task(signal);
      } finally {
        joined?.dispose();
      }
      if (!result || signal.aborted || view !== this.view) return;
      if (result.state?.id !== scope.id) return;
      if (!result.state.active) {
        // Ending the scope also closes SSE. Keep the complete terminal view,
        // including any redactions, instead of freezing the previous snapshot.
        const ended = view.receive({ type: "state", state: result.state });
        this.closeConversation(scope);
        if (ended) this.publish(ended);
        return;
      }
      const state = publish(result.state);
      if (!state) return;
      this.publish(state);
      return result;
    });
  };
}
