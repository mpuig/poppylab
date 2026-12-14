/**
 * The User's account actions at one Company: sign-in, sign-out and the
 * decisions on a proposal's card, sent to `/api/account` with the Company
 * named. Also what an answer says of one Company (its proposals, the
 * access it took back), a sign-in the server started, and the wait for a
 * consent tab (`consent-poll.ts`), which is the page's third effect.
 */
import { useRef } from "react";
import {
  isOperationState,
  type OperationState,
} from "@poppy-lab/pap-agent/operation-presentation";
import { say as sayLine } from "@poppy-lab/pap-agent/lines";
import { isLanguage } from "@poppy-lab/pap-agent/language";
import type { ApprovalAnswer } from "@poppy-lab/pap-agent/auto-approval";
import type { Instruction } from "@poppy-lab/pap-agent/standing-instructions";
import { withOperations } from "@/lib/operation-list";
import { pageSay } from "@/lib/page-lines";
import { historyToMessages } from "./companies";
import {
  accessLost,
  patchCompany,
  signedOut,
  type Operation,
} from "./company-state";
import { signInWaits, useConsentPoll } from "./consent-poll";
import { rememberSignInCompany } from "./sign-in/company";
import type { ChatReply } from "./playground-state";
import type { ConversationLifecycle } from "./use-conversation-lifecycle";
import type { PlaygroundStore } from "./use-playground-store";

type DecisionHold = {
  unconfirmed?: { state: OperationState | undefined; retryAt: number };
  cooldown?: { until: number; message: string };
};

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function operation(value: unknown): value is Operation {
  return (
    record(value) &&
    typeof value.operation_id === "string" &&
    !!value.operation_id &&
    typeof value.revision === "string" &&
    !!value.revision &&
    isOperationState(value.state) &&
    typeof value.expires_at === "string" &&
    Number.isFinite(Date.parse(value.expires_at)) &&
    (value.terms === undefined || record(value.terms)) &&
    (value.result == null ||
      (record(value.result) && typeof value.result.summary === "string")) &&
    (value.approvedBy === undefined ||
      (record(value.approvedBy) &&
        (value.approvedBy.approver === "agent" ||
          value.approvedBy.approver === "user"))) &&
    (value.userSaid === undefined ||
      (record(value.userSaid) &&
        (value.userSaid.outcome === "done" ||
          value.userSaid.outcome === "not_done") &&
        Number.isFinite(value.userSaid.at)))
  );
}

