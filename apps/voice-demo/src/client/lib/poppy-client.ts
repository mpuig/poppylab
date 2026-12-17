import type { ConversationLanguage } from "../../shared/conversation-language.ts";
import {
  abortable,
  composeAbortSignals,
  decisionRecovery,
  decisionRecoveryState,
  retryNeedsReview,
  deltaSequence,
  activeCooldown,
  holdEvidence,
  type DecisionHold as ChannelHold,
  isAnswerDelta,
  readTerminalEvent,
  type DecisionRecovery,
} from "@poppy-lab/pap-channel";
import { isOperationState } from "@poppy-lab/pap-agent/ui";
import { applyEvent } from "@poppy-lab/pap-agent/conversation-events";
import {
  startAuthentication,
  startRegistration,
} from "@simplewebauthn/browser";
import type {
  Account,
  AgentEvent,
  Answer,
  ConversationState,
  ModelChoice,
  OfferedCompany,
  PendingItem,
  Proposal,
  ProposalState,
  SessionTokens,
  SignInLink,
  TurnEvent,
  TurnResult,
} from "../../shared/types.ts";
import {
  isAccount,
  isConversationEvent,
  isConversationState,
  isOfferedCompany,
  isPendingItem,
  isProposal,
  isTurnResult,
  isWebUrl,
  record,
} from "./conversation-response.ts";
import { parseSseStream, type SseFrame } from "./sse.ts";

import {
  forgetVoiceSession,
  isSessionTokens,
  readVoiceSession,
  removeVoiceSession,
  sameVoiceSession,
  saveVoiceSession,
  VOICE_SESSION_STORAGE_KEY,
  voiceSessionLocks,
  voiceSessionWasForgotten,
  type StoredVoiceSession,
  type VoiceSessionStorage,
} from "./voice-session.ts";

export class PoppyApiError extends Error {
  status: number;
  code: string | undefined;

  constructor(
    status: number,
    message: string,
    code?: string,
    readonly retryAfterMs?: number,
    readonly operationState?: ProposalState,
    readonly dispatchState?: "not_dispatched",
  ) {
    super(message);
    this.name = "PoppyApiError";
    this.status = status;
    this.code = code;
  }
}

type Decision = "approve" | "decline" | "retry" | "settle";
type DecisionResult = {
  proposal: Proposal;
  state: ConversationState;
  code?: "agent_approval_declined";
};
type DecisionHold = ChannelHold<ProposalState, { recovery: DecisionRecovery }>;

class DecisionResponseError extends PoppyApiError {
  constructor(
    error: PoppyApiError,
    readonly view?: ConversationState,
  ) {
    super(
      error.status,
      error.message,
      error.code,
      error.retryAfterMs,
      error.operationState,
      error.dispatchState,
    );
  }
}

// Publish only the read-back view; the failed write must still reach the caller as an error.
export async function withDecisionReadback(
  send: () => Promise<DecisionResult>,
) {
  try {
    return { ...(await send()), error: undefined };
  } catch (error) {
    if (error instanceof DecisionResponseError && error.view)
      return { state: error.view, error };
    throw error;
  }
}

const decisionKey = (
  id: string,
  company: string,
  proposal: string,
  revision: string,
) => JSON.stringify([id, company, proposal, revision]);

export type TokenListener = (tokens: SessionTokens | null) => void;

const REFRESH_BUFFER_MS = 60_000;
const REFRESH_TIMEOUT_MS = 20_000;
const ACCOUNT_READ_TIMEOUT_MS = 10_000;
const SIGN_OUT_TIMEOUT_MS = 10_000;
const CONVERSATION_MUTATION_TIMEOUT_MS = 90_000;
const CONVERSATION_RECONNECT_MS = 2500;
const CONVERSATION_STREAM_IDLE_MS = 15_000;
const MAX_CONVERSATION_BACKOFF_MS = 30_000;

function conversationDeadline(parent?: AbortSignal) {
  const timeout = AbortSignal.timeout(CONVERSATION_MUTATION_TIMEOUT_MS);
  return composeAbortSignals(parent ? [parent, timeout] : [timeout]);
}

export class PoppyExternalClient {
  private target: string;
  private tokens: SessionTokens | null = null;
  // Token rotation keeps this version; replacing the session or target does not.
  private credentialVersion = 0;
  private credentialLifetime = new AbortController();
  private refreshPromise: Promise<SessionTokens> | null = null;
  private readonly conversationSubscriptions = new Set<AbortController>();
  private readonly heldDecisions = new Map<string, DecisionHold>();
  private shared = false;

  constructor(
    target: string,
    private readonly onTokensChange?: TokenListener,
    private readonly storage?: VoiceSessionStorage,
  ) {
    this.target = target;
  }

  setTarget(target: string): void {
    if (target === this.target) return;
    this.target = target;
    this.setTokens(null);
  }

  getTarget(): string {
    return this.target;
  }

  setTokens(tokens: SessionTokens | null): void {
    this.invalidateCredentials();
    this.shared = false;
    this.publishTokens(tokens);
  }

  private invalidateCredentials(): void {
    this.credentialVersion++;
    this.credentialLifetime.abort();
    this.credentialLifetime = new AbortController();
    this.refreshPromise = null;
    this.heldDecisions.clear();
    for (const subscription of this.conversationSubscriptions) {
      subscription.abort();
    }
    this.conversationSubscriptions.clear();
  }

  private publishTokens(tokens: SessionTokens | null): void {
    this.tokens = tokens;
    this.onTokensChange?.(tokens);
  }

  getTokens(): SessionTokens | null {
    return this.tokens;
  }

