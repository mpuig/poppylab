const codes = new Set([
  "account_mismatch",
  "invalid_request",
  "invalid_target",
  "use_dpop_nonce",
  "invalid_session",
  "invalid_scope",
  "invalid_grant",
  "invalid_client",
  "invalid_dpop_proof",
  "invalid_token",
  "sign_in_required",
  "insufficient_scope",
  "extension_required",
  "rate_limited",
  "terms_changed",
  "user_approval_required",
  "operation_not_found",
  "unsupported_grant_type",
  // Device Sign-In's polls (1.0 §4.3, RFC 8628 §3.5).
  "authorization_pending",
  "slow_down",
  "expired_token",
  "access_denied",
  "approval_required",
  "approval_declined",
  // Sessions and versions (1.0 §5, §3.4).
  "session_ended",
  "version_unsupported",
  // Conversations (1.0 §8.13).
  "conversation_not_found",
  "conversation_closed",
  "conversation_capacity",
  "direct_conversation_open",
  "request_id_conflict",
  "invalid_cursor",
  "cursor_expired",
  "version_mismatch",
]);
export class ProtocolError extends Error {
  constructor(
    public status: number,
    public code: string | undefined,
    public retryAt?: number,
    public nonce?: string,
    /** Operations v3: the raw, untrusted operation of an approval_required error. */
    public operation?: unknown,
    /** Operations v3: an approval_declined body (Company content). */
    public declined?: {
      operation_id?: string;
      revision?: string;
      reason?: string;
    },
    /** §8.13: the Direct Conversation a direct_conversation_open names. */
    public conversationId?: string,
    /**
     * The parsed error body, only when the caller asked for it and the error
     * is no Poppy or OAuth error: no known `error` code and no
     * `WWW-Authenticate` challenge. Untrusted Company content.
     */
    public body?: unknown,
    /**
     * The `error` of the Company's error body when it is one short token,
     * such as `insufficient_funds`: safe to show the User, never free text.
     * `code` has only the protocol's own codes, so branch on that one.
     */
    public companyCode?: string,
    /**
     * With `insufficient_scope`: the scopes the Company says the request
     * needs, from the challenge's `scope` or the body's (RFC 6750 §3.1).
     * Tokens only, at most 16; never other Company text.
     */
    public scopes?: string[],
  ) {
    super(
      `Remote server returned HTTP ${status}${code ? ` (${code})` : ""}${retryAt ? " — retry after " + new Date(Math.min(retryAt, 8640000000000000)).toISOString() : ""}`,
    );
  }
}
export function errorCode(value: unknown) {
  return typeof value === "string" && codes.has(value) ? value : undefined;
}
/** A Company's own error code, kept only when it is one short token. */
export function companyErrorCode(value: unknown) {
  return typeof value === "string" && /^[A-Za-z0-9_.:-]{1,64}$/.test(value)
    ? value
    : undefined;
}
/**
 * The scopes an `insufficient_scope` answer names: the `WWW-Authenticate`
 * challenge's `scope="…"`, else the body's `scope` (a string) or `scopes`
 * (a list). Only scope tokens (RFC 6749 §3.3), at most 16 of them.
 */
export function namedScopes(
  authenticate: string | null | undefined,
  body: unknown,
): string[] | undefined {
  const fromBody =
    body && typeof body === "object" && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : {};
  const raw =
    authenticate?.match(/\bscope="([^"]{1,2048})"/)?.[1] ??
    (typeof fromBody.scope === "string"
      ? fromBody.scope
      : Array.isArray(fromBody.scopes) &&
          fromBody.scopes.every((s) => typeof s === "string")
        ? (fromBody.scopes as string[]).join(" ")
        : undefined);
  if (raw === undefined) return undefined;
  const scopes = [...new Set(raw.split(" ").filter(Boolean))];
  return scopes.length &&
    scopes.length <= 16 &&
    scopes.every((s) => /^[\x21\x23-\x5B\x5D-\x7E]{1,128}$/.test(s))
    ? scopes
    : undefined;
}
/** Maximum accepted `Retry-After` cooldown (1 hour), so one origin cannot pin requests indefinitely. */
const MAX_COOLDOWN_MS = 3_600_000;
/** Maximum tracked per-origin cooldowns kept in memory and persisted state. */
const MAX_COOLDOWN_ORIGINS = 1000;
const cooldowns = new Map<string, number>();
export type RetryState = { until: number; entries: Array<[string, number]> };
let retryStore: { value: RetryState; save: () => void } | undefined;

