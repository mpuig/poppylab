import {
  abortable,
  ChannelSession,
  ConsentContinuation,
  PendingReader,
  type ConversationWork,
} from "@poppy-lab/pap-channel";
import React, {
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Mic,
  MicOff,
  Settings,
  LogOut,
  Plus,
  VolumeX,
  Building2,
  ExternalLink,
  AlertTriangle,
  Globe,
} from "lucide-react";
import type {
  Account,
  ActionReceipt,
  AgentMessage,
  Answer,
  ConversationState,
  Language,
  ModelChoice,
  OfferedCompany,
  PendingItem,
  Proposal,
  ServerConfig,
  SessionTokens,
  SignInLink,
  ToolTraceStep,
} from "../shared/types.ts";
import { LANGUAGES } from "../shared/types.ts";
import { AuthPanel } from "./components/AuthPanel.tsx";
import { InboxReceiptsCard } from "./components/InboxReceiptsCard.tsx";
import {
  SettingsDrawer,
  type AppSettings,
} from "./components/SettingsDrawer.tsx";
import { TranscriptFeed } from "./components/TranscriptFeed.tsx";
import { VoiceOrb, type VoicePhase } from "./components/VoiceOrb.tsx";
import { COPY, LANGUAGE_LABELS } from "./lib/i18n.ts";
import { PoppyApiError, PoppyExternalClient } from "./lib/poppy-client.ts";
import {
  RealtimeWebRtcController,
  type VoiceToolContext,
} from "./lib/realtime-voice.ts";
import {
  newSignInContinuation,
  signInContinuation,
} from "./lib/signin-continuation.ts";
import { VoiceConversationView } from "./lib/voice-conversation-view.ts";
import { affectsPendingInbox } from "./lib/pending-inbox.ts";
import {
  accountReceiptKey,
  AccountReceiptSession,
} from "./lib/account-receipts.ts";
import { checkJev } from "./lib/jev.ts";
import { repeatLocally } from "./lib/local-repeat.ts";
import { VoiceLabCapture, type VoiceMode } from "./lib/voice-lab.ts";
import {
  canChooseAnswer,
  canDecideProposal,
  canSendConversationMessage,
  canStartCompanySignIn,
  explicitApprovalPhrase,
  hasPendingProposal,
  pendingProposals,
  pendingVoiceProposal,
  proposalKey,
  proposalRef,
  voiceDecisionProblem,
} from "./lib/voice-approval.ts";
import {
  readVoiceSession,
  resolveVoiceSession,
  SETTINGS_STORAGE_KEY,
  VOICE_LOGOUT_STORAGE_KEY,
  VOICE_SESSION_STORAGE_KEY,
} from "./lib/voice-session.ts";

const REVIEW_PENDING =
  "Review the pending proposal on its card. To change its terms, decline it first, then ask again.";
const TAP_TO_DECIDE =
  "Voice could not verify this decision. Review the exact terms and use the proposal card to decide.";

const KEYS_STORAGE_KEY = "poppy_voice_keys_v1";
const voiceSessionStorage = {
  local: () => window.localStorage,
  session: () => window.sessionStorage,
};
const receiptStorage = {
  getItem: (key: string) => window.localStorage.getItem(key),
  setItem: (key: string, value: string) =>
    window.localStorage.setItem(key, value),
};

const VOICE_MODE_LABELS: Record<VoiceMode, string> = {
  vad: "VAD (A)",
  jev: "Jev (B)",
  parallel: "Parallel Jev (experimental)",
};

function loadInitialSettings(): {
  settings: AppSettings;
  savedTarget: string | null | undefined;
} {
  const defaults: AppSettings = {
    target: "",
    realtimeVoice: "marin",
    useJev: false,
    jevTurnEnd: false,
    jevParallel: false,
    jevApiKey: "",
    modelProvider: "openai-compatible",
    modelApiKey: "",
    modelName: "",
    rememberKeys: false,
  };
  let parsed: Partial<AppSettings>;
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    parsed = raw ? (JSON.parse(raw) as Partial<AppSettings>) : {};
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      return { settings: defaults, savedTarget: null };
  } catch {
    return { settings: defaults, savedTarget: null };
  }
  const savedTarget =
    parsed.target === undefined || typeof parsed.target === "string"
      ? parsed.target
      : null;
  const merged = { ...defaults, ...parsed, target: "" };
  if (!merged.realtimeVoice) merged.realtimeVoice = "marin";
  if (typeof merged.useJev !== "boolean") merged.useJev = false;
  merged.jevParallel = merged.jevParallel === true;
  merged.jevTurnEnd = !merged.jevParallel && merged.jevTurnEnd === true;
  merged.modelApiKey = "";
  merged.jevApiKey = "";
  if (merged.rememberKeys) {
    try {
      const rawKeys = localStorage.getItem(KEYS_STORAGE_KEY);
      if (rawKeys) {
        const keys = JSON.parse(rawKeys) as {
          modelApiKey?: string;
          jevApiKey?: string;
        };
        merged.modelApiKey = keys.modelApiKey ?? "";
        merged.jevApiKey = keys.jevApiKey ?? "";
      }
    } catch {
      // Key storage is independent of the saved server preference.
    }
  }
  return { settings: merged, savedTarget };
}

function targetFromSettings(raw: string | null): string | undefined {
  try {
    const saved = raw ? (JSON.parse(raw) as { target?: unknown } | null) : null;
    return typeof saved?.target === "string" ? saved.target : undefined;
  } catch {
    return undefined;
  }
}

