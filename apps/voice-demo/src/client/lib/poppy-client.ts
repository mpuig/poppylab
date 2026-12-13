import { applyEvent } from "@poppy-lab/pap-agent/conversation-events";
import {
  startAuthentication,
  startRegistration,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
} from "@simplewebauthn/browser";
import type {
  Account,
  AgentEvent,
  Answer,
  ConversationState,
  Language,
  ModelChoice,
  OfferedCompany,
  PendingItem,
  Proposal,
  SessionTokens,
  SignInLink,
  TurnEvent,
  TurnResult,
} from "../../shared/types.ts";
import { parseSseStream } from "./sse.ts";

export class PoppyApiError extends Error {
  status: number;
  code: string | undefined;

  constructor(status: number, message: string, code?: string) {
    super(message);
    this.name = "PoppyApiError";
    this.status = status;
    this.code = code;
  }
}

export type TokenListener = (tokens: SessionTokens | null) => void;

const REFRESH_BUFFER_MS = 60_000;

export class PoppyExternalClient {
  private target: string;
  private tokens: SessionTokens | null = null;
  // Token rotation keeps this version; replacing the session or target does not.
  private credentialVersion = 0;
  private refreshPromise: Promise<SessionTokens> | null = null;
  private onTokensChange: TokenListener | undefined;

  constructor(target: string, onTokensChange?: TokenListener) {
    this.target = target;
    this.onTokensChange = onTokensChange;
  }

  setTarget(target: string): void {
    if (target === this.target) return;
    this.target = target;
    this.invalidateRefresh();
  }

  getTarget(): string {
    return this.target;
  }

  setTokens(tokens: SessionTokens | null): void {
    this.invalidateRefresh();
    this.publishTokens(tokens);
  }

  private invalidateRefresh(): void {
    this.credentialVersion++;
    this.refreshPromise = null;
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

  private async ensureValidAccessToken(): Promise<string> {
    if (!this.tokens) {
      throw new PoppyApiError(401, "Not signed in.", "not_signed_in");
    }
    if (Date.now() + REFRESH_BUFFER_MS >= this.tokens.accessTokenExpiresAt) {
      const refreshed = await this.refreshTokens();
      return refreshed.accessToken;
    }
    return this.tokens.accessToken;
  }

  /**
   * Single-flight token refresh. Poppy revokes the whole session if a refresh
   * token is submitted twice, so concurrent callers share one in-flight promise.
   */
  async refreshTokens(): Promise<SessionTokens> {
    if (this.refreshPromise) return this.refreshPromise;
    if (!this.tokens?.refreshToken) {
      throw new PoppyApiError(
        401,
        "No refresh token available.",
        "not_signed_in",
      );
    }
    const version = this.credentialVersion;
    const currentRefresh = this.tokens.refreshToken;
    this.refreshPromise = (async () => {
      try {
        const res = await fetch("/api/poppy/sessions/refresh", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-poppy-target": this.target,
          },
          body: JSON.stringify({ refreshToken: currentRefresh }),
        });
        const data = (await res.json().catch(() => ({}))) as
          SessionTokens | { code?: string; error?: string };
        this.assertCurrentCredentials(version);
        if (!res.ok || !("accessToken" in data)) {
          const err = data as { code?: string; error?: string };
          if (
            res.status === 401 ||
            err.code === "session_revoked" ||
            err.code === "invalid_token"
          ) {
            this.publishTokens(null);
          }
          throw new PoppyApiError(
            res.status,
            err.error ?? "Could not refresh session.",
            err.code,
          );
        }
        this.publishTokens(data);
        return data;
      } finally {
        if (version === this.credentialVersion) this.refreshPromise = null;
      }
    })();

