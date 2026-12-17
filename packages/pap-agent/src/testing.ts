/**
 * TEST ONLY: fixtures for testing channels and routes against
 * `@poppy-lab/pap-agent`. Do not import from production code.
 */
export * from "./company-fixture";

export { NativeWorkspace } from "./native-workspace";

/** Exercise the unmodified channel admission boundary, including refusals. */
export const rehearseChannelTurn: typeof import("./chat").chatTurn = async (
  input,
  caller,
) => {
  if (!process.env.VITEST) throw Error("Test fixture only");
  const { nativeChatTurn } = await import("./native-entry");
  return nativeChatTurn(input, caller);
};

/** A Voice fixture owns an isolated store. Never grant service capabilities
 * or stream provisional text. Keep the real external caller and Voice hint. */
export async function voiceRehearsal() {
  if (!process.env.VITEST) throw Error("Test fixture only");
  const { memoryBackend, storage } = await import("./runs");
  const { runChat } = await import("./chat-engine");
  const { captureNative } = await import("./native-admission");
  const { nativeTurn } = await import("./native-turn");
  const backend = memoryBackend();
  const chatTurn: typeof import("./chat").chatTurn = (input, caller) => {
    const buffered = {
      conversation: input.conversation,
      read: input.read,
      voice: input.voice,
      requireConversation: input.requireConversation === true,
    };
    return runChat(buffered, caller, () => {
      const admit = captureNative(buffered);
      return {
        channel: "buffered-voice",
        admit(request, held) {
          if (
            !held ||
            storage() !== backend ||
            held.run.connections.length ||
            held.run.asking
          )
            return null;
          const plan = admit(request, held);
          if (plan?.kind !== "local" || plan.discovery || plan.navigation)
            return null;
          const unsupported = () => {
            throw Error("Unexpected service capability");
          };
          return {
            preserveQuestion: false,
            execute: (turn) =>
              nativeTurn(turn, plan, unsupported, undefined, unsupported),
          };
        },
      };
    });
  };
  return { storage: backend, chatTurn };
}

/** Vitest-only browser rehearsal. Capture the host selection before awaiting
 * the request. No HTTP selection, preparation or streaming controls. */
export async function rehearseLocalChat(
  request: Request,
  cookies: import("./web").CookieStore,
  selection?: import("./native-workspace").NativeSelection,
  control?:
    | { prepare: import("./native-workspace").NativePreparation }
    | { review: import("./approval-question").ProposalRef },
) {
  if (!process.env.VITEST) throw Error("Test fixture only");
  const selected = selection ? { nativeRead: selection } : {};
  const mode =
    control && "prepare" in control
      ? { nativePrepare: control.prepare }
      : control
        ? { nativeReview: { ...control.review } }
        : {};
  const { browserChat } = await import("./chat-engine");
  const { nativeChatTurn } = await import("./native-entry");
  return browserChat(request, cookies, ({ conversation, read }, caller) =>
    nativeChatTurn(
      {
        conversation,
        read,
        requireConversation: true,
        ...selected,
        ...mode,
      },
      caller,
    ),
  );
}
export * from "./reading-fixture";
export * from "./routing-fixture";
export * from "./webauthn-fixture";
export * from "./backend-contract";
/** A standing instruction kept as a channel's request would have set it. */
export {
  loadStandingInstruction,
  recentAgentApprovals,
  recordAgentApproval,
  saveStandingInstruction,
} from "./standing-instruction-store";
