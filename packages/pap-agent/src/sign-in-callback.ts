import { rememberedTasks } from "./task-memory";
import {
  identity,
  clientFor,
  agentFor,
  accountConfiguration,
  newSession,
  papRequest,
  revokeRefreshToken,
  usesDpop,
  type Connection,
} from "./runtime";
import { opaqueId } from "./account-store";
import { companyName, connectionForState, originOf } from "./connections";
import { catalogCompanyAt } from "./company-catalog";
import { APP_SIGN_IN_END, appSignIn, peekAppSignIn } from "./sign-in-cookie";
import { outgoingProtocolRequest } from "./transport";
import { assertion, proof, ProtocolError } from "@poppy-lab/pap-client";
import { keepTokenFields, scopeReduced, tokenResponse } from "./token-response";
import { defaultGrantStamp } from "./default-grant";
import { serving } from "./deployment";
import {
  acquireRun,
  saveRun,
  runForState,
  storedConversations,
  ConversationReadConflict,
} from "./runs";
import type { Run } from "./run-types";
import { browserCaller, type CookieStore } from "./web";
import {
  backToPublic,
  forgetReducedScope,
  keepEarlierSignIn,
  keepPublicHistory,
  recordAsked,
} from "./transcript";
import { keepLines } from "./inspector-log";
import { finishSignInWait } from "./chat-questions";
import { sameBySession } from "./same-account";
import { languageOf } from "./language";
import { say } from "./lines";
import { formatLimit } from "./standing-instructions";
import {
  instructionStatus,
  loadStandingInstruction,
} from "./standing-instruction-store";

/** A thread's events from its saved cursor: a read that changes nothing here. */
const events = (endpoint: string, thread: { id?: string; cursor?: string }) => {
  const url = new URL(`${endpoint}/${thread.id}/events`);
  if (thread.cursor) url.searchParams.set("cursor", thread.cursor);
  return url.href;
};

/**
 * §8.2: a conversation that used an account belongs to it, and a token
 * response doesn't say which account a sign-in is for. The Company does: it
 * answers `conversation_not_found` to another account. So each thread is
 * read once with the new sign-in. Any answer but the events counts as no.
 */
