/**
 * What the User has to do at a Company before a request can go on: sign
 * in, sign in again, or give a permission the grant lacks. One mechanism
 * for every kind of tool. Each place that learns of it says so here, in
 * the same shape (`noteNeed`): an OpenAPI or MCP tool stopped before the
 * Company was asked or refused by it, a domain extension's tool (FDX,
 * ESPI), the Company's own agent asking for an authorization (§8.11),
 * and the model itself (`needTool`). The agent's code, never the model,
 * then asks the User once the turn has answered (`askAfter` in
 * `chat-answers.ts`), with the request that waited, in the conversation's
 * language, and with its button; the User answers with the button, a
 * yes, or in their own words; the Company's page asks for exactly what
 * was missing (`consentFor`); and once it is given, the agent asks
 * whether to go on with that request (`askToResume`).
 *
 * The model is told only that the agent asks: it never points the User
 * at a control by its label.
 *
 * Plain data and no I/O.
 */
import type { ApiTool } from "@poppy-lab/pap-client";
import { ProtocolError } from "@poppy-lab/pap-client";
import { BROWSER_SIGN_IN, companyProfile } from "@poppy-lab/pap-core";
import { agentName } from "./agent";
import { canChange, canRequestChanges } from "./account-permissions";
import { isAccountCompany } from "./deployment";
import type { Connection } from "./run-types";

/**
 * - `signin`: the request needs the account, and the User isn't signed in.
 * - `again`: the Company no longer takes the sign-in (revoked, expired).
 * - `scopes`: signed in, without a permission the request needs; `scopes`
 *   are the ones the Company named, when it named them.
 */
export type Need = (
  { kind: "signin" } | { kind: "again" } | { kind: "scopes"; scopes: string[] }
) & {
  /**
   * The request only reads: once the User allows it, the agent goes on
   * with it without asking again (`askToResume`).
   */
  read?: true;
};

/**
 * The most permissions one consent asks for by name, as a sign-in's answer
 * carries them (`Answer.signin.scopes`, which the API bounds the same).
 */
export const MAX_NAMED_SCOPES = 16;

/** Permissions as one consent names them: each once, at most 16. */
export const boundedScopes = (scopes: readonly string[]) =>
  [...new Set(scopes)].slice(0, MAX_NAMED_SCOPES);

/** The needs a turn learned of, by connection, until it asks about them. */
const noted = new WeakMap<object, Need>();

/**
 * A need learned of at this Company during the turn. Several make one:
 * signing in again comes first, then signing in, then every permission
 * named, together.
 */
export function noteNeed(connection: Connection, need: Need) {
  const was = noted.get(connection);
  const rank = (n: Need) =>
    n.kind === "again" ? 0 : n.kind === "signin" ? 1 : 2;
  const next: Need =
    !was || rank(need) < rank(was)
      ? { ...need }
      : was.kind === "scopes" && need.kind === "scopes"
        ? {
            kind: "scopes",
            scopes: boundedScopes([...was.scopes, ...need.scopes]),
          }
        : { ...was };
  if (next.kind === "scopes") next.scopes = boundedScopes(next.scopes);
  // A read only while every request that needed it here was one.
  if (need.read && (!was || was.read)) next.read = true;
  else delete next.read;
  noted.set(connection, next);
}

/** The need the turn learned of here, taken: it is asked about once. */
export function takeNeed(connection: Connection) {
  const need = noted.get(connection);
  noted.delete(connection);
  return need;
}

/** Whether a need is noted at this Company, without taking it. */
export const hasNeed = (connection: Connection) => noted.has(connection);

/** A new request here: what an earlier one needed no longer counts. */
export const forgetNeed = (connection: Connection) =>
  void noted.delete(connection);

/** What the model is told, wherever a need stopped a request. */
export const needNote = () =>
  `${agentName()} asks the user for this itself, in its own question right after your answer, and the request waits for it. Say in one sentence what is missing; never name a button or control, and don't retry until then.`;

/**
 * The tool result for a request stopped by a need, the same for every
 * kind of tool. `sent` says whether the Company was asked at all.
 */
export function needResult(need: Need, sent: boolean, missing?: string[]) {
  return {
    error:
      need.kind === "signin"
        ? "sign_in_required"
        : need.kind === "again"
          ? "sign_in_again"
          : "insufficient_scope",
    sent,
    ...(missing?.length ? { missing } : {}),
    instruction: needNote(),
  };
}