function purgeExpiredCooldowns(now: number) {
  for (const [key, time] of cooldowns) if (time <= now) cooldowns.delete(key);
}

function setOriginCooldown(origin: string, until: number, now: number) {
  const existing = cooldowns.get(origin);
  if (existing !== undefined) {
    const next = Math.max(existing, until);
    cooldowns.set(origin, next);
    return next;
  }
  if (cooldowns.size >= MAX_COOLDOWN_ORIGINS) {
    purgeExpiredCooldowns(now);
    if (cooldowns.size >= MAX_COOLDOWN_ORIGINS) {
      let earliestOrigin: string | undefined;
      let earliestUntil = Infinity;
      for (const [key, time] of cooldowns) {
        if (time < earliestUntil) {
          earliestUntil = time;
          earliestOrigin = key;
        }
      }
      if (earliestOrigin !== undefined) cooldowns.delete(earliestOrigin);
    }
  }
  cooldowns.set(origin, until);
  return until;
}

// Hosts opt in to their own single-writer durable store. No credentials or paths.
export function configureRetryStore(store: {
  value: RetryState;
  save: () => void;
}) {
  const now = Date.now();
  const maxUntil = now + MAX_COOLDOWN_MS;
  // Legacy global `until` is ignored so cooldowns stay strictly per-origin.
  store.value.until = 0;
  purgeExpiredCooldowns(now);
  for (const [origin, time] of store.value.entries) {
    if (typeof origin !== "string" || !Number.isFinite(time) || time <= now)
      continue;
    setOriginCooldown(origin, Math.min(time, maxUntil), now);
  }
  retryStore = store;
}
export function checkCooldown(origin: string, now = Date.now()) {
  purgeExpiredCooldowns(now);
  const until = cooldowns.get(origin) ?? 0;
  if (until > now) throw new ProtocolError(429, "rate_limited", until);
}
export function recordCooldown(
  origin: string,
  header: string | null,
  now = Date.now(),
) {
  if (!header) return;
  const value = header.trim();
  const parsed = /^\d+$/.test(value)
    ? now + Math.min(Number(value) * 1000, MAX_COOLDOWN_MS)
    : /^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(
          value,
        )
      ? Date.parse(value)
      : NaN;
  const until = Math.min(parsed, now + MAX_COOLDOWN_MS);
  if (!Number.isFinite(until) || until <= now) return;
  const recorded = setOriginCooldown(origin, until, now);
  if (retryStore) {
    retryStore.value.until = 0;
    retryStore.value.entries = [...cooldowns].filter(([, time]) => time > now);
    retryStore.save();
  }
  return recorded;
}

/** Operations v3 §6: an approval of one revision, and who approved it. */
export type Approval = {
  operation_id: string;
  revision: string;
  approver: "user" | "agent";
  /** Unix seconds: when the User (or, for `agent`, the agent) approved. */
  approved_at?: number;
  /** How the User answered, only with `user`: `tap`, `typed`, `voice`… */
  input_type?: string;
  /** The Personal Agent's own record of the approval, never shared across Companies. */
  reference?: string;
};
const APPROVAL_ID = /^[A-Za-z0-9_-]{1,256}$/;
export function approvalId(value: unknown): value is string {
  return typeof value === "string" && APPROVAL_ID.test(value);
}
const INPUT_TYPE = /^[a-z][a-z0-9_-]{0,31}$/;

