/**
 * The User's account actions at one Company: sign-in, sign-out and the
 * decisions on a proposal's card, sent to `/api/account` with the Company
 * named. Also what an answer says of one Company (its proposals, the
 * access it took back), a sign-in the server started, and the wait for a
 * consent tab (`consent-poll.ts`), which is the page's third effect.
 */
import { useMemo } from "react";
import {
  ConsentContinuation,
  hasPendingProposal,
} from "@poppy-lab/pap-channel";
import { say as sayLine } from "@poppy-lab/pap-agent/lines";
import { isLanguage } from "@poppy-lab/pap-agent/language";
import type { ApprovalAnswer } from "@poppy-lab/pap-agent/auto-approval";
import type { Instruction } from "@poppy-lab/pap-agent/standing-instructions";
import { withOperations } from "@/lib/operation-list";
import { pageSay } from "@/lib/page-lines";
import { historyToMessages, type Choice, type Message } from "./companies";
import {
  accessLost,
  companiesFrom,
  formerFrom,
  patchCompany,
  signedOut,
  type CompanyState,
  type ConnectionView,
  type Operation,
} from "./company-state";
import { keptLines } from "./answers";
import { useConsentPoll } from "./consent-poll";
import { rememberSignInCompany } from "./sign-in/company";
import { autoGoOn } from "./typed";
import type { ChatReply } from "./playground-state";
import type { ConversationLifecycle } from "./use-conversation-lifecycle";
import type { PlaygroundStore } from "./use-playground-store";