async function sameOwner(connection: Connection) {
  const conversation = connection.conversation;
  if (!conversation?.id) return false;
  try {
    for (const thread of [conversation, conversation.direct]) {
      if (!thread) continue;
      await papRequest(
        connection,
        events(conversation.endpoint, thread),
        "GET",
      );
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Whether the conversation with the Company's agent has used the account of
 * the sign-in the connection holds, asked before a new one replaces it. Only then
 * does `sameOwner` say the new sign-in is for that account: a conversation
 * no account has used answers any sign-in (§8.2).
 *
 * Signed out, the Company refuses one that used an account with a challenge
 * (§8.11), and answers one that didn't. That one is left as it is: read
 * with the old sign-in it would become its account's. Then the old sign-in
 * must still read it, which only that account's can. Any other answer
 * counts as no.
 */
async function usedThisAccount(connection: Connection) {
  const conversation = connection.conversation;
  if (!connection.accountToken || !conversation?.id) return false;
  const url = events(conversation.endpoint, conversation);
  try {
    await papRequest(connection, url, "GET", undefined, { signedOut: true });
    return false;
  } catch (error) {
    if (!(
      error instanceof ProtocolError &&
      error.status === 401 &&
      !error.code
    ))
      return false;
  }
  try {
    await papRequest(connection, url, "GET");
    return true;
  } catch {
    return false;
  }
}

/**
 * A standing instruction at this Company, once a sign-in there completes.
 * It applies only to the account it was set for (`standing-instruction-
 * store.ts`). A sign-in shown to be that account's in this conversation
 * kept its name already. One in another conversation may be too: the
 * Session a sign-in there uses, which holds the account the instruction
 * was set for, is asked whether it takes this sign-in's token
 * (`sameBySession`), and when it does this sign-in takes that account's
 * name. Anything else can't show it is the same account, so the
 * instruction is off until the User confirms it again, and Iris says so
 * in the conversation's language. The instruction itself stays as it was.
 */
async function instructionAfterSignIn(
  visitor: string,
  id: string,
  run: Run,
  connection: Connection,
  enforces: boolean,
) {
  const origin = originOf(connection);
  const stored = await loadStandingInstruction(visitor, origin);
  if (!stored || instructionStatus(stored, connection) === "on") return;
  // The probe sends this sign-in's token, possibly another account's, into
  // a live Session of another conversation. Only to a Company known to
  // refuse a second account in a Session (`enforces`, §5.4 allows it), so
  // the token is refused there and the Session stays the earlier
  // account's; at any other Company nothing is sent and the rule is off.
  if (stored.companyAccount && enforces) {
    const signedIn = (
      await storedConversations(visitor).catch((error) => {
        // If a consistent scan is unavailable, do not infer account continuity.
        if (error instanceof ConversationReadConflict) return [];
        throw error;
      })
    )
      .filter((other) => other.id !== id)
      .flatMap((other) => other.run.connections)
      .filter(
        (c) =>
          originOf(c) === origin &&
          c.companyAccount === stored.companyAccount &&
          !!c.accountToken &&
          !c.accountUnavailable,
      )
      // Each check sends two reads: a few are enough.
      .slice(0, 3);
    for (const earlier of signedIn) {
      const same = await sameBySession(
        connection,
        {
          sessionId: earlier.sessionId,
          token: earlier.token,
          tokenType: earlier.tokenType,
          tokenExpires: earlier.tokenExpires,
          dpop: earlier.dpop,
          scopes: earlier.scopes,
        },
        enforces,
      );
      if (same === "same") return stored.companyAccount;
    }
  }
  recordAsked(run, undefined, [], {
    text: say(languageOf(run), "instructionOff", {
      name: companyName(connection),
      limit: formatLimit(stored),
    }),
  });
}

/**
 * Where the tab goes once the code is spent or refused: a page of ours at an
 * address that carries nothing from the query, so the one-time code doesn't
 * stay in the address bar or the history of a tab left open. The outcome is
 * one of two fixed words, which the page turns into its own fixed text. The
 * address is relative: the browser resolves it against the callback's.
 */
const leaveTab = (result: "done" | "failed") =>
  new Response(null, {
    status: 303,
    headers: {
      Location: `/playground/sign-in/${result}`,
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
    },
  });
/**
 * An app's sign-in (`sign-in-links.ts`) ends at the one address the app
 * watches for, with the outcome and, for a Company of the catalog that
 * has a key, that key (`[a-z0-9-]`), so the page can name it. Fixed words
 * only.
 */
const leaveApp = (result: "done" | "failed", company?: string) =>
  new Response(null, {
    status: 303,
    headers: {
      Location: `${APP_SIGN_IN_END}?result=${result}${company ? `&company=${company}` : ""}`,
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
    },
  });

/**
 * `GET /api/account/callback`: where the Company sends the browser back
 * after its consent page (§4.2), with the code or the refusal.
 */
export async function signInCallback(request: Request, cookies: CookieStore) {
  const caller = await browserCaller(request, cookies);
  const url = new URL(request.url);
  const state = url.searchParams.get("state");
  // Only the visitor who started this sign-in can complete it, in the
  // browser that started it: it holds this very sign-in's cookie. A
  // sign-in under way at another Company has its own, and is left alone.
  // An app's sign-in is its account's, which this browser has no cookie
  // for: the agent noted whose when the app's link was opened here.
  const canServe = serving();
  const note =
    canServe && state && caller.signIns.holds(state)
      ? await peekAppSignIn(state)
      : undefined;
  const app = note?.user;
  const visitor = app ?? caller.user();
  const leave = (result: "done" | "failed", company?: string) =>
    app ? leaveApp(result, company) : leaveTab(result);
  // The device that asked for it was signed out, or its passkey removed,
  // since the link was opened: the sign-in completes for no one.
  if (note && !note.held) return leave("failed");
  const found =
    canServe && visitor && state && caller.signIns.holds(state)
      ? await runForState(visitor, state)
      : undefined;
  const held =
    found && visitor ? await acquireRun(visitor, found.id) : undefined;
  // The sign-in is one Company's: its connection is the one that waits for
  // this state, and the tokens are kept there and nowhere else.
  const connection =
    held && held !== "busy" && state
      ? connectionForState(held.run, state)
      : undefined;
  if (!held || held === "busy" || !visitor || !connection) {
    if (held && held !== "busy" && visitor) {
      try {
        await saveRun(visitor, held);
      } catch {
        return leave("failed");
      }
    }
    return leave("failed");
  }
  if (app) {
    const consumed = await appSignIn(state!);
    if (!consumed) {
      try {
        await saveRun(visitor, held);
      } catch {
        return leave("failed");
      }
      return leave("failed");
    }
  }
  const { run } = held;
  const pending = connection.auth!;
  delete connection.auth;
  // Spent, whatever comes of it: the cookie goes with the pending sign-in.
  caller.signIns.release(state!);
  if (
    url.searchParams.get("iss") !== pending.issuer ||
    url.searchParams.has("error") ||
    !url.searchParams.get("code")
  ) {
    try {
      await saveRun(visitor, held);
    } catch {
      return leave("failed");
    }
    return leave("failed");
  }
  let replaced: string | undefined;
  let done: Response | undefined;
  try {
    const clientId = clientFor(connection),
      agentOrigin = agentFor(connection);
    const config = accountConfiguration(connection);
    const issuer = config.issuer;
    if (issuer !== pending.issuer) throw Error("Issuer changed");
    const endpoint = config.token_endpoint;
    const keys = await identity();
    const dpop = usesDpop(connection) ? pending.dpop : undefined;
    if (usesDpop(connection) && !dpop) throw Error("Missing DPoP key");
    const exchangedKey = dpop && { ...dpop };
    // §4.2: authorization_code with PKCE and private_key_jwt; no session_id.
    const raw = (await outgoingProtocolRequest(
      endpoint,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          ...(dpop ? { DPoP: await proof(dpop, endpoint, "POST") } : {}),
        },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          client_id: clientId,
          client_assertion_type:
            "urn:ietf:params:oauth:client-assertion-type:jwt-bearer",
          client_assertion: await assertion(
            keys.privateKey,
            clientId,
            clientId,
            issuer,
          ),
          code: url.searchParams.get("code")!,
          redirect_uri: `${agentOrigin}/api/account/callback`,
          code_verifier: pending.verifier,
        }).toString(),
      },
      dpop
        ? {
            key: dpop,
            assertions: { key: keys.privateKey, client: clientId, issuer },
          }
        : undefined,
    )) as Record<string, unknown>;
    const result = tokenResponse(raw, pending.scopes, !!dpop, true);
    // Retire the earlier proof before any part of the replacement is saved.
    delete connection.defaultGrantStamp;
    // Asked while the connection still holds the sign-in this one replaces.
    const previousScopes = connection.scopes;
    const previousAccount = connection.companyAccount;
    const used = await usedThisAccount(connection);
    replaced = connection.accountToken;
    // The sign-in being replaced, as the Session check below needs it.
    const earlier = {
      sessionId: connection.sessionId,
      token: connection.token,
      tokenType: connection.tokenType,
      tokenExpires: connection.tokenExpires,
      dpop: connection.dpop,
      scopes: connection.scopes,
    };
    // Preserve the conversation from public access, including across later
    // consent. Account-specific turns and approvals cannot cross accounts.
    if (!connection.accountToken) {
      rememberedTasks(run);
      keepPublicHistory(run, connection);
    }
    // §5.4: a new sign-in may be another account, so start a new Session.
    newSession(connection);
    delete connection.accountUnavailable;
    connection.consentVersion = (connection.consentVersion ?? 0) + 1;
    connection.scopes = result.scope;
    connection.token = result.accessToken;
    connection.tokenType = result.tokenType;
    connection.tokenExpires = result.expires;
    connection.accountToken = result.refreshToken!;
    // poppylab.dev/fdx v1: the consent id of this grant, when it has one;
    // poppylab.dev/espi v1: its subscription and authorization URIs.
    keepTokenFields(connection, result, true);
    if (dpop) connection.dpop = dpop;
    // §4.5: per-service tokens were issued to the sign-in this one replaces:
    // its account, scopes and DPoP key. None is sent again.
    delete connection.resourceTokens;
    const exchangedGrant = exchangedKey && {
      ...connection,
      dpop: exchangedKey,
    };
    // The conversation with the Company's agent, and the User's Direct
    // Conversation in it (§8.10), may belong to the account of the sign-in
    // this one replaces. The same account goes on in it (§8.11); for
    // another, Iris forgets it, as at sign-out. Signed out before, no
    // account had used it.
    const same = !!replaced && (await sameOwner(connection));
    if (replaced && !same) delete connection.conversation;
    // What Iris read with the account, and the proposals it got, stay for
    // the model only for a sign-in the Company's answers show to be for
    // the same account: the conversation had used it, and still takes this
    // one; or the Session the earlier sign-in used takes this one's token
    // (`sameBySession`). Any other may be someone else's, or there is no
    // way to tell: the model's context goes back to what it was before any
    // access, and the proposals go. The page's transcript, the User's own
    // view, stays, with what the earlier sign-in showed marked as its
    // (`earlier`). A first sign-in has no earlier one: what it replaces was
    // signed out.
    // A Company the catalog says refuses a second account in a Session
    // (§5.4 allows it, and nothing a Company publishes says it does).
    const listed = catalogCompanyAt(connection.url);
    const enforces = listed?.oneAccountPerSession === true;
    const bySession =
      replaced && !(used && same)
        ? await sameBySession(connection, earlier, enforces)
        : undefined;
    const checked =
      bySession === "same"
        ? "Same account · the earlier sign-in's Session took the new token"
        : bySession === "other"
          ? "Another account · the earlier sign-in's Session refused the new token (session_ended)"
          : undefined;
    const sameAccount = (used && same) || bySession === "same";
    if (!sameAccount) {
      if (replaced) keepEarlierSignIn(run, connection);
      else backToPublic(run, connection, "first-login");
    } else if (scopeReduced(previousScopes, connection.scopes)) {
      forgetReducedScope(run, connection);
    }
    // Whose this sign-in is, in Iris's own name for it: the same account's
    // name only when the Company's answers show it is the same account.
    const accountUnchanged = connection.companyAccount === previousAccount;
    const determinedAccount =
      sameAccount && connection.companyAccount
        ? connection.companyAccount
        : opaqueId();
    connection.companyAccount = determinedAccount;
    // The Inspector's line for it, which the page lists once it sees the
    // sign-in is complete. It says only that a sign-in happened, and how:
    // nothing an account holds. So it is kept as a line written signed
    // out is, and a later sign-in lists it whoever that one is for.
    keepLines(
      run,
      connection,
      [
        `Direct Sign-In completed · PKCE + issuer validation · ${dpop ? "DPoP" : "Bearer"} account Session`,
        // Whose it is, when the earlier Session said (`sameBySession`).
        ...(checked ? [checked] : []),
      ],
      Date.now(),
      false,
    );
    // The User's standing instruction here goes on only for the account it
    // was set for; otherwise Iris says it is off.
    // A store that fails here fails no sign-in: an approval reads the
    // instruction again, and finds none that applies.
    const instructionAccount = await instructionAfterSignIn(
      visitor,
      held.id,
      run,
      connection,
      enforces,
    ).catch(() => undefined);
    const instructionAccountUnchanged =
      connection.companyAccount === determinedAccount;
    if (instructionAccount) connection.companyAccount = instructionAccount;
    // Only a matching read can produce an automatic continuation offer.
    finishSignInWait(run, connection, pending);
    done = leave("done", listed?.key);
    // The probes may have refreshed the grant. Bind only the original code
    // exchange, using the account name determined above, never a probe's grant.
    if (
      exchangedGrant &&
      accountUnchanged &&
      instructionAccountUnchanged &&
      !connection.accountUnavailable
    ) {
      exchangedGrant.companyAccount = instructionAccount ?? determinedAccount;
      const stamp = defaultGrantStamp(connection, issuer, clientId);
      if (
        stamp &&
        stamp === defaultGrantStamp(exchangedGrant, issuer, clientId)
      )
        connection.defaultGrantStamp = stamp;
    }
  } catch {
    done = undefined;
  }
  try {
    await saveRun(visitor, held);
  } catch {
    return leave("failed");
  }
  if (!done) return leave("failed");
  // §4.7: revoke the refresh token the new sign-in replaced (best effort;
  // revoking a replaced token isn't sign-out). Awaited: on Workers a request
  // still pending when the response is returned may never be sent, which
  // would leave the replaced grant alive at the Company.
  if (replaced)
    await revokeRefreshToken(connection, replaced).catch(() => undefined);
  return done;
}
