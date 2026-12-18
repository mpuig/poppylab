/** Local harness only. One explicit Company selection per workspace. No
 * durable preference, bearer token or permission is created by select(). */
import { createHash } from "node:crypto";
import { openApiTools } from "@poppy-lab/pap-client";
import { apiContract, type InspectedProposals } from "./openapi-runtime";
import type { ProposalRef } from "./approval-question";
import { originOf } from "./connections";
import { localNativeOrigin } from "./local-native-transport";
import type { Run } from "./run-types";

type Conversation = { id: string; run: Run };
export type NativeSelection = Readonly<{ company: string }>;

// Compare stable identity and consent, not a rotating access token. Fail
// closed for legacy connections that cannot identify a reconnect.
function accountBinding({ id, run }: Conversation, company: string) {
  const matches = run.connections.filter((c) => originOf(c) === company);
  const c = matches[0];
  if (
    matches.length !== 1 ||
    !c?.incarnation ||
    !c.company ||
    !run.visitor ||
    !c.accountToken ||
    !c.companyAccount ||
    c.accountUnavailable ||
    c.auth ||
    run.archived ||
    !(Date.now() < run.expires)
  )
    return;
  return JSON.stringify([
    id,
    company,
    run.selectionGeneration,
    run.visitor,
    run.epoch,
    run.memoryGeneration,
    c.incarnation,
    c.companyAccount,
    c.consentVersion,
    c.scopes,
  ]);
}

function publicBinding({ id, run }: Conversation, company: string) {
  if (!localNativeOrigin(company)) return;
  const matches = run.connections.filter((c) => originOf(c) === company);
  const c = matches[0];
  if (
    matches.length !== 1 ||
    !c?.incarnation ||
    !c.company ||
    !run.visitor ||
    c.accountToken ||
    c.companyAccount ||
    c.accountUnavailable ||
    c.auth ||
    run.archived ||
    !(Date.now() < run.expires)
  )
    return;
  return JSON.stringify([
    "public",
    id,
    company,
    run.selectionGeneration,
    run.visitor,
    run.epoch,
    run.memoryGeneration,
    c.incarnation,
  ]);
}

/** Match a stored preference only against a complete live grant identity.
 * Do not persist a second copy of the account, scopes or credentials. */
export function selectionFingerprint(
  conversation: Conversation,
  company: string,
) {
  const key = accountBinding(conversation, company);
  if (!key || !conversation.run.selectionGeneration) return;
  const connection = conversation.run.connections.find(
    (c) => originOf(c) === company,
  );
  if (
    !connection?.scopes?.trim() ||
    !Number.isSafeInteger(connection.consentVersion)
  )
    return;
  return createHash("sha256").update(key).digest("base64url");
}

// Only the exact selection object can be reused. No callback from a caller
// gets the held run, and a serialized selection has no binding.
const bindings = new WeakMap<NativeSelection, string>();
const selectionModes = new WeakMap<NativeSelection, "account" | "public">();
export function isPublicSelection(selection: NativeSelection) {
  return selectionModes.get(selection) === "public";
}
function bindingFor(selection: NativeSelection, held: Conversation) {
  const mode = selectionModes.get(selection);
  if (mode === "public") return publicBinding(held, selection.company);
  if (mode === "account") return accountBinding(held, selection.company);
  return undefined;
}

// Descriptions only. Never store an executor, grant or result for reuse.
export type ReadHint = {
  name: string;
  description: string;
  schema: Record<string, unknown>;
  contract: string;
};
type HintMode = "direct" | "recent";
const hints = new WeakMap<
  NativeSelection,
  {
    mode: HintMode;
    reads?: ReadHint[];
    inspected?: string;
    proposals?: InspectedProposals;
  }
>();
export function readHints(selection: NativeSelection) {
  return hints.get(selection);
}

function inspectedContract(selection: NativeSelection) {
  const hint = hints.get(selection);
  return hint?.mode === "direct"
    ? (hint.reads?.[0]?.contract ?? hint.inspected)
    : undefined;
}

/** One explicit local request to prepare terms, never a standing preference.
 * The name is checked against the same live OpenAPI document as the warm read. */