export function App(): React.JSX.Element {
  const [language, setLanguage] = useState<Language>("en");
  const copy = COPY[language];

  const [serverConfig, setServerConfig] = useState<ServerConfig | null>(null);
  const [settings, setSettings] = useState(
    () => loadInitialSettings().settings,
  );
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);

  const [account, setAccount] = useState<Account | null>(null);
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const [companiesCatalog, setCompaniesCatalog] = useState<OfferedCompany[]>(
    [],
  );
  const [conversation, setConversationState] =
    useState<ConversationState | null>(null);
  const [pendingItems, setPendingItems] = useState<PendingItem[]>([]);
  const [refreshingPending, setRefreshingPending] = useState(false);
  const [pendingRefreshFailed, setPendingRefreshFailed] = useState(false);
  const [pendingInbox] = useState(() => new PendingReader<PendingItem[]>(50));
  const [receipts, setReceiptsState] = useState<ActionReceipt[]>([]);
  const [realtimeMessages, setRealtimeMessages] = useState<AgentMessage[]>([]);
  const [liveTrace, setLiveTrace] = useState<ToolTraceStep[]>([]);
  const [pendingSignIn, setPendingSignIn] = useState<SignInLink | null>(null);
  const [streamingText, setStreamingText] = useState("");
  const [turnBusy, setTurnBusy] = useState(false);
  const [directoryOrigins, setDirectoryOrigins] = useState<string[]>([]);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  // Voice state
  const [voiceActive, setVoiceActive] = useState(false);
  const [voiceStarting, setVoiceStarting] = useState(false);
  const [gateWaiting, setGateWaiting] = useState(false);
  const [interruption, setInterruption] = useState<"speech" | "stop" | null>(
    null,
  );
  const [labEnabled, setLabEnabled] = useState(false);
  const labCaptureRef = useRef<VoiceLabCapture | null>(null);
  const [micMuted, setMicMuted] = useState(false);
  const [capturing, setCapturing] = useState(false);
  const [partialTranscript, setPartialTranscript] = useState("");
  const [speaking, setSpeaking] = useState(false);
  const [micLevel, setMicLevel] = useState(0);

  // Mutable refs for real-time audio callbacks
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const languageRef = useRef(language);
  languageRef.current = language;

  const clientRef = useRef<PoppyExternalClient | null>(null);
  const [channel] = useState(() => new ChannelSession());
  const verifiedAccountRef = useRef<Account | null>(null);
  const receiptSessionRef = useRef<AccountReceiptSession | null>(null);

  const realtimeRef = useRef<RealtimeWebRtcController | null>(null);
  const pendingConversationSwitch = useRef<{ resumeVoice: boolean } | null>(
    null,
  );
  const pendingTraceRef = useRef<ToolTraceStep[]>([]);
  const receiptsRef = useRef<ActionReceipt[]>([]);
  const setReceipts = useCallback((items: ActionReceipt[]) => {
    receiptsRef.current = items;
    setReceiptsState(items);
  }, []);
  const conversationView = useRef<VoiceConversationView | null>(null);
  const continuationRef = useRef<ConsentContinuation | null>(null);
  const conversationRef = useRef<ConversationState | null>(null);
  const publishConversation = useCallback((next: ConversationState | null) => {
    conversationRef.current = next;
    setConversationState(next);
  }, []);
  const setConversation = useCallback(
    (next: ConversationState | null) => {
      conversationView.current = next ? new VoiceConversationView(next) : null;
      continuationRef.current = new ConsentContinuation(channel.conversation);
      publishConversation(next);
      if (next) void receiptSessionRef.current?.record(next);
    },
    [channel, publishConversation],
  );
  const closeConversation = useCallback(
    (scope: ConversationWork) => {
      if (!channel.endConversation(scope)) return;
      realtimeRef.current?.invalidateTurn();
      continuationRef.current = null;
      pendingTraceRef.current = [];
      setLiveTrace([]);
      setPartialTranscript("");
      setPendingSignIn(null);
      setStreamingText("");
      setTurnBusy(false);
    },
    [channel],
  );
  const enqueueMutation = useCallback(
    <T extends { state: ConversationState }>(
      task: (signal: AbortSignal) => Promise<T | undefined>,
      voiceTurn?: AbortSignal,
    ) => {
      const scope = channel.conversation;
      return scope.enqueue(async (scopeSignal) => {
        const view = conversationView.current;
        if (!view?.state.active || voiceTurn?.aborted) return;
        const publish = view.beginMutation();
        const signal = voiceTurn
          ? AbortSignal.any([scopeSignal, voiceTurn])
          : scopeSignal;
        const result = await task(signal);
        if (!result || signal.aborted || view !== conversationView.current)
          return;
        if (result.state?.id !== scope.id) return;
        if (!result.state.active) {
          const ended = view.receive({
            type: "conversation.ended",
            ...(result.state.keptUntil
              ? { keptUntil: result.state.keptUntil }
              : {}),
          });
          closeConversation(scope);
          if (ended) publishConversation(ended);
          return;
        }
        const state = publish(result.state);
        if (!state) return;
        publishConversation(state);
        return result;
      });
    },
    [channel, closeConversation, publishConversation],
  );
  const companiesCatalogRef = useRef<OfferedCompany[]>([]);
  companiesCatalogRef.current = companiesCatalog;

  const clearVoice = useCallback(() => {
    realtimeRef.current = null;
    setVoiceActive(false);
    setVoiceStarting(false);
    setCapturing(false);
    setSpeaking(false);
    setGateWaiting(false);
    setInterruption(null);
    setPartialTranscript("");
    setStreamingText("");
    setMicLevel(0);
    pendingTraceRef.current = [];
    setLiveTrace([]);
  }, []);

  const stopVoice = useCallback(() => {
    const rt = realtimeRef.current;
    clearVoice();
    rt?.stop();
  }, [clearVoice]);

  const clearConversation = useCallback(() => {
    stopVoice();
    window.speechSynthesis?.cancel();
    setRealtimeMessages([]);
    setConversation(null);
    setPendingSignIn(null);
    setStreamingText("");
    setDirectoryOrigins([]);
    setTurnBusy(false);
    setErrorBanner(null);
  }, [setConversation, stopVoice]);

  const resetSession = useCallback(() => {
    channel.resetSession();
    clientRef.current = null;
    verifiedAccountRef.current = null;
    receiptSessionRef.current = null;
    pendingConversationSwitch.current = null;
    clearConversation();
    labCaptureRef.current = null;
    setLabEnabled(false);
    setAccount(null);
    setAuthBusy(false);
    setAuthError(null);
    setReceipts([]);
    pendingInbox.reset();
    setPendingItems([]);
    setRefreshingPending(false);
    setPendingRefreshFailed(false);
    companiesCatalogRef.current = [];
    setCompaniesCatalog([]);
  }, [channel, clearConversation, pendingInbox, setReceipts]);

  const endSession = useCallback(() => {
    resetSession();
    setAuthError("Session ended. Please sign in again.");
  }, [resetSession]);

  const handleSessionError = useCallback(
    (err: unknown, client: PoppyExternalClient) => {
      if (client !== clientRef.current) return;
      if (
        err instanceof PoppyApiError &&
        (err.code === "session_changed" || !client.getTokens())
      ) {
        endSession();
      }
    },
    [endSession],
  );

  const authenticate = useCallback(
    async (
      target: string,
      operation: (client: PoppyExternalClient) => Promise<Account>,
      {
        fallback,
        restoring = false,
      }: { fallback?: string; restoring?: boolean } = {},
    ) => {
      const previous = readVoiceSession(voiceSessionStorage);
      resetSession();
      const current = channel.session.isCurrent;
      const client = new PoppyExternalClient(
        target,
        (tokens) => {
          if (!tokens && current()) endSession();
        },
        voiceSessionStorage,
      );
      clientRef.current = client;
      setAuthBusy(true);
      try {
        const acc = await operation(client);
        if (!current()) return;
        if (typeof acc?.id !== "string" || !acc.id)
          throw new Error("Could not verify account.");
        if (!restoring) await client.rememberVerifiedSession(previous, current);
        client.syncSharedSession();
        if (!current()) return;
        const key = accountReceiptKey(client.getTarget(), acc.id);
        verifiedAccountRef.current = acc;
        const receiptSession = new AccountReceiptSession(
          receiptStorage,
          key,
          () => {
            if (!current()) return false;
            // The shared login can change before this tab receives its event.
            client.syncSharedSession();
            return current();
          },
          setReceipts,
        );
        receiptSessionRef.current = receiptSession;
        receiptSession.refresh(key);
        if (current()) setAccount(acc);
      } catch (err) {
        if (!current()) return;
        resetSession();
        if (restoring)
          setAuthError(
            err instanceof PoppyApiError &&
              err.code === "refresh_coordination_unavailable"
              ? err.message
              : "Could not verify your saved session. Reload to try again or sign in again.",
          );
        else if (fallback)
          setAuthError(err instanceof Error ? err.message : fallback);
      } finally {
        if (current()) setAuthBusy(false);
      }
    },
    [endSession, channel, resetSession, setReceipts],
  );

  useEffect(() => {
    const syncSession = (event: StorageEvent) => {
      let storage: Storage;
      try {
        storage = window.localStorage;
      } catch {
        return;
      }
      if (event.storageArea !== storage) return;
      const client = clientRef.current;
      if (!client) return;
      if (
        event.key === VOICE_SESSION_STORAGE_KEY ||
        event.key === VOICE_LOGOUT_STORAGE_KEY ||
        event.key === null
      )
        client.syncSharedSession();
      if (event.key === SETTINGS_STORAGE_KEY) {
        const target = targetFromSettings(event.newValue);
        if (
          target &&
          target !== client.getTarget() &&
          target !== targetFromSettings(event.oldValue) &&
          target === targetFromSettings(storage.getItem(SETTINGS_STORAGE_KEY))
        ) {
          endSession();
        }
      }
      receiptSessionRef.current?.refresh(event.key);
    };
    window.addEventListener("storage", syncSession);
    return () => window.removeEventListener("storage", syncSession);
  }, [endSession]);

  // Load server config & restore session on mount.
  useEffect(() => {
    const current = channel.session.isCurrent;
    void (async () => {
      try {
        const res = await fetch("/api/config");
        if (!res.ok) throw new Error("Server configuration unavailable.");
        const cfg = (await res.json()) as ServerConfig;
        if (!current()) return;
        const startup = resolveVoiceSession(
          cfg,
          loadInitialSettings().savedTarget,
          voiceSessionStorage,
        );
        if (!startup) throw new Error("Server target unavailable.");
        const { target, tokens } = startup;
        const next = { ...settingsRef.current, target };
        settingsRef.current = next;
        setSettings(next);
        setServerConfig(cfg);
        if (tokens)
          void authenticate(target, (client) => client.restoreSession(tokens), {
            restoring: true,
          });
      } catch {
        if (current())
          setAuthError(
            "Could not load server configuration. Reload to try again.",
          );
      }
    })();
    return () => {
      channel.resetSession();
      pendingConversationSwitch.current = null;
      const rt = realtimeRef.current;
      realtimeRef.current = null;
      rt?.stop();
      window.speechSynthesis?.cancel();
    };
  }, [authenticate, channel]);

  const [, redrawProposalClock] = useState(0);
  const proposalNow = Date.now();
  const nextProposalExpiry = pendingProposals(conversation, proposalNow).reduce(
    (next, p) => Math.min(next, Date.parse(p.expiresAt)),
    Infinity,
  );
  useEffect(() => {
    if (nextProposalExpiry === Infinity) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refreshAtExpiry = () => {
      const remaining = nextProposalExpiry - Date.now();
      if (remaining <= 0) redrawProposalClock((tick) => tick + 1);
      else
        timer = setTimeout(refreshAtExpiry, Math.min(remaining, 2_147_483_647));
    };
    refreshAtExpiry();
    return () => clearTimeout(timer);
  }, [nextProposalExpiry]);

  // Keep gpt-realtime's `<live_state>` synced with Poppy's connected Companies & proposals
  useEffect(() => {
    if (!realtimeRef.current || conversationRef.current !== conversation)
      return;
    if (!conversation) {
      realtimeRef.current.updateLiveState(
        "Connected companies: none yet.\nPending approvals: none.",
      );
      return;
    }
    const companiesLine =
      conversation.companies.length > 0
        ? `Connected companies: ${conversation.companies
            .map(
              (c) =>
                `${c.name} (${c.signedIn ? "signed in" : c.signingIn ? "signing in" : "signed out"})`,
            )
            .join(", ")}.`
        : "Connected companies: none yet.";
    const waiting = pendingProposals(conversation);
    const proposalsLine =
      waiting.length > 0
        ? `Pending approvals: ${waiting.map((p) => `${p.company.name}: ${p.spoken}`).join(" | ")}.`
        : "Pending approvals: none.";
    realtimeRef.current.updateLiveState(`${companiesLine}\n${proposalsLine}`);
  }, [conversation, nextProposalExpiry, voiceActive]);

  const refreshPendingInbox = useCallback(
    (defer = false) => {
      const client = clientRef.current;
      if (!client || !verifiedAccountRef.current) return;
      const current = channel.session.isCurrent;
      setRefreshingPending(true);
      const read = {
        load: async (signal: AbortSignal) =>
          current() ? client.listPending(signal) : undefined,
        publish: (items: PendingItem[] | undefined) => {
          if (!current()) return;
          setPendingItems(items ?? []);
          setPendingRefreshFailed(items === undefined);
          setRefreshingPending(false);
        },
        onError: (err: unknown) => {
          if (current()) handleSessionError(err, client);
        },
      };
      if (defer) pendingInbox.invalidate(read);
      else return pendingInbox.refresh(read);
    },
    [channel, handleSessionError, pendingInbox],
  );

  useEffect(() => {
    if (account && verifiedAccountRef.current === account)
      void refreshPendingInbox();
  }, [account, refreshPendingInbox]);

  useEffect(() => {
    const client = clientRef.current;
    if (!account || !client || verifiedAccountRef.current !== account) return;
    const current = channel.session.isCurrent;
    let cancelled = false;
    void client
      .listCompanies(language)
      .then((list) => {
        if (!cancelled && current()) setCompaniesCatalog(list);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [account, channel, language]);

  const buildModelChoice = useCallback((): ModelChoice => {
    const s = settingsRef.current;
    if (s.modelProvider === "demo") {
      return { provider: "demo" };
    }
    const key = s.modelApiKey.trim();
    if (
      !key &&
      !(
        s.modelProvider === "openai-compatible" &&
        serverConfig?.hasServerOpenAiKey
      )
    ) {
      return { provider: "demo" };
    }
    return {
      provider: s.modelProvider,
      ...(key ? { apiKey: key } : {}),
      ...(s.modelName.trim() ? { model: s.modelName.trim() } : {}),
    };
  }, [serverConfig?.hasServerOpenAiKey]);

  const hasOpenAiKey =
    serverConfig?.hasServerOpenAiKey ||
    (settings.modelProvider === "openai-compatible" &&
      settings.modelApiKey.trim().length > 0);

  const openSignIn = useCallback(
    (client: PoppyExternalClient, link: SignInLink) => {
      setPendingSignIn(link);
      window.open(
        client.resolveSignInUrl(link.url),
        "_blank",
        "noopener,noreferrer",
      );
    },
    [],
  );

  const runAnswerChoice = useCallback(
    async (convId: string, answer: Answer, continuationKey?: string) => {
      const client = clientRef.current;
      const canChoose = () =>
        canChooseAnswer(conversationRef.current, convId, answer);
      if (!client || !canChoose()) return;
      const current = channel.conversation.isCurrent;
      setTurnBusy(true);
      setErrorBanner(null);
      setStreamingText("");
      try {
        const model = buildModelChoice();
        const result = await enqueueMutation(async (signal) => {
          if (!current() || !canChoose()) return;
          if (continuationKey) {
            const view = conversationRef.current;
            const offer = signInContinuation(view);
            if (
              offer?.key !== continuationKey ||
              !continuationRef.current?.claim(offer, {
                signedIn:
                  view?.companies
                    .filter((c) => c.signedIn && !c.accessLost)
                    .map((c) => c.origin) ?? [],
                pendingProposal: hasPendingProposal(view),
              })
            )
              return;
          }
          return client.answerChoiceStream(
            convId,
            { answer, model, language: languageRef.current },
            (ev) => {
              if (current() && !signal.aborted && ev.type === "message.delta")
                setStreamingText((prev) => prev + ev.text);
            },
            signal,
          );
        });
        if (!current() || !conversationRef.current?.active || !result) return;
        if (result.signIn) openSignIn(client, result.signIn);
      } catch (err) {
        handleSessionError(err, client);
        if (current())
          setErrorBanner(
            err instanceof Error ? err.message : "Could not send answer.",
          );
      } finally {
        if (current()) {
          setStreamingText("");
          setTurnBusy(false);
        }
      }
    },
    [
      buildModelChoice,
      enqueueMutation,
      channel,
      handleSessionError,
      openSignIn,
    ],
  );

  // Only /events advances the transcript. New pending proposals can block the queue immediately.
  const convId = conversation?.id;
  const subscribedScope = channel.conversation;
  useEffect(() => {
    const client = clientRef.current;
    if (
      !client ||
      !account ||
      verifiedAccountRef.current !== account ||
      !convId ||
      conversationRef.current?.id !== convId
    )
      return;
    const scope = subscribedScope;
    const view = conversationView.current;
    if (!view?.state.active) return;
    let active = true;
    const unsubscribe = client.subscribeConversationEvents(
      convId,
      (ev) => {
        if (!active || !scope.isCurrent() || conversationView.current !== view)
          return;
        const previous = view.state;
        const next = view.receive(ev);
        if (!next) return;
        if (!next.active) closeConversation(scope);
        publishConversation(next);
        if (
          ev.type === "state" ||
          ev.type === "messages.replaced" ||
          ev.type === "proposal.created" ||
          ev.type === "proposal.updated" ||
          ev.type === "proposal.replaced"
        )
          void receiptSessionRef.current?.record(view.authoritative);
        if (affectsPendingInbox(ev)) void refreshPendingInbox(true);
        if (ev.type === "signin.completed" || ev.type === "signin.failed") {
          setPendingSignIn((link) =>
            link?.company === ev.company.origin ? null : link,
          );
          if (ev.type === "signin.completed" && realtimeRef.current) {
            // Local speech cannot ask the model to make another tool call.
            repeatLocally(
              languageRef.current === "es"
                ? "Sesión iniciada."
                : "Sign-in complete.",
              languageRef.current,
            );
          }
        }
        const continuation = newSignInContinuation(previous, next);
        if (continuation) {
          void runAnswerChoice(convId, continuation.answer, continuation.key);
        }
      },
      scope.signal,
    );
    return () => {
      active = false;
      unsubscribe();
    };
  }, [
    account,
    convId,
    subscribedScope,
    closeConversation,
    refreshPendingInbox,
    runAnswerChoice,
    publishConversation,
  ]);

  const handleSendText = useCallback(
    async (text: string) => {
      const clean = text.trim();
      const client = clientRef.current;
      const activeConv = conversationRef.current;
      if (!clean || !client || !activeConv?.active) return;
      const current = channel.conversation.isCurrent;
      setTurnBusy(true);
      setErrorBanner(null);
      setStreamingText("");
      try {
        const model = buildModelChoice();
        const result = await enqueueMutation(async (signal) => {
          if (!current()) return;
          if (
            !canSendConversationMessage(conversationRef.current, activeConv.id)
          )
            throw new Error(REVIEW_PENDING);
          return client.sendMessageStream(
            activeConv.id,
            { text: clean, model, language: languageRef.current },
            (ev) => {
              if (current() && !signal.aborted && ev.type === "message.delta")
                setStreamingText((prev) => prev + ev.text);
            },
            signal,
          );
        });
        if (current() && result?.signIn) openSignIn(client, result.signIn);
      } catch (err) {
        handleSessionError(err, client);
        if (current())
          setErrorBanner(
            err instanceof Error ? err.message : "Could not send message.",
          );
      } finally {
        if (current()) {
          setStreamingText("");
          setTurnBusy(false);
        }
      }
    },
    [
      buildModelChoice,
      enqueueMutation,
      channel,
      handleSessionError,
      openSignIn,
    ],
  );

  const handleRealtimeToolCall = useCallback(
    async (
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
        if (!current() || !conversationRef.current?.active) return;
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
      const startedAt = performance.now();
      const stepId = `${name}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const makeLabel = () => {
        if (name === "web_search") {
          const q =
            typeof args.query === "string" ? args.query.slice(0, 60) : "";
          return q ? `Web search: "${q}"` : "Web search";
        }
        if (name === "read_webpage") {
          const u = typeof args.url === "string" ? args.url : "";
          try {
            return `Read page: ${new URL(u).hostname}`;
          } catch {
            return "Read webpage";
          }
        }
        if (name === "search_poppy_directory") {
          const probe =
            typeof args.probe_url === "string" ? args.probe_url.trim() : "";
          const q = typeof args.query === "string" ? args.query.trim() : "";
          return probe
            ? `Probe poppy.json: ${probe}`
            : q
              ? `Poppy Directory: "${q}"`
              : "Poppy Directory";
        }
        if (name === "ask_poppy_agent") {
          const comp = typeof args.company === "string" ? args.company : "";
          const req =
            typeof args.request === "string" ? args.request.slice(0, 55) : "";
          return comp
            ? `Poppy → ${comp}`
            : req
              ? `Poppy: "${req}"`
              : "Calling Poppy";
        }
        if (name === "decide_proposal") {
          return args.decision === "approve"
            ? "Approve proposal (Operations v3)"
            : "Decline proposal";
        }
        if (name === "open_company_signin") {
          const comp = typeof args.company === "string" ? args.company : "";
          return `Open sign-in: ${comp || "company"}`;
        }
        if (name === "get_inbox_and_receipts") {
          return "Check pending inbox & receipts";
        }
        return name;
      };

      const initialStep: ToolTraceStep = {
        id: stepId,
        tool: name,
        label: makeLabel(),
        status: "running",
        input: args,
      };
      pendingTraceRef.current = [...pendingTraceRef.current, initialStep];
      setLiveTrace([...pendingTraceRef.current]);

      const updateStepProgress = (note: string) => {
        const clean = note.trim();
        if (!current() || !clean) return;
        pendingTraceRef.current = pendingTraceRef.current.map((s) =>
          s.id === stepId
            ? {
                ...s,
                nestedSteps: [
                  ...(s.nestedSteps ?? []).slice(-5),
                  clean.slice(0, 140),
                ],
              }
            : s,
        );
        setLiveTrace([...pendingTraceRef.current]);
      };

      const finishStep = (
        status: "done" | "error",
        output: Record<string, unknown>,
        extra?: {
          sources?: Array<{ title: string; url: string }>;
          nestedSteps?: string[];
        },
      ): Record<string, unknown> => {
        if (!current()) return interrupted;
        const durationMs = Math.round(performance.now() - startedAt);
        pendingTraceRef.current = pendingTraceRef.current.map((s) =>
          s.id === stepId
            ? {
                ...s,
                status,
                durationMs,
                output,
                ...(extra?.sources?.length ? { sources: extra.sources } : {}),
                ...(extra?.nestedSteps?.length
                  ? { nestedSteps: extra.nestedSteps }
                  : {}),
              }
            : s,
        );
        setLiveTrace([...pendingTraceRef.current]);
        return output;
      };

      const requireTap = () => {
        if (!current()) return interrupted;
        setErrorBanner(TAP_TO_DECIDE);
        return finishStep("error", {
          ok: false,
          requires_tap: true,
          message: TAP_TO_DECIDE,
        });
      };
      if (
        name === "ask_poppy_agent" &&
        hasPendingProposal(conversationRef.current)
      ) {
        return finishStep("error", {
          ok: false,
          requires_tap: true,
          message: REVIEW_PENDING,
        });
      }
      if (name === "decide_proposal" && !conversationRef.current)
        return requireTap();
      let activeConv = conversationRef.current ?? undefined;

      if (name === "ask_poppy_agent") {
        const requestText =
          typeof args.request === "string" ? args.request.trim() : "";
        const companyHint =
          typeof args.company === "string" ? args.company.trim() : "";
        if (!requestText) {
          return finishStep("error", {
            ok: false,
            error: "request is required.",
          });
        }

        if (!activeConv?.active)
          return finishStep("error", {
            ok: false,
            error: "No active Poppy conversation.",
          });

        try {
          // Resolve company origin if a company name was given
          let companyOrigin: string | undefined;
          if (companyHint) {
            const lower = companyHint.toLowerCase();
            const match = activeConv.companies.find(
              (c) =>
                c.name.toLowerCase().includes(lower) ||
                c.origin.toLowerCase() === lower,
            );
            if (match) {
              companyOrigin = match.origin;
            } else if (activeConv.companies.length === 0) {
              const offered = companiesCatalogRef.current.find(
                (o) =>
                  o.name.toLowerCase().includes(lower) ||
                  o.url.toLowerCase() === lower,
              );
              if (offered) {
                activeConv = await startToolConversation(offered.url);
                if (!activeConv || !current()) return interrupted;
                companyOrigin = offered.url;
              }
            }
          }

          setTurnBusy(true);
          const convId = activeConv.id;
          const result = await enqueueMutation(async (signal) => {
            if (!current()) return;
            if (!canSendConversationMessage(conversationRef.current, convId))
              throw new Error(REVIEW_PENDING);
            const model = buildModelChoice();
            return client.sendMessageStream(
              convId,
              {
                text: requestText,
                ...(companyOrigin ? { company: companyOrigin } : {}),
                model,
                language: languageRef.current,
              },
              (ev) => {
                if (ev.type === "message.delta" && ev.text.trim()) {
                  updateStepProgress(ev.text);
                }
              },
              signal,
            );
          }, context.signal);
          if (!current() || !result) return interrupted;
          if (result.signIn) openSignIn(client, result.signIn);

          const agentReplies = result.messages
            .filter((m) => m.from === "agent")
            .map((m) => m.spoken || m.text);
          const nestedSteps = result.messages
            .flatMap((m) => m.steps ?? [])
            .map((s) => s.text)
            .filter(Boolean);
          const waiting = pendingProposals(conversationRef.current).map(
            (p) => ({
              id: p.id,
              company: p.company.name,
              spoken: p.spoken,
              terms: p.terms,
            }),
          );
          const needsSignIn = result.messages.some((m) =>
            m.choices?.some((ch) => "signin" in ch.answer),
          );

          return finishStep(
            "done",
            {
              ok: true,
              reply: agentReplies.join(" "),
              signInOpened: Boolean(result.signIn),
              needsSignIn,
              pendingProposals: waiting,
              companies: result.state.companies.map((c) => ({
                name: c.name,
                signedIn: c.signedIn,
              })),
            },
            { nestedSteps },
          );
        } catch (err) {
          handleSessionError(err, client);
          return finishStep("error", {
            ok: false,
            error:
              err instanceof Error ? err.message : "Poppy tool call failed.",
          });
        } finally {
          if (currentConversation()) setTurnBusy(false);
        }
      }

      if (name === "decide_proposal") {
        const decision =
          args.decision === "approve" || args.decision === "decline"
            ? args.decision
            : null;
        if (!decision) {
          return finishStep("error", { ok: false, error: "Invalid decision." });
        }
        const pending = pendingVoiceProposal(activeConv ?? null);
        if (
          !activeConv ||
          !pending ||
          !context.proposalKey ||
          proposalKey(activeConv) !== context.proposalKey
        )
          return requireTap();
        const convId = activeConv.id;
        const settingsAtCheck = settingsRef.current;
        const decisionCurrent = () =>
          current() &&
          context.transcriptFresh() &&
          proposalKey(conversationRef.current) === context.proposalKey &&
          settingsRef.current.useJev === settingsAtCheck.useJev &&
          settingsRef.current.jevApiKey === settingsAtCheck.jevApiKey;
        setTurnBusy(true);
        try {
          let rejection: Record<string, unknown> | undefined;
          const res = await enqueueMutation(async (signal) => {
            if (!current()) return;
            const problem = await voiceDecisionProblem({
              proposal: pending,
              decision,
              text: context.takeTranscript(),
              current: decisionCurrent,
              useJev: settingsAtCheck.useJev,
              jevKey: settingsAtCheck.jevApiKey,
            });
            if (!current()) return;
            if (
              problem === "tap" ||
              !decisionCurrent() ||
              !canDecideProposal(
                conversationRef.current,
                convId,
                proposalRef(pending),
                decision,
              )
            ) {
              rejection = requireTap();
              return;
            }
            if (problem === "explicit") {
              rejection = finishStep("error", {
                ok: false,
                needs_confirmation: true,
                message:
                  decision === "approve"
                    ? `Ask the user to say “${explicitApprovalPhrase(pending, languageRef.current)}” or use the proposal card.`
                    : "Ask the user to say ‘decline this proposal’ or ‘rechazo esta propuesta’, or use the proposal card.",
              });
              return;
            }
            return client.decideProposal(
              convId,
              pending.id,
              {
                company: pending.company.origin,
                revision: pending.revision,
                decision,
              },
              signal,
            );
          }, context.signal);
          if (!current()) return interrupted;
          if (!res) return rejection ?? interrupted;
          return finishStep("done", {
            ok: true,
            state: res.proposal.state,
            result: res.proposal.result ?? res.proposal.spoken,
          });
        } catch (err) {
          handleSessionError(err, client);
          return finishStep("error", {
            ok: false,
            error:
              err instanceof Error ? err.message : "Proposal decision failed.",
          });
        } finally {
          if (currentConversation()) setTurnBusy(false);
        }
      }

      if (name === "web_search") {
        const query = typeof args.query === "string" ? args.query.trim() : "";
        if (!query) {
          return finishStep("error", {
            ok: false,
            error: "query is required.",
          });
        }
        setTurnBusy(true);
        try {
          const headers: Record<string, string> = {
            "content-type": "application/json",
          };
          const key =
            settingsRef.current.modelProvider === "openai-compatible"
              ? settingsRef.current.modelApiKey.trim()
              : "";
          if (key) headers["x-openai-api-key"] = key;

          const res = await fetch("/api/web-search", {
            method: "POST",
            headers,
            body: JSON.stringify({ query, language: languageRef.current }),
          });
          const data = (await res.json().catch(() => ({}))) as {
            answer?: string;
            sources?: Array<{ title: string; url: string }>;
            error?: string;
          };
          if (!res.ok) {
            return finishStep("error", {
              ok: false,
              error: data.error ?? "Web search failed.",
            });
          }
          return finishStep(
            "done",
            {
              ok: true,
              answer: data.answer ?? "",
              sources: data.sources ?? [],
            },
            { ...(data.sources ? { sources: data.sources } : {}) },
          );
        } catch (err) {
          handleSessionError(err, client);
          return finishStep("error", {
            ok: false,
            error: err instanceof Error ? err.message : "Web search failed.",
          });
        } finally {
          if (currentConversation()) setTurnBusy(false);
        }
      }

      if (name === "read_webpage") {
        const url = typeof args.url === "string" ? args.url.trim() : "";
        if (!url) {
          return finishStep("error", { ok: false, error: "url is required." });
        }
        setTurnBusy(true);
        try {
          const res = await fetch("/api/web-read", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ url }),
          });
          const data = (await res.json().catch(() => ({}))) as {
            url?: string;
            title?: string;
            excerpt?: string;
            error?: string;
          };
          if (!res.ok) {
            return finishStep("error", {
              ok: false,
              error: data.error ?? "Could not read webpage.",
            });
          }
          return finishStep(
            "done",
            {
              ok: true,
              title: data.title ?? url,
              excerpt: data.excerpt ?? "",
            },
            {
              sources: [{ title: data.title ?? url, url: data.url ?? url }],
            },
          );
        } catch (err) {
          handleSessionError(err, client);
          return finishStep("error", {
            ok: false,
            error:
              err instanceof Error ? err.message : "Could not read webpage.",
          });
        } finally {
          if (currentConversation()) setTurnBusy(false);
        }
      }

      if (name === "search_poppy_directory") {
        setTurnBusy(true);
        setDirectoryOrigins([]);
        try {
          const res = await fetch("/api/directory", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              ...(typeof args.query === "string" ? { query: args.query } : {}),
              ...(typeof args.category === "string"
                ? { category: args.category }
                : {}),
              channels: args.channels,
              explicitApproval: args.explicitApproval,
              ...(typeof args.probe_url === "string"
                ? { probe_url: args.probe_url }
                : {}),
            }),
          });
          const data = (await res.json().catch(() => ({}))) as Record<
            string,
            unknown
          >;
          if (!res.ok) {
            return finishStep("error", {
              ok: false,
              error:
                typeof data.error === "string"
                  ? data.error
                  : "Poppy Directory lookup failed.",
            });
          }
          if (!current()) return interrupted;
          if (Array.isArray(data.services))
            setDirectoryOrigins(
              data.services.slice(0, 5).flatMap((item) => {
                const origin = item?.origin;
                if (typeof origin !== "string" || !URL.canParse(origin))
                  return [];
                const parsed = new URL(origin);
                return parsed.protocol === "https:" && parsed.origin === origin
                  ? [origin]
                  : [];
              }),
            );
          return finishStep("done", { ok: true, ...data });
        } catch (err) {
          handleSessionError(err, client);
          return finishStep("error", {
            ok: false,
            error:
              err instanceof Error
                ? err.message
                : "Could not reach Poppy Directory.",
          });
        } finally {
          if (currentConversation()) setTurnBusy(false);
        }
      }

      if (name === "get_inbox_and_receipts") {
        const items = await refreshPendingInbox();
        if (!current()) return interrupted;
        const recentReceipts = receiptsRef.current.slice(0, 10).map((r) => ({
          company: r.company.name,
          summary: r.result || r.summary,
          reference: r.reference,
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

      if (name === "open_company_signin") {
        if (!activeConv?.active)
          return finishStep("error", {
            ok: false,
            error: "No active Poppy conversation.",
          });
        try {
          const companyHint =
            typeof args.company === "string" ? args.company.trim() : "";
          const access = args.access === "write" ? "write" : "read";
          const lower = companyHint.toLowerCase();

          let targetCompany = activeConv.companies.find(
            (c) =>
              !lower ||
              c.name.toLowerCase().includes(lower) ||
              c.origin.toLowerCase() === lower,
          );

          if (!targetCompany && lower) {
            const offered = companiesCatalogRef.current.find(
              (o) =>
                o.name.toLowerCase().includes(lower) ||
                o.url.toLowerCase() === lower,
            );
            if (offered) {
              activeConv = await startToolConversation(offered.url);
              if (!activeConv || !current()) return interrupted;
              targetCompany = activeConv.companies[0];
            }
          }

          if (!targetCompany) {
            return finishStep("error", {
              ok: false,
              error: "No matching connected Company found for sign-in.",
            });
          }

          const convId = activeConv.id;
          const origin = targetCompany.origin;
          const link = await channel.conversation.enqueue((signal) => {
            if (
              !current() ||
              !canStartCompanySignIn(conversationRef.current, convId, origin)
            )
              return;
            return client.startSignIn(
              convId,
              origin,
              access,
              AbortSignal.any([signal, context.signal]),
            );
          });
          if (!current() || !link) return interrupted;
          openSignIn(client, link);
          return finishStep("done", {
            ok: true,
            company: targetCompany.name,
            access,
            message:
              "One-time sign-in tab opened. Wait for the user to finish signing in.",
          });
        } catch (err) {
          handleSessionError(err, client);
          return finishStep("error", {
            ok: false,
            error:
              err instanceof Error ? err.message : "Could not start sign-in.",
          });
        }
      }

      return finishStep("error", { ok: false, error: `Unknown tool: ${name}` });
    },
    [
      buildModelChoice,
      enqueueMutation,
      channel,
      handleSessionError,
      openSignIn,
      refreshPendingInbox,
      setConversation,
    ],
  );

  const startVoice = useCallback(
    async (muted = false) => {
      if (realtimeRef.current || !verifiedAccountRef.current) return;
      setErrorBanner(null);
      window.speechSynthesis?.cancel();
      setVoiceStarting(true);
      const voiceCurrent = (): boolean => realtimeRef.current === rt;
      const rt: RealtimeWebRtcController = new RealtimeWebRtcController({
        getOpenAiKey: () =>
          settingsRef.current.modelProvider === "openai-compatible"
            ? settingsRef.current.modelApiKey
            : "",
        getLanguage: () => languageRef.current,
        getVoice: () => settingsRef.current.realtimeVoice || "marin",
        jevTurnEnd: settingsRef.current.jevTurnEnd,
        jevParallel: settingsRef.current.jevParallel,
        checkTurnEnd: async (text, signal) => {
          const result = await checkJev(
            "turn-end",
            settingsRef.current.jevApiKey,
            {
              text,
              language: languageRef.current,
            },
            signal,
          );
          return result?.enabled === true &&
            typeof result.complete === "number" &&
            Number.isFinite(result.complete) &&
            result.complete >= 0 &&
            result.complete <= 1
            ? result.complete
            : undefined;
        },
        getProposalKey: () => proposalKey(conversationRef.current),
        onLevel: (rms) => {
          if (voiceCurrent()) setMicLevel(rms);
        },
        onUserSpeaking: (isCap) => {
          if (!voiceCurrent()) return;
          setCapturing(isCap);
          if (isCap) setStreamingText("");
        },
        onAssistantSpeaking: (isSpk) => {
          if (voiceCurrent()) setSpeaking(isSpk);
        },
        onGateWaiting: (waiting) => {
          if (voiceCurrent()) setGateWaiting(waiting);
        },
        onInterruption: (source) => {
          if (!voiceCurrent()) return;
          setInterruption(source);
          if (source) setStreamingText("");
        },
        beginLabTurn: (mode) =>
          voiceCurrent() ? labCaptureRef.current?.beginTurn(mode) : undefined,
        onUserPartialTranscript: (text) => {
          if (voiceCurrent()) setPartialTranscript(text);
        },
        onUserTranscript: (text) => {
          if (!voiceCurrent()) return;
          setRealtimeMessages((prev) => [...prev, { from: "user", text }]);
        },
        onAssistantDelta: (delta) => {
          if (voiceCurrent()) setStreamingText((prev) => prev + delta);
        },
        onAssistantTranscript: (text) => {
          if (!voiceCurrent()) return;
          setStreamingText("");
          const attachedTrace = pendingTraceRef.current;
          pendingTraceRef.current = [];
          setLiveTrace([]);
          setRealtimeMessages((prev) => [
            ...prev,
            {
              from: "agent",
              text,
              ...(attachedTrace.length > 0 ? { trace: attachedTrace } : {}),
            },
          ]);
        },
        onToolCall: (name, args, context) =>
          voiceCurrent()
            ? handleRealtimeToolCall(name, args, context)
            : Promise.resolve({
                ok: false,
                error: "Voice turn was interrupted.",
              }),
        onError: (msg) => {
          if (voiceCurrent()) setErrorBanner(msg);
        },
        onTransportFailure: (msg) => {
          if (!voiceCurrent()) return;
          clearVoice();
          setErrorBanner(msg);
        },
      });

      realtimeRef.current = rt;
      try {
        rt.setMuted(muted);
        await rt.start();
        if (!voiceCurrent()) return;
        setVoiceActive(true);
        setMicMuted(muted);
        setVoiceStarting(false);
      } catch (err) {
        if (!voiceCurrent()) return;
        clearVoice();
        setErrorBanner(
          err instanceof Error ? err.message : "WebRTC Realtime failed.",
        );
      }
    },
    [clearVoice, handleRealtimeToolCall],
  );

  const handleToggleVoice = useCallback(async () => {
    if (pendingConversationSwitch.current) return;
    if (realtimeRef.current) {
      stopVoice();
      return;
    }
    if (!verifiedAccountRef.current) return;
    if (!hasOpenAiKey) {
      setErrorBanner(
        "Add an OpenAI API key in Settings to start Full-Duplex WebRTC voice.",
      );
      setSettingsOpen(true);
      return;
    }
    await startVoice();
  }, [hasOpenAiKey, startVoice, stopVoice]);

  const replaceConversation = useCallback(
    async (
      load: (
        client: PoppyExternalClient,
        signal: AbortSignal,
      ) => Promise<ConversationState>,
      fallbackError: string,
    ) => {
      const client = clientRef.current;
      if (!client || !verifiedAccountRef.current) return;
      const resumeVoice =
        realtimeRef.current !== null ||
        pendingConversationSwitch.current?.resumeVoice === true;
      pendingConversationSwitch.current = { resumeVoice };
      channel.switchConversation();
      clearConversation();
      setVoiceStarting(true);
      const attempt = channel.beginReplacement();
      try {
        const conv = await abortable(attempt.signal, () =>
          load(client, attempt.signal),
        );
        if (!attempt.commit(conv.id, conv.active ? "open" : "ended")) return;
        setConversation(conv);
        // Only reconnect once speech can be routed to the new conversation.
        pendingConversationSwitch.current = null;
        if (resumeVoice) void startVoice(micMuted);
        else setVoiceStarting(false);
      } catch (err) {
        handleSessionError(err, client);
        if (!attempt.isCurrent()) return;
        pendingConversationSwitch.current = null;
        setVoiceStarting(false);
        setErrorBanner(err instanceof Error ? err.message : fallbackError);
      } finally {
        attempt.cancel();
      }
    },
    [
      channel,
      handleSessionError,
      micMuted,
      setConversation,
      startVoice,
      clearConversation,
    ],
  );

  const handleOpenPendingConversation = (convId: string) => {
    if (conversationRef.current?.id === convId) return;
    return replaceConversation(
      (client, signal) => client.getConversation(convId, signal),
      "Could not load conversation.",
    );
  };

  const startFreshConversation = (companyUrl?: string) =>
    replaceConversation(
      (client, signal) => client.startConversation(companyUrl, signal),
      "Could not start conversation.",
    );

  const startInitialConversation = useEffectEvent(() => {
    if (!conversationRef.current && !pendingConversationSwitch.current)
      void startFreshConversation();
  });

  // Auto-start once per authenticated session, not when switching conversations.
  useEffect(() => {
    if (account && verifiedAccountRef.current === account)
      startInitialConversation();
  }, [account]);

  const exportLabCapture = () => {
    const capture = labCaptureRef.current;
    if (!capture) return;
    const url = URL.createObjectURL(
      new Blob([capture.exportJson()], { type: "application/json" }),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = "voice-lab-turns.json";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  };

  const authenticateManually = (
    operation: (client: PoppyExternalClient) => Promise<Account>,
    fallback: string,
  ) => {
    const target = settingsRef.current.target;
    if (serverConfig?.allowedTargets.includes(target))
      void authenticate(target, operation, { fallback });
  };

  const handleCreatePasskey = (label: string) =>
    authenticateManually(
      async (client) => (await client.createAccountWithPasskey(label)).account,
      "Passkey creation failed.",
    );

  const handleSignInPasskey = () =>
    authenticateManually(
      async (client) => (await client.signInWithPasskey()).account,
      "Passkey sign-in failed.",
    );

  const handleConnectTokens = (tokens: SessionTokens) =>
    authenticateManually(
      (client) => client.connectTokens(tokens),
      "Could not verify session tokens.",
    );

  const handleSignOut = () => {
    const client = clientRef.current;
    resetSession();
    void client?.signOut().catch(() => {});
  };

  const handleSaveSettings = (next: AppSettings) => {
    if (!serverConfig?.allowedTargets.includes(next.target)) return;
    const targetChanged = next.target !== settingsRef.current.target;
    if (targetChanged) handleSignOut();
    settingsRef.current = next;
    setSettings(next);
    try {
      const withoutKeys: AppSettings = {
        ...next,
        modelApiKey: "",
        jevApiKey: "",
      };
      localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(withoutKeys));
      if (next.rememberKeys) {
        localStorage.setItem(
          KEYS_STORAGE_KEY,
          JSON.stringify({
            modelApiKey: next.modelApiKey,
            jevApiKey: next.jevApiKey,
          }),
        );
      } else {
        localStorage.removeItem(KEYS_STORAGE_KEY);
      }
    } catch {
      // Ignore storage errors
    }
  };

  const handleDecideProposal = async (
    proposal: Proposal,
    decision: "approve" | "decline" | "retry" | "settle",
    outcome?: "done" | "not_done",
  ) => {
    const client = clientRef.current;
    if (!client || !conversation) return;
    const ref = proposalRef(proposal);
    const canDecide = () =>
      canDecideProposal(
        conversationRef.current,
        conversation.id,
        ref,
        decision,
      );
    if (!canDecide()) return;
    const current = channel.conversation.isCurrent;
    setTurnBusy(true);
    setErrorBanner(null);
    try {
      realtimeRef.current?.invalidateTurn();
      const res = await enqueueMutation(async (signal) => {
        if (!current() || !canDecide()) return;
        return client.decideProposal(
          conversation.id,
          proposal.id,
          {
            company: proposal.company.origin,
            revision: proposal.revision,
            decision,
            ...(outcome ? { outcome } : {}),
          },
          signal,
        );
      });
      if (current() && res && realtimeRef.current) {
        realtimeRef.current.notifyEvent(
          `The user clicked ${decision} on the ${proposal.company.name} proposal. Result: ${res.proposal.result ?? res.proposal.state}. Inform the user briefly.`,
        );
      }
    } catch (err) {
      handleSessionError(err, client);
      if (current())
        setErrorBanner(
          err instanceof Error ? err.message : "Could not submit decision.",
        );
    } finally {
      if (current()) setTurnBusy(false);
    }
  };

  const handleCompanySignIn = async (companyOrigin: string) => {
    const client = clientRef.current;
    if (!client || !conversation) return;
    const { id } = conversation;
    const canSignIn = () =>
      canStartCompanySignIn(conversationRef.current, id, companyOrigin);
    if (!canSignIn()) return;
    const scope = channel.conversation;
    setErrorBanner(null);
    try {
      const link = await scope.enqueue((signal) => {
        if (canSignIn())
          return client.startSignIn(id, companyOrigin, "read", signal);
      });
      if (scope.isCurrent() && link) openSignIn(client, link);
    } catch (err) {
      handleSessionError(err, client);
      if (scope.isCurrent())
        setErrorBanner(
          err instanceof Error ? err.message : "Could not start sign-in.",
        );
    }
  };

  const lastVoiceReply = useMemo(
    () =>
      realtimeMessages.filter((message) => message.from === "agent").at(-1)
        ?.text,
    [realtimeMessages],
  );
  const voiceMode =
    realtimeRef.current?.mode ??
    (settings.jevParallel ? "parallel" : settings.jevTurnEnd ? "jev" : "vad");
  const waitingForTurnEnd = voiceMode === "jev" && gateWaiting;
  const voicePhase: VoicePhase = useMemo(() => {
    if (!voiceActive) return "idle";
    if (micMuted) return "muted";
    if (capturing) return "capturing";
    if ((turnBusy || waitingForTurnEnd) && !speaking) return "thinking";
    if (speaking) return "speaking";
    return "listening";
  }, [voiceActive, micMuted, capturing, turnBusy, waitingForTurnEnd, speaking]);

  const voiceStatusLabel = useMemo(() => {
    switch (voicePhase) {
      case "idle":
        return copy.stateIdle;
      case "listening":
        return copy.stateListening;
      case "capturing":
        return copy.stateCapturing;
      case "thinking":
        return copy.stateThinking;
      case "speaking":
        return copy.stateSpeaking;
      case "muted":
        return copy.stateMuted;
    }
  }, [voicePhase, copy]);

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <span className="brand-dot" aria-hidden="true" />
          <div>
            <div className="brand-title">{copy.appName}</div>
            <div className="brand-sub">{copy.subtitle}</div>
          </div>
        </div>

        <div className="topbar-controls">
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => setAboutOpen(true)}
          >
            {language === "es" ? "Acerca de este sitio" : "About this site"}
          </button>

          {account && (
            <>
              <div className="lang-select-wrap">
                <Globe size={14} />
                <select
                  aria-label="Language"
                  className="lang-select"
                  value={language}
                  onChange={(e) => setLanguage(e.target.value as Language)}
                >
                  {LANGUAGES.map((lang) => (
                    <option key={lang} value={lang}>
                      {LANGUAGE_LABELS[lang]}
                    </option>
                  ))}
                </select>
              </div>

              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => setSettingsOpen(true)}
              >
                <Settings size={15} />
                <span>{copy.settings}</span>
              </button>

              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => void handleSignOut()}
                title={copy.signOut}
              >
                <LogOut size={15} />
                <span className="hide-sm">{copy.signOut}</span>
              </button>
            </>
          )}
        </div>
      </header>

      {!account ? (
        <main className="main-centered">
          <AuthPanel
            copy={copy}
            target={settings.target}
            allowedTargets={serverConfig?.allowedTargets ?? []}
            busy={authBusy || !serverConfig}
            error={authError}
            onChangeTarget={(t) =>
              handleSaveSettings({ ...settings, target: t })
            }
            onCreatePasskey={(l) => void handleCreatePasskey(l)}
            onSignInPasskey={() => void handleSignInPasskey()}
            onConnectTokens={(tokens) => void handleConnectTokens(tokens)}
          />
        </main>
      ) : (
        <main className="workspace">
          <aside className="voice-column">
            <div className="voice-card">
              <VoiceOrb
                phase={voicePhase}
                level={micLevel}
                statusLabel={voiceStatusLabel}
                onClick={() => void handleToggleVoice()}
              />

              <p className="voice-hint">{copy.voiceHint}</p>

              <div className="voice-controls">
                <button
                  type="button"
                  className={`btn ${voiceActive || voiceStarting ? "btn-danger-outline" : "btn-primary"}`}
                  disabled={voiceStarting && !realtimeRef.current}
                  onClick={() => void handleToggleVoice()}
                >
                  {voiceActive || voiceStarting ? (
                    <MicOff size={16} />
                  ) : (
                    <Mic size={16} />
                  )}
                  {voiceActive
                    ? copy.stopContinuous
                    : voiceStarting
                      ? copy.cancelVoiceStartup
                      : copy.startContinuous}
                </button>

                {voiceActive && (
                  <div className="voice-subcontrols">
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => {
                        const next = !micMuted;
                        realtimeRef.current?.setMuted(next);
                        setMicMuted(next);
                      }}
                    >
                      {micMuted ? <Mic size={14} /> : <MicOff size={14} />}
                      {micMuted ? copy.unmuteMic : copy.muteMic}
                    </button>
                    {speaking && (
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => realtimeRef.current?.interrupt()}
                      >
                        <VolumeX size={14} />
                        {copy.interruptSpeech}
                      </button>
                    )}
                  </div>
                )}
              </div>

              {!voiceActive && lastVoiceReply && (
                <div className="voice-subcontrols">
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={voiceStarting}
                    onClick={() => {
                      if (realtimeRef.current) return;
                      if (!repeatLocally(lastVoiceReply, language))
                        setErrorBanner(
                          language === "es"
                            ? "No hay una voz local para este idioma."
                            : "No local voice is available for this language.",
                        );
                    }}
                  >
                    {language === "es"
                      ? "Repetir localmente"
                      : "Repeat locally"}
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => window.speechSynthesis?.cancel()}
                  >
                    {language === "es" ? "Detener repetición" : "Stop repeat"}
                  </button>
                </div>
              )}

              <div className="voice-hint" role="status">
                {voiceActive &&
                  waitingForTurnEnd &&
                  (language === "es"
                    ? "Jev: esperando el final del turno."
                    : "Jev: waiting for the turn to finish.")}
                {voiceActive &&
                  interruption === "speech" &&
                  (language === "es"
                    ? "Respuesta interrumpida al hablar."
                    : "Reply interrupted by speech.")}
                {voiceActive &&
                  interruption === "stop" &&
                  (language === "es"
                    ? "Respuesta detenida."
                    : "Reply stopped.")}
              </div>

              <details className="voice-hint">
                <summary>
                  {language === "es" ? "Laboratorio de voz" : "Voice lab"} ·{" "}
                  {VOICE_MODE_LABELS[voiceMode]}
                </summary>
                <label>
                  <input
                    type="checkbox"
                    checked={labEnabled}
                    onChange={(event) => {
                      const enabled = event.target.checked;
                      labCaptureRef.current = enabled
                        ? new VoiceLabCapture()
                        : null;
                      setLabEnabled(enabled);
                    }}
                  />
                  {language === "es"
                    ? "Medir turnos localmente (sin texto ni audio)"
                    : "Measure turns locally (no text or audio)"}
                </label>
                {labEnabled && (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={exportLabCapture}
                  >
                    {language === "es" ? "Descargar JSON" : "Download JSON"}
                  </button>
                )}
              </details>

              {!hasOpenAiKey && (
                <div className="notice-amber compact">
                  <AlertTriangle size={15} />
                  <div>
                    <p>
                      Add an OpenAI API key in Settings to enable Full-Duplex
                      WebRTC voice.
                    </p>
                    <button
                      type="button"
                      className="link-btn"
                      onClick={() => setSettingsOpen(true)}
                    >
                      {copy.openSettings}
                    </button>
                  </div>
                </div>
              )}

              {settings.modelProvider !== "demo" &&
                !settings.modelApiKey.trim() &&
                !(
                  settings.modelProvider === "openai-compatible" &&
                  serverConfig?.hasServerOpenAiKey
                ) && (
                  <div className="notice-amber compact">
                    <AlertTriangle size={15} />
                    <div>
                      <p>{copy.missingModelKey}</p>
                      <button
                        type="button"
                        className="link-btn"
                        onClick={() => setSettingsOpen(true)}
                      >
                        {copy.openSettings}
                      </button>
                    </div>
                  </div>
                )}
            </div>

            <div className="companies-card">
              <div className="companies-header">
                <h3>
                  <Building2 size={15} />
                  {copy.companiesTitle}
                </h3>
                <button
                  type="button"
                  className="link-btn"
                  onClick={() => void startFreshConversation()}
                >
                  <Plus size={13} />
                  {copy.newConversation}
                </button>
              </div>

              {conversation && conversation.companies.length > 0 && (
                <ul className="connected-list">
                  {conversation.companies.map((c) => (
                    <li key={c.origin} className="connected-item">
                      <div>
                        <span className="company-name">{c.name}</span>
                        <span
                          className={`status-dot-label ${
                            c.accessLost
                              ? "lost"
                              : c.signedIn
                                ? "on"
                                : c.signingIn
                                  ? "pending"
                                  : "off"
                          }`}
                        >
                          {c.accessLost
                            ? copy.accessLost
                            : c.signedIn
                              ? copy.signedIn
                              : c.signingIn
                                ? copy.signingIn
                                : copy.signedOut}
                        </span>
                      </div>
                      {conversation?.active &&
                        (!c.signedIn || c.accessLost) && (
                          <button
                            type="button"
                            className="btn btn-secondary btn-xs"
                            onClick={() => void handleCompanySignIn(c.origin)}
                          >
                            <ExternalLink size={12} />
                            {copy.signInAction}
                          </button>
                        )}
                    </li>
                  ))}
                </ul>
              )}

              {companiesCatalog.length > 0 && (
                <div className="catalog-section">
                  <p className="catalog-hint">{copy.connectCompanyHint}</p>
                  <div className="catalog-chips">
                    {companiesCatalog
                      .filter(
                        (item) =>
                          !conversation?.companies.some(
                            (c) => c.origin === item.url,
                          ),
                      )
                      .map((item) => (
                        <button
                          key={item.url}
                          type="button"
                          className="catalog-chip"
                          disabled={turnBusy}
                          onClick={() =>
                            void (conversation
                              ? handleSendText(
                                  language === "es"
                                    ? `Conéctate con ${item.name}`
                                    : `Connect to ${item.name}`,
                                )
                              : startFreshConversation(item.url))
                          }
                        >
                          <span>{item.name}</span>
                          {item.area && (
                            <span className="chip-area">{item.area}</span>
                          )}
                        </button>
                      ))}
                  </div>
                </div>
              )}
            </div>
            <InboxReceiptsCard
              pending={pendingItems}
              receipts={receipts}
              activeConversationId={conversation?.id}
              refreshing={refreshingPending}
              pendingRefreshFailed={pendingRefreshFailed}
              onRefreshPending={() => void refreshPendingInbox()}
              onOpenConversation={(id) =>
                void handleOpenPendingConversation(id)
              }
            />
          </aside>

          <section className="transcript-column">
            {errorBanner && (
              <div className="notice-danger" role="alert">
                <AlertTriangle size={16} />
                <span>{errorBanner}</span>
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => setErrorBanner(null)}
                  aria-label={copy.close}
                >
                  ×
                </button>
              </div>
            )}

            {directoryOrigins.length > 0 && (
              <div className="catalog-section" style={{ padding: "12px 18px" }}>
                <div className="catalog-chips">
                  <strong>{copy.newConversation}:</strong>
                  {directoryOrigins.map((origin) => (
                    <button
                      key={origin}
                      type="button"
                      className="catalog-chip"
                      disabled={turnBusy}
                      onClick={() => void startFreshConversation(origin)}
                    >
                      {origin}
                    </button>
                  ))}
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label={copy.close}
                    onClick={() => setDirectoryOrigins([])}
                  >
                    ×
                  </button>
                </div>
              </div>
            )}
            <div className="transcript-scroll">
              <TranscriptFeed
                copy={copy}
                messages={
                  realtimeMessages.length > 0
                    ? realtimeMessages
                    : (conversation?.messages ?? [])
                }
                conversation={conversation}
                now={proposalNow}
                partialTranscript={partialTranscript}
                liveTrace={liveTrace}
                streamingText={streamingText}
                pendingSignIn={pendingSignIn}
                resolveSignInUrl={(url) =>
                  clientRef.current?.resolveSignInUrl(url) ?? url
                }
                busy={turnBusy}
                onChoose={(answer) => {
                  if (conversation)
                    void runAnswerChoice(conversation.id, answer);
                }}
                onDecideProposal={(p, decision, outcome) =>
                  void handleDecideProposal(p, decision, outcome)
                }
                onDismissSignIn={() => setPendingSignIn(null)}
              />
            </div>
          </section>
        </main>
      )}

      {aboutOpen && (
        <div
          className="drawer-backdrop"
          onClick={() => setAboutOpen(false)}
          role="presentation"
        >
          <div
            className="auth-card"
            role="dialog"
            aria-modal="true"
            aria-label={
              language === "es" ? "Acerca de Poppy Voice" : "About Poppy Voice"
            }
            onClick={(e) => e.stopPropagation()}
            style={{
              maxWidth: 480,
              margin: "auto",
              position: "relative",
              alignSelf: "center",
            }}
          >
            <div className="drawer-header" style={{ padding: 0, border: 0 }}>
              <h2>
                {language === "es"
                  ? "Acerca de Poppy Voice"
                  : "About Poppy Voice"}
              </h2>
              <button
                type="button"
                className="icon-btn"
                onClick={() => setAboutOpen(false)}
                aria-label={copy.close}
              >
                ×
              </button>
            </div>
            <p className="auth-desc" style={{ marginTop: 12 }}>
              {language === "es"
                ? "Poppy Voice es un cliente de voz manos libres para Iris, el agente personal de Poppy Lab construido sobre el Personal Agent Protocol (PAP 1.0)."
                : "Poppy Voice is a hands-free voice client for Iris, the Personal Agent in Poppy Lab built on the Personal Agent Protocol (PAP 1.0)."}
            </p>
            <p className="auth-desc">
              {language === "es"
                ? "Permite conversar en tiempo real por voz, descubrir empresas compatibles en Poppy Services Search, iniciar sesión de forma segura con passkeys y aprobar acciones concretas antes de que se ejecuten."
                : "It lets you talk naturally in real time, discover compatible services through Poppy Services Search, sign in securely with passkeys, and review and approve exact action terms before anything runs."}
            </p>
            <p className="auth-desc" style={{ marginBottom: 0 }}>
              <a
                href="https://poppylab.dev"
                target="_blank"
                rel="noopener noreferrer"
                style={{ color: "var(--green)", fontWeight: 600 }}
              >
                Poppy Lab (poppylab.dev) ↗
              </a>{" "}
              ·{" "}
              <a
                href="https://search.poppylab.dev"
                target="_blank"
                rel="noopener noreferrer"
                style={{ color: "var(--green)", fontWeight: 600 }}
              >
                Poppy Services Search ↗
              </a>
            </p>
          </div>
        </div>
      )}

      <SettingsDrawer
        open={settingsOpen}
        copy={copy}
        settings={settings}
        allowedTargets={serverConfig?.allowedTargets ?? []}
        hasServerOpenAiKey={serverConfig?.hasServerOpenAiKey ?? false}
        hasServerJevKey={serverConfig?.hasServerJevKey ?? false}
        onClose={() => setSettingsOpen(false)}
        onSave={handleSaveSettings}
      />
    </div>
  );
}
