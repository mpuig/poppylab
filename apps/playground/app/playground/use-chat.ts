/**
 * The chat: the User's words, demo mode's suggestions, Iris's buttons and
 * the Direct Conversation's own, each posted to `/api/chat`, whose answer
 * streams in sentence by sentence; and the Error row's "Try again".
 */
import type { FormEvent } from "react";
import { isLocalCompany } from "@poppy-lab/pap-core";
import { isOperationState, needsYou } from "@poppy-lab/pap-agent/ui";
import { pageSay } from "@/lib/page-lines";
import { turnstileToken } from "../turnstile";
import type { Choice, Message } from "./companies";
import { accessLost, afterTurn, patchCompany } from "./company-state";
import { turnMessages } from "./answers";
import { confirmedPreDispatch, decisionRetryAt } from "./decision-recovery";
import {
  isChatReply,
  isNativeDisclosure,
  readAnswer,
  withDelta,
  withoutStreamed,
} from "./answer-events";
import {
  choiceMayAskModel,
  decisionRef,
  openQuestion,
  proposalRef,
  signInOf,
} from "./typed";
import {
  applyRetryMessage,
  CONVERSATION,
  retryOriginFor,
  type ChatRequest,
  type NonMutatingNativeAction,
  type RetryOrigin,
} from "./playground-state";
import {
  ACCOUNT_POST_TIMEOUT,
  CHAT_POST_TIMEOUT,
  withPostDeadline,
} from "./post-deadline";
import { forgetMemoryLines } from "./forget-memory-lines";
import type { AccountActions } from "./use-account-actions";
import type { ConversationLifecycle } from "./use-conversation-lifecycle";
import type { PlaygroundStore } from "./use-playground-store";

type NativeAction =
  NonMutatingNativeAction | { action: "disclose"; disclosure: string };