export type NativePreparation = Readonly<{ selection: NativeSelection }>;
export type Disclosure = Readonly<{
  company: string;
  operation: string;
  payload: string;
  post?: Readonly<{ url: string; body: string }>;
  replaces?: Readonly<ProposalRef>;
}>;
export type AsideTicket = Readonly<{ selection: NativeSelection }>;
export type Aside = {
  review: ProposalRef | null;
  message: string;
  operation: string;
  contract: string;
  current: () => boolean;
};
const asides = new WeakMap<AsideTicket, Aside>();
const lastAside = new WeakMap<NativeSelection, AsideTicket>();
export function takeAside(ticket: AsideTicket) {
  const aside = asides.get(ticket);
  asides.delete(ticket);
  return aside;
}

const previews = new WeakMap<
  NativeSelection,
  { card: Disclosure; request: Preparation }
>();

export type Preparation = {
  priorPayload?: string;
  sources?: ReadonlyMap<string, string>;
  message: string;
  operation: string;
  contract: string;
  revision?: { ref: ProposalRef; schema: ReadHint["schema"] };
  optionalSchema?: ReadHint["schema"];
  draftOptions?: InspectedProposals["options"];
  requirePreview?: true;
  current: () => boolean;
} & (
  | { kind: "draft" }
  | {
      kind: "disclosed";
      authorizedPayload: string;
      authorizedPost?: NonNullable<Disclosure["post"]>;
    }
);
/** Only the definition and exact reference survive a successful preparation. */
const revisions = new WeakMap<
  NativeSelection,
  {
    ref: ProposalRef;
    operation: string;
    contract: string;
    schema: ReadHint["schema"];
  }
>();
export function rememberRevision(
  selection: NativeSelection,
  request: Preparation,
  ref: ProposalRef,
  schema: ReadHint["schema"],
) {
  if (request.current())
    revisions.set(selection, {
      ref: { ...ref },
      operation: request.operation,
      contract: request.contract,
      schema: structuredClone(schema),
    });
}
const preparations = new WeakMap<NativePreparation, Preparation>();
const latest = new WeakMap<NativeSelection, NativePreparation>();
export function takePreparation(ticket: NativePreparation) {
  const entry = preparations.get(ticket);
  preparations.delete(ticket);
  return entry;
}

/** A model draft can repeat any account in its context, even after a
 * later turn has compacted that context. Keep this evidence off the card. */
export function bindDraft(
  request: Preparation,
  held: Conversation,
  accounts: readonly string[],
) {
  const sources = new Map(request.sources);
  for (const origin of accounts) {
    const key = accountBinding(held, origin);
    if (!key) throw Error("Draft account unavailable");
    sources.set(origin, key);
  }
  request.sources = sources;
}
export function currentDraft(request: Preparation, held: Conversation) {
  for (const [origin, key] of request.sources ?? [])
    if (accountBinding(held, origin) !== key) return false;
  return true;
}

/** Publish only after the chat engine confirms the local turn was saved. */
export function publishDisclosure(
  selection: NativeSelection,
  request: Preparation,
  payload: string,
) {
  if (
    isPublicSelection(selection) ||
    request.kind !== "draft" ||
    !request.current()
  )
    return;
  const card = Object.freeze({
    company: selection.company,
    operation: request.operation,
    ...(request.revision
      ? { replaces: Object.freeze({ ...request.revision.ref }) }
      : {}),
    payload,
  });
  previews.set(selection, { card, request });
}

function revoke(selection: NativeSelection) {
  previews.delete(selection);
  lastAside.delete(selection);
  revisions.delete(selection);
  latest.delete(selection);
  bindings.delete(selection);
  selectionModes.delete(selection);
  hints.delete(selection);
}

/** Capture attribution before dispatch. A cleared local selection cannot
 * publish a response, but the original account may still need reconciliation. */
export function pinSelectionAccount(
  selection: NativeSelection,
  held: Conversation,
) {
  const expected =
    selectionModes.get(selection) === "account"
      ? bindings.get(selection)
      : undefined;
  return () =>
    !!expected && accountBinding(held, selection.company) === expected;
}

export function currentSelection(
  selection: NativeSelection,
  held: Conversation,
) {
  const expected = bindings.get(selection);
  if (!expected) return false;
  if (
    held.run.busy &&
    (held.run.busyUntil ?? 0) > Date.now() &&
    bindingFor(selection, held) === expected
  )
    return true;
  revoke(selection);
  return false;
}

/** Owned by one local caller, not shared between channels. Pass the
 * selection captured at submit time, never look it up after awaiting I/O. */