    return this.refreshPromise;
  }

  private async rawRequest(
    path: string,
    init: {
      method?: string;
      body?: unknown;
      auth?: boolean;
      accept?: string;
      voice?: boolean;
      signal?: AbortSignal;
    } = {},
    retried = false,
  ): Promise<Response> {
    const version = this.credentialVersion;
    const headers: Record<string, string> = {
      "x-poppy-target": this.target,
    };
    if (init.accept) headers["accept"] = init.accept;
    if (init.voice) headers["poppy-voice"] = "1";
    if (init.body !== undefined) headers["content-type"] = "application/json";
    if (init.auth !== false) {
      const token = await this.ensureValidAccessToken();
      this.assertCurrentCredentials(version);
      headers["authorization"] = `Bearer ${token}`;
    }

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

    const res = await fetch(`/api/poppy${path}`, fetchInit);

    if (res.status === 401 && init.auth !== false && !retried && this.tokens) {
      const clone = res.clone();
      const errBody = (await clone.json().catch(() => ({}))) as {
        code?: string;
      };
      this.assertCurrentCredentials(version);
      if (errBody.code === "invalid_token") {
        await this.refreshTokens();
        this.assertCurrentCredentials(version);
        return this.rawRequest(path, init, true);
      }
      if (errBody.code === "session_revoked") {
        this.publishTokens(null);
      }
    }

    return res;
  }

  private async jsonRequest<T>(
    path: string,
    init: {
      method?: string;
      body?: unknown;
      auth?: boolean;
      signal?: AbortSignal;
    } = {},
  ): Promise<T> {
    const res = await this.rawRequest(path, init);
    const data = (await res.json().catch(() => ({}))) as T & {
      code?: string;
      error?: string;
    };
    if (!res.ok) {
      throw new PoppyApiError(
        res.status,
        data.error ?? `Poppy API error (${res.status})`,
        data.code,
      );
    }
    return data;
  }

  // ---- Account & External Client Auth ----

  async createAccountWithPasskey(
    label?: string,
    device = "Poppy Voice Web",
  ): Promise<{ account: Account; tokens: SessionTokens }> {
    const { ceremony, options } = await this.jsonRequest<{
      ceremony: string;
      options: PublicKeyCredentialCreationOptionsJSON;
    }>("/accounts/options", {
      method: "POST",
      body: label?.trim() ? { label: label.trim() } : {},
      auth: false,
    });

    const credential = await startRegistration({ optionsJSON: options });

    const created = await this.jsonRequest<{
      account: Account;
      tokens?: SessionTokens;
    }>("/accounts", {
      method: "POST",
      body: { ceremony, credential, device },
      auth: false,
    });

    if (!created.tokens) {
      throw new PoppyApiError(
        500,
        "Server did not return external-client API tokens.",
        "missing_tokens",
      );
    }
    this.setTokens(created.tokens);
    return { account: created.account, tokens: created.tokens };
  }

  async signInWithPasskey(
    device = "Poppy Voice Web",
  ): Promise<{ account: Account; tokens: SessionTokens }> {
    const { ceremony, options } = await this.jsonRequest<{
      ceremony: string;
      options: PublicKeyCredentialRequestOptionsJSON;
    }>("/sessions/options", {
      method: "POST",
      body: {},
      auth: false,
    });

    const credential = await startAuthentication({ optionsJSON: options });

    const signed = await this.jsonRequest<{
      account: Account;
      tokens?: SessionTokens;
    }>("/sessions", {
      method: "POST",
      body: { ceremony, credential, device },
      auth: false,
    });

    if (!signed.tokens) {
      throw new PoppyApiError(
        500,
        "Server did not return external-client API tokens.",
        "missing_tokens",
      );
    }
    this.setTokens(signed.tokens);
    return { account: signed.account, tokens: signed.tokens };
  }

  async getAccount(): Promise<Account> {
    return this.jsonRequest<Account>("/account");
  }

  async signOut(): Promise<void> {
    const version = this.credentialVersion;
    try {
      if (this.tokens) {
        await this.jsonRequest("/account/sign-out", {
          method: "POST",
          body: {},
        });
      }
    } finally {
      if (version === this.credentialVersion) this.setTokens(null);
    }
  }

  // ---- Companies & Conversations ----

  async listCompanies(language: Language): Promise<OfferedCompany[]> {
    const data = await this.jsonRequest<{ companies: OfferedCompany[] }>(
      `/companies?language=${encodeURIComponent(language)}`,
      { auth: false },
    );
    return data.companies ?? [];
  }

  async listPending(): Promise<PendingItem[]> {
    const data = await this.jsonRequest<{ items: PendingItem[] }>("/pending");
    return data.items ?? [];
  }

  async startConversation(company?: string): Promise<ConversationState> {
    return this.jsonRequest<ConversationState>("/conversations", {
      method: "POST",
      body: company ? { company } : {},
    });
  }

  async getConversation(id: string): Promise<ConversationState> {
    return this.jsonRequest<ConversationState>(
      `/conversations/${encodeURIComponent(id)}`,
    );
  }

  async sendMessageStream(
    conversationId: string,
    payload: {
      text: string;
      company?: string;
      model?: ModelChoice;
      language?: Language;
    },
    onEvent: (event: TurnEvent) => void,
    signal?: AbortSignal,
  ): Promise<TurnResult> {
    return this.streamTurn(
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
      language?: Language;
    },
    onEvent: (event: TurnEvent) => void,
    signal?: AbortSignal,
  ): Promise<TurnResult> {
    return this.streamTurn(
      `/conversations/${encodeURIComponent(conversationId)}/answers`,
      payload,
      onEvent,
      signal,
    );
  }

  private async streamTurn(
    path: string,
    body: unknown,
    onEvent: (event: TurnEvent) => void,
    signal?: AbortSignal,
  ): Promise<TurnResult> {
    const reqInit: {
      method: string;
      body: unknown;
      accept: string;
      voice: boolean;
      signal?: AbortSignal;
    } = {
      method: "POST",
      body,
      accept: "text/event-stream",
      voice: true,
    };
    if (signal) reqInit.signal = signal;

    const res = await this.rawRequest(path, reqInit);

    const contentType = res.headers.get("content-type") ?? "";
    if (!res.ok || !contentType.includes("text/event-stream")) {
      const data = (await res.json().catch(() => ({}))) as {
        code?: string;
        error?: string;
      };
      if (res.ok && "state" in data) {
        return data as unknown as TurnResult;
      }
      throw new PoppyApiError(
        res.status,
        data.error ?? `Turn failed (${res.status})`,
        data.code,
      );
    }

    if (!res.body) {
      throw new PoppyApiError(502, "Empty SSE stream from Poppy.");
    }

    let finalResult: TurnResult | null = null;
    let streamError: PoppyApiError | null = null;

    await parseSseStream(
      res.body,
      (frame) => {
        try {
          const parsed = JSON.parse(frame.data) as TurnEvent;
          onEvent(parsed);
          if (parsed.type === "turn") {
            finalResult = parsed.result;
          } else if (parsed.type === "error") {
            streamError = new PoppyApiError(
              parsed.status,
              parsed.error,
              parsed.code,
            );
          }
        } catch {
          // Ignore malformed event frames
        }
      },
      signal,
    );

    if (streamError) throw streamError;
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
      decision: "approve" | "decline" | "retry" | "settle";
      outcome?: "done" | "not_done";
    },
  ): Promise<{ proposal: Proposal; state: ConversationState }> {
    return this.jsonRequest<{ proposal: Proposal; state: ConversationState }>(
      `/conversations/${encodeURIComponent(conversationId)}/proposals/${encodeURIComponent(proposalId)}/decision`,
      {
        method: "POST",
        body: input,
      },
    );
  }

  async startSignIn(
    conversationId: string,
    company: string,
    access: "read" | "write" = "read",
  ): Promise<SignInLink> {
    const data = await this.jsonRequest<{
      url: string;
      expiresAt?: number;
      endUrl?: string;
    }>(`/conversations/${encodeURIComponent(conversationId)}/sign-ins`, {
      method: "POST",
      body: { company, access },
    });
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
    onSessionEnded?: (code: "session_revoked" | "invalid_token") => void,
  ): () => void {
    const controller = new AbortController();
    let active = true;
    const version = this.credentialVersion;
    const isCurrent = () => active && version === this.credentialVersion;

    const connect = async () => {
      while (isCurrent()) {
        try {
          const res = await this.rawRequest(
            `/conversations/${encodeURIComponent(conversationId)}/events`,
            {
              method: "GET",
              accept: "text/event-stream",
              signal: controller.signal,
            },
          );
          if (!isCurrent()) return;
          if (!res.ok || !res.body) {
            if (res.status === 401) {
              onSessionEnded?.("session_revoked");
              return;
            }
            await sleep(3000, controller.signal);
            continue;
          }

          await parseSseStream(
            res.body,
            (frame) => {
              if (!isCurrent()) return;
              try {
                const parsed = JSON.parse(frame.data) as AgentEvent;
                if (parsed.type === "session.ended") {
                  if (parsed.code === "invalid_token") {
                    // Trigger refresh on next loop iteration
                    void this.refreshTokens().catch(() => {
                      if (isCurrent()) onSessionEnded?.("session_revoked");
                    });
                  } else {
                    this.setTokens(null);
                    onSessionEnded?.(parsed.code);
                    active = false;
                  }
                  return;
                }
                onEvent(parsed);
              } catch {
                // Ignore malformed event frames
              }
            },
            controller.signal,
          );
        } catch {
          if (!isCurrent()) return;
        }
        if (isCurrent()) {
          await sleep(2500, controller.signal);
        }
      }
    };

    void connect();

    return () => {
      active = false;
      controller.abort();
    };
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

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}
