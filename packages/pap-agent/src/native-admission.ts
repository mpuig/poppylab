import { types } from "node:util";
import { hasNeed } from "./account-needs";
import type { ProposalRef } from "./approval-question";
import type { ChatInput } from "./chat-engine";
import type { ChatRequest } from "./chat-body";
import { nativeLocalCeiling, supportsNativeRead } from "./chat-model-policy";
import { connectionAt, MAX_CONNECTIONS } from "./connections";
import {
  currentSelection,
  currentDraft,
  isPublicSelection,
  takePreparation,
  takeAside,
  type Aside,
  type AsideTicket,
  type NativeSelection,
  type NativePreparation,
  type Preparation,
} from "./native-workspace";
import type { Connection, Run } from "./run-types";
import type { Held } from "./runs";
import { scopeLossSignal } from "./scope-loss";

type ServiceReadChoice = Readonly<{ selection: NativeSelection; aside: Aside }>;

/** A turn-local ceiling, never a serialized grant. Only the last two variants
 * can carry a single-use outbound proposal capability. No variant can approve. */
export type NativePlan = Readonly<
  {
    window: "extended" | undefined;
  } & (
    | {
        kind: "local";
        navigation?: "optional";
        discovery?: true;
      }
    | { kind: "discovery"; window: undefined }
    | {
        kind: "serviceRead";
        local?: true;
        pair?: true;
        window: undefined;
        choices: ReadonlyMap<string, ServiceReadChoice>;
      }
    | { kind: "aside"; target: NativeSelection; aside: Aside }
    | { kind: "read"; target: NativeSelection }
    | { kind: "review"; target: NativeSelection; review: ProposalRef }
    | { kind: "prepare"; target: NativeSelection; preparation: Preparation }
    | {
        kind: "revise";
        target: NativeSelection;
        preparation: Preparation;
        review: ProposalRef;
      }
  )
>;

export type NativeInput = ChatInput & {
  nativeDiscovery?: true;
  /** One alternative by default. Only an explicit pair authorizes both in ticket order. */
  nativeServiceRead?:
    | readonly AsideTicket[]
    | { mode: "local" | "pair"; tickets: readonly AsideTicket[] };
  nativeRead?: NativeSelection;
  nativeReview?: ProposalRef;
  nativePrepare?: NativePreparation;
  nativeAside?: AsideTicket;
  nativeWindow?: "extended";
};

function discoveryContext(request: ChatRequest, held: Held) {
  const { run, lockId } = held;
  return (
    !("company" in request.body) &&
    !!request.written.trim() &&
    run.busy &&
    !!lockId &&
    run.lockId === lockId &&
    Number.isFinite(run.busyUntil) &&
    (run.busyUntil ?? 0) > Date.now() &&
    run.connections.length > 0
  );
}

/** Synthetic reads cannot refresh a grant. Token rotation itself is not drift. */
export function hasLiveServiceReadAccess(connection: Connection, now: number) {
  const expires = connection.tokenExpires ?? 0;
  return (
    !!connection.token?.trim() && Number.isFinite(expires) && expires > now
  );
}

export function currentServiceReadChoice(
  { selection, aside }: ServiceReadChoice,
  held: { id: string; run: Run },
  message: string,
) {
  const { run } = held;
  const { company } = selection;
  if (!URL.canParse(company) || new URL(company).origin !== company)
    return false;
  const connection = connectionAt(run, company);
  return (
    !isPublicSelection(selection) &&
    aside.review === null &&
    aside.message === message &&
    aside.current() &&
    !scopeLossSignal(run).aborted &&
    currentSelection(selection, held) &&
    !!connection &&
    hasLiveServiceReadAccess(connection, Date.now()) &&
    !!connection.scopes?.trim() &&
    Number.isSafeInteger(connection.consentVersion) &&
    (connection.consentVersion ?? 0) > 0 &&
    !hasNeed(connection)
  );
}

function takeServiceReadPlan(
  input: NativeInput,
): Extract<NativePlan, { kind: "serviceRead" }> | undefined {
  let tickets: unknown[];
  let mode: unknown;
  try {
    if (types.isProxy(input)) return;
    const value: unknown = Object.getOwnPropertyDescriptor(
      input,
      "nativeServiceRead",
    )?.value;
    if (!value || typeof value !== "object" || types.isProxy(value)) return;
    const envelope = !Array.isArray(value);
    if (envelope) mode = Object.getOwnPropertyDescriptor(value, "mode")?.value;
    if (
      envelope &&
      (Object.getPrototypeOf(value) !== Object.prototype ||
        Reflect.ownKeys(value).length !== 2 ||
        (mode !== "local" && mode !== "pair"))
    )
      return;
    const submitted: unknown = envelope
      ? Object.getOwnPropertyDescriptor(value, "tickets")?.value
      : value;
    if (types.isProxy(submitted) || !Array.isArray(submitted)) return;
    const length = Object.getOwnPropertyDescriptor(submitted, "length")?.value;
    if (!Number.isInteger(length) || length < 2 || length > MAX_CONNECTIONS)
      return;
    if (envelope && Reflect.ownKeys(submitted).length !== length + 1) return;
    // Neither invoke accessors nor allow inherited values to fill sparse slots.
    tickets = Array.from(
      { length },
      (_, index) => Object.getOwnPropertyDescriptor(submitted, index)?.value,
    );
  } catch {
    return;
  }
  const choices = new Map<string, ServiceReadChoice>();
  for (const value of tickets) {
    if (typeof value !== "object" || value === null) continue;
    const ticket = value as AsideTicket;
    const aside = takeAside(ticket);
    if (aside)
      choices.set(
        ticket.selection.company,
        Object.freeze({ selection: ticket.selection, aside }),
      );
  }
  // Consume every supplied ticket before deciding whether the whole set works.
  // Alternatives are unordered; pair dispatch order is fixed by the host.
  const pair = mode === "pair";
  if (choices.size !== tickets.length || (pair && choices.size !== 2)) return;
  return Object.freeze({
    kind: "serviceRead",
    window: undefined,
    ...(mode === "local" ? { local: true as const } : {}),
    ...(pair ? { pair: true as const } : {}),
    choices: pair
      ? choices
      : new Map(
          [...choices.keys()].sort().map((key) => [key, choices.get(key)!]),
        ),
  });
}