function signInUrl(value: unknown): value is string {
  if (
    typeof value !== "string" ||
    !/^https?:\/\//i.test(value) ||
    /[\s\\]/.test(value)
  )
    return false;
  try {
    const url = new URL(value);
    return (
      (url.protocol === "https:" || url.protocol === "http:") &&
      !url.username &&
      !url.password
    );
  } catch {
    return false;
  }
}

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
    takeConsentCheck,
  }: ConversationLifecycle,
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
    decided,
    setError,
    setMessages,
    language,
    takeLanguage,
    setCardError,
    addTrace,
    setAccountBusy,
    startingDirect,
    setStartingDirect,
    busy,
    refOf,
  } = s;

  // A status hint is not an operation or a receipt. Fence this revision while
  // allowing recovery only on an actual uncertain operation in the view.
  const decisionHolds = useRef(
    new WeakMap<typeof scope, Map<string, Map<string, DecisionHold>>>(),
  );

  // While a consent tab is open at any Company, poll until each completes
  // or is declined. Two can be under way at once, at two Companies. A check
  // the page can't read leaves them waiting (`consent-poll.ts`).
  const signingKey = companies
    .filter((c) => c.signingIn)
    .map(
      (c) => `${c.origin}:${c.signingIn!.baseline}:${c.signingIn!.expiresAt}`,
    )
    .join();
  useConsentPoll(phase === "open" ? signingKey : "", {
    isCurrent: scope.isCurrent,
    signal: scope.signal,
    canCheck: () => !busy && canMutate(),
    beginRead: () => scope.beginRestore(),
    conversation: () => current.current,
    // Read from the Companies as the page shows them now: an update
    // function runs later, so it can't tell this callback anything.
    waits: () => signInWaits(shownCompanies.current),
    onMissing: markMissing,
    onEnded: (keptUntil) => {
      markEnded(keptUntil);
      if (scope.id) void restore(scope.id);
    },
    onSettled: takeConsentCheck,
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
    const company = shownCompanies.current.find((c) => c.origin === origin);
    if (!company) return;
    const card = op ? `${origin} ${op.operation_id}` : undefined;
    const revisionKey = op && `${op.operation_id}:${op.revision}`;
    const operationKey = op && JSON.stringify([origin, op.operation_id]);
    const operationHolds = operationKey
      ? decisionHolds.current.get(scope)?.get(operationKey)
      : undefined;
    const displayed =
      op &&
      company.operations.find(
        (shown) =>
          shown.operation_id === op.operation_id &&
          shown.revision === op.revision,
      );
    const recovery =
      action === "retry" || action === "done" || action === "not_done";
    const deciding = recovery || action === "approve" || action === "decline";
    if (deciding && byInstruction && operationHolds?.size) return;
    const hold = op && operationHolds?.get(op.revision);
    if (deciding && hold?.cooldown && hold.cooldown.until > Date.now()) {
      if (card && displayed)
        setCardError({ key: card, text: hold.cooldown.message });
      return;
    }
    const unconfirmed = hold?.unconfirmed;
    const unconfirmedText = (state: OperationState | undefined) =>
      pageSay(
        language,
        state === "succeeded"
          ? "decisionSaveUnconfirmed"
          : "decisionUnconfirmed",
      );
    if (
      deciding &&
      unconfirmed &&
      (!recovery ||
        unconfirmed.state === "succeeded" ||
        (action === "retry" && (unconfirmed.retryAt ?? 0) > Date.now()))
    ) {
      if (card && displayed)
        setCardError({ key: card, text: unconfirmedText(unconfirmed.state) });
      return;
    }
    if (deciding && displayed?.state !== (recovery ? "uncertain" : "proposed"))
      return;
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
    // "It was done", "It wasn't done" on a card whose approval has an
    // unknown outcome: the User's word, recorded as theirs (`settle`).
    const settled =
      action === "done" || action === "not_done" ? action : undefined;
    let answer: ApprovalAnswer = "lost";
    const invalid = () => new Error(pageSay(language, "accountActionFailed"));
    let readBack = deciding;
    let operationState: OperationState | undefined;
    let retryAt: number | undefined;
    function holdDecision(update: DecisionHold) {
      if (!op || !operationKey) return;
      let holds = decisionHolds.current.get(scope);
      if (!holds) decisionHolds.current.set(scope, (holds = new Map()));
      let revisions = holds.get(operationKey);
      if (!revisions) holds.set(operationKey, (revisions = new Map()));
      revisions.set(op.revision, { ...revisions.get(op.revision), ...update });
      preventAutomaticDecision();
    }
    function preventAutomaticDecision() {
      if (!revisionKey) return;
      // This set is also consulted by the standing-instruction effect.
      let automatic = decided.current.get(origin);
      if (!automatic) decided.current.set(origin, (automatic = new Set()));
      automatic.add(revisionKey);
    }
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
      if (response.status === 429) {
        const retryAfter = response.headers.get("Retry-After")?.trim();
        if (retryAfter) {
          const deadline = /^\d+$/.test(retryAfter)
            ? Date.now() + Number(retryAfter) * 1000
            : Date.parse(retryAfter);
          if (Number.isSafeInteger(deadline)) retryAt = deadline;
        }
      }
      const data: unknown = await response.json().catch(() => undefined);
      if (!isCurrent()) return;
      const returnedConversation = response.headers.get("X-Poppy-Conversation");
      if (
        !record(data) ||
        (data.company !== undefined && data.company !== origin) ||
        (data.conversation !== undefined &&
          data.conversation !== (returnedConversation ?? scope.id)) ||
        (deciding && returnedConversation && returnedConversation !== scope.id)
      )
        throw invalid();
      operationState =
        !response.ok && isOperationState(data.operationState)
          ? data.operationState
          : undefined;
      if (
        deciding &&
        response.status === 429 &&
        data.code === "account_rate_limited" &&
        operationState === undefined &&
        retryAt !== undefined
      ) {
        // This request never dispatched. Do not replace any earlier uncertainty.
        const error =
          typeof data.error === "string" ? new Error(data.error) : invalid();
        holdDecision({ cooldown: { until: retryAt, message: error.message } });
        answer = { status: response.status };
        readBack = false;
        throw error;
      }
      const answeredOperation = operation(data.operation)
        ? data.operation
        : undefined;
      const replaced = operation(data.replaced) ? data.replaced : undefined;
      const trace =
        Array.isArray(data.trace) &&
        data.trace.every((line) => typeof line === "string")
          ? data.trace
          : undefined;
      if (
        (data.operation !== undefined && !answeredOperation) ||
        (data.replaced !== undefined &&
          (!replaced ||
            replaced.operation_id !== op?.operation_id ||
            replaced.revision !== op.revision)) ||
        (answeredOperation &&
          answeredOperation.operation_id !== op?.operation_id &&
          !(data.code === "terms_changed" && replaced)) ||
        (data.trace !== undefined && !trace) ||
        (data.history !== undefined &&
          (!Array.isArray(data.history) ||
            !data.history.every(
              (entry) =>
                record(entry) &&
                typeof entry.role === "string" &&
                typeof entry.content === "string",
            )))
      )
        throw invalid();
      const manualDecision =
        (action === "retry" || (action === "approve" && byInstruction)) &&
        data.code === "agent_approval_declined" &&
        answeredOperation?.state === "proposed";
      if (response.ok) {
        if (
          action === "signin" &&
          (!signInUrl(data.url) ||
            (data.consentVersion !== undefined &&
              (!Number.isSafeInteger(data.consentVersion) ||
                Number(data.consentVersion) < 0)))
        )
          throw invalid();
        if (
          action === "signout" &&
          (data.signedIn !== false || !Array.isArray(data.history))
        )
          throw invalid();
        if (
          deciding &&
          (!answeredOperation ||
            answeredOperation.revision !== op?.revision ||
            (action === "decline" && answeredOperation.state !== "declined") ||
            (settled &&
              (answeredOperation.state !==
                (settled === "done" ? "succeeded" : "expired") ||
                answeredOperation.userSaid?.outcome !== settled)) ||
            ((action === "approve" || action === "retry") &&
              answeredOperation.state !== "succeeded" &&
              answeredOperation.state !== "refused" &&
              !manualDecision))
        )
          throw invalid();
      } else if (
        deciding &&
        (operationState !== undefined ||
          response.status === 408 ||
          response.status === 429 ||
          response.status >= 500 ||
          data.code === "outcome_unknown" ||
          data.code === "conversation_save_conflict")
      ) {
        answer = { status: response.status };
        throw invalid();
      }
      readBack = false;
      signal.removeEventListener("abort", closePending);
      if (response.ok) await adoptAccountResponse(response, work);
      else work.adopt(response);
      if (!isCurrent()) {
        closePending();
        return;
      }
      answer = { status: response.status, operation: answeredOperation };
      // The route's lines for the log: how an approval went, a sign-out.
      if (action !== "signout") addTrace(trace, refOf(origin));
      if (!response.ok) {
        if (data.code === "account_unavailable") {
          lostAt(origin, {
            history: data.history,
            ...(Array.isArray(data.operations) &&
            data.operations.every(operation)
              ? { operations: data.operations }
              : {}),
          });
          takeConversation(data);
        }
        // Explicit, validated refusals can show the server's current terms.
        showOperations(origin, replaced, answeredOperation);
        if (
          typeof data.error === "string" &&
          answeredOperation?.result?.summary === data.error
        )
          return;
        throw typeof data.error === "string"
          ? new Error(data.error)
          : invalid();
      }
      if (op) operationHolds?.delete(op.revision);
      if (manualDecision) preventAutomaticDecision();
      takeLanguage(data.language);
      if (action === "signin" && signInUrl(data.url)) {
        const url = data.url;
        const signingIn = () =>
          setCompanies((all) =>
            patchCompany(all, origin, {
              signingIn: {
                baseline:
                  typeof data.consentVersion === "number"
                    ? data.consentVersion
                    : 0,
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
          popup.location.href = url;
          signingIn();
          // Iris's line after the User's answer, as the server keeps it.
          if (typeof data.said === "string") {
            const text = data.said;
            setMessages((old) => [...old, { role: "Own", text }]);
          }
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
                href: url,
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
        addTrace(trace, refOf(origin));
      }
      if (answeredOperation) showOperations(origin, answeredOperation);
      // An approval on the standing instruction answered Iris's question
      // about it: the server says what the conversation shows now.
      if (action === "approve" && Array.isArray(data.history))
        setMessages(historyToMessages(data.history));
    } catch (caught) {
      if (!isCurrent()) return;
      closePending();
      if (readBack) {
        holdDecision({
          unconfirmed: {
            state: operationState,
            retryAt: Math.max(unconfirmed?.retryAt ?? 0, retryAt ?? 0),
          },
        });
        if (scope.id) await restore(scope.id);
      }
      if (!isCurrent()) return;
      const text = readBack
        ? unconfirmedText(operationState)
        : caught instanceof Error && caught.message
          ? caught.message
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
