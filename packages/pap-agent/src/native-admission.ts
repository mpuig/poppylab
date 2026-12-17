import { types } from "node:util";
import { hasNeed } from "./account-needs";
import type { ProposalRef } from "./approval-question";
import type { ChatInput } from "./chat-engine";
import type { ChatRequest } from "./chat-body";
import {
  supportsNativeRead,
  supportsTaskNavigation,
} from "./chat-model-policy";
import { connectionAt, MAX_CONNECTIONS } from "./connections";
import {
  currentSelection,
  currentDraft,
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
        navigation?: "optional" | "restricted";
        discovery?: true;
      }
    | { kind: "discovery"; window: undefined }
    | {
        kind: "serviceRead";
        local?: true;
        window: undefined;
        choices: ReadonlyMap<string, ServiceReadChoice>;
      }
    | { kind: "aside"; target: NativeSelection; aside: Aside }
    | { kind: "read"; target: string | NativeSelection }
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
  /** Host authorizes at most one of these per-message lookups, in no order. */
  nativeServiceRead?:
    readonly AsideTicket[] | { mode: "local"; tickets: readonly AsideTicket[] };
  /** Legacy restricted control: bounded option excerpts, never ordinary dialogue. */
  nativeTaskNavigation?: true;
  nativeRead?: true | NativeSelection;
  nativeReview?: ProposalRef;
  nativePrepare?: NativePreparation;
  nativeAside?: AsideTicket;
  nativeWindow?: "extended";
};

function supportsUntargeted(request: ChatRequest, held: Held) {
  const { run, lockId } = held;
  return (
    !("company" in request.body) &&
    !!request.written.trim() &&
    run.busy &&
    !!lockId &&
    run.lockId === lockId &&
    Number.isFinite(run.busyUntil) &&
    (run.busyUntil ?? 0) > Date.now() &&
    run.connections.length > 0 &&
    supportsTaskNavigation(request, run)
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

function takeServiceReadChoices(input: NativeInput) {
  let tickets: unknown[];
  let local: boolean;
  try {
    if (types.isProxy(input)) return;
    const value: unknown = Object.getOwnPropertyDescriptor(
      input,
      "nativeServiceRead",
    )?.value;
    if (!value || typeof value !== "object" || types.isProxy(value)) return;
    local = !Array.isArray(value);
    if (
      local &&
      (Object.getPrototypeOf(value) !== Object.prototype ||
        Reflect.ownKeys(value).length !== 2 ||
        Object.getOwnPropertyDescriptor(value, "mode")?.value !== "local")
    )
      return;
    const submitted: unknown = local
      ? Object.getOwnPropertyDescriptor(value, "tickets")?.value
      : value;
    if (types.isProxy(submitted) || !Array.isArray(submitted)) return;
    const length = Object.getOwnPropertyDescriptor(submitted, "length")?.value;
    if (!Number.isInteger(length) || length < 2 || length > MAX_CONNECTIONS)
      return;
    if (local && Reflect.ownKeys(submitted).length !== length + 1) return;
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
  // Canonical order discards any ordering supplied by the host.
  if (choices.size === tickets.length)
    return {
      local,
      choices: new Map(
        [...choices.keys()].sort().map((key) => [key, choices.get(key)!]),
      ),
    };
}

/** Snapshot internal inputs before reading the body. Native never falls through
 * to Current, including when a legacy control is present but invalid. */
export function captureNative(input: NativeInput) {
  const restricted = [
    "nativeRead",
    "nativeReview",
    "nativePrepare",
    "nativeAside",
    "nativeWindow",
  ].some((key) => key in input);
  if ("nativeDiscovery" in input || "nativeServiceRead" in input) {
    if (restricted || "nativeTaskNavigation" in input) return () => null;
    if ("nativeDiscovery" in input) {
      const discovery =
        !("nativeServiceRead" in input) && input.nativeDiscovery === true;
      return (
        request: ChatRequest,
        held: Held | undefined,
      ): NativePlan | null =>
        discovery && held && supportsUntargeted(request, held)
          ? Object.freeze({ kind: "discovery", window: undefined })
          : null;
    }
    let batch = takeServiceReadChoices(input);
    return (
      request: ChatRequest,
      held: Held | undefined,
    ): NativePlan | null => {
      if (
        !batch ||
        !held ||
        !supportsUntargeted(request, held) ||
        ![...batch.choices.values()].every((choice) =>
          currentServiceReadChoice(choice, held, request.written),
        )
      )
        return null;
      const plan = Object.freeze({
        kind: "serviceRead",
        window: undefined,
        choices: batch.choices,
        ...(batch.local ? { local: true as const } : {}),
      });
      batch = undefined;
      return plan;
    };
  }
  const {
    nativePrepare: ticket,
    nativeAside: lookup,
    nativeRead: read,
    nativeWindow: window,
  } = input;
  if ("nativeTaskNavigation" in input) {
    const navigation = input.nativeTaskNavigation === true && !restricted;
    return (request: ChatRequest, held: Held | undefined): NativePlan | null =>
      navigation && held && supportsTaskNavigation(request, held.run)
        ? Object.freeze({
            kind: "local",
            navigation: "restricted",
            window: undefined,
          })
        : null;
  }
  if (!restricted)
    return (request: ChatRequest, held: Held | undefined): NativePlan | null =>
      held &&
      request.body.company === undefined &&
      supportsNativeRead(request, held.run, "continue")
        ? Object.freeze({
            kind: "local",
            window: undefined,
            ...(supportsUntargeted(request, held)
              ? { discovery: true as const }
              : {}),
            ...(supportsTaskNavigation(request, held.run, true)
              ? { navigation: "optional" as const }
              : {}),
          })
        : null;
  const explicit =
    input.nativeReview === undefined
      ? undefined
      : Object.freeze({ ...input.nativeReview });
  const preparation = ticket && takePreparation(ticket);
  const aside = lookup && takeAside(lookup);
  const selection =
    lookup?.selection ??
    ticket?.selection ??
    (read === true ? undefined : read);
  const review = aside?.review ?? preparation?.revision?.ref ?? explicit;
  // Never extend legacy model-selected preparation to a second operation.
  const continuation =
    lookup === undefined &&
    (ticket === undefined ||
      preparation?.localDraft ||
      preparation?.authorizedPayload !== undefined);
  return (request: ChatRequest, held: Held | undefined): NativePlan | null => {
    const { body } = request;
    if (
      !held ||
      !supportsNativeRead(
        request,
        held.run,
        review ?? (continuation ? "continue" : "idle"),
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
        (!continuation &&
          review &&
          held.run.connections.reduce(
            (n, c) => n + Object.keys(c.operations ?? {}).length,
            0,
          ) !== 1) ||
        !preparation.current() ||
        !currentDraft(preparation, held) ||
        preparation.message !== request.written ||
        !selection ||
        read !== undefined ||
        explicit !== undefined ||
        body.noDecisions === true
      )
        return null;
      return review
        ? Object.freeze({
            kind: "revise",
            target: selection,
            review,
            preparation,
            window,
          })
        : Object.freeze({
            kind: "prepare",
            target: selection,
            preparation,
            window,
          });
    }
    if (read === undefined) return null;
    if (review && selection)
      return Object.freeze({
        kind: "review",
        target: selection,
        review,
        window,
      });
    const target = selection ?? body.company;
    return target === undefined
      ? Object.freeze({ kind: "local", window })
      : Object.freeze({ kind: "read", target, window });
  };
}
