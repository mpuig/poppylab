/** Internal local experiments only. No public channel imports this module. */
import { runChat } from "./chat-engine";
import { captureNative, type NativeInput } from "./native-admission";
import { navigateTasks } from "./task-navigation-turn";
import { nativeTurn } from "./native-turn";
import { bindDraft, publishDisclosure } from "./native-workspace";
import { accountsIn } from "./history-provenance";
import type { Caller } from "./web";

export async function nativeChatTurn(input: NativeInput, caller: Caller) {
  let publish: (() => void) | undefined;
  const result = await runChat(input, caller, () => {
    const admit = captureNative(input);
    return (request, held) => {
      const plan = admit?.(request, held);
      if (!plan || !held) return null;
      if (plan.kind === "navigate")
        return {
          preserveQuestion: true,
          execute: (turn) => navigateTasks(turn, held),
        };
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
            if (!held || !turn.scope.connection)
              throw Error("Missing draft context");
            bindDraft(
              plan.preparation,
              held,
              accountsIn(held.run, turn.scope.connection, turn.scope.context),
            );
            publish = () =>
              publishDisclosure(plan.target, plan.preparation, payload);
          }),
      };
    };
  });
  if (result.status === 200) publish?.();
  return result;
}
