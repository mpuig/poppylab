import { ChannelSession } from "@poppy-lab/pap-channel";
import { useCallback, useRef, useState } from "react";
import { Settings, LogOut, AlertTriangle, Globe } from "lucide-react";
import type { ConversationState, Language } from "../shared/types.ts";
import {
  CONVERSATION_LANGUAGES,
  conversationLanguage,
  type ConversationLanguage,
} from "../shared/conversation-language.ts";
import { LANGUAGES } from "../shared/types.ts";
import { AuthPanel } from "./components/AuthPanel.tsx";
import { CompaniesPanel } from "./components/CompaniesPanel.tsx";
import { InboxReceiptsCard } from "./components/InboxReceiptsCard.tsx";
import { SettingsDrawer } from "./components/SettingsDrawer.tsx";
import { TranscriptFeed } from "./components/TranscriptFeed.tsx";
import { VoiceControls } from "./components/VoiceControls.tsx";
import { AboutVoiceDialog } from "./components/AboutVoiceDialog.tsx";
import { COPY, LANGUAGE_LABELS } from "./lib/i18n.ts";
import type { AccountReceiptSession } from "./lib/account-receipts.ts";
import { VoiceConversationCoordinator } from "./lib/voice-conversation-coordinator.ts";
import { createVoiceToolHandler } from "./lib/voice-tools.ts";
import { useVoiceTurnState } from "./hooks/use-voice-turn-state.ts";
import { useVoiceRealtime } from "./hooks/use-voice-realtime.ts";
import { useVoiceSession } from "./hooks/use-voice-session.ts";
import { useVoicePreferences } from "./hooks/use-voice-preferences.ts";
import { useVoiceTurns } from "./hooks/use-voice-turns.ts";
import { useVoiceEvents } from "./hooks/use-voice-events.ts";
import { useVoiceProposals } from "./hooks/use-voice-proposals.ts";
import { useVoiceConversationSwitch } from "./hooks/use-voice-conversation-switch.ts";

