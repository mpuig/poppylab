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

/** An isolated Voice fixture can bind an existing host selection for reads.
 * No provisional text, preparation or decision capability. */
export async function voiceRehearsal() {
  if (!process.env.VITEST) throw Error("Test fixture only");
  const { memoryBackend, storage } = await import("./runs");
  const { runNative } = await import("./native-entry");
  const backend = memoryBackend();
  function bind(
    selection?: import("./native-workspace").NativeSelection,
    review?: import("./approval-question").ProposalRef,
  ): typeof import("./chat").chatTurn {
    const card = review && Object.freeze({ ...review });
    return (input, caller) =>
      runNative(
        {
          conversation: input.conversation,
          read: input.read,
          voice: input.voice,
          signal: input.signal,
          requireConversation: input.requireConversation === true,
          ...(selection ? { nativeRead: selection } : {}),
          ...(card ? { nativeReview: card } : {}),
        },
        caller,
        {
          channel: "buffered-voice",
          allows(plan, held) {
            if (storage() !== backend) return false;
            if (card)
              return plan.kind === "review" && plan.target === selection;
            if (held.run.asking && !selection) return false;
            return selection
              ? plan.kind === "read" && plan.target === selection
              : !held.run.connections.length &&
                  plan.kind === "local" &&
                  !plan.discovery &&
                  !plan.navigation;
          },
        },
      );
  }
  return { storage: backend, chatTurn: bind(), bind };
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
