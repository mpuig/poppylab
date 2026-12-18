/**
 * The playground's pure pieces: the headers and grants its requests name,
 * the shapes of the answers it reads, and the steps that need no React,
 * so each can be tested without a page. The hook that holds the state is
 * `use-playground.ts`.
 */
import { companyProfile } from "@poppy-lab/pap-core";
import { domainExtension } from "@poppy-lab/pap-agent/domain-extension";
import { nextAutoApproval } from "@poppy-lab/pap-agent/auto-approval";
import {
  parseInstruction,
  type Approval,
  type Instruction,
} from "@poppy-lab/pap-agent/standing-instructions";
import type { Choice, Message } from "./companies";
import type { afterTurn, CompanyState } from "./company-state";
import type { ChatAnswer } from "./answers";

/** The conversation the address names, if it names one. */
export const conversationInAddress = () =>
  /^\/playground\/([A-Za-z0-9_-]{16,64})\/?$/.exec(
    window.location.pathname,
  )?.[1];
export const CONVERSATION = "X-Poppy-Conversation";
/** On a refusal: the conversation the request named has ended. */
export const ENDED = "X-Poppy-Conversation-Ended";

/**
 * A domain extension's grant, as the account row reads and revokes it: the
 * FDX consent, or the ESPI authorization (its subscription).
 */
export const GRANTS = {
  fdx: {
    read: "fdx_consent",
    revoke: "fdx_revoke",
    field: "consent",
  },
  espi: {
    read: "espi_authorization",
    revoke: "espi_revoke",
    field: "authorization",
  },
} as const;

export type NativeDisclosure = {
  id: string;
  company: string;
  operation: string;
  url: string;
  body: string;
};

/** A chat answer, with what it says of its Company and the conversation. */
export type ChatReply = ChatAnswer &
  Parameters<typeof afterTurn>[1] & {
    code?: string;
    error?: string;
    operationState?: unknown;
    dispatchState?: unknown;
    disclosure?: unknown;
    conversation?: boolean;
    connections?: unknown;
    former?: unknown;
    history?: unknown;
    log?: unknown;
    /** The conversation's language, as the server keeps it. */
    language?: unknown;
    /**
     * A sign-in the User's yes started at the server, typed in words the
     * page didn't read itself: the Company's page to open now.
     */
    signIn?: { company: string; access: "read" | "write"; url: string };
    consentVersion?: number;
  };

/** §8.10: the User's own actions on a Direct Conversation. */
export type DirectAction = "say" | "start" | "accept" | "decline" | "close";

/** What one chat post asks: words, a button's answer, a direct action. */
export type ChatRequest = {
  message?: string;
  answer?: Choice["answer"];
  direct?: DirectAction;
  company?: string | undefined;
};

/**
 * The User's standing instruction at one Company, as the agent keeps it
 * (`/api/v1/conversations/{id}/standing-instructions`): its limit, and
 * whether it applies to the account signed in there now. Only `on` does.
 */
export type InstructionShown = Instruction & {
  status: "on" | "unconfirmed" | "other_account" | "signed_out";
};

/** The instructions an answer of the agent's lists, by Company origin. */
export function instructionsFrom(
  list: unknown,
): Record<string, InstructionShown> {
  if (!Array.isArray(list)) return {};
  const shown: Record<string, InstructionShown> = {};
  for (const item of list as Array<Record<string, unknown>>) {
    const origin = (item?.company as { origin?: unknown } | undefined)?.origin;
    const instruction = parseInstruction(item);
    const status = item?.status;
    if (
      typeof origin === "string" &&
      instruction &&
      (status === "on" ||
        status === "unconfirmed" ||
        status === "other_account" ||
        status === "signed_out")
    )
      shown[origin] = { ...instruction, status };
  }
  return shown;
}

/** The instructions that apply now, for the page's check: `on` only. */
export const applying = (
  shown: Record<string, InstructionShown>,
): Record<string, Instruction | undefined> =>
  Object.fromEntries(
    Object.entries(shown)
      .filter(([, view]) => view.status === "on")
      .map(([origin, { maxCents, currency }]) => [
        origin,
        { maxCents, currency },
      ]),
  );