/** `Poppy-Approval`: an RFC 9651 Dictionary (Strings, and an Integer time). */
export function approvalHeader(approval: Approval) {
  if (
    !APPROVAL_ID.test(approval.operation_id) ||
    !APPROVAL_ID.test(approval.revision) ||
    (approval.approver !== "user" && approval.approver !== "agent") ||
    (approval.reference !== undefined &&
      !APPROVAL_ID.test(approval.reference)) ||
    (approval.input_type !== undefined &&
      (approval.approver !== "user" ||
        !INPUT_TYPE.test(approval.input_type))) ||
    (approval.approved_at !== undefined &&
      !(Number.isSafeInteger(approval.approved_at) && approval.approved_at > 0))
  )
    throw new Error("Invalid approval");
  return [
    `operation_id="${approval.operation_id}"`,
    `revision="${approval.revision}"`,
    `approver="${approval.approver}"`,
    ...(approval.approved_at !== undefined
      ? [`approved_at=${approval.approved_at}`]
      : []),
    ...(approval.input_type ? [`input_type="${approval.input_type}"`] : []),
    ...(approval.reference ? [`reference="${approval.reference}"`] : []),
  ].join(", ");
}

/** A minimal RFC 9651 Dictionary parser: Strings, Integers, Tokens, Booleans. */
function parseDictionary(input: string) {
  const out: Record<string, string | number | boolean> = {};
  let i = 0;
  const ows = () => {
    while (input[i] === " " || input[i] === "\t") i++;
  };
  const key = () => {
    const m = /^[a-z*][a-z0-9_.*-]*/.exec(input.slice(i));
    if (!m) throw Error();
    i += m[0].length;
    return m[0];
  };
  const bare = (): string | number | boolean => {
    if (input[i] === '"') {
      let v = "";
      for (i++; i < input.length; i++) {
        const ch = input[i]!;
        if (ch === "\\") {
          const next = input[++i];
          if (next !== '"' && next !== "\\") throw Error();
          v += next;
        } else if (ch === '"') {
          i++;
          return v;
        } else if (ch < " " || ch > "~") throw Error();
        else v += ch;
      }
      throw Error();
    }
    if (input[i] === "?") {
      const b = input[i + 1];
      if (b !== "0" && b !== "1") throw Error();
      i += 2;
      return b === "1";
    }
    const num = /^-?\d{1,15}(?![.\d])/.exec(input.slice(i));
    if (num) {
      i += num[0].length;
      return Number(num[0]);
    }
    const token = /^[A-Za-z*][!#$%&'*+\-.^_`|~0-9A-Za-z:/]*/.exec(
      input.slice(i),
    );
    if (!token) throw Error();
    i += token[0].length;
    return token[0];
  };
  const params = () => {
    while (input[i] === ";") {
      i++;
      ows();
      key();
      if (input[i] === "=") {
        i++;
        bare();
      }
    }
  };
  ows();
  while (i < input.length) {
    const k = key();
    let value: string | number | boolean = true;
    if (input[i] === "=") {
      i++;
      if (input[i] === "(") throw Error(); // Inner Lists aren't used here.
      value = bare();
    }
    params();
    out[k] = value;
    ows();
    if (i >= input.length) break;
    if (input[i] !== ",") throw Error();
    i++;
    ows();
    if (i >= input.length) throw Error();
  }
  return out;
}

/**
 * Parses `Poppy-Approval` (Operations v3 §6), ignoring unknown members. An
 * approval without a valid `approver` isn't one.
 */
export function parseApprovalHeader(value: unknown): Approval | undefined {
  if (typeof value !== "string" || value.length > 1024) return undefined;
  let m: Record<string, string | number | boolean>;
  try {
    m = parseDictionary(value);
  } catch {
    return undefined;
  }
  return approvalFrom(m);
}
/** The same members as a JSON object, from a conversation or MCP `_meta`. */
export function approvalFrom(value: unknown): Approval | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value))
    return undefined;
  const m = value as Record<string, unknown>;
  if (
    !approvalId(m.operation_id) ||
    !approvalId(m.revision) ||
    (m.approver !== "user" && m.approver !== "agent")
  )
    return undefined;
  return {
    operation_id: m.operation_id,
    revision: m.revision,
    approver: m.approver,
    ...(typeof m.approved_at === "number" && Number.isSafeInteger(m.approved_at)
      ? { approved_at: m.approved_at }
      : {}),
    // input_type comes only with a user approval; others are ignored.
    ...(m.approver === "user" &&
    typeof m.input_type === "string" &&
    m.input_type.length <= 32
      ? { input_type: m.input_type }
      : {}),
    ...(approvalId(m.reference) ? { reference: m.reference } : {}),
  };
}
