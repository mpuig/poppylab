import { PendingReader, type ChannelSession } from "@poppy-lab/pap-channel";
import { useCallback, useEffect, useRef, useState } from "react";
import type {
  Account,
  ActionReceipt,
  Language,
  ModelChoice,
  OfferedCompany,
  PendingItem,
  ServerConfig,
  SessionTokens,
} from "../../shared/types.ts";
import {
  loadInitialSettings,
  persistVoiceSettings,
  resolveVoiceSettings,
  targetFromSettings,
  type useVoicePreferences,
} from "./use-voice-preferences.ts";
import type { VoiceSettingsDraft } from "../components/SettingsDrawer.tsx";
import { PoppyApiError, PoppyExternalClient } from "../lib/poppy-client.ts";
import {
  accountReceiptKey,
  AccountReceiptSession,
} from "../lib/account-receipts.ts";
import {
  readVoiceSession,
  resolveVoiceSession,
  SETTINGS_STORAGE_KEY,
  VOICE_LOGOUT_STORAGE_KEY,
  VOICE_SESSION_STORAGE_KEY,
} from "../lib/voice-session.ts";
const voiceSessionStorage = {
  local: () => window.localStorage,
  session: () => window.sessionStorage,
};
const receiptStorage = {
  getItem: (key: string) => window.localStorage.getItem(key),
  setItem: (key: string, value: string) =>
    window.localStorage.setItem(key, value),
};

export function useVoiceSession({
  channel,
  language,
  onReset,
  onUnmount,
  receiptSessionRef,
  preferences,
}: {
  channel: ChannelSession;
  language: Language;
  onReset: () => void;
  onUnmount: () => void;
  preferences: ReturnType<typeof useVoicePreferences>;
  receiptSessionRef: { current: AccountReceiptSession | null };
}) {
  const [serverConfig, setServerConfig] = useState<ServerConfig | null>(null);
  const { settings, settingsRef, setSettings } = preferences;
  const [account, setAccount] = useState<Account | null>(null);
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const [companiesCatalog, setCompaniesCatalog] = useState<OfferedCompany[]>(
    [],
  );
  const [pendingItems, setPendingItems] = useState<PendingItem[]>([]);
  const [refreshingPending, setRefreshingPending] = useState(false);
  const [pendingRefreshFailed, setPendingRefreshFailed] = useState(false);
  const [pendingInbox] = useState(() => new PendingReader<PendingItem[]>(50));
  const [receipts, setReceiptsState] = useState<ActionReceipt[]>([]);
  const clientRef = useRef<PoppyExternalClient | null>(null);
  const verifiedAccountRef = useRef<Account | null>(null);
  const receiptsRef = useRef<ActionReceipt[]>([]);
  const setReceipts = useCallback((items: ActionReceipt[]) => {
    receiptsRef.current = items;
    setReceiptsState(items);
  }, []);
  const companiesCatalogRef = useRef<OfferedCompany[]>([]);
  const resetSession = useCallback(() => {
    channel.resetSession();
    clientRef.current = null;
    verifiedAccountRef.current = null;
    receiptSessionRef.current = null;
    onReset();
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
  }, [channel, onReset, pendingInbox, receiptSessionRef, setReceipts]);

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
    [endSession, channel, resetSession, setReceipts, receiptSessionRef],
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
  }, [endSession, receiptSessionRef]);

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
      onUnmount();
    };
  }, [authenticate, channel, onUnmount, setSettings, settingsRef]);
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
    const abort = new AbortController();
    void client
      .listCompanies(language, abort.signal)
      .then((list) => {
        if (abort.signal.aborted || !current()) return;
        companiesCatalogRef.current = list;
        setCompaniesCatalog(list);
      })
      .catch(() => {});
    return () => abort.abort();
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
  }, [serverConfig?.hasServerOpenAiKey, settingsRef]);

  const hasOpenAiKey =
    serverConfig?.hasServerOpenAiKey ||
    settings.credentials.realtime.value.trim().length > 0;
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

  const handleSaveSettings = (draft: VoiceSettingsDraft) => {
    const next = resolveVoiceSettings(draft);
    if (!serverConfig?.allowedTargets.includes(next.target)) return;
    const targetChanged = next.target !== settingsRef.current.target;
    if (targetChanged) handleSignOut();
    settingsRef.current = next;
    setSettings(next);
    persistVoiceSettings(next);
  };

  return {
    account,
    authBusy,
    authError,
    serverConfig,
    settings,
    clientRef,
    verifiedAccountRef,
    receipts,
    receiptsRef,
    companiesCatalog,
    companiesCatalogRef,
    pendingItems,
    refreshingPending,
    pendingRefreshFailed,
    refreshPendingInbox,
    handleSessionError,
    buildModelChoice,
    hasOpenAiKey,
    handleSignOut,
    handleSaveSettings,
    handleConnectTokens,
    handleSignInPasskey,
    handleCreatePasskey,
  };
}