/** What a Company's refusal needs, if it is one the User can fix there. */
export function needOfError(
  connection: Connection,
  error: unknown,
): Need | undefined {
  if (!(error instanceof ProtocolError) || error.status >= 500) return;
  if (error.code === "insufficient_scope")
    return connection.accountToken
      ? { kind: "scopes", scopes: error.scopes ?? [] }
      : { kind: "signin" };
  if (
    ["invalid_grant", "sign_in_required", "invalid_token"].includes(
      error.code ?? "",
    ) ||
    (error.status === 401 && !error.code)
  )
    return connection.accountToken ? { kind: "again" } : { kind: "signin" };
  return undefined;
}

/** The Company offers agents a sign-in, and this agent may use it. */
export const signsIn = (connection: Connection) =>
  !!connection.company &&
  companyProfile(connection.company).signIn.direct &&
  isAccountCompany(new URL(connection.url).origin);

/**
 * The consent that meets a need here, if the User can give one: the
 * access to ask for, and the exact scopes, when the Company named some
 * the grant lacks. Nothing when there is nothing to ask for: signed in
 * already, or no permission the Company offers would help.
 */
export function consentFor(
  connection: Connection,
  need: Need,
): { access: "read" | "write"; scopes?: string[] } | undefined {
  if (!signsIn(connection)) return undefined;
  const profile = companyProfile(connection.company!);
  const granted = (connection.scopes ?? "").split(" ").filter(Boolean);
  if (!connection.accountToken)
    return {
      access: "read",
      ...(need.kind === "scopes" ? named(need.scopes, [], profile) : {}),
    };
  // Again, with what the grant had: a sign-in again keeps its permissions.
  if (need.kind === "again" || connection.accountUnavailable)
    return { access: canChange(profile, granted.join(" ")) ? "write" : "read" };
  if (need.kind === "signin") return undefined;
  const wanted = named(need.scopes, granted, profile).scopes;
  if (!wanted?.length)
    // None named, or none the Company lists: change permission, if any.
    return need.scopes.every((s) => granted.includes(s)) && need.scopes.length
      ? undefined
      : canRequestChanges(profile, granted.join(" "))
        ? { access: "write" }
        : undefined;
  return {
    access: wanted.some((s) => profile.scopeHints[s]?.changes !== "none")
      ? "write"
      : "read",
    scopes: wanted,
  };
}

/** The named scopes the Company lists and the grant lacks, each once, at most 16. */
function named(
  scopes: readonly string[],
  granted: readonly string[],
  profile: ReturnType<typeof companyProfile>,
) {
  const wanted = boundedScopes(
    scopes.filter(
      (s) =>
        s !== BROWSER_SIGN_IN &&
        profile.scopes.includes(s) &&
        !granted.includes(s),
    ),
  );
  return wanted.length ? { scopes: wanted } : {};
}

/**
 * The model's way to the same path, for a request it can tell needs
 * something of the User that no tool of the Company's said: "request
 * change permission" in words the typed command doesn't read, or a change
 * it can see it has no permission to propose. It asks nothing itself: the
 * agent's question follows the model's answer.
 */
export function needTool(connection: Connection): ApiTool {
  return {
    description: `Use when the user's request at this Company needs something only the user can give there: signing in, signing in again, or a permission their sign-in lacks (such as the permission to propose changes, or access to more data). Also when the user asks for that themselves, in any language and however they word it. ${agentName()} then asks the user itself, with its own button, right after your answer. Give the scopes if a tool named them.`,
    schema: {
      type: "object",
      properties: {
        need: { type: "string", enum: ["sign_in", "permission"] },
        scopes: {
          type: "array",
          items: { type: "string", maxLength: 128 },
          maxItems: 16,
        },
      },
      required: ["need"],
      additionalProperties: false,
    },
    execute: async (input) => {
      const { need, scopes } = (input ?? {}) as {
        need?: unknown;
        scopes?: unknown;
      };
      const asked: Need =
        need === "sign_in"
          ? connection.accountToken
            ? connection.accountUnavailable
              ? { kind: "again" }
              : { kind: "scopes", scopes: [] }
            : { kind: "signin" }
          : connection.accountToken
            ? {
                kind: "scopes",
                scopes: Array.isArray(scopes)
                  ? scopes
                      .filter(
                        (s): s is string =>
                          typeof s === "string" && /^[!-~]{1,128}$/.test(s),
                      )
                      .slice(0, 16)
                  : [],
              }
            : { kind: "signin" };
      if (!consentFor(connection, asked))
        return {
          asked: false,
          reason: connection.accountToken
            ? "Nothing to ask for: the user's sign-in already includes what this Company offers."
            : "This Company offers no sign-in to agents here.",
        };
      noteNeed(connection, asked);
      return { asked: true, instruction: needNote() };
    },
  };
}
