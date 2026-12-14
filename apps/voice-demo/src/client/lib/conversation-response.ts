import type { ConversationState, TurnResult } from "../../shared/types.ts";

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const string = (value: unknown) => typeof value === "string";
const nonempty = (value: unknown) =>
  typeof value === "string" && value.trim().length > 0;
const boolean = (value: unknown) => typeof value === "boolean";
const finite = (value: unknown) => Number.isFinite(value);
const optional = (value: unknown, valid: (value: unknown) => boolean) =>
  value === undefined || valid(value);
const list = (value: unknown, valid: (value: unknown) => boolean) =>
  Array.isArray(value) && value.every(valid);

function companyRef(value: unknown): value is Record<string, unknown> {
  return record(value) && nonempty(value.origin) && string(value.name);
}

function company(value: unknown): boolean {
  return (
    companyRef(value) &&
    nonempty(value.url) &&
    boolean(value.signedIn) &&
    boolean(value.signingIn) &&
    finite(value.consentVersion) &&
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
  if ("message" in value)
    return string(value.message) && optional(value.company, nonempty);
  if ("swap" in value)
    return (
      record(value.swap) &&
      nonempty(value.swap.connect) &&
      optional(value.swap.remove, nonempty)
    );
  if ("signin" in value)
    return (
      record(value.signin) &&
      nonempty(value.signin.company) &&
      access(value.signin.access) &&
      optional(value.signin.scopes, (scopes) => list(scopes, string))
    );
  if ("invitation" in value)
    return (
      record(value.invitation) &&
      nonempty(value.invitation.company) &&
      boolean(value.invitation.accept)
    );
  if ("resume" in value)
    return nonempty(value.resume) && optional(value.resumeId, nonempty);
  return (
    ["company", "connect", "signout"].some((key) => nonempty(value[key])) ||
    ["together", "keep", "remove"].some((key) => list(value[key], nonempty)) ||
    ["approve", "decline", "wait"].some((key) => proposalRef(value[key]))
  );
}

function message(value: unknown): boolean {
  return (
    record(value) &&
    (value.from === "user" ||
      value.from === "agent" ||
      value.from === "company") &&
    string(value.text) &&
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
      list(steps, (step) => record(step) && string(step.text)),
    ) &&
    optional(value.proposals, (refs) => list(refs, proposalRef))
  );
}

function proposal(value: unknown): boolean {
  return (
    record(value) &&
    companyRef(value.company) &&
    nonempty(value.id) &&
    nonempty(value.revision) &&
    record(value.terms) &&
    string(value.spoken) &&
    typeof value.expiresAt === "string" &&
    Number.isFinite(Date.parse(value.expiresAt)) &&
    [
      "proposed",
      "succeeded",
      "declined",
      "expired",
      "superseded",
      "refused",
      "uncertain",
    ].some((state) => value.state === state) &&
    optional(value.summary, string) &&
    optional(value.result, string) &&
    optional(
      value.labels,
      (labels) => record(labels) && Object.values(labels).every(string),
    ) &&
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
    list(value.companies, company) &&
    list(value.removed, companyRef) &&
    list(value.messages, message) &&
    list(value.proposals, proposal)
  );
}

const access = (value: unknown) => value === "read" || value === "write";

function signIn(value: unknown): boolean {
  return (
    record(value) &&
    nonempty(value.company) &&
    access(value.access) &&
    nonempty(value.url) &&
    optional(value.expiresAt, finite) &&
    optional(value.endUrl, nonempty)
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
