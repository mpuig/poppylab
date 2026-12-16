import { conversationLanguage } from "../../shared/conversation-language.ts";
import { readOfferedServices } from "./voice-offered-services.ts";
import { abortable } from "@poppy-lab/pap-channel";
import type {
  Account,
  ActionReceipt,
  ConversationState,
  PendingItem,
} from "../../shared/types.ts";
import type { VoiceToolContext } from "./realtime-voice.ts";
import type { PoppyExternalClient } from "./poppy-client.ts";
import type {
  HandleSessionError,
  VoiceClientRef,
  VoiceToolHandler,
  VoiceTurnState,
} from "./voice-coordinator-types.ts";
import {
  runCompanyTool,
  type VoiceCompanyToolPorts,
} from "./voice-company-tools.ts";
import { runDiscoveryTool } from "./voice-discovery-tools.ts";
import { beginToolTrace } from "./voice-tool-trace.ts";

export interface VoiceToolCall extends ReturnType<typeof beginToolTrace> {
  client: PoppyExternalClient;
  args: Record<string, unknown>;
  context: VoiceToolContext;
  current: () => boolean;
  currentConversation: () => boolean;
  interrupted: Record<string, unknown>;
  handleSessionError: HandleSessionError;
}

interface VoiceToolPorts extends VoiceCompanyToolPorts {
  clientRef: VoiceClientRef;
  verifiedAccountRef: { current: Account | null };
  receiptsRef: { current: ActionReceipt[] };
  handleSessionError: HandleSessionError;
  refreshPendingInbox: () => Promise<PendingItem[] | undefined> | undefined;
  setConversation: (conversation: ConversationState) => void;
  turn: VoiceCompanyToolPorts["turn"] &
    Pick<
      VoiceTurnState,
      | "setPendingSignIn"
      | "setStreamingText"
      | "setDirectoryOrigins"
      | "pendingTraceRef"
      | "setLiveTrace"
    >;
}

export function createVoiceToolHandler(
  ports: VoiceToolPorts,
): VoiceToolHandler {
  const {
    coordinator,
    clientRef,
    verifiedAccountRef,
    handleSessionError,
    refreshPendingInbox,
    receiptsRef,
    setConversation,
  } = ports;
  const { channel } = coordinator;
  const {
    setPendingSignIn,
    setStreamingText,
    setDirectoryOrigins,
    setTurnBusy,
    setErrorBanner,
  } = ports.turn;
  return async (
    name: string,
    args: Record<string, unknown>,
    context: VoiceToolContext,
  ): Promise<Record<string, unknown>> => {
    const client = clientRef.current;
    let currentConversation = channel.conversation.isCurrent;
    const current = () => currentConversation() && context.current();
    const interrupted = { ok: false, error: "Voice turn was interrupted." };
    if (!current()) return interrupted;
    if (!client || !verifiedAccountRef.current)
      return { ok: false, error: "Not connected to Poppy." };

    const startToolConversation = async (company: string) => {
      if (!current() || !coordinator.state?.active) return;
      const attempt = channel.beginReplacement(context.signal);
      try {
        const conv = await abortable(attempt.signal, () =>
          client.startConversation(company, attempt.signal),
        );
        if (!current() || !conv?.active) return;
        const next = attempt.commit(conv.id);
        if (!next) return;
        currentConversation = next.isCurrent;
        setPendingSignIn(null);
        setStreamingText("");
        setDirectoryOrigins([]);
        setTurnBusy(false);
        setErrorBanner(null);
        setConversation(conv);
        return conv;
      } catch (err) {
        if (!attempt.isCurrent() || !current()) return;
        handleSessionError(err, client);
        throw err;
      } finally {
        attempt.cancel();
      }
    };

    const trace = beginToolTrace(name, args, ports.turn, current, interrupted);
    const call: VoiceToolCall = {
      ...trace,
      client,
      args,
      context,
      current,
      currentConversation: () => currentConversation(),
      interrupted,
      handleSessionError,
    };
    const { finishStep } = trace;
    switch (name) {
      case "list_connected_companies": {
        const state = coordinator.state;
        if (!state?.active || state.id !== channel.conversation.id)
          return finishStep("error", {
            ok: false,
            error: "Current connection status is unavailable.",
          });
        return finishStep("done", {
          ok: true,
          companies: state.companies.map((c) => ({
            name: c.name,
            origin: c.origin,
            status: c.accessLost
              ? "access_lost"
              : c.signedIn
                ? "signed_in"
                : c.signingIn
                  ? "signing_in"
                  : "signed_out",
          })),
        });
      }
      case "list_offered_services": {
        const result = await readOfferedServices(
          client,
          conversationLanguage(args.language, ports.languageRef.current),
          args.page,
          context.signal,
          current,
          ports.companiesCatalogRef,
        );
        if (!result) return interrupted;
        return finishStep(result.ok ? "done" : "error", result);
      }
      case "ask_poppy_agent":
      case "decide_proposal":
      case "open_company_signin":
        return runCompanyTool(name, call, ports, startToolConversation);
      case "web_search":
      case "read_webpage":
      case "search_poppy_directory":
        return runDiscoveryTool(name, call, ports);
      case "get_inbox_and_receipts": {
        const items = await refreshPendingInbox();
        if (!current()) return interrupted;
        const recentReceipts = receiptsRef.current.slice(0, 10).map((r) => ({
          company: r.company.name,
          summary: r.userSaid ? r.spoken : r.result || r.summary,
          ...(r.userSaid
            ? {
                userSaid: r.userSaid,
                outcomeNote: "User-reported done (not company-confirmed)",
              }
            : { reference: r.reference }),
          recordedAt: new Date(r.recordedAt).toISOString(),
          ...(r.changedAt !== undefined
            ? { changedAt: new Date(r.changedAt).toISOString() }
            : {}),
        }));
        if (!items)
          return finishStep("error", {
            ok: false,
            error: "Could not refresh the pending inbox.",
            receipts: recentReceipts,
          });
        return finishStep("done", {
          ok: true,
          pending: items.map((i) => ({
            kind: i.kind,
            company: i.company?.name ?? "Iris",
            text: i.text,
            expiresAt: i.expiresAt,
          })),
          receipts: recentReceipts,
        });
      }

      default:
        return finishStep("error", {
          ok: false,
          error: `Unknown tool: ${name}`,
        });
    }
  };
}
