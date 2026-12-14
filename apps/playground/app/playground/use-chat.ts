/**
 * The chat: the User's words, demo mode's suggestions, Iris's buttons and
 * the Direct Conversation's own, each posted to `/api/chat`, whose answer
 * streams in sentence by sentence; and the Error row's "Try again".
 */
import type { FormEvent } from "react";
import { pageSay } from "@/lib/page-lines";
import { turnstileToken } from "../turnstile";
import type { Choice, Message } from "./companies";
import { accessLost, afterTurn, patchCompany } from "./company-state";
import { turnMessages } from "./answers";
import { readAnswer, withDelta, withoutStreamed } from "./answer-events";
import { choiceMayAskModel, signInOf } from "./typed";
import {
  applyRetryMessage,
  retryOriginFor,
  type ChatReply,
  type ChatRequest,
} from "./playground-state";
import type { AccountActions } from "./use-account-actions";
import type { ConversationLifecycle } from "./use-conversation-lifecycle";
import type { PlaygroundStore } from "./use-playground-store";

export function useChat(
  s: PlaygroundStore,
  {
    conversationChange,
    canMutate,
    restore,
    takeConversation,
    showPendingMessages,
  }: ConversationLifecycle,
  { showOperations, lostAt, openStartedSignIn, accountAction }: AccountActions,
) {
  const {
    current,
    ended,
    missing,
    named,
    modelConfig,
    companies,
    setCompanies,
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
    startingDirect,
    setStartingDirect,
    busy,
  } = s;

  /** The Company the User is talking with directly, if any (§8.10). */
  const directWith = companies.find((c) => c.direct.direct);

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!task.trim() || busy || ended || missing || !canMutate()) return;
    const message = task.trim();
    setTask("");
    // §8.10: in a Direct Conversation, the User's words go to the Company.
    const action = directWith ? "say" : startingDirect ? "start" : undefined;
    // Iris works out which Company the words are for, and asks when it
    // can't; only a Direct Conversation names its Company. Typed words are
    // always the model's to read, an answer to Iris's question too: a yes
    // to a sign-in comes back with the Company's page to open (`signIn`).
    const company = directWith?.origin ?? startingDirect;
    const said: Message[] = [
      { role: "You", text: message, ...(action ? { direct: true } : {}) },
    ];
    await post(
      { message, ...(action ? { direct: action } : {}), company },
      said,
      !action,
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
  ) {
    const work = conversationChange();
    if (!work) return;
    const { isCurrent, adopt } = work;
    const confirm = showPendingMessages(said);
    setSending(true);
    setError("");
    setBarNote("");
    const retry = retryOriginFor(request, said);
    try {
      // The free model's turn carries a Turnstile token of its own.
      const turnstile =
        modelConfig.provider === "free" && !request.direct && model
          ? await turnstileToken()
          : undefined;
      if (!isCurrent()) return;
      const sent = await fetch("/api/chat", {
        method: "POST",
        signal: work.signal,
        headers: {
          "Content-Type": "application/json",
          // The model's answer as it is written, sentence by sentence.
          Accept: "text/event-stream, application/json",
          ...named(),
        },
        body: JSON.stringify({
          ...(request.message !== undefined
            ? { message: request.message }
            : {}),
          ...(request.answer ? { answer: request.answer } : {}),
          ...modelConfig,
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
      if (!isCurrent()) return;
      const response = await readAnswer(
        sent,
        (delta) => {
          if (isCurrent()) setMessages((old) => withDelta(old, delta));
        },
        work.signal,
      );
      if (!isCurrent()) return;
      if (!response) {
        // The stream stopped before the turn's answer: what was written of
        // it goes, and the conversation is read again as the server keeps
        // it, with the whole answer once the turn has ended.
        setMessages(withoutStreamed);
        if (current.current) await restore(current.current);
        else
          setMessages((old) => [
            ...old,
            {
              role: "Error",
              text: pageSay(language, "chatFailedRetry"),
              ...(retry ? { retry } : {}),
            },
          ]);
        return;
      }
      const data = (await response.json()) as ChatReply;
      if (!isCurrent()) return;
      if (data.code === "conversation_ended") {
        // Nothing was sent. The words go back to the box, and not into a
        // conversation that is over.
        if (said.length) {
          setMessages((old) =>
            withoutStreamed(old).filter((m) => !said.includes(m)),
          );
          // Only what the User typed: never a button's label.
          if (request.message !== undefined) setTask(request.message);
        }
        adopt(response);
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
            ...(retry ? { retry } : {}),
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
    } catch (caught) {
      if (!isCurrent()) return;
      setMessages((old) => [
        ...withoutStreamed(old),
        {
          role: "Error",
          text:
            caught instanceof Error && caught.message
              ? caught.message
              : pageSay(language, "chatFailed"),
          ...(retry ? { retry } : {}),
        },
      ]);
    } finally {
      if (isCurrent()) setSending(false);
    }
  }

  /** Puts the message that failed back in the composer and drops it and the error. */
  function retryMessage(index: number) {
    if (!canMutate()) return;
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