  resolveSignInUrl(pathOrUrl: string): string {
    if (/^https?:\/\//i.test(pathOrUrl)) return pathOrUrl;
    return new URL(pathOrUrl, this.target).toString();
  }

  private assertCurrentCredentials(version: number): void {
    if (version !== this.credentialVersion) {
      throw new PoppyApiError(401, "Session changed.", "session_changed");
    }
  }

  async restoreSession(tokens: SessionTokens): Promise<Account> {
    this.setTokens(tokens);
    this.shared = !!this.storage;
    return this.getAccount();
  }

  async connectTokens(tokens: SessionTokens): Promise<Account> {
    if (
      this.storage &&
      voiceSessionWasForgotten(this.storage, this.target, tokens)
    )
      throw new PoppyApiError(401, "Session changed.", "session_changed");
    const saved = this.storage && readVoiceSession(this.storage);
    if (
      saved?.target === this.target &&
      saved.tokens.session === tokens.session
    ) {
      if (saved.tokens.refreshToken !== tokens.refreshToken) {
        throw new PoppyApiError(
          401,
          "These session tokens have changed. Reload or sign in again.",
          "session_changed",
        );
      }
      return this.restoreSession(saved.tokens);
    }
    this.setTokens(tokens);
    return this.getAccount();
  }

  // Only called after account verification. Do not replace a different login
  // that completed while the account check or passkey ceremony was pending.
  async rememberVerifiedSession(
    previous: StoredVoiceSession | null | undefined,
    current: () => boolean,
  ): Promise<void> {
    const storage = this.storage;
    const locks = voiceSessionLocks();
    if (this.shared || !storage || !locks || previous === undefined) return;
    await locks.request(VOICE_SESSION_STORAGE_KEY, () => {
      if (!current() || !this.tokens) return;
      const saved = readVoiceSession(storage);
      if (saved === undefined) return;
      if (
        !sameVoiceSession(saved, previous) ||
        voiceSessionWasForgotten(storage, this.target, this.tokens)
      ) {
        throw new PoppyApiError(401, "Session changed.", "session_changed");
      }
      this.shared = saveVoiceSession(storage, this.target, this.tokens);
    });
  }

  // Storage events are only a wake-up signal; read the current record instead
  // of treating an out-of-order event's payload as the current credentials.
  syncSharedSession(): boolean {
    if (!this.shared || !this.storage || !this.tokens) return true;
    const saved = readVoiceSession(this.storage);
    if (saved === undefined) return false;
    if (
      !saved ||
      saved.target !== this.target ||
      saved.tokens.session !== this.tokens.session
    ) {
      this.setTokens(null);
    } else if (saved.tokens.refreshToken !== this.tokens.refreshToken) {
      this.publishTokens(saved.tokens);
    }
    return true;
  }

  private clearCurrentSession(): void {
    if (this.shared && this.storage && this.tokens) {
      removeVoiceSession(this.storage, {
        target: this.target,
        tokens: this.tokens,
      });
    }
    this.setTokens(null);
  }

  private async endCurrentSession(version: number): Promise<void> {
    const clear = () => {
      if (version !== this.credentialVersion) return;
      this.syncSharedSession();
      if (version !== this.credentialVersion || !this.tokens) return;
      this.clearCurrentSession();
    };
    const locks = this.shared && voiceSessionLocks();
    return locks ? locks.request(VOICE_SESSION_STORAGE_KEY, clear) : clear();
  }

  private async ensureValidAccessToken(): Promise<string> {
    this.syncSharedSession();
    if (!this.tokens) {
      throw new PoppyApiError(401, "Not signed in.", "not_signed_in");
    }
    if (Date.now() + REFRESH_BUFFER_MS >= this.tokens.accessTokenExpiresAt) {
      const refreshed = await this.refreshTokens();
      return refreshed.accessToken;
    }
    return this.tokens.accessToken;
  }

  /** Poppy revokes the whole session if a refresh token is submitted twice. */
  async refreshTokens(
    accessToken = this.tokens?.accessToken,
  ): Promise<SessionTokens> {
    if (this.refreshPromise) return this.refreshPromise;
    const version = this.credentialVersion;
    const locks = this.shared ? voiceSessionLocks() : undefined;
    const deadline = AbortSignal.timeout(REFRESH_TIMEOUT_MS);
    const { signal, dispose } = composeAbortSignals([
      this.credentialLifetime.signal,
      deadline,
    ]);
    const rotate = async () => {
      this.assertCurrentCredentials(version);
      signal.throwIfAborted();
      const canReadShared = this.syncSharedSession();
      this.assertCurrentCredentials(version);
      const current = this.tokens;
      const target = this.target;
      if (!current) {
        throw new PoppyApiError(
          401,
          "No refresh token available.",
          "not_signed_in",
        );
      }
      if (current.refreshTokenExpiresAt <= Date.now()) {
        this.clearCurrentSession();
        throw new PoppyApiError(401, "Session expired.", "session_revoked");
      }
      // Another request already replaced the access token that prompted this refresh.
      if (accessToken !== current.accessToken) return current;
      if (this.shared && (!locks || !canReadShared)) {
        // Single-flight is insufficient for credentials we know another tab can read.
        throw new PoppyApiError(
          503,
          "This browser cannot safely refresh the saved session. Sign in again.",
          "refresh_coordination_unavailable",
        );
      }
      const { res, data } = await abortable(signal, async () => {
        const res = await fetch("/api/poppy/sessions/refresh", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-poppy-target": target,
          },
          body: JSON.stringify({ refreshToken: current.refreshToken }),
          signal,
        });
        const data: unknown = await res.json().catch(() => null);
        return { res, data };
      }).catch((error: unknown) => {
        this.assertCurrentCredentials(version);
        if (deadline.aborted) {
          // The server may have spent this token. Retire only that binding,
          // while still holding the lock, before another tab can replay it.
          this.syncSharedSession();
          this.assertCurrentCredentials(version);
          if (this.tokens?.refreshToken === current.refreshToken)
            this.clearCurrentSession();
          throw new PoppyApiError(
            401,
            "Refresh timed out. Sign in again.",
            "session_changed",
          );
        }
        throw error;
      });
      this.assertCurrentCredentials(version);
      const stillReadable = this.syncSharedSession();
      this.assertCurrentCredentials(version);
      if (this.tokens?.refreshToken !== current.refreshToken) {
        throw new PoppyApiError(401, "Session changed.", "session_changed");
      }
      if (
        !res.ok ||
        !isSessionTokens(data) ||
        data.session !== current.session ||
        data.refreshToken === current.refreshToken
      ) {
        const err = data as { code?: string; error?: string } | null;
        // A successful response may have spent the token even if its body was
        // lost. Retire the binding under the refresh lock before another tab retries.
        if (
          res.ok ||
          (res.status === 401 &&
            (err?.code === "session_revoked" || err?.code === "invalid_token"))
        ) {
          this.clearCurrentSession();
        }
        throw new PoppyApiError(
          res.ok ? 502 : res.status,
          res.ok
            ? "Could not read the renewed session. Sign in again."
            : (err?.error ?? "Could not refresh session."),
          res.ok ? undefined : err?.code,
          retryAfterMs(res),
        );
      }
      if (
        this.shared &&
        this.storage &&
        (!stillReadable || !saveVoiceSession(this.storage, target, data))
      ) {
        this.syncSharedSession();
        this.assertCurrentCredentials(version);
        // Never deliberately leave a known spent token in the shared record.
        removeVoiceSession(this.storage, { target, tokens: current });
        this.shared = false;
      }
      this.syncSharedSession();
      this.assertCurrentCredentials(version);
      if (this.tokens?.refreshToken !== data.refreshToken)
        this.publishTokens(data);
      return data;
    };
    const pending = locks
      ? locks
          .request(VOICE_SESSION_STORAGE_KEY, { signal }, rotate)
          .then((result) => result)
      : rotate();
    this.refreshPromise = pending;
    try {
      return await pending;
    } finally {
      dispose();
      if (this.refreshPromise === pending) this.refreshPromise = null;
    }
  }

  private async rawRequest(
    path: string,
    init: {
      method?: string;
      body?: unknown;
      auth?: boolean;
      accept?: string;
      voice?: boolean;
      signal?: AbortSignal | undefined;
      onDispatch?: () => void;
    } = {},
    retried = false,
  ): Promise<{ response: Response; accessToken?: string }> {
    const version = this.credentialVersion;
    const headers: Record<string, string> = {
      "x-poppy-target": this.target,
    };
    if (init.accept) headers["accept"] = init.accept;
    if (init.voice) headers["poppy-voice"] = "1";
    if (init.body !== undefined) headers["content-type"] = "application/json";
    let accessToken: string | undefined;
    if (init.auth !== false) {
      accessToken = await (init.signal
        ? abortable(init.signal, () => this.ensureValidAccessToken())
        : this.ensureValidAccessToken());
      this.assertCurrentCredentials(version);
      headers["authorization"] = `Bearer ${accessToken}`;
    }

    init.signal?.throwIfAborted();
    const fetchInit: RequestInit = {
      method: init.method ?? "GET",
      headers,
    };
    if (init.body !== undefined) {
      fetchInit.body = JSON.stringify(init.body);
    }
    if (init.signal) {
      fetchInit.signal = init.signal;
    }

    init.onDispatch?.();
    const res = await fetch(`/api/poppy${path}`, fetchInit);

    const checkRequest = () => {
      if (init.signal?.aborted) {
        void res.body?.cancel().catch(() => {});
        init.signal.throwIfAborted();
      }
      this.assertCurrentCredentials(version);
    };

    if (accessToken) {
      this.syncSharedSession();
      checkRequest();
      if (res.status === 401) {
        const errBody = (await res
          .clone()
          .json()
          .catch(() => null)) as { code?: string } | null;
        checkRequest();
        if (!retried && !init.onDispatch && errBody?.code === "invalid_token") {
          void res.body?.cancel().catch(() => {});
          await this.refreshTokens(accessToken);
          checkRequest();
          return this.rawRequest(path, init, true);
        }
        if (
          errBody?.code === "session_revoked" ||
          errBody?.code === "not_signed_in"
        ) {
          await this.endCurrentSession(version);
        }
      }
    }
    return { response: res, ...(accessToken ? { accessToken } : {}) };
  }

  private async jsonRequest(
    path: string,
    init: {
      method?: string;
      body?: unknown;
      auth?: boolean;
      signal?: AbortSignal | undefined;
      onDispatch?: () => void;
    } = {},
  ): Promise<unknown> {
    const version = this.credentialVersion;
    const request = (signal: AbortSignal) =>
      abortable(signal, async () => {
        const { response: res } = await this.rawRequest(path, {
          ...init,
          signal,
        });
        const data: unknown = await res.json().catch(() => undefined);
        signal.throwIfAborted();
        if (!res.ok) throw responseError(res, data);
        if (init.auth !== false) {
          this.syncSharedSession();
          this.assertCurrentCredentials(version);
        }
        if (data === undefined) throw invalidResponse();
        return data;
      });
    if (path !== "/conversations" && !path.startsWith("/conversations/"))
      return this.readWithDeadline(init.signal, request);
    const deadline = conversationDeadline(init.signal);
    try {
      return await request(deadline.signal);
    } finally {
      deadline.dispose();
    }
  }

  // ---- Account & External Client Auth ----

  async createAccountWithPasskey(
    label?: string,
    device = "Poppy Voice Web",
  ): Promise<{ account: Account; tokens: SessionTokens }> {
    const challenge = await this.jsonRequest("/accounts/options", {
      method: "POST",
      body: label?.trim() ? { label: label.trim() } : {},
      auth: false,
    });
    if (
      !record(challenge) ||
      typeof challenge.ceremony !== "string" ||
      !challenge.ceremony ||
      !record(challenge.options) ||
      typeof challenge.options.challenge !== "string" ||
      !challenge.options.challenge
    )
      throw invalidResponse();
    const { rp, user, pubKeyCredParams } = challenge.options;
    if (
      !record(rp) ||
      typeof rp.name !== "string" ||
      !record(user) ||
      typeof user.id !== "string" ||
      typeof user.name !== "string" ||
      typeof user.displayName !== "string" ||
      !Array.isArray(pubKeyCredParams) ||
      pubKeyCredParams.length === 0 ||
      !pubKeyCredParams.every(
        (item) =>
          record(item) &&
          item.type === "public-key" &&
          Number.isInteger(item.alg),
      )
    )
      throw invalidResponse();
    const credential = await startRegistration({
      optionsJSON: {
        ...challenge.options,
        challenge: challenge.options.challenge,
        rp: { ...rp, name: rp.name },
        user: {
          ...user,
          id: user.id,
          name: user.name,
          displayName: user.displayName,
        },
        pubKeyCredParams,
      },
    });
    const signed = await this.jsonRequest("/accounts", {
      method: "POST",
      body: { ceremony: challenge.ceremony, credential, device },
      auth: false,
    });
    if (!record(signed) || !isAccount(signed.account)) throw invalidResponse();
    if (!isSessionTokens(signed.tokens)) {
      throw new PoppyApiError(
        500,
        "Server did not return external-client API tokens.",
        "missing_tokens",
      );
    }
    if (
      signed.account.session &&
      signed.account.session !== signed.tokens.session
    )
      throw invalidResponse();
    this.setTokens(signed.tokens);
    return { account: signed.account, tokens: signed.tokens };
  }

  async signInWithPasskey(
    device = "Poppy Voice Web",
  ): Promise<{ account: Account; tokens: SessionTokens }> {
    const challenge = await this.jsonRequest("/sessions/options", {
      method: "POST",
      body: {},
      auth: false,
    });
    if (
      !record(challenge) ||
      typeof challenge.ceremony !== "string" ||
      !challenge.ceremony ||
      !record(challenge.options) ||
      typeof challenge.options.challenge !== "string" ||
      !challenge.options.challenge
    )
      throw invalidResponse();
    const credential = await startAuthentication({
      optionsJSON: {
        ...challenge.options,
        challenge: challenge.options.challenge,
      },
    });
    const signed = await this.jsonRequest("/sessions", {
      method: "POST",
      body: { ceremony: challenge.ceremony, credential, device },
      auth: false,
    });
    if (!record(signed) || !isAccount(signed.account)) throw invalidResponse();
    if (!isSessionTokens(signed.tokens)) {
      throw new PoppyApiError(
        500,
        "Server did not return external-client API tokens.",
        "missing_tokens",
      );
    }
    if (
      signed.account.session &&
      signed.account.session !== signed.tokens.session
    )
      throw invalidResponse();
    this.setTokens(signed.tokens);
    return { account: signed.account, tokens: signed.tokens };
  }

  async getAccount(): Promise<Account> {
    const version = this.credentialVersion;
    const account = await this.jsonRequest("/account");
    this.syncSharedSession();
    this.assertCurrentCredentials(version);
    if (
      !isAccount(account) ||
      (account.session && account.session !== this.tokens?.session)
    ) {
      throw new PoppyApiError(502, "Could not verify account.");
    }
    return account;
  }

  async signOut(): Promise<void> {
    // Read any rotation already published by another tab. Never wait for the
    // lock or refresh to log out; responses must recheck the shared binding.
    this.syncSharedSession();
    if (!this.tokens) return;
    const { accessToken } = this.tokens;
    const target = this.target;
    if (this.shared && this.storage)
      forgetVoiceSession(this.storage, { target, tokens: this.tokens });
    this.setTokens(null);
    const signal = AbortSignal.timeout(SIGN_OUT_TIMEOUT_MS);
    await abortable(signal, () =>
      fetch("/api/poppy/account/sign-out", {
        method: "POST",
        headers: {
          "x-poppy-target": target,
          authorization: `Bearer ${accessToken}`,
          "content-type": "application/json",
        },
        body: "{}",
        signal,
      }),
    ).catch(() => {});
  }

  // ---- Companies & Conversations ----

  async listCompanies(
    language: ConversationLanguage,
    signal?: AbortSignal,
  ): Promise<OfferedCompany[]> {
    const data = await this.jsonRequest(
      `/companies?language=${encodeURIComponent(language)}`,
      { auth: false, signal },
    );
    if (
      !record(data) ||
      !Array.isArray(data.companies) ||
      !data.companies.every(isOfferedCompany)
    )
      throw invalidResponse();
    return data.companies.map(({ url, name, area }) => ({
      url,
      name,
      ...(area !== undefined && { area }),
    }));
  }

  async listPending(signal?: AbortSignal): Promise<PendingItem[]> {
    const data = await this.jsonRequest("/pending", { signal });
    if (
      !record(data) ||
      !Array.isArray(data.items) ||
      !data.items.every(isPendingItem)
    )
      throw invalidResponse();
    return data.items;
  }

  private async readWithDeadline<T>(
    parent: AbortSignal | undefined,
    read: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    const deadline = new AbortController();
    const { signal, dispose } = composeAbortSignals(
      parent ? [parent, deadline.signal] : [deadline.signal],
    );
    const timer = setTimeout(
      () => deadline.abort(new PoppyApiError(504, "The request timed out.")),
      ACCOUNT_READ_TIMEOUT_MS,
    );
    try {
      return await read(signal);
    } finally {
      clearTimeout(timer);
      dispose();
    }
  }

  async startConversation(
    company?: string,
    signal?: AbortSignal,
  ): Promise<ConversationState> {
    const state = await this.jsonRequest("/conversations", {
      method: "POST",
      body: company ? { company } : {},
      signal,
    });
    if (
      !isConversationState(state) ||
      !state.active ||
      (company &&
        !state.companies.some(
          (c) =>
            c.origin ===
            new URL(company.includes("://") ? company : `https://${company}`)
              .origin,
        ))
    )
      throw new PoppyApiError(
        502,
        "Invalid response when starting conversation.",
      );
    return state;
  }

  async getConversation(
    id: string,
    signal?: AbortSignal,
  ): Promise<ConversationState> {
    const state = await this.jsonRequest(
      `/conversations/${encodeURIComponent(id)}`,
      { signal },
    );
    if (!isConversationState(state, id))
      throw new PoppyApiError(
        502,
        "Invalid response when loading conversation.",
      );
    return state;
  }

  async sendMessageStream(
    conversationId: string,
    payload: {
      text: string;
      noDecisions?: true;
      company?: string;
      model?: ModelChoice;
      language?: ConversationLanguage;
    },
    onEvent: (event: TurnEvent) => void,
    signal?: AbortSignal,
  ): Promise<TurnResult> {
    return this.streamTurn(
      conversationId,
      `/conversations/${encodeURIComponent(conversationId)}/messages`,
      payload,
      onEvent,
      signal,
    );
  }

  async answerChoiceStream(
    conversationId: string,
    payload: {
      answer: Answer;
      model?: ModelChoice;
      language?: ConversationLanguage;
    },
    onEvent: (event: TurnEvent) => void,
    signal?: AbortSignal,
  ): Promise<TurnResult> {
    const answer = payload.answer;
    const ref =
      "approve" in answer
        ? answer.approve
        : "decline" in answer
          ? answer.decline
          : undefined;
    if (ref) {
      const hold = this.heldDecisions.get(
        decisionKey(conversationId, ref.company, ref.proposal, ref.revision),
      );
      checkDecisionCooldown(hold);
      if (hold?.unconfirmed) throw heldDecision();
    }
    return this.streamTurn(
      conversationId,
      `/conversations/${encodeURIComponent(conversationId)}/answers`,
      payload,
      onEvent,
      signal,
    );
  }

  private async streamTurn(
    conversationId: string,
    path: string,
    body: unknown,
    onEvent: (event: TurnEvent) => void,
    parentSignal?: AbortSignal,
  ): Promise<TurnResult> {
    const { signal, dispose } = conversationDeadline(parentSignal);
    try {
      return await this.readTurn(conversationId, path, body, onEvent, signal);
    } finally {
      dispose();
    }
  }

  private async readTurn(
    conversationId: string,
    path: string,
    body: unknown,
    onEvent: (event: TurnEvent) => void,
    signal: AbortSignal,
  ): Promise<TurnResult> {
    const reqInit = {
      method: "POST",
      body,
      accept: "text/event-stream",
      voice: true,
      signal,
    };

    const { response: res } = await abortable(signal, () =>
      this.rawRequest(path, reqInit),
    );

    const contentType = res.headers.get("content-type") ?? "";
    if (!res.ok || !contentType.includes("text/event-stream")) {
      const data: unknown = await abortable(signal, () =>
        res.json().catch(() => undefined),
      );
      if (!res.ok) throw responseError(res, data);
      if (!isTurnResult(data, conversationId))
        throw new PoppyApiError(502, "Invalid turn response from Poppy.");
      return data;
    }

    if (!res.body) {
      throw new PoppyApiError(502, "Empty SSE stream from Poppy.");
    }

    const stream = res.body;
    const nextDelta = deltaSequence();
    const finalResult = await readTerminalEvent<TurnEvent, TurnResult>(
      signal,
      (consume) =>
        parseSseStream(
          stream,
          (frame) => {
            let event: TurnEvent;
            try {
              event = JSON.parse(frame.data) as TurnEvent;
            } catch {
              if (frame.event === "message.delta")
                throw new PoppyApiError(
                  502,
                  "Invalid message delta from Poppy.",
                );
              if (frame.event === "turn")
                throw new PoppyApiError(
                  502,
                  "Invalid turn response from Poppy.",
                );
              return;
            }
            if (
              event?.type === "message.delta" &&
              (!isAnswerDelta(event) || !nextDelta(event))
            )
              throw new PoppyApiError(502, "Invalid message delta from Poppy.");
            if (frame.event !== undefined && frame.event !== event?.type)
              throw new PoppyApiError(502, "Invalid turn response from Poppy.");
            if (event && typeof event === "object") return consume(event);
          },
          signal,
        ),
      (event) => {
        if (
          event.type === "turn" &&
          !isTurnResult(event.result, conversationId)
        )
          return {
            kind: "error",
            error: new PoppyApiError(502, "Invalid turn response from Poppy."),
          };
        if (event.type === "error") {
          const { operationState: hint, ...rest } = event;
          const operationState = isOperationState(hint) ? hint : undefined;
          onEvent(operationState ? { ...rest, operationState } : rest);
          return {
            kind: "error",
            error: new PoppyApiError(
              event.status,
              event.error,
              event.code,
              undefined,
              operationState,
            ),
          };
        }
        onEvent(event);
        if (event.type === "turn")
          return { kind: "result", value: event.result };
      },
    );

    if (!finalResult) {
      throw new PoppyApiError(502, "Turn stream ended without a final result.");
    }
    return finalResult;
  }

  async decideProposal(
    conversationId: string,
    proposalId: string,
    input: {
      company: string;
      revision: string;
      decision: Decision;
      outcome?: "done" | "not_done";
    },
    signal?: AbortSignal,
  ): Promise<DecisionResult> {
    const origin = new URL(input.company).origin;
    const key = decisionKey(conversationId, origin, proposalId, input.revision);
    const version = this.credentialVersion;
    const matches = (p: Proposal) =>
      p.id === proposalId &&
      p.revision === input.revision &&
      p.company.origin === origin;
    const hold = this.heldDecisions.get(key);
    checkDecisionCooldown(hold);
    const unconfirmedHold = hold?.unconfirmed;
    const read = () =>
      this.readWithDeadline(signal, (signal) =>
        this.getConversation(conversationId, signal),
      );
    if (unconfirmedHold) {
      const expected = decisionRecoveryState(
        unconfirmedHold.recovery,
        input.decision,
      );
      if (!expected) throw heldDecision();
      if (input.decision === "retry" && unconfirmedHold.retryAt > Date.now())
        throw new PoppyApiError(
          429,
          "Wait before retrying this approval.",
          undefined,
          unconfirmedHold.retryAt - Date.now(),
          unconfirmedHold.state,
        );
      const view = await read();
      const currentHold = this.heldDecisions.get(key);
      checkDecisionCooldown(currentHold);
      if (
        currentHold?.unconfirmed !== unconfirmedHold ||
        !view.active ||
        !view.companies.some((c) => c.origin === origin) ||
        !view.proposals.some(
          (p) =>
            matches(p) &&
            p.state === expected &&
            !p.informational &&
            (expected !== "proposed" || Date.parse(p.expiresAt) > Date.now()),
        )
      )
        throw new DecisionResponseError(heldDecision(), view);
    }
    this.assertCurrentCredentials(version);
    signal?.throwIfAborted();
    let dispatched = false;
    try {
      const data = await this.jsonRequest(
        `/conversations/${encodeURIComponent(conversationId)}/proposals/${encodeURIComponent(proposalId)}/decision`,
        {
          method: "POST",
          body: input,
          signal,
          onDispatch: () => {
            dispatched = true;
          },
        },
      );
      if (
        !record(data) ||
        !isProposal(data.proposal) ||
        !matches(data.proposal) ||
        !isConversationState(data.state, conversationId)
      )
        throw invalidResponse();
      const reply = data.proposal;
      const inView = data.state.proposals.find(
        (p) => matches(p) && !p.informational,
      );
      // A privacy reset can leave only a redacted acknowledgment, not a receipt.
      const proposal =
        inView ??
        (reply.informational &&
        !Object.keys(reply.terms).length &&
        reply.result === undefined &&
        reply.summary === undefined &&
        reply.approvedBy === undefined &&
        reply.userSaid === undefined
          ? {
              id: reply.id,
              company: reply.company,
              revision: reply.revision,
              state: reply.state,
              expiresAt: reply.expiresAt,
              informational: true as const,
              terms: {},
              spoken: "",
            }
          : undefined);
      const manualDecision =
        input.decision === "retry" &&
        data.code === "agent_approval_declined" &&
        inView?.state === "proposed" &&
        !reply.informational;
      if (
        !proposal ||
        proposal.state !== reply.state ||
        (input.decision === "decline" && proposal.state !== "declined") ||
        (input.decision === "settle" &&
          (proposal.state !==
            (input.outcome === "done" ? "succeeded" : "expired") ||
            (!proposal.informational &&
              proposal.userSaid?.outcome !== input.outcome))) ||
        ((input.decision === "approve" || input.decision === "retry") &&
          proposal.state !== "succeeded" &&
          proposal.state !== "refused" &&
          !manualDecision)
      )
        throw invalidResponse();
      if (
        proposal.state === "succeeded" ||
        unconfirmedHold?.state === "succeeded"
      )
        this.heldDecisions.set(key, {
          unconfirmed: {
            recovery: "settle_only",
            state: "succeeded",
            retryAt: 0,
          },
        });
      else this.heldDecisions.delete(key);
      return {
        proposal,
        state: data.state,
        ...(manualDecision ? { code: "agent_approval_declined" } : {}),
      };
    } catch (caught) {
      const error =
        caught instanceof PoppyApiError ? caught : invalidResponse();
      if (!dispatched || version !== this.credentialVersion) throw caught;
      if (
        error.status === 429 &&
        error.code === "account_rate_limited" &&
        error.operationState === undefined &&
        error.retryAfterMs !== undefined
      ) {
        // This request never dispatched. Do not replace any earlier uncertainty.
        this.heldDecisions.set(key, {
          ...this.heldDecisions.get(key),
          cooldown: {
            until: Date.now() + error.retryAfterMs,
            message: error.message,
          },
        });
        throw error;
      }
      const notDispatched =
        error.dispatchState === "not_dispatched" &&
        error.operationState === undefined &&
        error.code !== "outcome_unknown";
      const previous = this.heldDecisions.get(key);
      // A refused Retry can return the exact card to manual review. Even
      // older servers may attach a stale uncertain hint; require an exact
      // proposed reread before either manual action, never clear a success.
      const manualReview =
        retryNeedsReview(
          input.decision,
          error.status,
          error.code,
          error.operationState,
        ) && previous?.unconfirmed?.recovery !== "settle_only";
      const unconfirmed =
        !notDispatched &&
        (error.operationState !== undefined ||
          error.code === "outcome_unknown" ||
          error.code === "conversation_save_conflict" ||
          error.status === 429 ||
          error.status === 408 ||
          error.status >= 500);
      if (manualReview) {
        this.heldDecisions.set(key, {
          ...previous,
          unconfirmed: { recovery: "manual", retryAt: 0 },
        });
      } else if (notDispatched) {
        // A refusal of this request cannot resolve an earlier ambiguous write.
        this.heldDecisions.set(key, {
          ...previous,
          unconfirmed: previous?.unconfirmed ?? {
            recovery:
              input.decision === "approve" || input.decision === "decline"
                ? "manual"
                : "same_approval",
            retryAt: 0,
          },
          ...(error.retryAfterMs !== undefined && {
            cooldown: {
              until: Math.max(
                previous?.cooldown?.until ?? 0,
                Date.now() + error.retryAfterMs,
              ),
              message: error.message,
            },
          }),
        });
      } else if (unconfirmed) {
        const { state, retryAt } = holdEvidence(
          previous?.unconfirmed,
          error.operationState,
          error.retryAfterMs === undefined
            ? 0
            : Date.now() + error.retryAfterMs,
        );
        this.heldDecisions.set(key, {
          ...previous,
          unconfirmed: {
            recovery:
              previous?.unconfirmed?.recovery === "settle_only"
                ? "settle_only"
                : decisionRecovery(state),
            ...(state ? { state } : {}),
            retryAt,
          },
        });
      }
      if (signal?.aborted) throw caught;
      if (
        !notDispatched &&
        !manualReview &&
        !unconfirmed &&
        !["terms_changed", "outcome_known", "proposal_expired"].includes(
          error.code ?? "",
        )
      )
        throw caught;
      const view = await read().catch(() => undefined);
      this.assertCurrentCredentials(version);
      signal?.throwIfAborted();
      throw new DecisionResponseError(
        unconfirmed && !manualReview
          ? new PoppyApiError(
              error.status,
              error.operationState === "succeeded"
                ? "The Company reported success, but Poppy could not confirm that the decision was saved. Do not approve it again."
                : "Poppy could not confirm the decision. Check the current proposal or verify the outcome with the Company before taking another action.",
              error.code,
              error.retryAfterMs,
              error.operationState,
              error.dispatchState,
            )
          : error,
        view,
      );
    }
  }

  async startSignIn(
    conversationId: string,
    company: string,
    access: "read" | "write" = "read",
    signal?: AbortSignal,
  ): Promise<SignInLink> {
    const data = await this.jsonRequest(
      `/conversations/${encodeURIComponent(conversationId)}/sign-ins`,
      {
        method: "POST",
        body: { company, access },
        signal,
      },
    );
    if (
      !record(data) ||
      !isWebUrl(data.url) ||
      (data.company !== undefined && data.company !== company) ||
      (data.conversation !== undefined &&
        data.conversation !== conversationId) ||
      (data.access !== undefined && data.access !== access) ||
      (data.expiresAt !== undefined &&
        (typeof data.expiresAt !== "number" ||
          !Number.isFinite(data.expiresAt))) ||
      (data.endUrl !== undefined && !isWebUrl(data.endUrl))
    )
      throw invalidResponse();
    return {
      company,
      access,
      url: data.url,
      ...(data.expiresAt !== undefined ? { expiresAt: data.expiresAt } : {}),
      ...(data.endUrl !== undefined ? { endUrl: data.endUrl } : {}),
    };
  }

  /** Each connection (including reconnects) starts a new reduction base. */
  subscribeConversationEvents(
    conversationId: string,
    onEvent: (event: AgentEvent) => void,
    parentSignal?: AbortSignal,
    onUnavailable?: () => void,
  ): () => void {
    const controller = new AbortController();
    this.conversationSubscriptions.add(controller);
    const { signal, dispose } = composeAbortSignals(
      parentSignal ? [controller.signal, parentSignal] : [controller.signal],
    );
    const version = this.credentialVersion;
    const path = `/conversations/${encodeURIComponent(conversationId)}/events`;

    const connect = async () => {
      let backoff = CONVERSATION_RECONNECT_MS;
      while (!signal.aborted) {
        let healthy = false;
        let retryAfter = 0;
        const attempt = new AbortController();
        const connection = composeAbortSignals([signal, attempt.signal]);
        let idleTimer: ReturnType<typeof setTimeout> | undefined;
        const armIdle = () => {
          clearTimeout(idleTimer);
          idleTimer = setTimeout(
            () => attempt.abort(),
            CONVERSATION_STREAM_IDLE_MS,
          );
        };
        armIdle();
        try {
          const { response: res, accessToken } = await abortable(
            connection.signal,
            () =>
              this.rawRequest(path, {
                accept: "text/event-stream",
                signal: connection.signal,
              }),
          );
          if (connection.signal.aborted || !res.ok || !res.body) {
            void res.body?.cancel().catch(() => {});
            if (connection.signal.aborted) connection.signal.throwIfAborted();
            if (res.status === 404 || res.status === 410) {
              onUnavailable?.();
              return;
            }
            if (!res.ok && !retryableStatus(res.status)) return;
            retryAfter = retryAfterMs(res) ?? 0;
          } else {
            armIdle();
            let messageCount: number | undefined;
            let conversationEnded = false;
            const sessionEnd: { code?: "session_revoked" | "invalid_token" } =
              {};
            await parseSseStream(
              res.body,
              (frame) => {
                if (connection.signal.aborted) return false;
                const event = readConversationEvent(
                  frame,
                  conversationId,
                  messageCount,
                );
                if (!event) {
                  healthy = false;
                  return false;
                }
                if (event.type === "session.ended") {
                  sessionEnd.code = event.code;
                  return false;
                }
                armIdle();
                healthy = true;
                switch (event.type) {
                  case "state":
                  case "messages.replaced":
                    messageCount = event.state.messages.length;
                    conversationEnded = !event.state.active;
                    break;
                  case "message":
                    messageCount = messageCount! + 1;
                    break;
                  case "messages.changed":
                    messageCount =
                      (messageCount ?? 0) -
                      event.deleteCount +
                      event.messages.length;
                    break;
                  case "conversation.ended":
                    conversationEnded = true;
                    break;
                }
                onEvent(event);
                if (conversationEnded) return false;
              },
              connection.signal,
              armIdle,
            );
            clearTimeout(idleTimer);
            if (signal.aborted || conversationEnded) return;
            connection.signal.throwIfAborted();
            if (sessionEnd.code === "session_revoked") {
              await this.endCurrentSession(version);
              return;
            }
            if (sessionEnd.code === "invalid_token") {
              await abortable(signal, () => this.refreshTokens(accessToken));
              healthy = true;
            }
          }
        } catch (error) {
          if (signal.aborted) return;
          if (error instanceof PoppyApiError) {
            if (!retryableStatus(error.status)) return;
            retryAfter = error.retryAfterMs ?? 0;
          }
          healthy = false;
        } finally {
          clearTimeout(idleTimer);
          connection.dispose();
        }
        // Normal EOF after a snapshot (or a successful rotation) is not a failure.
        if (healthy) backoff = CONVERSATION_RECONNECT_MS;
        const delay = healthy ? backoff : backoff * (0.5 + Math.random() / 2);
        await sleep(Math.max(delay, retryAfter), signal);
        if (!healthy) {
          backoff = Math.min(backoff * 2, MAX_CONVERSATION_BACKOFF_MS);
        }
      }
    };

    const unsubscribe = () => {
      this.conversationSubscriptions.delete(controller);
      controller.abort();
      dispose();
    };
    void connect().finally(unsubscribe);
    return unsubscribe;
  }
}

