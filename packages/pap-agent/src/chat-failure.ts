import { joinTrace } from "./protocol-event";
import { ModelRequestError } from "@poppy-lab/llm-adapters/server";
import { ProtocolError } from "@poppy-lab/pap-client";
import { PapDiscoveryError } from "@poppy-lab/pap-core";
import { consentFor, needOfError } from "./account-needs";
import { accountRecovery } from "./account-recovery";
import { askNeed } from "./chat-questions";
import {
  ownAnswer,
  turnState,
  type HeldTurn,
  type TurnScope,
} from "./chat-turn";
import { companyRef, originOf } from "./connections";
import { companiesView, lostAccess } from "./conversation-view";
import { languageOf } from "./language";
import { say } from "./lines";
import { ProposalsFull } from "./operation-store";
import { refusalFacts } from "./protocol-log";
import { ConversationLimit, conversationLimit, MAX_RUNS } from "./runs";
import { UserFacingError } from "./user-error";
import { json, type Reply } from "./web";

/**
 * A turn the Company stopped because it no longer takes the sign-in
 * (§5.5: revoked, expired, or a sign-in asked for again): not an error,
 * but the agent's ask, as for anything else only the User can do at a
 * Company (`account-needs.ts`). What the page showed with the account
 * goes, as at any lost access; then the agent asks, in the conversation
 * and in its language, to sign in again, with its button, and the request
 * waits for it (`askNeed`), to go on with once it is done. The question
 * and the User's words are kept as said signed out, so they stay. Nothing
 * when the access isn't what went, or no sign-in would help: the turn
 * fails as before (`failedTurn`).
 */
export function askAfterLostAccess(
  turn: HeldTurn,
  error: unknown,
): Reply | undefined {
  const { scope, conversation: run } = turn;
  const { at, knew, lines, facts } = failureOf(error, scope);
  if (!at?.accountToken || !scope.retry) return undefined;
  const need = needOfError(at, error);
  if (need?.kind !== "again") return undefined;
  at.accountUnavailable = true;
  // A failed side lookup must not replace the outstanding decision with OAuth.
  if (scope.retry === "fresh_only" && run.asking && "approve" in run.asking)
    return undefined;
  if (!consentFor(at, need)) return undefined;
  const lost = lostAccess(run, at, knew);
  const said = turn.typed === null ? undefined : (turn.typed ?? turn.asked);
  const question = askNeed(
    run,
    at,
    need,
    turn.catalog,
    scope.retry === "fresh_only" ? undefined : scope.retry.asked,
    said,
  );
  if (!question) return undefined;
  return ownAnswer(turn, question.text, question.choices, {
    spoken: question.spoken,
    trace: lines,
    // What a failed turn carries: the Company it was with, each one's
    // lines, and what the User's words did to the Companies before it
    // (a removal's line, what the conversation shows after it, and its
    // lines), with that Company's state, no longer signed in.
    ...facts,
    ...turnState(at, run),
    ...companiesView(run),
    ...lost,
  });
}

/**
 * The Company a turn failed at (in a turn with several, the one whose
 * call failed with this error), what the turn knew of its sign-in, every
 * line the turn wrote, each Company's too, and what any answer about the
 * failure carries: that Company, each one's lines, and what the User's
 * words had done to the Companies before it.
 */
function failureOf(error: unknown, scope: TurnScope) {
  const { run, connection, parts, trace, did } = scope;
  const at =
    scope.failure && scope.failure.error === error
      ? scope.failure.connection
      : connection;
  const knew =
    parts.find((part) => part.connection === at)?.knewLost ?? scope.knewLost;
  const lines = joinTrace(trace, ...parts.map((part) => part.trace));
  const facts = {
    ...(run && at ? { from: companyRef(run, originOf(at)) } : {}),
    ...(run && at && parts.length
      ? {
          traces: [
            ...(trace.length
              ? [{ from: companyRef(run, originOf(at)), trace }]
              : []),
            ...parts.map((part) => ({ from: part.ref, trace: part.trace })),
          ],
        }
      : {}),
    ...(did.before ? { before: did.before } : {}),
    ...(run && did.changed ? companiesView(run) : {}),
    ...did.left,
  };
  return { at, knew, lines, facts };
}

/**
 * The answer to a turn that failed: what went wrong in words safe to
 * show, with every line the turn wrote and what it had done to the
 * conversation's Companies before it failed.
 */