/** The domain extension a Company lists, valid, for Use FDX or Use ESPI. */
export const extensionOf = (company: CompanyState) =>
  domainExtension(
    company.company ? companyProfile(company.company) : undefined,
  );

/** The grant to show, and to offer to revoke, at a Company. */
export const grantShown = (c: CompanyState) =>
  c.extensionOn && c.signedIn && !!c.grantId && !!extensionOf(c);

/** Statements need their data cluster in this sign-in, with Use FDX on. */
export const statementsShown = (c: CompanyState) =>
  grantShown(c) &&
  extensionOf(c)?.key === "fdx" &&
  c.scopes.split(" ").includes("fdx:STATEMENTS");

/** Non-mutating local Native actions that may be retried after a pre-reply failure. */
export type NonMutatingNativeAction =
  | { action: "local" | "selected" | "draft" }
  | { action: "context"; tag?: string };

/** Replay payload for a failed non-mutating local Native turn (never `disclose`). */
export type NativeRetry = {
  request: ChatRequest;
  native: NonMutatingNativeAction;
};

/**
 * What an Error row remembers of the action that produced it: the failed
 * user bubble to drop on retry, the typed words to put back in the composer
 * (never a button's label or a Direct Conversation action), or a replayable
 * non-mutating local Native turn.
 */
export type RetryOrigin = {
  text?: string;
  said?: Message;
  native?: NativeRetry;
};
export type PageMessage = Message & { retry?: RetryOrigin };

/** Computes the retry provenance attached to an Error row for a chat post. */
export function retryOriginFor(
  request: { message?: string; answer?: Choice["answer"] },
  said: readonly Message[],
): RetryOrigin | undefined {
  const bubble = said[0];
  if (!bubble) return undefined;
  // Only what the User sent as words goes back to the composer; never a
  // quick-reply button's label.
  return request.message !== undefined
    ? { text: request.message, said: bubble }
    : { said: bubble };
}

/**
 * Applies "Try again" on an Error row: removes the Error row and, only
 * when this error owns a failed user bubble, drops that exact bubble and
 * returns its typed text (when any) for the composer.
 */
export function applyRetryMessage(
  messages: readonly PageMessage[],
  index: number,
): { messages: PageMessage[]; task?: string } {
  const entry = messages[index];
  if (!entry || entry.role !== "Error") return { messages: [...messages] };
  const retry = entry.retry;
  return {
    messages: messages.filter(
      (m, i) => i !== index && (!retry?.said || m !== retry.said),
    ),
    ...(retry?.text !== undefined ? { task: retry.text } : {}),
  };
}

/**
 * Finds the next standing-instruction step across all Companies: the first
 * proposal to approve or note on the server, recording any allowance-held
 * proposals already noted along the way so later Companies still run.
 */
export function pickAutoApproval(
  companies: readonly CompanyState[],
  instructions: Record<string, Instruction | undefined>,
  busy: boolean,
  decidedAt: (origin: string) => Set<string>,
  recentAt: (origin: string) => Approval[],
) {
  const heldBack: Array<{ key: string; reason: string }> = [];
  for (const c of companies) {
    const instruction = instructions[c.origin];
    const next = nextAutoApproval({
      operations: c.operations,
      instruction,
      signedIn: c.signedIn,
      busy,
      decided: decidedAt(c.origin),
      recent: recentAt(c.origin),
    });
    if (!next) continue;
    if (next.kind === "left") {
      const { op, reason, allowance } = next;
      if (allowance)
        heldBack.push({
          key: `${c.origin} ${op.operation_id}:${op.revision}`,
          reason,
        });
      // After a reload the conversation already keeps this reason's line.
      if (op.notApplied !== reason)
        return {
          heldBack,
          action: { kind: "left" as const, company: c, op, allowance },
        };
      continue;
    }
    return {
      heldBack,
      action: {
        kind: "approve" as const,
        company: c,
        op: next.op,
        covered: next.covered,
        cents: next.cents,
        instruction: instruction!,
      },
    };
  }
  return { heldBack, action: undefined };
}
