/**
 * The conversation's Companies: connecting the first (which starts a
 * conversation), adding up to three, and taking one out again. Discovery
 * goes to `/api/discover`, a removal to `/api/account`.
 */
import type { FormEvent } from "react";
import { pageSay } from "@/lib/page-lines";
import { MAX_COMPANIES, originOf } from "./company-state";
import type { AccountActions } from "./use-account-actions";
import type { ConversationLifecycle } from "./use-conversation-lifecycle";
import type { PlaygroundStore } from "./use-playground-store";

export function useCompanies(
  s: PlaygroundStore,
  { adopt, restore, takeConversation }: ConversationLifecycle,
  { accountRequest, showOperations }: AccountActions,
  options: { onConnected?: () => void },
) {
  const {
    companyUrl,
    setCompanyUrl,
    setAddressOpen,
    current,
    ended,
    missing,
    named,
    companies,
    setCompanies,
    setFormer,
    lastTurn,
    setLastTurn,
    setDiscovering,
    setError,
    setAddError,
    setRemoveError,
    setBarNote,
    setFailedTrace,
    setMessages,
    language,
    setChatLog,
    setSummary,
    addTrace,
    setAccountBusy,
    startingDirect,
    setStartingDirect,
    busy,
    refOf,
    nameAt,
  } = s;

  /**
   * Takes a Company out of the conversation, which goes on with the
   * others. The page has already asked when that takes something with it;
   * the server refuses while an approval sent there has an unknown outcome.
   */
  async function removeCompany(origin: string) {
    if (busy || ended || missing) return;
    setAccountBusy(true);
    setRemoveError(undefined);
    setBarNote("");
    setError("");
    try {
      const response = await fetch(
        "/api/account",
        accountRequest(origin, { action: "remove" }),
      );
      adopt(response);
      const data = await response.json();
      if (!response.ok) {
        if (Array.isArray(data.operations))
          showOperations(origin, ...data.operations);
        setRemoveError({
          origin,
          text:
            data.error ??
            pageSay(language, "couldntRemove", { name: nameAt(origin) }),
        });
        return;
      }
      const name = data.removed?.name ?? nameAt(origin);
      takeConversation(data);
      addTrace(data.trace, refOf(origin));
      if (startingDirect === origin) setStartingDirect(undefined);
      if (lastTurn === origin) setLastTurn(undefined);
      setBarNote(
        [pageSay(language, "removed", { name }), data.notice]
          .filter(Boolean)
          .join(" "),
      );
    } catch {
      setRemoveError({
        origin,
        text: pageSay(language, "couldntRemove", { name: nameAt(origin) }),
      });
    } finally {
      setAccountBusy(false);
    }
  }

  const discover = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    return connectTo(companyUrl);
  };

  /**
   * Connects a Company: a card's, the bar's or the form's address. A
   * running conversation takes it as one more of its Companies; with none,
   * connecting starts one.
   */
  async function connectTo(url: string) {
    if (busy) return;
    if (current.current && !ended) return addCompany(url);
    setCompanyUrl(url);
    setDiscovering(true);
    setError("");
    setAddError("");
    setBarNote("");
    setFailedTrace([]);
    setMessages([]);
    setChatLog([]);
    setSummary(undefined);
    setCompanies([]);
    setFormer([]);
    setLastTurn(undefined);
    setStartingDirect(undefined);
    try {
      // Connecting starts a new conversation, whatever this page showed.
      const response = await fetch("/api/discover", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: url.trim() }),
      });
      if (response.ok) {
        current.current = undefined;
        adopt(response);
      }
      const data = await response.json();
      if (!response.ok) {
        setFailedTrace(data.trace ?? []);
        throw new Error(data.error ?? pageSay(language, "couldNotConnect"));
      }
      if (current.current) await restore(current.current);
      setAddressOpen(false);
      setLastTurn(originOf(data.requestedUrl));
      options.onConnected?.();
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : pageSay(language, "discoveryFailed"),
      );
    } finally {
      setDiscovering(false);
    }
  }

  /**
   * Adds a Company to the conversation, signed out, whatever the others
   * hold: a sign-in under way elsewhere goes on. A fourth is refused here,
   * before anything is sent, as the server would refuse it.
   */
  async function addCompany(url: string) {
    if (busy || ended || missing || !current.current) return;
    setAddError("");
    setBarNote("");
    const origin = originOf(url.trim());
    const already = companies.find((c) => c.origin === origin);
    if (already) {
      setAddError(
        pageSay(language, "alreadyConnected", { name: already.name }),
      );
      return;
    }
    if (companies.length >= MAX_COMPANIES) {
      setAddError(pageSay(language, "atMostConnect", { most: MAX_COMPANIES }));
      return;
    }
    setCompanyUrl(url);
    setDiscovering(true);
    try {
      const response = await fetch("/api/discover", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...named() },
        body: JSON.stringify({ url: url.trim() }),
      });
      const moved = adopt(response);
      const data = await response.json();
      if (!response.ok) {
        if (data.code === "conversation_ended") return;
        setFailedTrace(data.trace ?? []);
        throw new Error(data.error ?? pageSay(language, "couldNotConnect"));
      }
      setFailedTrace([]);
      // The conversation's Companies as the server now holds them; its
      // words stay as they are, unless the page was moved to another one.
      if (current.current) await restore(current.current, moved);
      setAddressOpen(false);
      setLastTurn(originOf(data.requestedUrl));
      options.onConnected?.();
    } catch (caught) {
      setAddError(
        caught instanceof Error && caught.message
          ? caught.message
          : pageSay(language, "discoveryFailed"),
      );
    } finally {
      setDiscovering(false);
    }
  }

  return { discover, connectTo, addCompany, removeCompany };
}