export function failedTurn(error: unknown, scope: TurnScope): Reply {
  const { run, stage } = scope;
  const language = languageOf(run);
  const recovery = accountRecovery(error);
  // In a turn with several Companies, the one this failed at: the answer
  // is about that one, and what it knew of its sign-in.
  const { at, knew, lines, facts: turn } = failureOf(error, scope);
  // Signed out, a token error means the Company refused the Session
  // itself: there is no account access to renew (often a different draft).
  if (
    recovery &&
    at &&
    !at.accountToken &&
    error instanceof ProtocolError &&
    error.code === "invalid_token"
  )
    return json(
      {
        error: say(language, "sessionRefused"),
        code: "session_refused",
        stage,
        trace: lines,
        ...turn,
      },
      { status: 502, headers: { "Cache-Control": "no-store" } },
    );
  // Signed out, a plain sign-in challenge is not lost access.
  if (recovery && at && !at.accountToken)
    return json(
      {
        error: say(language, "signInRequired"),
        code: "sign_in_required",
        next: "signin",
        stage,
        trace: lines,
        ...turn,
      },
      { status: 401, headers: { "Cache-Control": "no-store" } },
    );
  if (recovery) {
    if (at && recovery.next === "signin") at.accountUnavailable = true;
    // With the message about the lost access goes what the page still
    // shows: the answers Iris read with the account are gone from it.
    const lost = run && at ? lostAccess(run, at, knew) : undefined;
    return json(
      { ...recovery, stage, trace: lines, ...turn, ...lost },
      { status: recovery.status, headers: { "Cache-Control": "no-store" } },
    );
  }
  // No place for a new conversation: none was started, none was ended.
  if (error instanceof ConversationLimit)
    return json(
      {
        error: say(language, "conversationLimit", { count: MAX_RUNS }),
        code: error.code,
        stage,
        trace: lines,
        ...turn,
      },
      {
        status: conversationLimit.status,
        headers: { "Cache-Control": "no-store" },
      },
    );
  // A proposal with nowhere to keep it (§7): nothing was recorded or done.
  if (error instanceof ProposalsFull)
    return json(
      {
        error: say(language, "proposalsFull", {
          name: at?.company?.document.organization.name,
        }),
        code: error.code,
        stage,
        trace: lines,
        ...turn,
      },
      { status: 409, headers: { "Cache-Control": "no-store" } },
    );
  if (error instanceof ModelRequestError) {
    return json(
      {
        error: error.message,
        code: error.code,
        stage: "provider",
        trace: lines,
        ...turn,
      },
      { status: 502, headers: { "Cache-Control": "no-store" } },
    );
  }
  // A Company's protocol error: its status and code are safe to show
  // (never its free text) and are what an interop report needs.
  if (error instanceof ProtocolError) {
    const code = /^[A-Za-z0-9_.:-]{1,64}$/.test(error.code ?? "")
      ? error.code
      : undefined;
    // A code of the Company's own, such as insufficient_funds, is shown
    // too; `code` below stays the protocol's.
    const shown = code ?? error.companyCode;
    // And a number it gave, in our own words (`refusalFacts`).
    const facts = refusalFacts(error.body);
    return json(
      {
        error: say(language, "companyError", {
          name: at?.company?.document.organization.name,
          status: error.status,
          facts: `${shown ? ` ${shown}` : ""}${facts.length ? ` (${facts.join(", ")})` : ""}`,
        }),
        code: code ?? "company_error",
        stage,
        trace: lines,
        ...turn,
      },
      { status: 502, headers: { "Cache-Control": "no-store" } },
    );
  }
  const message = error instanceof Error ? error.message : "Chat failed";
  // Operator log: stage and error class only; never the request, keys or tokens.
  console.error(
    "chat_failed",
    stage,
    error instanceof Error ? `${error.name}: ${message.slice(0, 160)}` : "",
  );
  // Only messages written for the visitor are shown; discovery errors are
  // ours too (the same text the Connect step shows).
  const safe =
    error instanceof UserFacingError ||
    error instanceof PapDiscoveryError ||
    // Local provider configuration hints from the adapters, nothing else.
    (stage === "provider" &&
      /^(Set [A-Z_]+_API_KEY|Unknown model)/.test(message))
      ? message
      : say(language, "chatFailed");
  return json(
    { error: safe, stage, trace: lines, ...turn },
    { status: 400, headers: { "Cache-Control": "no-store" } },
  );
}
