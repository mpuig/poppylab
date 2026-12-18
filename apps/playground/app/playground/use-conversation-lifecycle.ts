/**
 * The conversation this page shows, from start to end: taking the one the
 * server names into the address, restoring it on a reload, noticing when it
 * has ended or is no longer this browser's, and taking what an answer says
 * of it as a whole, including consent changes observed in a Companies view.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import {
  abortable,
  ChannelSession,
  ConsentContinuation,
  composeAbortSignals,
  hasPendingProposal,
  type ConversationWork,
} from "@poppy-lab/pap-channel";
import {
  historyToMessages,
  labCompany,
  type Choice,
  type Message,
} from "./companies";
import {
  companiesFrom,
  formerFrom,
  type CompanyState,
  type ConnectionView,
} from "./company-state";
import {
  afterCheck,
  isConsentView,
  settledConsent,
  signInWaits,
  type ConsentAnswer,
  type ConsentSettled,
} from "./consent-poll";
import { autoGoOn } from "./typed";
import { pageSay } from "@/lib/page-lines";
import { keptLines } from "./answers";
import { CONVERSATION, conversationInAddress, ENDED } from "./playground-state";
import type { PlaygroundStore } from "./use-playground-store";

function pendingCompanyProposal(
  companies: readonly Pick<ConnectionView, "origin" | "name" | "operations">[],
  now: number,
) {
  return hasPendingProposal(
    true,
    companies.flatMap((c) =>
      (c.operations ?? []).map((op) => ({
        company: c,
        id: op.operation_id,
        revision: op.revision,
        state: op.state,
        expiresAt: op.expires_at,
      })),
    ),
    now,
  );
}

export function useConversationLifecycle(
  s: PlaygroundStore,
  /** What a later hook does, called from this render's effects. */
  later: {
    connectTo: (url: string) => Promise<void>;
    post: (
      request: { answer: Choice["answer"] },
      said: Message[],
      model: boolean,
    ) => Promise<void>;
  },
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
    shownCompanies,
    busy,
    language,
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
    setNativeCompany,
    setNativeDisclosure,
    setForgetMemoryStatus,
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

  const scope = channel.conversation;
  const continuation = useMemo(() => new ConsentContinuation(scope), [scope]);
  const consentOffer = useRef<
    | {
        scope: ConversationWork;
        answer: Choice["answer"];
        until: number;
        version: number;
      }
    | undefined
  >(undefined);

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

  function conversationChange({ preservePreview = false } = {}) {
    if (!canMutate() || !channel.conversation.beginMutation()) return;
    consentOffer.current = undefined;
    if (!preservePreview) setNativeDisclosure(undefined);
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
    setForgetMemoryStatus("");
    setNativeCompany(undefined);
    setNativeDisclosure(undefined);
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
    setNativeCompany(undefined);
    setNativeDisclosure(undefined);
    setEnded(undefined);
    setForgetMemoryStatus("");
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

  async function restore(
    id: string,
    words = true,
    { resumeConsent = true } = {},
  ) {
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
      if (!isConsentView(data)) throw new Error("Incomplete conversation view");
      const opening = scope.phase === "opening";
      if (!read.finish(true)) return;
      if (data.readOnly === true) end(scope, data.keptUntil);
      else if (scope.phase === "ended") return;
      else setPhase(scope.phase);
      let completed = false;
      if (data.readOnly)
        setCompanies((before) =>
          companiesFrom(data.connections, before).map(readOnlyCompany),
        );
      else completed = takeCompanyView(data, opening, undefined, resumeConsent);

      setFormer(formerFrom(data.former));
      if (words || opening || data.readOnly || completed) restoreWords(data);
      if (!data.readOnly) return data;
    } catch {
      if (read.finish(false)) setPhase(scope.phase);
    }
  }

  async function retryRestore() {
    const { id, phase } = channel.conversation;
    if (id && phase === "restore-failed") await restore(id);
  }

  function restoreWords(data: ConsentAnswer) {
    takeLanguage(data.language);
    takeSummary(data, true);
    const shown = historyToMessages(
      data.history as Parameters<typeof historyToMessages>[0],
    );
    setMessages(shown);
    // The Company the last turn was with, still connected.
    setLastTurn(
      shown
        .map((m) => m.from?.origin)
        .filter((o) => data.connections.some((v) => v.origin === o))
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
        if (!isConsentView(data)) {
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

  // Wait for the update that observed completion to finish. In particular,
  // a Companies-only restore can be part of a discovery or a chat turn.
  useEffect(() => {
    const offer = consentOffer.current;
    if (!offer || busy) return;
    consentOffer.current = undefined;
    if (offer.scope !== scope || !canMutate()) return;
    const now = Date.now();
    if (offer.until < now) return;
    const { answer, until, version } = offer;
    const goOn = continuation.claim(
      { key: JSON.stringify([answer.resume, until, version]), answer },
      {
        signedIn: shownCompanies.current
          .filter(
            (c) => c.signedIn && !c.signingIn && c.consentVersion === version,
          )
          .map((c) => c.origin),
        pendingProposal: pendingCompanyProposal(shownCompanies.current, now),
      },
    );
    if (goOn) void later.post({ answer: goOn }, [], true);
  });

  /** Apply an authoritative Companies view before its old baselines disappear. */
  function takeCompanyView(
    data: ConsentAnswer,
    opening = false,
    checked?: ConsentSettled,
    resumeConsent = true,
  ) {
    const previous = opening ? [] : shownCompanies.current;
    const settled =
      checked ??
      settledConsent(
        afterCheck(
          signInWaits(previous),
          { kind: "answered", data },
          Date.now(),
        ),
      );
    const hasWords = Array.isArray(data.history);
    setCompanies((before) =>
      companiesFrom(data.connections, opening ? [] : before, true).map((c) => {
        if (
          settled.declined.includes(c.origin) ||
          settled.late.includes(c.origin)
        ) {
          delete c.signingIn;
        } else if (!hasWords && settled.completed.includes(c.origin)) {
          // This reply has no transcript. Let the next account check see
          // the same completion, with the server's go-on offer (if any).
          const wait = before.find((p) => p.origin === c.origin)?.signingIn;
          if (wait) c.signingIn = wait;
        }
        return c;
      }),
    );
    reportConsentEnd(settled, data);
    if (!hasWords || !settled.completed.length) return false;
    const answer = autoGoOn(data.history);
    const until = (data.history as Array<{ goOn?: { until?: unknown } }>).at(-1)
      ?.goOn?.until;
    const resumed = data.connections.find((c) => c.origin === answer?.resume);
    if (
      resumeConsent &&
      answer &&
      resumed &&
      settled.completed.includes(resumed.origin) &&
      typeof until === "number" &&
      Number.isFinite(until) &&
      typeof resumed.consentVersion === "number" &&
      !pendingCompanyProposal(data.connections, Date.now())
    ) {
      consentOffer.current = {
        scope: channel.conversation,
        answer,
        until,
        version: resumed.consentVersion,
      };
    }
    return true;
  }

  function reportConsentEnd(
    { declined, late }: ConsentSettled,
    data?: ConsentAnswer,
  ) {
    const nameOf = (origin: string) =>
      data?.connections.find((c) => c.origin === origin)?.name ??
      shownCompanies.current.find((c) => c.origin === origin)?.name ??
      "the company";
    for (const origin of declined)
      setError(
        pageSay(language, "consentNotCompleted", { name: nameOf(origin) }),
      );
    for (const origin of late)
      setError(
        pageSay(language, "noConsentCompletion", { name: nameOf(origin) }),
      );
  }

  function takeConsentCheck(settled: ConsentSettled) {
    const { data, late } = settled;
    if (data) {
      if (takeCompanyView(data, false, settled)) {
        restoreWords(data);
        setFormer(formerFrom(data.former));
      }
    } else {
      setCompanies((before) =>
        before.map((c) => {
          if (!late.includes(c.origin)) return c;
          const next = { ...c };
          delete next.signingIn;
          return next;
        }),
      );
      reportConsentEnd(settled);
    }
  }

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
      takeCompanyView({
        ...data,
        connections: data.connections as ConnectionView[],
      });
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
    takeConsentCheck,
    showPendingMessages,
    reloadConversation,
    demoReset,
  };
}
export type ConversationLifecycle = ReturnType<typeof useConversationLifecycle>;
