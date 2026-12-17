/** Internal local experiments only. No public channel imports this module. */
import { runChat } from "./chat-engine";
import { captureNative, type NativeInput } from "./native-admission";
import { nativeTurn } from "./native-turn";
import { bindDraft, publishDisclosure } from "./native-workspace";
import { accountsIn } from "./history-provenance";
import type { Caller } from "./web";

import type { SyntheticReads } from "./native-service-read";

export async function nativeChatTurn(
  input: NativeInput,
  caller: Caller,
  fixtures?: SyntheticReads,
) {
  let discovery = false;
  let publish: (() => void) | undefined;
  const result = await runChat(input, caller, () => {
    const admit = captureNative(input);
    return {
      channel: "local",
      admit(request, held) {
        const plan = admit(request, held);
        if (!plan || !held) return null;
        if (plan.kind === "serviceRead" && !fixtures) return null;
        discovery = plan.kind === "discovery" || plan.kind === "serviceRead";
        return {
          preserveQuestion:
            plan.kind === "review" ||
            plan.kind === "revise" ||
            plan.kind === "aside" ||
            (plan.kind === "local" && plan.navigation !== undefined),
          execute: (turn) =>
            nativeTurn(
              turn,
              plan,
              (payload) => {
                if (
                  (plan.kind !== "prepare" && plan.kind !== "revise") ||
                  !plan.preparation.localDraft
                )
                  throw Error("Unexpected local draft");
                if (!turn.scope.connection)
                  throw Error("Missing draft context");
                bindDraft(
                  plan.preparation,
                  held,
                  accountsIn(
                    held.run,
                    turn.scope.connection,
                    turn.scope.context,
                  ),
                );
                publish = () =>
                  publishDisclosure(plan.target, plan.preparation, payload);
              },
              fixtures,
              () => {
                discovery = true;
              },
            ),
        };
      },
    };
  });
  // The chat envelope attaches an Inspector summary even to local replies.
  if (
    discovery &&
    result.body &&
    typeof result.body === "object" &&
    "summary" in result.body
  ) {
    const body: Record<string, unknown> = { ...result.body };
    delete body.summary;
    return { ...result, body };
  }
  if (result.status === 200) publish?.();
  return result;
}