export function useAccountActions(
  s: PlaygroundStore,
  {
    conversationChange,
    canMutate,
    scope,
    markEnded,
    markMissing,
    restore,
    takeConversation,
  }: ConversationLifecycle,
  /** What a later hook does, called from this render's callbacks. */
  later: {
    post: (
      request: { answer: Choice["answer"] },
      said: Message[],
      model: boolean,
    ) => Promise<void>;
  },
) {
  const {
    current,
    ended,
    missing,
    named,
    companies,
    phase,
    setCompanies,
    shownCompanies,
    setFormer,
    setError,
    setMessages,
    language,
    takeLanguage,
    takeSummary,
    setCardError,
    setChatLog,
    addTrace,
    setAccountBusy,
    startingDirect,
    setStartingDirect,
    busy,
    refOf,
  } = s;

  // While a consent tab is open at any Company, poll until each completes
  // or is declined. Two can be under way at once, at two Companies. A check
  // the page can't read leaves them waiting (`consent-poll.ts`).
  const signingKey = companies
    .filter((c) => c.signingIn)
    .map((c) => `${c.origin}:${c.signingIn!.baseline}`)
    .join();
  const continuation = useMemo(() => new ConsentContinuation(scope), [scope]);
  useConsentPoll(phase === "open" ? signingKey : "", {
    isCurrent: scope.isCurrent,
    signal: scope.signal,
    canCheck: () => !busy && canMutate(),
    beginRead: () => scope.beginRestore(),
    conversation: () => current.current,
    // Read from the Companies as the page shows them now: an update
    // function runs later, so it can't tell this callback anything.
    waits: () =>
      shownCompanies.current.flatMap((c) =>
        c.signingIn
          ? [
              {
                origin: c.origin,
                baseline: c.signingIn.baseline,
                since: c.signingIn.since,
                ...(c.signingIn.expiresAt === undefined
                  ? {}
                  : { expiresAt: c.signingIn.expiresAt }),
              },
            ]
          : [],
      ),
    onMissing: markMissing,
    onEnded: (keptUntil) => {
      markEnded(keptUntil);
      if (scope.id) void restore(scope.id);
    },
    onSettled: ({ completed, declined, late, data }) => {
      setCompanies((before) => {
        const stop = (c: CompanyState) => {
          if (!declined.includes(c.origin) && !late.includes(c.origin))
            return c;
          const next = { ...c };
          delete next.signingIn;
          return next;
        };
        return completed.length && data
          ? companiesFrom(data.connections as ConnectionView[], before).map(
              (c) => {
                // A completed sign-in leaves the grant it replaced.
                const next = stop(c);
                if (next.signedIn) delete next.grantRevoked;
                return next;
              },
            )
          : before.map(stop);
      });
      if (completed.length && data && Array.isArray(data.history)) {
        // A sign-in may be for another account: the page shows what the
        // conversation still shows, and the lines that follow it.
        setMessages(
          historyToMessages(
            data.history as Parameters<typeof historyToMessages>[0],
          ),
        );
        takeLanguage(data.language);
        takeSummary(data, true);
        setChatLog(keptLines(data.log));
        setFormer(formerFrom(data.former));
        // A read the User asked for goes on by itself: the agent said
        // so, and the page sends its answer, as an app does.
        const answer = autoGoOn(data.history);
        const until = data.history.at(-1)?.goOn?.until;
        const now = Date.now();
        const proposals = (data.connections as ConnectionView[]).flatMap((c) =>
          (c.operations ?? []).map((op) => ({
            company: c,
            id: op.operation_id,
            revision: op.revision,
            state: op.state,
            expiresAt: op.expires_at,
          })),
        );
        if (
          typeof until === "number" &&
          until >= now &&
          typeof answer?.resume === "string" &&
          completed.includes(answer.resume)
        ) {
          const goOn = continuation.claim(
            {
              key: JSON.stringify([
                answer.resume,
                answer.resumeId,
                until,
                data.connections.find((c) => c.origin === answer.resume)
                  ?.consentVersion,
              ]),
              answer,
            },
            {
              signedIn: data.connections
                .filter((c) => c.signedIn === true)
                .map((c) => c.origin),
              pendingProposal: hasPendingProposal(true, proposals, now),
            },
          );
          if (goOn) void later.post({ answer: goOn }, [], true);
        }
      }
      const nameOf = (origin: string) =>
        data?.connections.find((v) => v.origin === origin)?.name ??
        shownCompanies.current.find((c) => c.origin === origin)?.name ??
        "the company";
      for (const origin of declined)
        setError(
          pageSay(language, "consentNotCompleted", {
            name: nameOf(origin),
          }),
        );
      for (const origin of late)
        setError(
          pageSay(language, "noConsentCompletion", {
            name: nameOf(origin),
          }),
        );
    },
  });

  /** Shows the operations an answer carries, as the server now holds them. */
  const showOperations = (
    origin: string,
    ...answered: Array<Operation | undefined>
  ) =>
    setCompanies((all) =>
      patchCompany(all, origin, (c) => ({
        operations: withOperations(c.operations, ...answered),
      })),
    );

  /**
   * The Company no longer takes the sign-in. An answer to the request in
   * which Iris learned it carries what the conversation still shows: the
   * part shown signed out. What was shown with the account goes from the
   * page too, as after a sign-in.
   */
  function lostAt(
    origin: string,
    data: { history?: unknown; operations?: Operation[] },
  ) {
    setCompanies((all) =>
      patchCompany(all, origin, (c) => ({
        ...accessLost(c),
        ...(Array.isArray(data.history)
          ? { operations: data.operations ?? [] }
          : {}),
      })),
    );
    if (startingDirect === origin) setStartingDirect(undefined);
  }

  /**
   * A sign-in the server started for the User's yes: its page opens in the
   * Company's tab if the browser lets it, and otherwise Iris says so, with
   * the page to open, which a click on it can.
   */
  function openStartedSignIn(
    started: NonNullable<ChatReply["signIn"]>,
    consentVersion = 0,
    said: unknown = language,
  ) {
    if (!canMutate()) return;
    const lang = isLanguage(said) ? said : language;
    const company = companies.find((c) => c.origin === started.company);
    if (!company) return;
    const tab = `company-signin-${new URL(started.company).host}`;
    setCompanies((all) =>
      patchCompany(all, started.company, {
        signingIn: {
          baseline: consentVersion,
          since: Date.now(),
          access: started.access,
        },
      }),
    );
    const popup = window.open("about:blank", tab);
    if (popup) {
      popup.opener = null;
      rememberSignInCompany(company.name, () => popup.sessionStorage);
      popup.location.href = started.url;
      return;
    }
    setMessages((old) => [
      ...old,
      {
        role: "Own",
        text: sayLine(lang, "signInTabBlocked", { name: company.name }),
        link: {
          href: started.url,
          label: sayLine(lang, "signInLink", { name: company.name }),
          target: tab,
        },
      },
    ]);
  }

  /** The body and headers of an account action for one Company. */
  const accountRequest = (
    origin: string,
    body: Record<string, unknown>,
    signal: AbortSignal,
  ) => ({
    signal,
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-PAP-Company":
        companies.find((c) => c.origin === origin)?.url ?? origin,
      ...named(),
    },
    body: JSON.stringify({ ...body, company: origin }),
  });

  // An account action can start a conversation if the one it named is gone.
  // Read its Companies before applying the action's more limited reply.
  async function adoptAccountResponse(
    response: Response,
    { adopt }: ReturnType<ConversationLifecycle["conversationWork"]>,
  ) {
    if (adopt(response) && current.current) {
      setAccountBusy(true);
      await restore(current.current);
    }
  }

  async function accountAction(
    action: string,
    origin: string,
    op?: Operation,
    access: "read" | "write" = "read",
    /** An agent approval: the User's standing instruction, rechecked server-side. */
    byInstruction?: Instruction,
    /** Told how the route answered, if the request was sent at all. */
    answered?: (answer: ApprovalAnswer) => void,
    /**
     * A sign-in in answer to Iris's question: what the User typed, or
     * `true` for the question's button. The server keeps it as their line.
     */
    said?: string | true,
  ) {
    if (busy || ended || missing) return;
    const company = companies.find((c) => c.origin === origin);
    if (!company) return;
    const work = conversationChange();
    if (!work) return;
    const { isCurrent } = work;
    // One tab for each Company, so two sign-ins can be under way at once.
    // Opened now, in the click or keystroke: a browser opens one only then.
    const tab = `company-signin-${new URL(origin).host}`;
    const popup = action === "signin" ? window.open("about:blank", tab) : null;
    const signal = work.signal;
    // Only close a blank tab that this pending sign-in never got to use.
    let blankTab = popup;
    const closePending = () => {
      const opened = blankTab;
      blankTab = null;
      try {
        if (opened?.location.href === "about:blank") opened.close();
      } catch {
        // The visitor already navigated this tab elsewhere.
      }
    };
    // Adoption also aborts the old scope; a validated response transfers
    // the popup along with the request before adoption.
    signal.addEventListener("abort", closePending, { once: true });
    setAccountBusy(true);
    setError("");
    setCardError(undefined);
    // A decision's failure is said on the proposal's card.
    const card =
      op && ["approve", "decline", "retry", "done", "not_done"].includes(action)
        ? `${origin} ${op.operation_id}`
        : undefined;
    // "It was done", "It wasn't done" on a card whose approval has an
    // unknown outcome: the User's word, recorded as theirs (`settle`).
    const settled =
      action === "done" || action === "not_done" ? action : undefined;
    let answer: ApprovalAnswer = "lost";
    try {
      const response = await fetch(
        "/api/account",
        accountRequest(
          origin,
          {
            action: settled ? "settle" : action,
            ...(settled ? { outcome: settled } : {}),
            ...(action === "signin" ? { access } : {}),
            id: op?.operation_id,
            revision: op?.revision,
            ...(byInstruction ? { instruction: byInstruction } : {}),
            // Only when the tab opened: the server's line says it did.
            ...(said !== undefined && popup ? { said } : {}),
          },
          work.signal,
        ),
      );
      if (!isCurrent()) return;
      const data = await response.json();
      if (!isCurrent()) return;
      signal.removeEventListener("abort", closePending);
      if (response.ok) await adoptAccountResponse(response, work);
      else work.adopt(response);
      if (!isCurrent()) {
        closePending();
        return;
      }
      answer = { status: response.status, operation: data.operation };
      // The route's lines for the log: how an approval went, a sign-out.
      if (action !== "signout") addTrace(data.trace, refOf(origin));
      if (!response.ok) {
        if (data.code === "account_unavailable") {
          lostAt(origin, data);
          takeConversation(data);
        }
        // New terms (Operations v3) or an unknown outcome: show current state.
        // New terms under another ID come with the operation they replace.
        showOperations(origin, data.replaced, data.operation);
        if (data.code === "outcome_unknown" && op)
          showOperations(origin, { ...op, state: "uncertain" });
        // A refusal the operation carries is on its card, where it stays
        // until the operation changes: not above the transcript as well.
        if (data.error && data.operation?.result?.summary === data.error)
          return;
        throw new Error(data.error);
      }
      takeLanguage(data.language);
      if (data.url) {
        const signingIn = () =>
          setCompanies((all) =>
            patchCompany(all, origin, {
              signingIn: {
                baseline: data.consentVersion ?? 0,
                since: Date.now(),
                access,
              },
            }),
          );
        if (popup) {
          popup.opener = null;
          // For the page that tab lands on, which names the Company: in
          // that tab's own storage, so a second sign-in elsewhere doesn't
          // change what this one says.
          rememberSignInCompany(company.name, () => popup.sessionStorage);
          popup.location.href = data.url;
          signingIn();
          // Iris's line after the User's answer, as the server keeps it.
          if (typeof data.said === "string")
            setMessages((old) => [...old, { role: "Own", text: data.said }]);
        } else if (said !== undefined) {
          // The browser kept the tab closed: Iris says so, with the page
          // to open, which a click on it can. In the conversation's
          // language, as the server keeps it.
          signingIn();
          const language = isLanguage(data.language) ? data.language : "en";
          setMessages((old) => [
            ...old,
            {
              role: "Own",
              text: sayLine(language, "signInTabBlocked", {
                name: company.name,
              }),
              link: {
                href: data.url,
                label: sayLine(language, "signInLink", { name: company.name }),
                target: tab,
              },
            },
          ]);
        } else throw new Error(pageSay(language, "allowPopups"));
      }
      if (action === "signout") {
        // What the conversation still shows: what came from the other
        // Companies stays. Then this request's own lines.
        setCompanies((all) => patchCompany(all, origin, signedOut));
        takeConversation(data);
        if (startingDirect === origin) setStartingDirect(undefined);
        addTrace(data.trace, refOf(origin));
      }
      if (data.operation) showOperations(origin, data.operation);
      // An approval on the standing instruction answered Iris's question
      // about it: the server says what the conversation shows now.
      if (action === "approve" && Array.isArray(data.history))
        setMessages(historyToMessages(data.history));
    } catch (caught) {
      if (!isCurrent()) return;
      popup?.close();
      const text =
        caught instanceof Error && caught.message
          ? caught.message
          : card
            ? pageSay(language, "didntReach")
            : pageSay(language, "accountActionFailed");
      if (card) setCardError({ key: card, text });
      else setError(text);
    } finally {
      signal.removeEventListener("abort", closePending);
      if (!isCurrent()) closePending();
      // Before the page is idle again, so the next decision already sees it.
      if (isCurrent()) {
        answered?.(answer);
        setAccountBusy(false);
      }
    }
  }

  return {
    showOperations,
    lostAt,
    openStartedSignIn,
    accountRequest,
    adoptAccountResponse,
    accountAction,
  };
}
export type AccountActions = ReturnType<typeof useAccountActions>;