export class NativeWorkspace {
  #selection: NativeSelection | undefined;
  readonly #mode: "list" | HintMode;

  constructor(mode: "list" | HintMode = "list") {
    this.#mode = mode;
  }

  get selection() {
    if (this.#selection && bindings.has(this.#selection))
      return this.#selection;
    return undefined;
  }

  clear() {
    if (this.#selection) revoke(this.#selection);
    this.#selection = undefined;
  }

  #ticket(
    operation: string,
    message: string,
    schema?: ReadHint["schema"],
    draftOptions?: Preparation["draftOptions"],
  ): NativePreparation {
    const selection = this.selection;
    const contract = selection && inspectedContract(selection);
    if (
      !selection ||
      isPublicSelection(selection) ||
      !contract ||
      (!operation && !draftOptions?.length) ||
      !message.trim()
    )
      throw Error("Select and inspect the Company first");
    const ticket = Object.freeze({ selection });
    const expires = Date.now() + 120000;
    previews.delete(selection);
    latest.set(selection, ticket);
    preparations.set(ticket, {
      kind: "draft",
      ...(schema ? { optionalSchema: structuredClone(schema) } : {}),
      ...(draftOptions ? { draftOptions, requirePreview: true as const } : {}),
      message,
      operation,
      contract,
      current: () =>
        latest.get(selection) === ticket &&
        Date.now() < expires &&
        inspectedContract(selection) === contract,
    });
    return ticket;
  }

  /** Local staging only. Even an eager model receives no Company tools. */
  draft(operation: string, schema: ReadHint["schema"], message: string) {
    return this.#ticket(operation, message, schema);
  }

  /** Offer local drafts from the inspected contract, not Company executors.
   * Never truncate the choices to a misleading subset. */
  draftFromContract(message: string) {
    const { options } = this.#catalog();
    return this.#ticket("", message, undefined, options);
  }

  #catalog() {
    const selection = this.selection;
    const catalog = selection && hints.get(selection)?.proposals;
    if (
      !selection ||
      isPublicSelection(selection) ||
      !catalog ||
      catalog.contract !== inspectedContract(selection) ||
      new URL(catalog.url).origin !== selection.company
    )
      throw Error("Inspect the selected contract first");
    return catalog;
  }

  previewDraft(card: Disclosure) {
    const { url, json } = this.#catalog();
    return this.previewPost(card, url, JSON.parse(json));
  }

  get disclosure() {
    const preview =
      this.selection && !isPublicSelection(this.selection)
        ? previews.get(this.selection)
        : undefined;
    return preview?.request.current() ? preview.card : undefined;
  }

