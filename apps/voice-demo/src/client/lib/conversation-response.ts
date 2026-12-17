import { isOperationState } from "@poppy-lab/pap-agent/ui";
import type {
  Account,
  AgentEvent,
  ConversationState,
  OfferedCompany,
  PendingItem,
  Proposal,
  TurnResult,
} from "../../shared/types.ts";

export function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const string = (value: unknown) => typeof value === "string";
const nonempty = (value: unknown) =>
  typeof value === "string" && value.trim().length > 0;
const boolean = (value: unknown) => typeof value === "boolean";
const finite = (value: unknown) => Number.isFinite(value);
function nonnegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}
const optional = (value: unknown, valid: (value: unknown) => boolean) =>
  value === undefined || valid(value);
const list = (value: unknown, valid: (value: unknown) => boolean) =>
  Array.isArray(value) && value.every(valid);

function companyRef(value: unknown): value is Record<string, unknown> {
  return record(value) && origin(value.origin) && string(value.name);
}

function origin(value: unknown): value is string {
  return (
    isWebUrl(value) && !value.startsWith("/") && new URL(value).origin === value
  );
}

function company(value: unknown): boolean {
  return (
    companyRef(value) &&
    isWebUrl(value.url) &&
    !value.url.startsWith("/") &&
    new URL(value.url).origin === value.origin &&
    boolean(value.signedIn) &&
    boolean(value.signingIn) &&
    nonnegativeInteger(value.consentVersion) &&
    boolean(value.accessLost) &&
    optional(value.scopes, string) &&
    record(value.direct) &&
    boolean(value.direct.open) &&
    (value.direct.invitation === null || string(value.direct.invitation))
  );
}

function proposalRef(value: unknown): boolean {
  return (
    record(value) &&
    nonempty(value.company) &&
    nonempty(value.proposal) &&
    nonempty(value.revision)
  );
}

function answer(value: unknown): boolean {
  if (!record(value)) return false;
  const exact = (...keys: string[]) =>
    Object.keys(value).every((key) => keys.includes(key));
  if ("message" in value)
    return (
      exact("message", "company") &&
      string(value.message) &&
      optional(value.company, nonempty)
    );
  if ("swap" in value)
    return (
      exact("swap") &&
      record(value.swap) &&
      nonempty(value.swap.connect) &&
      optional(value.swap.remove, nonempty)
    );
  if ("signin" in value)
    return (
      exact("signin") &&
      record(value.signin) &&
      nonempty(value.signin.company) &&
      access(value.signin.access) &&
      optional(value.signin.scopes, (scopes) => list(scopes, string))
    );
  if ("invitation" in value)
    return (
      exact("invitation") &&
      record(value.invitation) &&
      nonempty(value.invitation.company) &&
      boolean(value.invitation.accept)
    );
  if ("resume" in value)
    return (
      exact("resume", "resumeId") &&
      nonempty(value.resume) &&
      optional(value.resumeId, nonempty)
    );
  return (
    ["company", "connect", "signout"].some(
      (key) => exact(key) && nonempty(value[key]),
    ) ||
    ["together", "keep", "remove"].some(
      (key) => exact(key) && list(value[key], nonempty),
    ) ||
    ["approve", "decline", "wait"].some(
      (key) => exact(key) && proposalRef(value[key]),
    )
  );
}

function traceStep(value: unknown): boolean {
  return (
    record(value) &&
    string(value.id) &&
    string(value.tool) &&
    string(value.label) &&
    (value.status === "running" ||
      value.status === "done" ||
      value.status === "error") &&
    optional(value.durationMs, finite) &&
    optional(value.nestedSteps, (steps) => list(steps, string)) &&
    optional(value.sources, (sources) =>
      list(
        sources,
        (source) =>
          record(source) && string(source.title) && isWebUrl(source.url),
      ),
    )
  );
}

function message(value: unknown): boolean {
  return (
    record(value) &&
    (value.from === "user" ||
      value.from === "agent" ||
      value.from === "company") &&
    string(value.text) &&
    optional(value.id, string) &&
    optional(value.author, string) &&
    optional(value.direct, boolean) &&
    optional(value.data, string) &&
    optional(value.trace, (trace) => list(trace, traceStep)) &&
    optional(value.spoken, string) &&
    optional(value.company, companyRef) &&
    optional(value.using, (using) => list(using, companyRef)) &&
    optional(value.choices, (choices) =>
      list(
        choices,
        (choice) =>
          record(choice) &&
          string(choice.label) &&
          answer(choice.answer) &&
          optional(choice.connectOffer, companyRef),
      ),
    ) &&
    optional(value.goOn, answer) &&
    optional(value.links, (links) => list(links, string)) &&
    optional(value.steps, (steps) =>
      list(
        steps,
        (step) =>
          record(step) &&
          string(step.text) &&
          (step.how === "API" ||
            step.how === "Company's agent" ||
            step.how === "sign-in" ||
            step.how === "setup") &&
          (step.access === null ||
            step.access === "view" ||
            step.access === "view and change") &&
          (step.state === "done" ||
            step.state === "failed" ||
            step.state === "waiting") &&
          optional(step.company, string) &&
          optional(step.args, string),
      ),
    ) &&
    optional(value.proposals, (refs) => list(refs, proposalRef))
  );
}

