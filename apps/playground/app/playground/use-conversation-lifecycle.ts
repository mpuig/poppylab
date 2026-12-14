/**
 * The conversation this page shows, from start to end: taking the one the
 * server names into the address, restoring it on a reload, noticing when it
 * has ended or is no longer this browser's, and taking what an answer says
 * of it as a whole. Its two effects are the page's first: the restore when
 * the page opens, and the check when it is looked at again.
 */
import { useEffect, useRef, useState } from "react";
import {
  abortable,
  ChannelSession,
  composeAbortSignals,
  type ConversationWork,
} from "@poppy-lab/pap-channel";
import { historyToMessages, labCompany, type Message } from "./companies";
import { companiesFrom, formerFrom, type CompanyState } from "./company-state";
import { keptLines } from "./answers";
import { CONVERSATION, conversationInAddress, ENDED } from "./playground-state";
import type { PlaygroundStore } from "./use-playground-store";

export function useConversationLifecycle(
  s: PlaygroundStore,
  /** What a later hook does, called from this render's effects. */
  later: { connectTo: (url: string) => Promise<void> },
) {
  const {
    setPhase,
    setCompanyUrl,
    setAddressOpen,
    setPanel,
    setConversation,
    current,
    ended,
    setEnded,
    setMissing,
    conversation,
    companies,
    setCompanies,
    setFormer,
    lastTurn,
    setLastTurn,
    setError,
    setAddError,
    setRemoveError,
    setBarNote,
    setFailedTrace,
    setTask,
    setMessages,
    setLanguage,
    takeLanguage,
    setSummary,
    takeSummary,
    setCardError,
    setChatLog,
    setStartingDirect,
    setSending,
    setDiscovering,
    setAccountBusy,
    setHeldBack,
    setInstructionsShown,
    setInstructionError,
    decided,
    grantRead,
  } = s;
  /** The `?company=` link was followed once (effects run twice in development). */
  const arrived = useRef(false);
  const addressChecked = useRef(false);
  const [unconfirmed] = useState(() => new WeakSet<Message>());
  const [channel] = useState(() => {
    const session = new ChannelSession();
    if (current.current) session.switchConversation(current.current);
    return session;
  });

  function canMutate() {
    const scope = channel.conversation;
    // The address is already authoritative before the opening effect runs.
    return (
      scope.phase === "open" &&
      (addressChecked.current || conversationInAddress() === scope.id)
    );
  }

  function conversationWork() {
    let scope = channel.conversation;
    const isCurrent = () => scope.isCurrent();
    function adopt(response: Response, { fullRestore = false } = {}) {
      if (!scope.isCurrent()) return false;
      if (scope.id && response.headers.get(ENDED) === scope.id) {
        end(scope);
        void restore(scope.id);
        return false;
      }
      const id = response.headers.get(CONVERSATION);
      if (!id || !/^[A-Za-z0-9_-]{16,64}$/.test(id) || id === scope.id)
        return false;
      const moved = !!scope.id;
      const adopted = channel.adopt(
        scope,
        id,
        moved || fullRestore ? "opening" : "open",
      );
      if (!adopted) return false;
      scope = adopted;
      if (moved) clearConversation();
      showAddress(scope);
      window.history.replaceState(null, "", `/playground/${id}`);
      return moved;
    }
    return {
      isCurrent,
      adopt,
      get signal() {
        return scope.signal;
      },
    };
  }

  function conversationChange() {
    if (!canMutate() || !channel.conversation.beginMutation()) return;
    return conversationWork();
  }

  function showAddress(scope: ConversationWork) {
    addressChecked.current = true;
    current.current = scope.id;
    setConversation(scope.id);
    setPhase(scope.phase);
    setMissing(false);
  }

  function markMissing() {
    showAddress(channel.switchConversation(undefined, "ended"));
    setMissing(true);
    clearConversation();
  }

  function showPendingMessages(said: Message[]) {
    if (said.length) {
      for (const message of said) unconfirmed.add(message);
      setMessages((old) => [...old, ...said]);
    }
    return () => {
      for (const message of said) unconfirmed.delete(message);
    };
  }

  function end(scope: ConversationWork, keptUntil?: number) {
    const next = channel.endConversation(scope);
    if (!next) return;
    setPhase(next.phase);
    setEnded(keptUntil === undefined ? {} : { keptUntil });
    setSending(false);
    setDiscovering(false);
    setAccountBusy(false);
    setStartingDirect(undefined);
    setMessages((old) =>
      old.filter((m) => !m.streaming && !unconfirmed.has(m)),
    );
    setCompanies((before) => before.map(readOnlyCompany));
    setInstructionsShown({});
    setInstructionError(undefined);
    setError("");
  }

  function clearConversation() {
    setEnded(undefined);
    setSending(false);
    setDiscovering(false);
    setAccountBusy(false);
    setPanel(undefined);
    setAddressOpen(false);
    setCompanies([]);
    setFormer([]);
    setLastTurn(undefined);
    setError("");
    setAddError("");
    setRemoveError(undefined);
    setBarNote("");
    setFailedTrace([]);
    setTask("");
    setMessages([]);
    setLanguage("en");
    setCardError(undefined);
    setChatLog([]);
    setSummary(undefined);
    setStartingDirect(undefined);
    setHeldBack({});
    setInstructionsShown({});
    setInstructionError(undefined);
    decided.current.clear();
    grantRead.current.clear();
  }

  function readOnlyCompany(c: CompanyState): CompanyState {
    const next = { ...c, signedIn: false, scopes: "" };
    delete next.signingIn;
    delete next.grantId;
    delete next.grantRecord;
    delete next.statements;
    return next;
  }

  async function readView(id: string, signal: AbortSignal) {
    const deadline = new AbortController();
    const request = composeAbortSignals([signal, deadline.signal]);
    const timer = setTimeout(() => deadline.abort(), 10_000);
    try {
      return await abortable(request.signal, async () => {
        const response = await fetch(`/api/account?conversation=${id}`, {
          signal: request.signal,
        });
        if (!response.ok) throw new Error("Conversation restore failed");
        const data = await response.json();
        if (data?.conversation !== undefined && data.conversation !== id)
          throw new Error("Unexpected conversation view");
        return data;
      });
    } finally {
      clearTimeout(timer);
      request.dispose();
    }
  }

  function hasBase(data: unknown): data is Parameters<
    typeof restoreWords
  >[0] & {
    connections: Parameters<typeof companiesFrom>[0];
    former?: unknown;
    readOnly?: boolean;
    keptUntil?: number;
  } {
    if (!data || typeof data !== "object") return false;
    const view = data as { connections?: unknown; history?: unknown };
    return (
      Array.isArray(view.history) &&
      view.history.every(
        (entry) =>
          entry &&
          typeof entry.role === "string" &&
          typeof entry.content === "string",
      ) &&
      Array.isArray(view.connections) &&
      view.connections.every(
        (entry) =>
          entry &&
          typeof entry.origin === "string" &&
          typeof entry.name === "string",
      )
    );
  }

  async function restore(id: string, words = true) {
    const scope = channel.conversation;
    if (scope.id !== id) return;
    const read = scope.beginRestore();
    if (!read) return;
    setPhase(scope.phase);
    try {
      const data = await readView(id, read.signal);
      if (!read.isCurrent()) return;
      if (data?.missing === true) {
        read.finish(false);
        markMissing();
        return;
      }
      if (!hasBase(data)) throw new Error("Incomplete conversation view");
      const opening = scope.phase === "opening";
      if (!read.finish(true)) return;
      if (data.readOnly === true) end(scope, data.keptUntil);
      else if (scope.phase === "ended") return;
      else setPhase(scope.phase);
      setCompanies((before) => {
        const all = companiesFrom(
          data.connections,
          before,
          opening && !data.readOnly,
        );
        return data.readOnly ? all.map(readOnlyCompany) : all;
      });
      setFormer(formerFrom(data.former));
      if (words || opening || data.readOnly) restoreWords(data);
    } catch {
      if (read.finish(false)) setPhase(scope.phase);
    }
  }

  async function retryRestore() {
    const { id, phase } = channel.conversation;
    if (id && phase === "restore-failed") await restore(id);
  }

  function restoreWords(data: {
    language?: unknown;
    summary?: unknown;
    history?: Parameters<typeof historyToMessages>[0];
    log?: Parameters<typeof keptLines>[0];
    connections?: Array<{ origin: string }>;
  }) {
    takeLanguage(data.language);
    takeSummary(data, true);
    const shown = historyToMessages(data.history);
    setMessages(shown);
    // The Company the last turn was with, still connected.
    const views: Array<{ origin: string }> = data.connections ?? [];
    setLastTurn(
      shown
        .map((m) => m.from?.origin)
        .filter((o) => views.some((v) => v.origin === o))
        .at(-1),
    );
    // A sign-in the Company no longer takes is an ask, not an error: the
    // transcript has Iris's question about it, or the Company's own block.
    setChatLog(keptLines(data.log));
  }

  // Restore the conversation the address names, or start empty with the
  // Company a link named (?company=).
  useEffect(() => {
    const id = conversationInAddress();
    addressChecked.current = true;
    const dispose = () => {
      channel.resetSession();
    };
    if (!id) {
      const wanted = new URLSearchParams(window.location.search).get("company");
      if (wanted && /^https?:\/\/[^\s]{1,280}$/.test(wanted)) {
        const url = wanted.replace(/\/$/, "");
        setCompanyUrl(url);
        // A link to one of the lab's own Companies connects straight away;
        // any other address only fills the form, for the visitor to send.
        if (labCompany(url)) {
          const scope = channel.conversation;
          // In development the mount effect is replayed. Only the live
          // mount may dispatch the link's first mutation.
          queueMicrotask(() => {
            if (arrived.current || !scope.isCurrent()) return;
            arrived.current = true;
            void later.connectTo(url);
          });
        } else setAddressOpen(true);
      }
      return dispose;
    }
    showAddress(channel.switchConversation(id, "opening"));
    void restore(id);
    return dispose;
  }, []);

  /**
   * A conversation ends at the server: thirty minutes after its start, or
   * when a sixth one pushes it out. A tab left open isn't told, and still
   * offers a message box. So the page asks, and when the conversation has
   * ended it shows what History shows: read-only, signed out, each
   * proposal as it ended. What is on screen stays where it is.
   */
  const asking = useRef<ConversationWork | undefined>(undefined);
  async function noticeEnded() {
    const scope = channel.conversation;
    if (!scope.id || asking.current === scope || scope.phase === "ended")
      return;
    asking.current = scope;
    try {
      const data = await readView(scope.id, scope.signal);
      if (!scope.isCurrent()) return;
      if (data?.missing === true) markMissing();
      else if (data?.readOnly === true) {
        end(scope, data.keptUntil);
        if (!hasBase(data)) {
          void restore(scope.id);
          return;
        }
        setCompanies(companiesFrom(data.connections).map(readOnlyCompany));
        setFormer(formerFrom(data.former));
        restoreWords(data);
      }
    } catch {
      // Asked again the next time the page is looked at.
    } finally {
      if (asking.current === scope) asking.current = undefined;
    }
  }
  // Asked when the page is looked at again, before anything is typed. A
  // request that names an ended conversation is refused and asks as well.
  useEffect(() => {
    if (!conversation || ended) return;
    const look = () => {
      if (document.visibilityState === "visible") void noticeEnded();
    };
    window.addEventListener("focus", look);
    document.addEventListener("visibilitychange", look);
    return () => {
      window.removeEventListener("focus", look);
      document.removeEventListener("visibilitychange", look);
    };
    // noticeEnded reads the conversation from a ref and only sets state.
  }, [conversation, ended]);

  /**
   * What an answer carries of the conversation as a whole: its Companies,
   * when they changed, and what it shows now, when something went from it
   * (a sign-out, a removal, a Company taking the access back). `said` is
   * this request's own line, which follows what the conversation showed.
   */
  function takeConversation(
    data: {
      connections?: unknown;
      former?: unknown;
      history?: unknown;
      log?: unknown;
      language?: unknown;
      summary?: unknown;
    },
    said: Message[] = [],
  ) {
    takeLanguage(data.language);
    // What Iris remembers: a whole view of the conversation says it.
    takeSummary(data, Array.isArray(data.log));
    if (Array.isArray(data.connections)) {
      const views = data.connections as Array<{ origin: string }>;
      // A Company just connected is the one the conversation is with now,
      // as the server takes it; one that went is with it no longer.
      const added = views.find(
        (v) => !companies.some((c) => c.origin === v.origin),
      );
      if (added) setLastTurn(added.origin);
      else if (lastTurn && !views.some((v) => v.origin === lastTurn))
        setLastTurn(undefined);
      setCompanies((before) =>
        companiesFrom(data.connections as never, before),
      );
    }
    if (Array.isArray(data.former)) setFormer(formerFrom(data.former));
    if (Array.isArray(data.history))
      setMessages([...historyToMessages(data.history as never), ...said]);
    if (Array.isArray(data.log)) setChatLog(keptLines(data.log));
  }

  /**
   * The browser signed in to an account, out of one, or brought its
   * conversations into one: the conversation the address names is read
   * again, as the account or the visitor now sees it.
   */
  function reloadConversation() {
    clearConversation();
    const id = conversationInAddress();
    const scope = channel.resetSession(id);
    showAddress(scope);
    if (!id) return;
    setAccountBusy(true);
    void restore(id).finally(() => {
      if (scope.isCurrent()) setAccountBusy(false);
    });
  }

  /** The demo removed the underlying accounts and ended existing conversations. */
  function demoReset() {
    const scope = channel.conversation;
    if (scope.id) end(scope);
    else {
      showAddress(channel.switchConversation());
      clearConversation();
    }
  }

  return {
    canMutate,
    conversationWork,
    conversationChange,
    scope: channel.conversation,
    markMissing,
    markEnded: (keptUntil?: number) => end(channel.conversation, keptUntil),
    restore,
    retryRestore,
    takeConversation,
    showPendingMessages,
    reloadConversation,
    demoReset,
  };
}
export type ConversationLifecycle = ReturnType<typeof useConversationLifecycle>;
