/** Internal entry shared by the local development host and offline rehearsals. */
import { runChat } from "./chat-engine";
import {
  captureNative,
  type NativeInput,
  type NativePlan,
} from "./native-admission";
import type { Held } from "./runs";
import { nativeTurn, type ReadRehearsal } from "./native-turn";
import { bindDraft, publishDisclosure } from "./native-workspace";
import { accountsIn } from "./history-provenance";
import type { Caller } from "./web";

export function nativeChatTurn(input: NativeInput, caller: Caller) {
  return runNative(input, caller, { channel: "local" });
}

/** Only the host chooses the channel and can further narrow a captured plan.
 * The Voice binding lives in testing.ts; it cannot supply dispatch fixtures. */
type NativeHost =
  | {
      channel: "local";
      rehearsal?: ReadRehearsal;
      resolve?: ReturnType<typeof captureNative>;
    }
  | {
      channel: "buffered-voice";
      allows: (plan: NativePlan, held: Held) => boolean;
      resolve?: ReturnType<typeof captureNative>;
    };

export async function runNative(
  input: NativeInput,
  caller: Caller,
  host: NativeHost,
) {
  const { rehearsal } =
    host.channel === "local" && process.env.VITEST ? host : {};
  let discovery = false;
  let publish: (() => void) | undefined;
  const result = await runChat(input, caller, () => {
    const admit = host.resolve ?? captureNative(input);
    return {
      channel: host.channel,
      admit(request, held) {
        const plan = admit(request, held);
        if (!plan || !held) return null;
        if (
          host.channel === "buffered-voice" &&
          ((plan.kind !== "local" &&
            plan.kind !== "read" &&
            !(plan.kind === "review" && request.body.noDecisions === true)) ||
            !host.allows(plan, held))
        )
          return null;
        if (
          plan.kind === "serviceRead" &&
          (!rehearsal || (plan.pair && !rehearsal.signed))
        )
          return null;
        const outbound =
          plan.kind === "prepare" || plan.kind === "revise" ? plan : undefined;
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
                if (outbound?.preparation.kind !== "draft")
                  throw Error("Unexpected local draft");
                const { connection, context } = turn.scope;
                if (!connection) throw Error("Missing draft context");
                const { preparation, target } = outbound;
                bindDraft(
                  preparation,
                  held,
                  accountsIn(held.run, connection, context),
                );
                publish = () => publishDisclosure(target, preparation, payload);
              },
              rehearsal,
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