export function useChat(
  s: PlaygroundStore,
  {
    conversationChange,
    canMutate,
    restore,
    takeConversation,
    showPendingMessages,
  }: ConversationLifecycle,
  {
    showOperations,
    lostAt,
    openStartedSignIn,
    accountAction,
    decisionBlocked,
    reconcileDecision,
  }: AccountActions,
  localNative?: boolean,
) {
  const {
    current,
    conversation,
    ended,
    missing,
    named,
    modelConfig,
    nativeCompany,
    setNativeCompany,
    nativeDisclosure,
    setNativeDisclosure,
    companies,
    setCompanies,
    former,
    setLastTurn,
    setError,
    setBarNote,
    task,
    setTask,
    messages,
    setMessages,
    language,
    takeLanguage,
    addAnswerLines,
    setSending,
    setAccountBusy,
    setForgetMemoryStatus,
    startingDirect,
    setStartingDirect,
    busy,
  } = s;

  /** The Company the User is talking with directly, if any (§8.10). */
  const directWith = companies.find((c) => c.direct.direct);
  const openLocalConversation =
    localNative &&
    conversation &&
    !ended &&
    !missing &&
    !directWith &&
    !startingDirect;
  const nativeCompanies =
    openLocalConversation && modelConfig.provider === "openai-compatible"
      ? companies.filter((c) => isLocalCompany(c.origin) && !c.recovery)
      : [];
  const question = openQuestion(messages);
  const pending =
    nativeCompanies[0]?.operations.filter((op) => needsYou(op)) ?? [];
  const card = pending.length === 1 ? pending[0] : undefined;
  const tag =
    nativeCompany === undefined &&
    companies.length === 1 &&
    card?.tapOnly &&
    card.requiresHumanApproval &&
    card.state === "proposed" &&
    Date.parse(card.expires_at) > Date.now()
      ? card.reviewTag
      : undefined;
  // Hidden transcript buttons alone never prove that a question was settled.
  const answered =
    companies.length === 1 &&
    nativeCompanies[0]?.operations.find(
      (op) =>
        op.answeredPrompt &&
        (op.state === "declined" || op.state === "succeeded"),
    );
  const continuing =
    answered &&
    question?.every(({ answer }) => {
      const ref = decisionRef(answer) ?? proposalRef(answer.wait);
      return (
        ref?.company === nativeCompanies[0]!.origin &&
        ref.proposal === answered.operation_id &&
        ref.revision === answered.revision
      );
    });
  const idle =
    openLocalConversation &&
    !former.some((c) => c.operations.some((op) => needsYou(op))) &&
    companies.every(
      (c) =>
        (!c.direct.canTalkDirectly || !c.signedIn) &&
        c.direct.invitation === null &&
        !c.signingIn &&
        !c.authPending,
    );
  const cardsReady = companies.every((c) =>
    c.operations.every(
      (op) =>
        op.state === "declined" ||
        op.state === "succeeded" ||
        (tag && op === card),
    ),
  );
  const signInOnly = !!question && question.every((c) => !!signInOf(c));
  const nativeIdle =
    nativeCompanies.length > 0 &&
    idle &&
    cardsReady &&
    (!question || continuing || signInOnly);
  const canForgetMemory =
    idle &&
    (!question || signInOnly) &&
    !answered &&
    !tag &&
    cardsReady &&
    companies.length > 0 &&
    companies.every((c) => isLocalCompany(c.origin));
  const contextual =
    nativeCompany === undefined && companies.length === 1 && nativeIdle
      ? nativeCompanies[0]
      : undefined;
  const selected =
    contextual ?? nativeCompanies.find((c) => c.origin === nativeCompany);
  const disclosure =
    selected?.signedIn &&
    nativeDisclosure?.model === modelConfig &&
    nativeDisclosure.preview.company === selected.origin
      ? nativeDisclosure.preview
      : undefined;

  function selectNativeCompany(origin: string) {
    if (busy || !canMutate()) return;
    if (origin && !nativeCompanies.some((c) => c.origin === origin)) return;
    setNativeCompany(origin || null);
    setNativeDisclosure(undefined);
  }

  async function forgetMemory() {
    const id = conversation;
    if (!id || !canForgetMemory || busy || current.current !== id) return;
    const work = conversationChange({ preservePreview: true });
    if (!work) return;
    const currentConversation = () =>
      work.isCurrent() && current.current === id;
    const words = forgetMemoryLines[language];
    setAccountBusy(true);
    setForgetMemoryStatus(words.preparing);
    const request = (body: { prepare: true } | { confirm: string }) =>
      withPostDeadline(work.signal, ACCOUNT_POST_TIMEOUT, async (signal) => {
        const response = await fetch("/api/chat?action=forget", {
          method: "POST",
          redirect: "error",
          signal,
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
            [CONVERSATION]: id,
          },
          body: JSON.stringify(body),
        });
        const returned = response.headers.get(CONVERSATION);
        if (response.status !== 200 || (returned !== null && returned !== id))
          throw new Error("Unexpected memory reset response");
        return response.json();
      });
    let outcome = words.notPrepared;
    try {
      const prepared = await request({ prepare: true });
      if (!currentConversation() || !canMutate()) return;
      if (
        typeof prepared?.challenge !== "string" ||
        !prepared.challenge ||
        !Number.isSafeInteger(prepared.turns) ||
        prepared.turns < 0
      )
        return;
      if (!window.confirm(words.confirm(prepared.turns))) {
        outcome = words.cancelled;
        return;
      }
      if (!currentConversation() || !canMutate()) return;
      outcome = words.unconfirmed;
      try {
        const result = await request({ confirm: prepared.challenge });
        if (result?.forgotten === true) outcome = words.forgotten;
      } finally {
        // A lost or invalid reply may hide a saved reset. Don't reuse the
        // old preview or manual selection, and read back without resuming.
        if (currentConversation()) {
          setNativeDisclosure(undefined);
          setNativeCompany(undefined);
          await restore(id, true, { resumeConsent: false });
        }
      }
    } catch {
      // Never replay either POST. The phase-specific outcome is enough.
    } finally {
      if (currentConversation()) {
        setForgetMemoryStatus(outcome);
        setAccountBusy(false);
      }
    }
  }

  async function draft() {
    const message = task.trim();
    if (tag || !selected?.signedIn || !message || busy || !canMutate()) return;
    await post(
      { message, company: selected.origin },
      [{ role: "You", text: message }],
      true,
      true,
      { action: "draft" },
    );
  }

  async function disclose() {
    if (!selected?.signedIn || !disclosure || busy || !canMutate()) return;
    const message = "Share these details.";
    await post(
      { message, company: disclosure.company },
      [{ role: "You", text: message }],
      false,
      false,
      { action: "disclose", disclosure: disclosure.id },
    );
  }

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!task.trim() || busy || ended || missing || !canMutate()) return;
    const message = task.trim();
    // §8.10: in a Direct Conversation, the User's words go to the Company.
    const direct = directWith ? "say" : startingDirect ? "start" : undefined;
    // Outside Direct, only the visible Native selection names a Company.
    const company = directWith?.origin ?? startingDirect ?? selected?.origin;
    let native: NativeAction | undefined;
    if (!direct) {
      if (selected)
        native = contextual
          ? { action: "context", ...(tag ? { tag } : {}) }
          : { action: "selected" };
      else if (
        nativeIdle &&
        !answered &&
        companies.every((c) => isLocalCompany(c.origin))
      )
        native = { action: "local" };
    }
    await post(
      { message, ...(direct ? { direct } : {}), company },
      [{ role: "You", text: message, ...(direct ? { direct: true } : {}) }],
      !direct,
      true,
      native,
    );
  }

  /**
   * A suggestion is one of demo mode's examples, and pressing it starts
   * that example: its words go at once, for the Company it was offered for.
   * What the message box holds stays there.
   */
  async function suggest(text: string, origin: string) {
    if (busy || ended || missing || !canMutate()) return;
    const said: Message[] = [{ role: "You", text }];
    // A scripted example, sent as its button's answer: the demo's rules
    // run it, with no browser check. The same words typed go to the
    // selected model.
    await post({ answer: { message: text }, company: origin }, said, false);
  }

  /** One of Iris's buttons: its answer goes as it came, its label is shown. */
  async function choose(choice: Choice) {
    if (busy || ended || missing || !canMutate()) return;
    const said: Message[] = [{ role: "You", text: choice.label }];
    // A sign-in opens the Company's page now, in this click.
    const signIn = signInOf(choice);
    if (signIn) {
      const confirm = showPendingMessages(said);
      void accountAction(
        "signin",
        signIn.company,
        undefined,
        signIn.access,
        undefined,
        (answer) => {
          if (answer !== "lost" && answer.status >= 200 && answer.status < 300)
            confirm();
        },
        true,
      );
      return;
    }
    // A button whose turn may ask the model carries the free model's
    // token (`choiceMayAskModel`); one that can't be had leaves it out,
    // and the button still does what it says.
    await post(
      { answer: choice.answer },
      said,
      choiceMayAskModel(choice.answer),
    );
  }

  /** §8.10: the User's own choices about a Direct Conversation. */
  async function directAction(
    action: "accept" | "decline" | "close",
    origin: string,
  ) {
    if (busy || ended || missing || !canMutate()) return;
    const label = {
      accept: "Talk to the Company directly",
      decline: "Not now",
      close: "Leave the direct conversation",
    }[action];
    // A button of the Direct Conversation leaves no line of the User's.
    await post({ message: label, direct: action, company: origin }, []);
  }

  async function post(
    request: ChatRequest,
    said: Message[],
    /** The turn may be asked of a model, not only of Iris's own rules. */
    model = true,
    fromComposer = false,
    native?: NativeAction,
    beforePending?: () => void,
  ) {
    const ordinaryText =
      !native && request.message !== undefined && !request.direct;
    const explicit = native ? undefined : decisionRef(request.answer);
    const candidates = explicit
      ? [explicit]
      : ordinaryText
        ? (question ?? []).flatMap(({ answer }) => decisionRef(answer) ?? [])
        : [];
    const potential = [
      ...new Map(
        candidates.map((ref) => [
          JSON.stringify([ref.company, ref.proposal, ref.revision]),
          ref,
        ]),
      ).values(),
    ];
    const blocked = potential
      .map((ref) => decisionBlocked(ref, "approve"))
      .find(Boolean);
    if (blocked && explicit) {
      setError(blocked);
      return;
    }
    // Only the server interprets free text. During reconciliation let it
    // answer unrelated questions, but prohibit decisions on this turn.
    const noDecisions =
      native?.action === "local" ||
      native?.action === "context" ||
      native?.action === "selected" ||
      !!blocked ||
      (ordinaryText &&
        companies.some((company) =>
          company.operations.some(
            (op) =>
              (op.state === "proposed" || op.state === "uncertain") &&
              decisionBlocked(
                {
                  company: company.origin,
                  proposal: op.operation_id,
                  revision: op.revision,
                },
                "approve",
              ),
          ),
        ));
    const refs = noDecisions ? [] : potential;
    const work = conversationChange();
    if (!work) return;
    beforePending?.();
    if (fromComposer) setTask("");
    const { isCurrent, adopt } = work;
    const confirm = showPendingMessages(said);
    setSending(true);
    setError("");
    setBarNote("");
    const ordinaryRetry =
      native || refs.length || noDecisions
        ? undefined
        : retryOriginFor(request, said);
    // Non-mutating local Native turns can be re-sent after a pre-reply
    // failure (network error / 5xx). `disclose` is strictly never retried.
    const nativeRetry: RetryOrigin | undefined =
      native && native.action !== "disclose"
        ? {
            ...(said[0] ? { said: said[0] } : {}),
            native: { request, native },
          }
        : undefined;
    const endpoint = native ? `/api/chat?action=${native.action}` : "/api/chat";
    // Non-mutating Native conversation turns share SSE transport parity with
    // ordinary chat; draft, disclose, and review (tag present) stay buffered.
    const useEvents =
      !native ||
      native.action === "local" ||
      native.action === "selected" ||
      (native.action === "context" && !native.tag);
    let dispatched = false;
    let retryAt: number | undefined;
    try {
      const { response, data } = await withPostDeadline(
        work.signal,
        CHAT_POST_TIMEOUT,
        async (signal) => {
          // The free model's turn carries a Turnstile token of its own.
          const turnstile =
            modelConfig.provider === "free" && !request.direct && model
              ? await turnstileToken()
              : undefined;
          signal.throwIfAborted();
          dispatched = true;
          const sent = await fetch(endpoint, {
            method: "POST",
            signal,
            headers: {
              "Content-Type": "application/json",
              Accept: useEvents
                ? "text/event-stream, application/json"
                : "application/json",
              ...named(),
              ...(native?.action === "context" && native.tag
                ? { "X-Poppy-Review": native.tag }
                : {}),
              ...(native?.action === "disclose"
                ? { "X-Poppy-Disclosure": native.disclosure }
                : {}),
            },
            body: JSON.stringify({
              ...(request.message !== undefined
                ? { message: request.message }
                : {}),
              ...(request.answer ? { answer: request.answer } : {}),
              ...modelConfig,
              ...(noDecisions ? { noDecisions: true } : {}),
              ...(turnstile ? { turnstile } : {}),
              ...(request.direct ? { direct: request.direct } : {}),
              ...(request.company ? { company: request.company } : {}),
              // This page shows several Companies: the User's words may connect
              // or remove one, and a conversation may start with none.
              companies: true,
              // The device's locale: Iris's own lines use it only until the
              // conversation has a language of its own.
              language: deviceLanguage(),
            }),
          });
          signal.throwIfAborted();
          const response = useEvents
            ? await readAnswer(
                sent,
                (delta) => {
                  if (!signal.aborted && isCurrent())
                    setMessages((old) => withDelta(old, delta));
                },
                signal,
              )
            : sent;
          if (!response) throw new Error(pageSay(language, "chatFailedRetry"));
          if (!native) retryAt = decisionRetryAt(response);
          const data: unknown = await response.json();
          if (!isChatReply(data))
            throw new Error(pageSay(language, "chatFailedRetry"));
          return { response, data };
        },
      );
      if (!isCurrent()) return;
      if (!response.ok && data.code === "conversation_ended") {
        // Nothing was sent. The words go back to the box, and not into a
        // conversation that is over.
        if (said.length) {
          setMessages((old) =>
            withoutStreamed(old).filter((m) => !said.includes(m)),
          );
          // Only what the User typed: never a button's label.
          if (request.message !== undefined && native?.action !== "disclose")
            setTask(request.message);
        }
        adopt(response);
        return;
      }
      if (
        !native &&
        !response.ok &&
        (refs.length || data.operationState !== undefined)
      ) {
        setMessages((old) =>
          withoutStreamed(old).filter((message) => !said.includes(message)),
        );
        const returned = response.headers.get(CONVERSATION);
        const matches = !returned || returned === current.current;
        const hint =
          matches && isOperationState(data.operationState)
            ? data.operationState
            : undefined;
        const text = await reconcileDecision(refs, {
          state: refs.length === 1 ? hint : undefined,
          beforeSend:
            refs.length === 1 && matches && confirmedPreDispatch(data),
          retryAt,
        });
        if (isCurrent())
          setError(
            text ?? data.error ?? pageSay(language, "decisionUnconfirmed"),
          );
        return;
      }
      const moved = adopt(response);
      if (!isCurrent()) return;
      // The request was answered in another conversation than the one the
      // page showed: show that one as the server keeps it.
      if (moved && current.current) {
        setSending(true);
        await restore(current.current);
        return;
      }
      const from = data.from;
      // The Companies as they are now, and what the conversation still
      // shows, when the User's words or the turn changed them.
      takeConversation(data, said);
      if (!response.ok) {
        // What Iris did before the turn failed, such as the request the
        // Company refused: the Inspector shows it.
        addAnswerLines(data, from);
        if (from) {
          setLastTurn(from.origin);
          if (data.code === "account_unavailable") lostAt(from.origin, data);
        }
        const errorRetry = native
          ? response.status >= 500
            ? nativeRetry
            : undefined
          : ordinaryRetry;
        setMessages((old) => [
          ...withoutStreamed(old),
          ...(data.before ? [{ role: "Own" as const, text: data.before }] : []),
          {
            role: "Error",
            text:
              typeof data.error === "string" && data.error
                ? data.error
                : pageSay(language, "chatFailedRetry"),
            ...(from ? { from } : {}),
            ...(errorRetry ? { retry: errorRetry } : {}),
          },
          // Proposals the turn brought before it failed, with their
          // cards and Iris's question about them.
          ...(data.question
            ? turnMessages({ question: data.question }).slice(-1)
            : []),
        ]);
        if (data.question && from && Array.isArray(data.operations))
          showOperations(from.origin, ...data.operations);
        return;
      }
      confirm();
      // The answer, in the place of what was written of it.
      setMessages((old) => [...withoutStreamed(old), ...turnMessages(data)]);
      if (data.signIn)
        openStartedSignIn(data.signIn, data.consentVersion, data.language);
      takeLanguage(data.language);
      addAnswerLines(data, from);
      if (from) {
        setLastTurn(from.origin);
        setCompanies((all) =>
          patchCompany(all, from.origin, (c) => {
            const next = afterTurn(c, data);
            // The turn got an answer though the access went during it.
            return Array.isArray(data.history) && !next.signedIn
              ? accessLost(next)
              : next;
          }),
        );
        // A sign-in the Company no longer takes is an ask, not an error:
        // Iris's question, or the Company's own block, says it.
        setError("");
        // Nothing to talk from any more: the next message is for Iris.
        if (!data.conversation && startingDirect === from.origin)
          setStartingDirect(undefined);
      }
      if (request.direct === "start") setStartingDirect(undefined);
      if (
        native?.action === "draft" &&
        isNativeDisclosure(data.disclosure, request.company)
      )
        setNativeDisclosure({ preview: data.disclosure, model: modelConfig });
    } catch (caught) {
      if (!isCurrent()) return;
      setMessages(withoutStreamed);
      if (!dispatched && fromComposer && request.message !== undefined) {
        setTask(request.message);
        setMessages((old) => old.filter((message) => !said.includes(message)));
        setError(pageSay(language, "chatFailedRetry"));
        return;
      }
      if (dispatched && refs.length) {
        setMessages((old) => old.filter((message) => !said.includes(message)));
        const text = await reconcileDecision(refs, { retryAt });
        if (isCurrent())
          setError(text ?? pageSay(language, "decisionUnconfirmed"));
        return;
      }
      // A lost stream or disclosure reply can hide a saved turn or proposal.
      // Read back the same conversation once; never repeat a disclosure POST
      // or infer a decision.
      if (
        dispatched &&
        current.current &&
        (useEvents || native?.action === "disclose")
      )
        await restore(current.current);
      if (!isCurrent()) return;
      const errorRetry = native ? nativeRetry : ordinaryRetry;
      setMessages((old) => [
        ...withoutStreamed(old),
        {
          role: "Error",
          text:
            dispatched && native?.action === "disclose"
              ? pageSay(language, "disclosureUnconfirmed")
              : caught instanceof Error && caught.message
                ? caught.message
                : pageSay(language, "chatFailed"),
          ...(errorRetry ? { retry: errorRetry } : {}),
        },
      ]);
    } finally {
      if (isCurrent()) setSending(false);
    }
  }

  /**
   * Re-sends a failed non-mutating Native turn, or puts an ordinary failed
   * message back in the composer, dropping its bubble and the error row.
   */
  async function retryMessage(index: number) {
    if (busy || !canMutate()) return;
    const entry = messages[index];
    const nativeRetry =
      entry?.role === "Error" ? entry.retry?.native : undefined;
    if (nativeRetry) {
      if (ended || missing) return;
      const next = applyRetryMessage(messages, index);
      const retrySaid: Message[] =
        nativeRetry.request.message !== undefined
          ? [{ role: "You", text: nativeRetry.request.message }]
          : [];
      await post(
        nativeRetry.request,
        retrySaid,
        true,
        false,
        nativeRetry.native,
        () => setMessages(next.messages),
      );
      return;
    }
    const next = applyRetryMessage(messages, index);
    if (next.task !== undefined) setTask(next.task);
    setMessages(next.messages);
  }
  function removeMessage(index: number) {
    if (!canMutate()) return;
    setMessages((old) => old.filter((_, i) => i !== index));
  }

  return {
    directWith,
    send,
    suggest,
    choose,
    directAction,
    forgetMemory: canForgetMemory ? forgetMemory : undefined,
    native: nativeCompanies.length
      ? {
          companies: nativeCompanies,
          selected,
          automatic: !!contextual,
          reviewing: !!tag,
          disclosure,
          selectNativeCompany,
          draft,
          disclose,
        }
      : undefined,
    post,
    retryMessage,
    removeMessage,
  };
}

/**
 * The device's locale, as the server takes it as a hint (`languageHint`,
 * which ignores one it can't use), or nothing.
 */
function deviceLanguage(): string | undefined {
  return typeof navigator === "undefined" ? undefined : navigator.language;
}