export function isProposal(value: unknown): value is Proposal {
  return (
    record(value) &&
    companyRef(value.company) &&
    nonempty(value.id) &&
    nonempty(value.revision) &&
    record(value.terms) &&
    string(value.spoken) &&
    typeof value.expiresAt === "string" &&
    Number.isFinite(Date.parse(value.expiresAt)) &&
    isOperationState(value.state) &&
    optional(value.changedAt, finite) &&
    optional(
      value.approvedBy,
      (by) =>
        record(by) &&
        (by.approver === "user" || by.approver === "agent") &&
        optional(by.rule, string) &&
        optional(by.reference, string),
    ) &&
    optional(value.declinedBy, (by) => record(by) && by.decider === "agent") &&
    optional(
      value.userSaid,
      (said) =>
        record(said) &&
        (said.outcome === "done" || said.outcome === "not_done") &&
        finite(said.at),
    ) &&
    optional(value.summary, string) &&
    optional(value.result, string) &&
    optional(
      value.labels,
      (labels) => record(labels) && Object.values(labels).every(string),
    ) &&
    (value.tapOnly === undefined || value.tapOnly === true) &&
    (value.informational === undefined || value.informational === true)
  );
}

export function isConversationState(
  value: unknown,
  id?: string,
): value is ConversationState {
  return (
    record(value) &&
    nonempty(value.id) &&
    (id === undefined || value.id === id) &&
    boolean(value.active) &&
    optional(value.keptUntil, finite) &&
    optional(
      value.summary,
      (summary) =>
        record(summary) &&
        string(summary.text) &&
        nonnegativeInteger(summary.through) &&
        finite(summary.at),
    ) &&
    list(value.companies, company) &&
    list(value.removed, companyRef) &&
    list(value.messages, message) &&
    list(value.proposals, isProposal)
  );
}

export function isConversationEvent(
  value: unknown,
  id: string,
  messageCount: number | undefined,
): value is AgentEvent {
  if (!record(value)) return false;
  // An auth terminal is independent of the conversation reduction base.
  if (value.type === "session.ended")
    return value.code === "session_revoked" || value.code === "invalid_token";
  if (value.type === "state") return isConversationState(value.state, id);
  if (messageCount === undefined) return false;
  switch (value.type) {
    case "messages.replaced":
      return isConversationState(value.state, id);
    case "message":
      return message(value.message);
    case "messages.changed":
      return (
        nonnegativeInteger(value.start) &&
        nonnegativeInteger(value.deleteCount) &&
        value.start <= messageCount &&
        value.deleteCount <= messageCount - value.start &&
        list(value.messages, message)
      );
    case "signin.completed":
    case "signin.failed":
    case "access.lost":
    case "signout":
    case "company.removed":
      return companyRef(value.company);
    case "company.added":
    case "company.updated":
      return company(value.company);
    case "proposal.created":
    case "proposal.updated":
    case "proposal.expired":
    case "proposal.replaced":
      return isProposal(value.proposal);
    case "conversation.ended":
      return optional(value.keptUntil, finite);
    default:
      return false;
  }
}

const access = (value: unknown) => value === "read" || value === "write";

function signIn(value: unknown): boolean {
  return (
    record(value) &&
    nonempty(value.company) &&
    access(value.access) &&
    isWebUrl(value.url) &&
    optional(value.expiresAt, finite) &&
    optional(value.endUrl, isWebUrl)
  );
}

export function isTurnResult(value: unknown, id: string): value is TurnResult {
  return (
    record(value) &&
    value.conversation === id &&
    boolean(value.replaced) &&
    isConversationState(value.state, id) &&
    list(value.messages, message) &&
    optional(value.signIn, signIn)
  );
}

export function isWebUrl(value: unknown): value is string {
  if (
    typeof value !== "string" ||
    value.trim() !== value ||
    !value ||
    /[\s\\]/.test(value)
  )
    return false;
  try {
    if (!/^https?:\/\//i.test(value) && !/^\/(?!\/)/.test(value)) return false;
    const url = value.startsWith("/")
      ? new URL(value, "https://poppy.invalid")
      : new URL(value);
    return (
      (url.protocol === "https:" || url.protocol === "http:") &&
      !url.username &&
      !url.password
    );
  } catch {
    return false;
  }
}

export function isPendingItem(value: unknown): value is PendingItem {
  return (
    record(value) &&
    nonempty(value.conversation) &&
    nonempty(value.text) &&
    optional(value.company, companyRef) &&
    optional(
      value.expiresAt,
      (date) => typeof date === "string" && Number.isFinite(Date.parse(date)),
    ) &&
    (value.kind === "proposal"
      ? record(value.proposal) &&
        nonempty(value.proposal.id) &&
        nonempty(value.proposal.revision)
      : (value.kind === "signin" || value.kind === "question") &&
        value.proposal === undefined)
  );
}

export function isOfferedCompany(value: unknown): value is OfferedCompany {
  return (
    record(value) &&
    isWebUrl(value.url) &&
    !value.url.startsWith("/") &&
    nonempty(value.name) &&
    optional(value.area, string)
  );
}

export function isAccount(value: unknown): value is Account {
  return (
    record(value) &&
    nonempty(value.id) &&
    optional(value.label, string) &&
    optional(value.session, nonempty) &&
    optional(value.unclaimed, finite) &&
    list(
      value.passkeys,
      (key) =>
        record(key) &&
        nonempty(key.id) &&
        string(key.name) &&
        finite(key.created) &&
        boolean(key.synced) &&
        optional(key.lastUsed, finite),
    )
  );
}