function readConversationEvent(
  frame: SseFrame,
  conversationId: string,
  messageCount: number | undefined,
): AgentEvent | undefined {
  try {
    const event: unknown = JSON.parse(frame.data);
    // An explicit event name must agree with the payload; data-only is allowed.
    if (
      isConversationEvent(event, conversationId, messageCount) &&
      (frame.event === undefined || frame.event === event.type)
    )
      return event;
  } catch {
    // The next connection supplies a new reduction base.
  }
}

/**
 * Every message appends, even if it matches a previous one. Reduce only
 * into this subscription's opening `state` and its ordered deltas. Use
 * turn/GET snapshots separately for display, or stop the subscription
 * around a local state write and reopen it on a fresh `state`.
 */
export function applyAgentEvent(
  prev: ConversationState | null,
  event: AgentEvent,
): ConversationState | null {
  if (event.type === "state" || event.type === "messages.replaced") {
    return event.state;
  }
  return prev ? applyEvent(prev, event) : null;
}

function retryableStatus(status: number): boolean {
  return status === 408 || status === 429 || (status >= 500 && status < 600);
}

function retryAfterMs(
  response: Response,
  unavailable = false,
): number | undefined {
  if (response.status !== 429 && !(unavailable && response.status === 503))
    return;
  const value = response.headers.get("retry-after")?.trim() ?? "";
  const delay = /^\d+$/.test(value)
    ? Number(value) * 1000
    : /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun)/i.test(value)
      ? Date.parse(value) - Date.now()
      : NaN;
  if (Number.isSafeInteger(delay)) return Math.max(0, delay);
}