  #preview(card: Disclosure, error = "Disclosure unavailable") {
    const selection = this.selection;
    const preview = selection && previews.get(selection);
    if (
      !selection ||
      isPublicSelection(selection) ||
      !preview ||
      preview.card !== card ||
      !preview.request.current()
    )
      throw Error(error);
    return { selection, preview };
  }

  /** Render an exact URL and JSON body locally when arguments are not the
   * wire body. Replace the card, never grant a ticket or perform discovery. */
  async previewPost(card: Disclosure, specUrl: string, document: unknown) {
    const { selection, preview } = this.#preview(card);
    const spec = JSON.parse(JSON.stringify(document));
    if (card.post || apiContract(specUrl, spec) !== preview.request.contract)
      throw Error("Disclosure unavailable");
    let post: Disclosure["post"];
    const tools = openApiTools(spec, specUrl, {
      allowProposals: true,
      blockedPaths: [],
      trace: () => {},
      request: async (url, method, body) => {
        const target = new URL(url);
        if (
          method !== "POST" ||
          target.origin !== selection.company ||
          target.search ||
          target.hash ||
          target.username ||
          target.password ||
          body === undefined
        )
          throw Error("Invalid disclosure target");
        post = Object.freeze({ url, body: JSON.stringify(body) });
      },
    });
    if (!Object.hasOwn(tools, card.operation))
      throw Error("Unavailable proposal");
    await tools[card.operation]!.execute(JSON.parse(card.payload));
    if (!post || this.disclosure !== card)
      throw Error("Disclosure unavailable");
    preview.card = Object.freeze({ ...card, post });
    return preview.card;
  }

  /** Explicit host action on the exact displayed card, never a model tool.
   * Preserve the original deadline, selection, contract and operation. */
  disclose(card: Disclosure, message: string) {
    const { selection, preview } = this.#preview(card);
    if ((preview.request.requirePreview && !card.post) || !message.trim())
      throw Error("Disclosure unavailable");
    previews.delete(selection);
    const ticket = Object.freeze({ selection });
    const { operation, contract, optionalSchema, revision, current, sources } =
      preview.request;
    if (!optionalSchema && !revision) throw Error("Missing disclosure schema");
    preparations.set(ticket, {
      kind: "disclosed",
      operation,
      contract,
      message,
      ...(revision ? { revision } : { optionalSchema: optionalSchema! }),
      current,
      ...(sources ? { sources } : {}),
      authorizedPayload: card.payload,
      ...(card.post ? { authorizedPost: card.post } : {}),
    });
    return ticket;
  }

  /** Explicitly retire a local preview before editing it. No outbound ticket
   * survives an edit, including an interrupted or unsuccessful edit. */
  redraft(card: Disclosure, message: string) {
    const { preview } = this.#preview(card, "Draft unavailable");
    if (card.replaces || !preview.request.optionalSchema)
      throw Error("Draft unavailable");
    const ticket = this.draft(
      card.operation,
      preview.request.optionalSchema,
      message,
    );
    const next = preparations.get(ticket)!;
    next.priorPayload = card.payload;
    if (preview.request.requirePreview) next.requirePreview = true;
    if (preview.request.sources) next.sources = preview.request.sources;
    return ticket;
  }

  /** Host-selected, single argument-free Direct lookup. Null requires no pending decision. */
  aside(
    ref: ProposalRef | null,
    operation: string,
    message: string,
    inspectedContract?: string,
  ): AsideTicket {
    const selection = this.selection;
    const hint = selection && hints.get(selection);
    const reads = hint?.reads;
    const contract = reads
      ? reads.find((r) => r.name === operation)?.contract
      : inspectedContract;
    if (
      !selection ||
      isPublicSelection(selection) ||
      selection.company === ref?.company ||
      hint?.mode !== "direct" ||
      !contract ||
      !operation ||
      !message.trim()
    )
      throw Error("Select and inspect another service first");
    const ticket = Object.freeze({ selection });
    const expires = Date.now() + 120000;
    lastAside.set(selection, ticket);
    asides.set(ticket, {
      review: ref ? Object.freeze({ ...ref }) : null,
      message,
      operation,
      contract,
      current: () =>
        lastAside.get(selection) === ticket &&
        Date.now() < expires &&
        hints.get(selection)?.reads === reads,
    });
    return ticket;
  }

  /** Permit one optional replacement of this exact card, not a new operation. */
  draftRevision(ref: ProposalRef, message: string) {
    const selection = this.selection;
    const hint = selection && revisions.get(selection);
    if (
      !selection ||
      isPublicSelection(selection) ||
      !hint ||
      hint.ref.company !== ref.company ||
      hint.ref.proposal !== ref.proposal ||
      hint.ref.revision !== ref.revision ||
      hint.contract !== inspectedContract(selection)
    )
      throw Error("No matching prepared revision");
    const ticket = this.#ticket(hint.operation, message);
    const entry = preparations.get(ticket)!;
    entry.revision = {
      ref: { ...hint.ref },
      schema: structuredClone(hint.schema),
    };
    return ticket;
  }

  /** Only a user control may call this, never the model or its text. */
  select(conversation: Conversation, company: string) {
    this.clear();
    const expected = accountBinding(conversation, company);
    if (!expected) throw Error("No active account for this selection");
    this.#selection = Object.freeze({ company });
    bindings.set(this.#selection, expected);
    selectionModes.set(this.#selection, "account");
    if (this.#mode !== "list") hints.set(this.#selection, { mode: this.#mode });
    return this.#selection;
  }

  /** Local signed-out demo selection. Read-only; never grants proposal or aside authority. */
  selectPublic(conversation: Conversation, company: string) {
    this.clear();
    const expected = publicBinding(conversation, company);
    if (!expected) throw Error("No public local Company for this selection");
    this.#selection = Object.freeze({ company });
    bindings.set(this.#selection, expected);
    selectionModes.set(this.#selection, "public");
    if (this.#mode !== "list") hints.set(this.#selection, { mode: this.#mode });
    return this.#selection;
  }
}
