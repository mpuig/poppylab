/**
 * The conversation this page shows, from start to end: taking the one the
 * server names into the address, restoring it on a reload, noticing when it
 * has ended or is no longer this browser's, and taking what an answer says
 * of it as a whole. Its two effects are the page's first: the restore when
 * the page opens, and the check when it is looked at again.
 */
import { useEffect, useRef } from "react";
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
  // An account change can keep the same address; the id alone cannot tell
  // whether pending work still belongs to the conversation as now shown.
  const generation = useRef(0);
  function conversationWork() {
    let started = generation.current;
    const isCurrent = () => started === generation.current;
    function adopt(response: Response) {
      if (!isCurrent()) return false;
      if (current.current && response.headers.get(ENDED) === current.current)
        void noticeEnded();
      const id = response.headers.get(CONVERSATION);
      if (!id || id === current.current) return false;
      const moved = !!current.current;
      if (moved) clearConversation();
      // The request that named the new conversation may finish showing it.
      // Other work started before the change may not.
      started = ++generation.current;
      current.current = id;
      setConversation(id);
      setEnded(undefined);
      setMissing(false);
      window.history.replaceState(null, "", `/playground/${id}`);
      return moved;
    }
    return { isCurrent, adopt };
  }

  const initialRestore = useRef<AbortController | undefined>(undefined);
  function supersedeInitialRestore() {
    initialRestore.current?.abort();
    initialRestore.current = undefined;
  }

  // Same-address changes supersede the opening snapshot, not other work in
  // the same conversation (such as a consent poll already in flight).
  function conversationChange() {
    supersedeInitialRestore();
    return conversationWork();
  }

  function markMissing() {
    supersedeInitialRestore();
    generation.current++;
    current.current = undefined;
    setConversation(undefined);
    setMissing(true);
    clearConversation();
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

  /**
   * Shows the conversation as the server keeps it: its Companies, its words
   * and its Inspector lines. A reload, History and a page moved to another
   * conversation all read it.
   */
  async function restore(id: string, words = true, opening?: AbortSignal) {
    if (!opening) supersedeInitialRestore();
    const { isCurrent } = conversationWork();
    const response = await fetch(
      `/api/account?conversation=${id}`,
      opening ? { signal: opening } : undefined,
    );
    if (!response.ok || !isCurrent() || opening?.aborted) return;
    const data = await response.json();
    if (!isCurrent() || opening?.aborted || id !== current.current) return;
    if (data.missing) {
      markMissing();
      return;
    }
    if (data.readOnly) setEnded({ keptUntil: data.keptUntil });
    else setEnded(undefined);
    setCompanies((before) => companiesFrom(data.connections, before));
    setFormer(formerFrom(data.former));
    if (words) restoreWords(data);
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
    if (!id) {
      const wanted = new URLSearchParams(window.location.search).get("company");
      if (wanted && /^https?:\/\/[^\s]{1,280}$/.test(wanted)) {
        const url = wanted.replace(/\/$/, "");
        setCompanyUrl(url);
        // A link to one of the lab's own Companies connects straight away;
        // any other address only fills the form, for the visitor to send.
        if (labCompany(url) && !arrived.current) {
          arrived.current = true;
          void later.connectTo(url);
        } else if (!labCompany(url)) setAddressOpen(true);
      }
      return;
    }
    current.current = id;
    setConversation(id);
    const opening = new AbortController();
    initialRestore.current = opening;
    void restore(id, true, opening.signal)
      .catch(() => {})
      .finally(() => {
        if (initialRestore.current === opening)
          initialRestore.current = undefined;
      });
    // Run once, for the address the page was opened at.
    return () => opening.abort();
  }, []);

  /**
   * A conversation ends at the server: thirty minutes after its start, or
   * when a sixth one pushes it out. A tab left open isn't told, and still
   * offers a message box. So the page asks, and when the conversation has
   * ended it shows what History shows: read-only, signed out, each
   * proposal as it ended. What is on screen stays where it is.
   */
  const asking = useRef<number | undefined>(undefined);
  async function noticeEnded() {
    const id = current.current;
    const version = generation.current;
    if (!id || asking.current === version) return;
    asking.current = version;
    const { isCurrent } = conversationWork();
    try {
      const response = await fetch(`/api/account?conversation=${id}`);
      if (!response.ok || !isCurrent()) return;
      const data = await response.json();
      if (!isCurrent()) return;
      if (data.missing) {
        markMissing();
        return;
      }
      if (!data.readOnly) return;
      // If the opening snapshot is still pending, this newer read also
      // supplies the transcript. Otherwise leave the visible words alone.
      if (initialRestore.current) restoreWords(data);
      supersedeInitialRestore();
      setEnded({ keptUntil: data.keptUntil });
      setCompanies((before) =>
        companiesFrom(data.connections, before).map((c) => {
          const next: CompanyState = { ...c, signedIn: false, scopes: "" };
          delete next.signingIn;
          delete next.grantId;
          return next;
        }),
      );
      setFormer(formerFrom(data.former));
      // The notice above the chat says it; a refused request said it too.
      setError("");
    } catch {
      // Asked again the next time the page is looked at.
    } finally {
      if (asking.current === version) asking.current = undefined;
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
    supersedeInitialRestore();
    generation.current++;
    clearConversation();
    const id = conversationInAddress();
    current.current = id;
    setConversation(id);
    setMissing(false);
    if (!id) return;
    const { isCurrent } = conversationWork();
    setAccountBusy(true);
    void restore(id)
      .catch(() => {})
      .finally(() => {
        if (isCurrent()) setAccountBusy(false);
      });
  }

  /**
   * The demo was reset under this page: its conversation has ended, and
   * the standing instructions go with the old test customers' accounts
   * they were given for.
   */
  const demoReset = () => {
    supersedeInitialRestore();
    // The server removed them with the reset.
    setInstructionsShown({});
    if (current.current) setEnded({});
  };

  return {
    conversationWork,
    conversationChange,
    supersedeInitialRestore,
    conversationVersion: generation.current,
    markMissing,
    restore,
    takeConversation,
    reloadConversation,
    demoReset,
  };
}
export type ConversationLifecycle = ReturnType<typeof useConversationLifecycle>;
