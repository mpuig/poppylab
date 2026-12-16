/** Internal local experiments only. No public channel imports this module. */
import { runChat } from "./chat-engine";
import { captureNative, type NativeInput } from "./native-admission";
import { nativeTurn } from "./native-turn";
import type { Caller } from "./web";

export function nativeChatTurn(input: NativeInput, caller: Caller) {
  return runChat(input, caller, () => {
    const admit = captureNative(input);
    return (request, held) => {
      const plan = admit?.(request, held);
      if (!plan) return null;
      return {
        preserveQuestion: plan.kind === "review" || plan.kind === "revise",
        execute: (turn) => nativeTurn(turn, plan),
      };
    };
  });
}
