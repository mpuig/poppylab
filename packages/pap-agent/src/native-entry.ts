/** Internal local experiments only. No public channel imports this module. */
import { runChat } from "./chat-engine";
import { captureNative, type NativeInput } from "./native-admission";
import { nativeTurn } from "./native-turn";
import { publishDisclosure } from "./native-workspace";
import type { Caller } from "./web";

export async function nativeChatTurn(input: NativeInput, caller: Caller) {
  let publish: (() => void) | undefined;
  const result = await runChat(input, caller, () => {
    const admit = captureNative(input);
    return (request, held) => {
      const plan = admit?.(request, held);
      if (!plan) return null;
      return {
        preserveQuestion:
          plan.kind === "review" ||
          plan.kind === "revise" ||
          plan.kind === "aside",
        execute: (turn) =>
          nativeTurn(turn, plan, (payload) => {
            if (
              (plan.kind !== "prepare" && plan.kind !== "revise") ||
              !plan.preparation.localDraft
            )
              throw Error("Unexpected local draft");
            publish = () =>
              publishDisclosure(plan.target, plan.preparation, payload);
          }),
      };
    };
  });
  if (result.status === 200) publish?.();
  return result;
}