export function App(): React.JSX.Element {
  const [language, setLanguage] = useState<Language>("en");
  const copy = COPY[language];
  const [voiceLanguage, setVoiceLanguage] =
    useState<ConversationLanguage>("en");
  const languageRef = useRef(voiceLanguage);
  languageRef.current = voiceLanguage;
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [channel] = useState(() => new ChannelSession());
  const [conversation, publishState] = useState<ConversationState | null>(null);
  const receiptSessionRef = useRef<AccountReceiptSession | null>(null);
  const pendingConversationSwitch = useRef<{ resumeVoice: boolean } | null>(
    null,
  );
  const turn = useVoiceTurnState();
  const { clearTurn, clearHistory, setErrorBanner } = turn;
  const preferences = useVoicePreferences();
  const { settingsRef } = preferences;
  const voice = useVoiceRealtime({ settingsRef, languageRef, turn });
  const {
    isVoiceRunning,
    stopVoice,
    resetLab,
    disposeVoice,
    invalidateVoiceTurn,
  } = voice;
  const [coordinator] = useState(
    () =>
      new VoiceConversationCoordinator(channel, publishState, () => {
        invalidateVoiceTurn();
        clearTurn();
      }),
  );
  const setConversation = useCallback(
    (next: ConversationState) => {
      coordinator.setConversation(next);
      void receiptSessionRef.current?.record(next);
    },
    [coordinator],
  );
  const clearConversation = useCallback(() => {
    stopVoice();
    window.speechSynthesis?.cancel();
    coordinator.setConversation(null);
    clearHistory();
  }, [clearHistory, coordinator, stopVoice]);
  const onConversationUnavailable = useCallback(() => {
    stopVoice();
    window.speechSynthesis?.cancel();
    clearHistory();
    setErrorBanner("This conversation is no longer available.");
  }, [clearHistory, setErrorBanner, stopVoice]);
  const onReset = useCallback(() => {
    pendingConversationSwitch.current = null;
    clearConversation();
    resetLab();
  }, [clearConversation, resetLab]);
  const onUnmount = useCallback(() => {
    pendingConversationSwitch.current = null;
    disposeVoice();
    window.speechSynthesis?.cancel();
  }, [disposeVoice]);
  const session = useVoiceSession({
    channel,
    language,
    onReset,
    onUnmount,
    receiptSessionRef,
    preferences,
  });
  const {
    account,
    authBusy,
    authError,
    settings,
    serverConfig,
    clientRef,
    verifiedAccountRef,
    handleSessionError,
    buildModelChoice,
    hasOpenAiKey,
    refreshPendingInbox,
    companiesCatalog,
    pendingItems,
    receipts,
    refreshingPending,
    pendingRefreshFailed,
    handleSaveSettings,
    handleCreatePasskey,
    handleSignInPasskey,
    handleConnectTokens,
    handleSignOut,
  } = session;
  const { openSignIn, runAnswerChoice, handleSendText, handleCompanySignIn } =
    useVoiceTurns({
      coordinator,
      conversation,
      clientRef,
      languageRef,
      buildModelChoice,
      handleSessionError,
      turn,
    });
  const { proposalNow, handleDecideProposal } = useVoiceProposals({
    coordinator,
    conversation,
    clientRef,
    invalidateVoiceTurn,
    notifyVoice: voice.notifyVoice,
    handleSessionError,
    turn,
  });
  useVoiceEvents({
    account,
    verifiedAccountRef,
    conversation,
    coordinator,
    clientRef,
    receiptSessionRef,
    isVoiceRunning,
    languageRef,
    refreshPendingInbox,
    runAnswerChoice,
    setPendingSignIn: turn.setPendingSignIn,
    onConversationUnavailable,
  });
  const handleRealtimeToolCall = createVoiceToolHandler({
    coordinator,
    clientRef,
    verifiedAccountRef,
    settingsRef,
    languageRef,
    buildModelChoice,
    handleSessionError,
    openSignIn,
    refreshPendingInbox,
    setConversation,
    turn,
    companiesCatalogRef: session.companiesCatalogRef,
    receiptsRef: session.receiptsRef,
  });
  const startVoice = (muted = false) => {
    if (!verifiedAccountRef.current) return Promise.resolve();
    return voice.startVoice(
      () => coordinator.state,
      handleRealtimeToolCall,
      muted,
    );
  };
  const { handleOpenPendingConversation, startFreshConversation } =
    useVoiceConversationSwitch({
      account,
      verifiedAccountRef,
      clientRef,
      coordinator,
      isVoiceRunning,
      pendingConversationSwitch,
      clearConversation,
      setConversation,
      setVoiceStarting: voice.setVoiceStarting,
      startVoice,
      micMuted: voice.micMuted,
      setErrorBanner,
      handleSessionError,
    });
  const handleToggleVoice = async () => {
    if (pendingConversationSwitch.current) return;
    if (isVoiceRunning()) {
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
  };

  const {
    realtimeMessages,
    streamingText,
    partialTranscript,
    liveTrace,
    pendingSignIn,
    turnBusy,
    directoryOrigins,
    errorBanner,
    setPendingSignIn,
    setDirectoryOrigins,
  } = turn;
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
                  aria-label={
                    language === "es"
                      ? "Idioma de la interfaz"
                      : "Interface language"
                  }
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
              <label className="lang-select-wrap">
                {language === "es" ? "Idioma de voz" : "Voice language"}
                <select
                  className="lang-select"
                  value={voiceLanguage}
                  disabled={voice.voiceActive || voice.voiceStarting}
                  onChange={(e) =>
                    setVoiceLanguage(conversationLanguage(e.target.value))
                  }
                >
                  {Object.entries(CONVERSATION_LANGUAGES).map(
                    ([code, { label }]) => (
                      <option key={code} value={code}>
                        {label}
                      </option>
                    ),
                  )}
                </select>
              </label>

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
            <VoiceControls
              voice={voice}
              language={language}
              voiceLanguage={voiceLanguage}
              settings={settings}
              serverConfig={serverConfig}
              hasOpenAiKey={hasOpenAiKey}
              realtimeMessages={realtimeMessages}
              turnBusy={turnBusy}
              handleToggleVoice={handleToggleVoice}
              openSettings={() => setSettingsOpen(true)}
              setErrorBanner={setErrorBanner}
            />

            <CompaniesPanel
              language={language}
              conversation={conversation}
              companiesCatalog={companiesCatalog}
              turnBusy={turnBusy}
              onNewConversation={() => void startFreshConversation()}
              onSignIn={(origin) => void handleCompanySignIn(origin)}
              onConnectCompany={(item) =>
                void (conversation
                  ? handleSendText(
                      language === "es"
                        ? `Conéctate con ${item.name}`
                        : `Connect to ${item.name}`,
                    )
                  : startFreshConversation(item.url))
              }
            />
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
        <AboutVoiceDialog
          language={language}
          close={() => setAboutOpen(false)}
        />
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