async function sleep(ms: number, signal: AbortSignal): Promise<void> {
  let remaining = Math.ceil(ms);
  while (!signal.aborted && remaining > 0) {
    // Browsers turn delays past the signed 32-bit timer limit into short waits.
    const delay = Math.min(remaining, 2_147_483_647);
    remaining -= delay;
    await new Promise<void>((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", finish);
        resolve();
      };
      const timer = setTimeout(finish, delay);
      signal.addEventListener("abort", finish, { once: true });
    });
  }
}

function invalidResponse() {
  return new PoppyApiError(
    502,
    "Invalid response from Poppy.",
    "invalid_response",
  );
}

function checkDecisionCooldown(hold: DecisionHold | undefined) {
  const cooldown = activeCooldown(hold);
  if (cooldown)
    throw new PoppyApiError(
      429,
      cooldown.message,
      "account_rate_limited",
      cooldown.remaining,
    );
}

function heldDecision() {
  return new PoppyApiError(
    409,
    "The previous decision is unconfirmed. Check its outcome with the Company before taking another action.",
    "decision_unconfirmed",
  );
}

function responseError(response: Response, value: unknown) {
  const data = record(value) ? value : {};
  const notDispatched = data.dispatchState === "not_dispatched";
  return new PoppyApiError(
    response.status,
    typeof data.error === "string"
      ? data.error
      : `Poppy API error (${response.status})`,
    typeof data.code === "string" ? data.code : undefined,
    retryAfterMs(response, notDispatched),
    isOperationState(data.operationState) ? data.operationState : undefined,
    notDispatched ? "not_dispatched" : undefined,
  );
}