/** Snapshot internal inputs before reading the body. Native never falls through
 * to Current, including when a legacy control is present but invalid. */
export function captureNative(input: NativeInput, serverKey = false) {
  if ("nativeTaskNavigation" in input) return () => null;
  const restricted = [
    "nativeRead",
    "nativeReview",
    "nativePrepare",
    "nativeAside",
    "nativeWindow",
  ].some((key) => key in input);
  const discovery = "nativeDiscovery" in input;
  const serviceRead = "nativeServiceRead" in input;
  if (discovery || serviceRead) {
    if (restricted || (discovery && serviceRead)) return () => null;
    let plan = discovery
      ? input.nativeDiscovery === true
        ? Object.freeze({ kind: "discovery" as const, window: undefined })
        : undefined
      : takeServiceReadPlan(input);
    return (
      request: ChatRequest,
      held: Held | undefined,
    ): NativePlan | null => {
      if (
        !plan ||
        !held ||
        !discoveryContext(request, held) ||
        nativeLocalCeiling(request, held.run) !== "idle"
      )
        return null;
      if (plan.kind === "discovery") return plan;
      if (
        ![...plan.choices.values()].every((choice) =>
          currentServiceReadChoice(choice, held, request.written),
        )
      )
        return null;
      const admitted = plan;
      plan = undefined;
      return admitted;
    };
  }
  const {
    nativePrepare: ticket,
    nativeAside: lookup,
    nativeRead: read,
    nativeWindow: window,
  } = input;
  if (!restricted)
    return (
      request: ChatRequest,
      held: Held | undefined,
    ): NativePlan | null => {
      if (!held || request.body.company !== undefined) return null;
      const ceiling = nativeLocalCeiling(request, held.run, serverKey);
      if (!ceiling) return null;
      return Object.freeze({
        kind: "local",
        window: undefined,
        ...(ceiling === "idle" && discoveryContext(request, held)
          ? { discovery: true as const }
          : {}),
        ...(ceiling !== "read" ? { navigation: "optional" as const } : {}),
      });
    };
  if ("nativeRead" in input && (typeof read !== "object" || read === null))
    return () => null;
  const explicit =
    input.nativeReview === undefined
      ? undefined
      : Object.freeze({ ...input.nativeReview });
  const preparation = ticket && takePreparation(ticket);
  const aside = lookup && takeAside(lookup);
  if (window !== undefined && window !== "extended") return () => null;
  const selection = lookup?.selection ?? ticket?.selection ?? read;
  const review = aside?.review ?? preparation?.revision?.ref ?? explicit;
  return (request: ChatRequest, held: Held | undefined): NativePlan | null => {
    const { body } = request;
    if (
      !held ||
      !supportsNativeRead(
        request,
        held.run,
        review ?? (lookup === undefined ? "continue" : "idle"),
        serverKey,
      ) ||
      (selection !== undefined &&
        (!currentSelection(selection, held) ||
          (body.company !== undefined &&
            body.company !== selection.company))) ||
      (!aside && review && (!selection || review.company !== selection.company))
    )
      return null;
    if (lookup !== undefined) {
      if (
        !aside ||
        !selection ||
        isPublicSelection(selection) ||
        ticket !== undefined ||
        read !== undefined ||
        explicit ||
        aside.review?.company === selection.company ||
        aside.message !== request.written ||
        !aside.current()
      )
        return null;
      return Object.freeze({ kind: "aside", target: selection, aside, window });
    }
    if (ticket !== undefined) {
      if (
        !preparation ||
        (!preparation.optionalSchema &&
          !(preparation.kind === "draft" && preparation.draftOptions?.length) &&
          !preparation.revision) ||
        !preparation.current() ||
        !currentDraft(preparation, held) ||
        preparation.message !== request.written ||
        !selection ||
        isPublicSelection(selection) ||
        read !== undefined ||
        explicit !== undefined ||
        body.noDecisions === true
      )
        return null;
      const target = selection;
      return Object.freeze(
        review
          ? { kind: "revise", target, review, preparation, window }
          : { kind: "prepare", target, preparation, window },
      );
    }
    if (read === undefined) {
      if (
        window === "extended" &&
        explicit === undefined &&
        body.company === undefined
      )
        return Object.freeze({ kind: "local", window });
      return null;
    }
    if (review) {
      if (isPublicSelection(read)) return null;
      return Object.freeze({
        kind: "review",
        target: read,
        review,
        window,
      });
    }
    return Object.freeze({ kind: "read", target: read, window });
  };
}
