import React, {
  useCallback,
  useEffect,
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
import {
  applyAgentEvent,
  PoppyApiError,
  PoppyExternalClient,
} from "./lib/poppy-client.ts";
import {
  RealtimeWebRtcController,
  type VoiceToolContext,
} from "./lib/realtime-voice.ts";
import { checkJev } from "./lib/jev.ts";
import { repeatLocally } from "./lib/local-repeat.ts";
import { VoiceLabCapture, type VoiceMode } from "./lib/voice-lab.ts";
import {
  canAutoContinue,
  canSendConversationMessage,
  explicitApprovalPhrase,
  hasPendingProposal,
  pendingVoiceProposal,
  proposalKey,
  voiceDecisionProblem,
} from "./lib/voice-approval.ts";

const REVIEW_PENDING =
  "Review the pending proposal on its card. To change its terms, decline it first, then ask again.";
const TAP_TO_DECIDE =
  "Voice could not verify this decision. Review the exact terms and use the proposal card to decide.";

const SETTINGS_STORAGE_KEY = "poppy_voice_settings_v1";
const KEYS_STORAGE_KEY = "poppy_voice_keys_v1";
const TOKENS_SESSION_KEY = "poppy_voice_tokens_v1";
const RECEIPTS_STORAGE_KEY = "poppy_voice_receipts_v1";

const VOICE_MODE_LABELS: Record<VoiceMode, string> = {
  vad: "VAD (A)",
  jev: "Jev (B)",
  parallel: "Parallel Jev (experimental)",
};

function loadSavedReceipts(): ActionReceipt[] {
  try {
    const raw = localStorage.getItem(RECEIPTS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as ActionReceipt[];
    return Array.isArray(parsed) ? parsed.slice(0, 40) : [];
  } catch {
    return [];
  }
}

function loadInitialSettings(): AppSettings {
  const defaults: AppSettings = {
    target: "http://localhost:3000",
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
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    const parsed = raw ? (JSON.parse(raw) as Partial<AppSettings>) : {};
    const merged = { ...defaults, ...parsed };
    if (!merged.realtimeVoice) merged.realtimeVoice = "marin";
    if (typeof merged.useJev !== "boolean") merged.useJev = false;
    merged.jevParallel = merged.jevParallel === true;
    merged.jevTurnEnd = !merged.jevParallel && merged.jevTurnEnd === true;
    if (merged.rememberKeys) {
      const rawKeys = localStorage.getItem(KEYS_STORAGE_KEY);
      if (rawKeys) {
        const keys = JSON.parse(rawKeys) as {
          modelApiKey?: string;
          jevApiKey?: string;
        };
        merged.modelApiKey = keys.modelApiKey ?? "";
        merged.jevApiKey = keys.jevApiKey ?? "";
      }
    }
    return merged;
  } catch {
    return defaults;
  }
}

function loadSavedTokens(): SessionTokens | null {
  try {
    const raw =
      localStorage.getItem(TOKENS_SESSION_KEY) ??
      sessionStorage.getItem(TOKENS_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as SessionTokens;
    if (parsed.accessToken && parsed.refreshToken) return parsed;
    return null;
  } catch {
    return null;
  }
}

export function App(): React.JSX.Element {
  const [language, setLanguage] = useState<Language>("en");
  const copy = COPY[language];

  const [serverConfig, setServerConfig] = useState<ServerConfig>({
    defaultTarget: "http://localhost:3000",
    allowedTargets: ["http://localhost:3000", "https://poppylab.dev"],
    hasServerOpenAiKey: false,
    hasServerJevKey: false,
  });

  const [settings, setSettings] = useState<AppSettings>(loadInitialSettings);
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
  const [receipts, setReceipts] = useState<ActionReceipt[]>(loadSavedReceipts);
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
  if (!clientRef.current) {
    clientRef.current = new PoppyExternalClient(settings.target, (tokens) => {
      try {
        if (tokens) {
          localStorage.setItem(TOKENS_SESSION_KEY, JSON.stringify(tokens));
        } else {
          localStorage.removeItem(TOKENS_SESSION_KEY);
          sessionStorage.removeItem(TOKENS_SESSION_KEY);
        }
      } catch {
        // Ignore storage errors
      }
    });
  }

  const realtimeRef = useRef<RealtimeWebRtcController | null>(null);
  const pendingTraceRef = useRef<ToolTraceStep[]>([]);
  const poppyQueueRef = useRef<Promise<unknown>>(Promise.resolve());

  /**
   * Serializes Poppy /api/v1 mutations/turns (pi steering/follow-up style) so
   * speaking while a Poppy call is in flight never triggers a 409 lock error.
   */
  const enqueuePoppy = useCallback(<T,>(task: () => Promise<T>): Promise<T> => {
    const next = poppyQueueRef.current.then(task, task);
    poppyQueueRef.current = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }, []);
  const conversationRef = useRef<ConversationState | null>(null);
  const setConversation = useCallback(
    (
      value:
        | ConversationState
        | null
        | ((previous: ConversationState | null) => ConversationState | null),
    ) => {
      const next =
        typeof value === "function" ? value(conversationRef.current) : value;
      conversationRef.current = next;
      setConversationState(next);
    },
    [],
  );
  const pendingItemsRef = useRef<PendingItem[]>([]);
  pendingItemsRef.current = pendingItems;
  const receiptsRef = useRef<ActionReceipt[]>([]);
  receiptsRef.current = receipts;
  const companiesCatalogRef = useRef<OfferedCompany[]>([]);
  companiesCatalogRef.current = companiesCatalog;
  const sendTextRef = useRef<(text: string) => Promise<void>>(async () => {});
  const recentTurnFingerprintsRef = useRef<Map<string, number>>(new Map());

  const markTurnMessages = useCallback(
    (msgs: Array<{ from: string; text: string }>) => {
      const now = Date.now();
      const map = recentTurnFingerprintsRef.current;
      for (const [k, ts] of map) {
        if (now - ts > 15_000) map.delete(k);
      }
      for (const m of msgs) {
        map.set(`${m.from}::${m.text}`, now);
      }
    },
    [],
  );

  const wasRecentTurnMessage = useCallback(
    (msg: { from: string; text: string }): boolean => {
      const ts = recentTurnFingerprintsRef.current.get(
        `${msg.from}::${msg.text}`,
      );
      return ts !== undefined && Date.now() - ts < 15_000;
    },
    [],
  );

  // Keep client target synced
  useEffect(() => {
    clientRef.current?.setTarget(settings.target);
  }, [settings.target]);

  // Load server config & restore session on mount
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch("/api/config");
        if (res.ok) {
          const cfg = (await res.json()) as ServerConfig;
          if (!cancelled) {
            setServerConfig(cfg);
            setSettings((prev) =>
              cfg.allowedTargets.includes(prev.target)
                ? prev
                : { ...prev, target: cfg.defaultTarget },
            );
          }
        }
      } catch {
        // Use defaults
      }

      const savedTokens = loadSavedTokens();
      if (savedTokens && clientRef.current) {
        clientRef.current.setTokens(savedTokens);
        try {
          const acc = await clientRef.current.getAccount();
          if (!cancelled) setAccount(acc);
        } catch {
          clientRef.current.setTokens(null);
        }
      }
    })();

    return () => {
      cancelled = true;
      realtimeRef.current?.stop();
      realtimeRef.current = null;
      window.speechSynthesis?.cancel();
    };
  }, []);

  // Keep gpt-realtime's `<live_state>` synced with Poppy's connected Companies & proposals
  useEffect(() => {
    if (!realtimeRef.current || !conversation) return;
    const companiesLine =
      conversation.companies.length > 0
        ? `Connected companies: ${conversation.companies
            .map(
              (c) =>
                `${c.name} (${c.signedIn ? "signed in" : c.signingIn ? "signing in" : "signed out"})`,
            )
            .join(", ")}.`
        : "Connected companies: none yet.";
    const waiting = conversation.proposals.filter(
      (p) => p.state === "proposed",
    );
    const proposalsLine =
      waiting.length > 0
        ? `Pending approvals: ${waiting.map((p) => `${p.company.name}: ${p.spoken}`).join(" | ")}.`
        : "Pending approvals: none.";
    realtimeRef.current.updateLiveState(`${companiesLine}\n${proposalsLine}`);
  }, [conversation, voiceActive]);

  // Record verifiable receipts whenever a proposal reaches "succeeded"
  useEffect(() => {
    if (!conversation) return;
    const succeeded = conversation.proposals.filter(
      (p) => p.state === "succeeded",
    );
    if (succeeded.length === 0) return;

    setReceipts((prev) => {
      let changed = false;
      const next = [...prev];
      for (const p of succeeded) {
        const receiptId = `${p.company.origin}::${p.id}::${p.revision}`;
        if (next.some((r) => r.id === receiptId)) continue;
        changed = true;
        const refMatch = p.result?.match(
          /\b(NW[A-Z0-9]{4}|[A-Z]{2,4}-\d{3,})\b/,
        );
        const reference = p.approvedBy?.reference ?? refMatch?.[1];
        next.unshift({
          id: receiptId,
          conversationId: conversation.id,
          company: p.company,
          proposalId: p.id,
          revision: p.revision,
          summary: p.summary ?? p.spoken,
          spoken: p.spoken,
          ...(p.result ? { result: p.result } : {}),
          ...(reference ? { reference } : {}),
          ...(p.approvedBy?.approver
            ? { approver: p.approvedBy.approver }
            : {}),
          terms: p.terms,
          recordedAt: Date.now(),
        });
      }
      if (!changed) return prev;
      const bounded = next.slice(0, 40);
      try {
        localStorage.setItem(RECEIPTS_STORAGE_KEY, JSON.stringify(bounded));
      } catch {
        // Ignore storage errors
      }
      return bounded;
    });
  }, [conversation]);

  const refreshPendingInbox = useCallback(async () => {
    if (!clientRef.current || !account) return;
    setRefreshingPending(true);
    try {
      const items = await clientRef.current.listPending();
      setPendingItems(items);
    } catch {
      // Ignore transient refresh errors
    } finally {
      setRefreshingPending(false);
    }
  }, [account]);

  useEffect(() => {
    if (account) {
      void refreshPendingInbox();
    } else {
      setPendingItems([]);
    }
  }, [
    account,
    conversation?.proposals.length,
    conversation?.companies.length,
    refreshPendingInbox,
  ]);

  const handleOpenPendingConversation = useCallback(
    async (convId: string) => {
      if (!clientRef.current) return;
      if (conversationRef.current?.id === convId) return;
      realtimeRef.current?.invalidateTurn();
      setErrorBanner(null);
      try {
        const conv = await clientRef.current.getConversation(convId);
        setConversation(conv);
        setRealtimeMessages([]);
      } catch (err) {
        setErrorBanner(
          err instanceof Error ? err.message : "Could not load conversation.",
        );
      }
    },
    [setConversation],
  );

  // Load offered companies when signed in or language/target changes
  useEffect(() => {
    if (!account || !clientRef.current) return;
    let cancelled = false;
    void clientRef.current
      .listCompanies(language)
      .then((list) => {
        if (!cancelled) setCompaniesCatalog(list);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [account, language, settings.target]);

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
        serverConfig.hasServerOpenAiKey
      )
    ) {
      return { provider: "demo" };
    }
    return {
      provider: s.modelProvider,
      ...(key ? { apiKey: key } : {}),
      ...(s.modelName.trim() ? { model: s.modelName.trim() } : {}),
    };
  }, [serverConfig.hasServerOpenAiKey]);

  const hasOpenAiKey =
    serverConfig.hasServerOpenAiKey ||
    (settings.modelProvider === "openai-compatible" &&
      settings.modelApiKey.trim().length > 0);

  const startFreshConversation = useCallback(
    async (companyUrl?: string) => {
      if (!clientRef.current) return;
      realtimeRef.current?.invalidateTurn();
      setErrorBanner(null);
      setPendingSignIn(null);
      setStreamingText("");
      setRealtimeMessages([]);
      setLiveTrace([]);
      pendingTraceRef.current = [];
      try {
        const conv = await clientRef.current.startConversation(companyUrl);
        setDirectoryOrigins([]);
        setConversation(conv);
      } catch (err) {
        setErrorBanner(
          err instanceof Error ? err.message : "Could not start conversation.",
        );
      }
    },
    [setConversation],
  );

  // Auto-start first conversation after sign-in
  useEffect(() => {
    if (account && !conversation) {
      void startFreshConversation();
    }
  }, [account, conversation, startFreshConversation]);

  const runAnswerChoice = useCallback(
    async (convId: string, answer: Answer, automatic = false) => {
      if (!clientRef.current) return;
      setTurnBusy(true);
      setErrorBanner(null);
      setStreamingText("");

      try {
        const model = buildModelChoice();
        const client = clientRef.current;
        const result = await enqueuePoppy(async () => {
          if (
            conversationRef.current?.id !== convId ||
            (automatic &&
              !canAutoContinue(conversationRef.current, convId, answer))
          )
            return;
          const result = await client.answerChoiceStream(
            convId,
            {
              answer,
              ...(model ? { model } : {}),
              language: languageRef.current,
            },
            (ev) => {
              if (ev.type === "message.delta") {
                setStreamingText((prev) => prev + ev.text);
              }
            },
          );
          markTurnMessages(result.messages);
          setConversation(result.state);
          return result;
        });
        setStreamingText("");
        if (!result) return;

        if (result.signIn) {
          setPendingSignIn(result.signIn);
          const fullUrl = clientRef.current.resolveSignInUrl(result.signIn.url);
          window.open(fullUrl, "_blank", "noopener,noreferrer");
        }

        const lastMsg = result.messages[result.messages.length - 1];
        if (lastMsg?.goOn) {
          void runAnswerChoice(result.conversation, lastMsg.goOn, true);
        }
      } catch (err) {
        setStreamingText("");
        if (err instanceof PoppyApiError && err.code === "session_revoked") {
          setAccount(null);
          setConversation(null);
        }
        setErrorBanner(
          err instanceof Error ? err.message : "Could not send answer.",
        );
      } finally {
        setTurnBusy(false);
      }
    },
    [buildModelChoice, enqueuePoppy, markTurnMessages, setConversation],
  );

  // Subscribe to background conversation SSE events
  useEffect(() => {
    if (!account || !conversation?.id || !clientRef.current) return;
    const convId = conversation.id;
    const unsubscribe = clientRef.current.subscribeConversationEvents(
      convId,
      (ev) => {
        if (conversationRef.current?.id !== convId) return;
        setConversation((prev) => applyAgentEvent(prev, ev));
        if (ev.type === "signin.completed" || ev.type === "signin.failed") {
          setPendingSignIn(null);
          if (ev.type === "signin.completed" && realtimeRef.current) {
            realtimeRef.current.notifyEvent(
              `The user just finished signing in to ${ev.company.name}. Immediately call ask_poppy_agent right now to carry out the request they were trying to do before signing in — do NOT ask them again if they want to proceed.`,
            );
          }
        }
        if (
          ev.type === "message" &&
          !hasPendingProposal(conversationRef.current)
        ) {
          const fromOwnTurn = wasRecentTurnMessage(ev.message);
          if (!fromOwnTurn && ev.message.goOn) {
            void runAnswerChoice(convId, ev.message.goOn, true);
          }
        }
      },
      () => {
        realtimeRef.current?.stop();
        realtimeRef.current = null;
        setVoiceActive(false);
        setVoiceStarting(false);
        window.speechSynthesis?.cancel();
        labCaptureRef.current = null;
        setLabEnabled(false);
        setAccount(null);
        setConversation(null);
        setRealtimeMessages([]);
        setAuthError("Session ended. Please sign in again.");
      },
    );
    return unsubscribe;
  }, [
    account,
    conversation?.id,
    runAnswerChoice,
    setConversation,
    wasRecentTurnMessage,
  ]);

  const handleSendText = useCallback(
    async (text: string) => {
      const clean = text.trim();
      if (!clean || !clientRef.current) return;
      let activeConv = conversation;
      if (!activeConv) {
        try {
          activeConv = await clientRef.current.startConversation();
          setConversation(activeConv);
        } catch (err) {
          setErrorBanner(
            err instanceof Error
              ? err.message
              : "Could not start conversation.",
          );
          return;
        }
      }

      setTurnBusy(true);
      setErrorBanner(null);
      setStreamingText("");

      try {
        const model = buildModelChoice();
        const client = clientRef.current;
        const result = await enqueuePoppy(async () => {
          if (
            !canSendConversationMessage(conversationRef.current, activeConv.id)
          )
            throw new Error(REVIEW_PENDING);
          const result = await client.sendMessageStream(
            activeConv.id,
            {
              text: clean,
              ...(model ? { model } : {}),
              language: languageRef.current,
            },
            (ev) => {
              if (ev.type === "message.delta") {
                setStreamingText((prev) => prev + ev.text);
              }
            },
          );

          markTurnMessages(result.messages);
          setConversation(result.state);
          return result;
        });
        setStreamingText("");

        if (result.signIn) {
          setPendingSignIn(result.signIn);
          const fullUrl = clientRef.current.resolveSignInUrl(result.signIn.url);
          window.open(fullUrl, "_blank", "noopener,noreferrer");
        }

        const lastMsg = result.messages[result.messages.length - 1];
        if (lastMsg?.goOn) {
          void runAnswerChoice(result.conversation, lastMsg.goOn, true);
        }
      } catch (err) {
        setStreamingText("");
        if (err instanceof PoppyApiError && err.code === "session_revoked") {
          setAccount(null);
          setConversation(null);
        }
        setErrorBanner(
          err instanceof Error ? err.message : "Could not send message.",
        );
      } finally {
        setTurnBusy(false);
      }
    },
    [
      buildModelChoice,
      conversation,
      enqueuePoppy,
      markTurnMessages,
      runAnswerChoice,
      setConversation,
    ],
  );

  sendTextRef.current = handleSendText;

  const handleRealtimeToolCall = useCallback(
    async (
      name: string,
      args: Record<string, unknown>,
      context: VoiceToolContext,
    ): Promise<Record<string, unknown>> => {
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
        if (!clean) return;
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

      if (!context.current())
        return finishStep("error", {
          ok: false,
          error: "Voice turn was interrupted.",
        });
      const client = clientRef.current;
      if (!client) {
        return finishStep("error", {
          ok: false,
          error: "Not connected to Poppy.",
        });
      }

      const requireTap = () => {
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
      let activeConv = conversationRef.current;
      if (!activeConv) {
        activeConv = await client.startConversation();
        setConversation(activeConv);
      }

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
              activeConv = await client.startConversation(offered.url);
              if (!context.current())
                throw new Error("Voice turn was interrupted.");
              setConversation(activeConv);
              companyOrigin = offered.url;
            }
          }
        }

        setTurnBusy(true);
        const convId = activeConv.id;
        try {
          const result = await enqueuePoppy(async () => {
            if (!context.current() || conversationRef.current?.id !== convId)
              throw new Error("Voice turn was interrupted.");
            if (!canSendConversationMessage(conversationRef.current, convId))
              throw new Error(REVIEW_PENDING);
            const model = buildModelChoice();
            let turnRes = await client.sendMessageStream(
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
            );

            for (let hop = 0; hop < 2; hop += 1) {
              const lastMsg = turnRes.messages[turnRes.messages.length - 1];
              const autoAnswer =
                lastMsg?.goOn ??
                (lastMsg?.choices?.length === 1 &&
                ("connect" in lastMsg.choices[0]!.answer ||
                  "resume" in lastMsg.choices[0]!.answer)
                  ? lastMsg.choices[0]!.answer
                  : undefined);
              if (
                !autoAnswer ||
                !context.current() ||
                !canAutoContinue(turnRes.state, convId, autoAnswer) ||
                !canAutoContinue(conversationRef.current, convId, autoAnswer)
              )
                break;
              updateStepProgress("Continuing automatically…");
              turnRes = await client.answerChoiceStream(
                turnRes.conversation,
                {
                  answer: autoAnswer,
                  model,
                  language: languageRef.current,
                },
                (ev) => {
                  if (ev.type === "message.delta" && ev.text.trim()) {
                    updateStepProgress(ev.text);
                  }
                },
              );
            }
            markTurnMessages(turnRes.messages);
            setConversation(turnRes.state);
            return turnRes;
          });

          if (result.signIn) {
            setPendingSignIn(result.signIn);
            const fullUrl = client.resolveSignInUrl(result.signIn.url);
            window.open(fullUrl, "_blank", "noopener,noreferrer");
          }

          const agentReplies = result.messages
            .filter((m) => m.from === "agent")
            .map((m) => m.spoken || m.text);
          const nestedSteps = result.messages
            .flatMap((m) => m.steps ?? [])
            .map((s) => s.summary || s.label || s.detail || "")
            .filter(Boolean);
          const pendingProposals = result.state.proposals
            .filter((p) => p.state === "proposed")
            .map((p) => ({
              id: p.id,
              company: p.company.name,
              spoken: p.spoken,
              terms: p.terms,
            }));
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
              pendingProposals,
              companies: result.state.companies.map((c) => ({
                name: c.name,
                signedIn: c.signedIn,
              })),
            },
            { nestedSteps },
          );
        } catch (err) {
          return finishStep("error", {
            ok: false,
            error:
              err instanceof Error ? err.message : "Poppy tool call failed.",
          });
        } finally {
          setTurnBusy(false);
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
        const pending = pendingVoiceProposal(activeConv);
        if (
          !pending ||
          !context.proposalKey ||
          proposalKey(activeConv) !== context.proposalKey
        )
          return requireTap();
        const convId = activeConv.id;
        const settingsAtCheck = settingsRef.current;
        const current = () =>
          context.current() &&
          context.transcriptFresh() &&
          proposalKey(conversationRef.current) === context.proposalKey &&
          Date.parse(pending.expiresAt) > Date.now() &&
          settingsRef.current.useJev === settingsAtCheck.useJev &&
          settingsRef.current.jevApiKey === settingsAtCheck.jevApiKey;
        setTurnBusy(true);
        try {
          return await enqueuePoppy(async () => {
            const problem = await voiceDecisionProblem({
              proposal: pending,
              decision,
              text: context.takeTranscript(),
              current,
              useJev: settingsAtCheck.useJev,
              jevKey: settingsAtCheck.jevApiKey,
            });
            if (problem === "tap" || !current()) return requireTap();
            if (problem === "explicit")
              return finishStep("error", {
                ok: false,
                needs_confirmation: true,
                message:
                  decision === "approve"
                    ? `Ask the user to say “${explicitApprovalPhrase(pending, languageRef.current)}” or use the proposal card.`
                    : "Ask the user to say ‘decline this proposal’ or ‘rechazo esta propuesta’, or use the proposal card.",
              });
            const res = await client.decideProposal(convId, pending.id, {
              company: pending.company.origin,
              revision: pending.revision,
              decision,
            });
            setConversation(res.state);
            return finishStep("done", {
              ok: true,
              state: res.proposal.state,
              result: res.proposal.result ?? res.proposal.spoken,
            });
          });
        } catch (err) {
          return finishStep("error", {
            ok: false,
            error:
              err instanceof Error ? err.message : "Proposal decision failed.",
          });
        } finally {
          setTurnBusy(false);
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
          return finishStep("error", {
            ok: false,
            error: err instanceof Error ? err.message : "Web search failed.",
          });
        } finally {
          setTurnBusy(false);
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
          return finishStep("error", {
            ok: false,
            error:
              err instanceof Error ? err.message : "Could not read webpage.",
          });
        } finally {
          setTurnBusy(false);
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
          return finishStep("error", {
            ok: false,
            error:
              err instanceof Error
                ? err.message
                : "Could not reach Poppy Directory.",
          });
        } finally {
          setTurnBusy(false);
        }
      }

      if (name === "get_inbox_and_receipts") {
        let items = pendingItemsRef.current;
        try {
          items = await client.listPending();
          setPendingItems(items);
        } catch {
          // Use cached items
        }
        return finishStep("done", {
          ok: true,
          pending: items.map((i) => ({
            kind: i.kind,
            company: i.company?.name ?? "Iris",
            text: i.text,
            expiresAt: i.expiresAt,
          })),
          receipts: receiptsRef.current.slice(0, 10).map((r) => ({
            company: r.company.name,
            summary: r.result || r.summary,
            reference: r.reference,
            recordedAt: new Date(r.recordedAt).toISOString(),
          })),
        });
      }

      if (name === "open_company_signin") {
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
            const connected = await client.startConversation(offered.url);
            setConversation(connected);
            activeConv = connected;
            targetCompany = connected.companies[0];
          }
        }

        if (!targetCompany) {
          return finishStep("error", {
            ok: false,
            error: "No matching connected Company found for sign-in.",
          });
        }

        const link = await client.startSignIn(
          activeConv.id,
          targetCompany.origin,
          access,
        );
        setPendingSignIn(link);
        const fullUrl = client.resolveSignInUrl(link.url);
        window.open(fullUrl, "_blank", "noopener,noreferrer");
        return finishStep("done", {
          ok: true,
          company: targetCompany.name,
          access,
          message:
            "One-time sign-in tab opened. Wait for the user to finish signing in.",
        });
      }

      return finishStep("error", { ok: false, error: `Unknown tool: ${name}` });
    },
    [buildModelChoice, enqueuePoppy, markTurnMessages, setConversation],
  );

  const handleToggleVoice = useCallback(async () => {
    if (voiceActive) {
      realtimeRef.current?.stop();
      realtimeRef.current = null;
      setVoiceActive(false);
      setCapturing(false);
      setSpeaking(false);
      setPartialTranscript("");
      setStreamingText("");
      setMicLevel(0);
      return;
    }

    if (realtimeRef.current) return;
    setErrorBanner(null);

    if (!hasOpenAiKey) {
      setErrorBanner(
        "Add an OpenAI API key in Settings to start Full-Duplex WebRTC voice.",
      );
      setSettingsOpen(true);
      return;
    }

    window.speechSynthesis?.cancel();
    setVoiceStarting(true);
    const rt = new RealtimeWebRtcController({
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
      onLevel: (rms) => setMicLevel(rms),
      onUserSpeaking: (isCap) => {
        setCapturing(isCap);
        if (isCap) setStreamingText("");
      },
      onAssistantSpeaking: (isSpk) => setSpeaking(isSpk),
      onGateWaiting: setGateWaiting,
      onInterruption: (source) => {
        setInterruption(source);
        if (source) setStreamingText("");
      },
      beginLabTurn: (mode) => labCaptureRef.current?.beginTurn(mode),
      onUserPartialTranscript: (text) => setPartialTranscript(text),
      onUserTranscript: (text) => {
        setRealtimeMessages((prev) => [...prev, { from: "user", text }]);
      },
      onAssistantDelta: (delta) => setStreamingText((prev) => prev + delta),
      onAssistantTranscript: (text) => {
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
      onToolCall: handleRealtimeToolCall,
      onError: (msg) => setErrorBanner(msg),
    });

    realtimeRef.current = rt;
    try {
      await rt.start();
      if (realtimeRef.current !== rt) return;
      setVoiceActive(true);
      setMicMuted(false);
    } catch (err) {
      if (realtimeRef.current !== rt) return;
      rt.stop();
      realtimeRef.current = null;
      setErrorBanner(
        err instanceof Error ? err.message : "WebRTC Realtime failed.",
      );
    }
    setVoiceStarting(false);
  }, [handleRealtimeToolCall, hasOpenAiKey, voiceActive]);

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

  const handleCreatePasskey = async (label: string) => {
    if (!clientRef.current) return;
    setAuthBusy(true);
    setAuthError(null);
    try {
      const res = await clientRef.current.createAccountWithPasskey(label);
      setAccount(res.account);
    } catch (err) {
      setAuthError(
        err instanceof Error ? err.message : "Passkey creation failed.",
      );
    } finally {
      setAuthBusy(false);
    }
  };

  const handleSignInPasskey = async () => {
    if (!clientRef.current) return;
    setAuthBusy(true);
    setAuthError(null);
    try {
      const res = await clientRef.current.signInWithPasskey();
      setAccount(res.account);
    } catch (err) {
      setAuthError(
        err instanceof Error ? err.message : "Passkey sign-in failed.",
      );
    } finally {
      setAuthBusy(false);
    }
  };

  const handleConnectTokens = async (tokens: SessionTokens) => {
    if (!clientRef.current) return;
    setAuthBusy(true);
    setAuthError(null);
    clientRef.current.setTokens(tokens);
    try {
      const acc = await clientRef.current.getAccount();
      setAccount(acc);
    } catch (err) {
      clientRef.current.setTokens(null);
      setAuthError(
        err instanceof Error ? err.message : "Could not verify session tokens.",
      );
    } finally {
      setAuthBusy(false);
    }
  };

  const handleSignOut = async () => {
    realtimeRef.current?.stop();
    realtimeRef.current = null;
    setVoiceActive(false);
    setVoiceStarting(false);
    window.speechSynthesis?.cancel();
    labCaptureRef.current = null;
    setLabEnabled(false);
    await clientRef.current?.signOut().catch(() => {});
    setAccount(null);
    setConversation(null);
    setRealtimeMessages([]);
    setPendingSignIn(null);
  };

  const handleSaveSettings = (next: AppSettings) => {
    const targetChanged = next.target !== settings.target;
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

    if (targetChanged && account) {
      void handleSignOut();
    }
  };

  const handleDecideProposal = async (
    proposal: Proposal,
    decision: "approve" | "decline" | "retry" | "settle",
    outcome?: "done" | "not_done",
  ) => {
    if (!clientRef.current || !conversation) return;
    setTurnBusy(true);
    setErrorBanner(null);
    try {
      realtimeRef.current?.invalidateTurn();
      const client = clientRef.current;
      const res = await enqueuePoppy(async () => {
        if (conversationRef.current?.id !== conversation.id)
          throw new Error(REVIEW_PENDING);
        const result = await client.decideProposal(
          conversation.id,
          proposal.id,
          {
            company: proposal.company.origin,
            revision: proposal.revision,
            decision,
            ...(outcome ? { outcome } : {}),
          },
        );
        setConversation(result.state);
        return result;
      });
      if (realtimeRef.current) {
        realtimeRef.current.notifyEvent(
          `The user clicked ${decision} on the ${proposal.company.name} proposal. Result: ${res.proposal.result ?? res.proposal.state}. Inform the user briefly.`,
        );
      }
    } catch (err) {
      setErrorBanner(
        err instanceof Error ? err.message : "Could not submit decision.",
      );
    } finally {
      setTurnBusy(false);
    }
  };

  const handleCompanySignIn = async (companyOrigin: string) => {
    if (!clientRef.current || !conversation) return;
    setErrorBanner(null);
    try {
      const link = await clientRef.current.startSignIn(
        conversation.id,
        companyOrigin,
        "read",
      );
      setPendingSignIn(link);
      const fullUrl = clientRef.current.resolveSignInUrl(link.url);
      window.open(fullUrl, "_blank", "noopener,noreferrer");
    } catch (err) {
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
            allowedTargets={serverConfig.allowedTargets}
            busy={authBusy}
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
                  className={`btn ${voiceActive ? "btn-danger-outline" : "btn-primary"}`}
                  disabled={voiceStarting}
                  onClick={() => void handleToggleVoice()}
                >
                  {voiceActive ? <MicOff size={16} /> : <Mic size={16} />}
                  {voiceActive ? copy.stopContinuous : copy.startContinuous}
                </button>

                {voiceActive && (
                  <div className="voice-subcontrols">
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() =>
                        setMicMuted((m) => {
                          const next = !m;
                          realtimeRef.current?.setMuted(next);
                          return next;
                        })
                      }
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
                  serverConfig.hasServerOpenAiKey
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
                      {(!c.signedIn || c.accessLost) && (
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
                proposals={conversation?.proposals ?? []}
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
        allowedTargets={serverConfig.allowedTargets}
        hasServerOpenAiKey={serverConfig.hasServerOpenAiKey}
        hasServerJevKey={serverConfig.hasServerJevKey}
        onClose={() => setSettingsOpen(false)}
        onSave={handleSaveSettings}
      />
    </div>
  );
}
