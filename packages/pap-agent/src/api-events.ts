/**
 * What happens in a conversation after a turn has answered: a sign-in
 * finished in the Company's tab, a proposal expired or came back with new
 * terms, a Company wrote in a Direct Conversation, the conversation ended.
 * They are read from the stored conversation, which every channel and
 * every request writes to, so a channel learns of what another one did
 * (the sign-in callback, the page in another tab) without a message bus:
 * `conversationEvents` reads it again every few seconds and says what
 * changed (`eventsBetween`).
 *
 * A channel that applies each event to the state it holds (`applyEvent`)
 * holds what `getConversation` answers: the stream's first `state` and
 * every event after it rebuild the conversation as a reload reads it.
 */
import {
  getConversation,
  type AgentMessage,
  type CompanyRef,
  type CompanyState,
  type ConversationState,
  type Proposal,
} from "./api";
import { accountBackend, opaqueId } from "./account-store";
import type { Backend } from "./runs";
import type { Caller } from "./web";

export type AgentEvent =
  /** The conversation as it is when the stream opens: the base for what follows. */
  | { type: "state"; state: ConversationState }
  /** Something new was said, by the User, the agent or a Company. */
  | { type: "message"; message: AgentMessage }
  /**
   * Earlier messages changed: replace `deleteCount` of them, from index
   * `start`, with `messages` (as `Array.prototype.splice` does). A
   * question's choices went with the next turn, the conversation goes on
   * in another language, the oldest went as a long transcript is kept to
   * its bound, or something said was taken back.
   */
  | {
      type: "messages.changed";
      start: number;
      deleteCount: number;
      messages: AgentMessage[];
    }
  /**
   * Something changed that the other events can't say, such as a
   * proposal withdrawn with a lost sign-in: show `state` in place of what
   * you hold.
   */
  | { type: "messages.replaced"; state: ConversationState }
  | { type: "signin.completed"; company: CompanyRef }
  /**
   * A sign-in under way ended without signing in: declined or failed at
   * the Company, or not finished within five minutes. Nothing changed.
   */
  | { type: "signin.failed"; company: CompanyRef }
  /** The Company no longer takes the sign-in: the User signs in again. */
  | { type: "access.lost"; company: CompanyRef }
  | { type: "signout"; company: CompanyRef }
  | { type: "proposal.created"; proposal: Proposal }
  /** Its terms ran out before it was approved: nothing was done. */
  | { type: "proposal.expired"; proposal: Proposal }
  /** The Company answered the approval with other terms, which wait now. */
  | { type: "proposal.replaced"; proposal: Proposal }
  /**
   * It ended otherwise (performed, declined, refused), its approval's
   * outcome became unknown, the User settled that outcome in their own
   * word (`userSaid`, done or not done), or something else it shows
   * changed, such as its result.
   */
  | { type: "proposal.updated"; proposal: Proposal }
  /** A Company joined the conversation: here as it stands. */
  | { type: "company.added"; company: CompanyState }
  /**
   * Where the User stands at a Company changed: its sign-in, permissions,
   * Direct Conversation. Here as it stands now, after the event that says
   * why, if one does (`signin.completed`, `signout`...).
   */
  | { type: "company.updated"; company: CompanyState }
  | { type: "company.removed"; company: CompanyRef }
  | { type: "conversation.ended"; keptUntil?: number }
  /**
   * The stream's own sign-in ended, and the stream with it: with
   * `invalid_token` its access token ran out or was replaced (refresh and
   * open it again), with `session_revoked` the device was signed out.
   */
  | { type: "session.ended"; code: SessionEnded };
export type SessionEnded = "invalid_token" | "session_revoked";
export type AgentEventType = AgentEvent["type"];

const ref = ({ origin, name }: CompanyRef): CompanyRef => ({ origin, name });
const key = (p: Proposal) => `${p.company.origin} ${p.id}`;

/**
 * A proposal in its place: a reload lists each Company's proposals in the
 * order the Companies are, and a removed Company's after them all.
 */
function withProposal(
  state: ConversationState,
  proposal: Proposal,
): ConversationState {
  const at = state.proposals.findIndex((p) => key(p) === key(proposal));
  if (at >= 0)
    return {
      ...state,
      proposals: state.proposals.map((p, i) => (i === at ? proposal : p)),
    };
  const rank = (origin: string) => {
    const connected = state.companies.findIndex((c) => c.origin === origin);
    if (connected >= 0) return connected;
    const removed = state.removed.findIndex((c) => c.origin === origin);
    return state.companies.length + (removed >= 0 ? removed : Infinity);
  };
  const mine = rank(proposal.company.origin);
  const before = state.proposals.findIndex(
    (p) => rank(p.company.origin) > mine,
  );
  const proposals = [...state.proposals];
  proposals.splice(before < 0 ? proposals.length : before, 0, proposal);
  return { ...state, proposals };
}

/**
 * The conversation as a channel holds it after `event`: what a reload
 * answers, when the channel started from the stream's `state`. The events
 * that say why something changed at a Company (`signin.completed`,
 * `access.lost`...) change nothing here: `company.updated` follows them
 * with where the User stands now.
 */
export function applyEvent(
  state: ConversationState,
  event: AgentEvent,
): ConversationState {
  switch (event.type) {
    case "state":
    case "messages.replaced":
      return event.state;
    case "message":
      return { ...state, messages: [...state.messages, event.message] };
    case "messages.changed": {
      const messages = [...state.messages];
      messages.splice(event.start, event.deleteCount, ...event.messages);
      return { ...state, messages };
    }
    case "company.added":
    case "company.updated": {
      const { origin } = event.company;
      const at = state.companies.findIndex((c) => c.origin === origin);
      return {
        ...state,
        companies:
          at < 0
            ? [...state.companies, event.company]
            : state.companies.map((c, i) => (i === at ? event.company : c)),
        // Connected again, a removed Company is listed as removed only
        // while it holds an approval it was left with there.
        ...(event.type === "company.added"
          ? {
              removed: state.removed.filter(
                (c) =>
                  c.origin !== origin ||
                  state.proposals.some((p) => p.company.origin === origin),
              ),
            }
          : {}),
      };
    }
    case "company.removed": {
      const { origin } = event.company;
      // Of its proposals, a removed Company keeps the approvals it was
      // left with an unknown outcome, after every other Company's.
      const left = state.proposals.filter((p) => p.company.origin === origin);
      return {
        ...state,
        companies: state.companies.filter((c) => c.origin !== origin),
        removed: [
          ...state.removed.filter((c) => c.origin !== origin),
          ref(event.company),
        ],
        proposals: [
          ...state.proposals.filter((p) => p.company.origin !== origin),
          ...left.filter((p) => p.state === "uncertain"),
        ],
      };
    }
    case "proposal.created":
    case "proposal.expired":
    case "proposal.replaced":
    case "proposal.updated":
      return withProposal(state, event.proposal);
    case "conversation.ended":
      return {
        ...state,
        active: false,
        ...(event.keptUntil !== undefined
          ? { keptUntil: event.keptUntil }
          : {}),
      };
    default:
      return state;
  }
}
/**
 * Its terms ran out, or ended without being performed. The User's word
 * that an approval with an unknown outcome wasn't done is no expiry: it
 * is said as an update, with `userSaid`.
 */
const expired = (p: Proposal, now: number) =>
  (p.state === "expired" && !p.userSaid) ||
  (p.state === "proposed" && Date.parse(p.expiresAt) <= now);
/**
 * A value as JSON with its keys in order: two readings show the same thing
 * exactly when these are equal, whatever order their members were built in.
 */
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_, v: unknown) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(
          Object.entries(v as Record<string, unknown>).sort(([a], [b]) =>
            a < b ? -1 : a > b ? 1 : 0,
          ),
        )
      : v,
  );
const same = (a: unknown, b: unknown) => canonical(a) === canonical(b);

/**
 * The events that turn the messages of one reading into the next: the
 * oldest dropped from the front, each run of changed messages replaced in
 * place, and what is new appended, one `message` each. When fewer are
 * left than were there, one splice covers what lies between the start
 * and the end the two readings share.
 */
function messageEvents(
  before: readonly AgentMessage[],
  after: readonly AgentMessage[],
): AgentEvent[] {
  const events: AgentEvent[] = [];
  let was = before;
  // The oldest went, as a long transcript is kept to its bound.
  if (was.length && after.length && !same(was[0], after[0])) {
    const dropped = was.findIndex((m) => same(m, after[0]));
    if (dropped > 0) {
      events.push({
        type: "messages.changed",
        start: 0,
        deleteCount: dropped,
        messages: [],
      });
      was = was.slice(dropped);
    }
  }
  if (was.length <= after.length) {
    for (let i = 0; i < was.length;) {
      if (same(was[i], after[i])) {
        i++;
        continue;
      }
      let end = i;
      while (end < was.length && !same(was[end], after[end])) end++;
      events.push({
        type: "messages.changed",
        start: i,
        deleteCount: end - i,
        messages: after.slice(i, end),
      });
      i = end;
    }
    for (const message of after.slice(was.length))
      events.push({ type: "message", message });
    return events;
  }
  let start = 0;
  while (start < after.length && same(was[start], after[start])) start++;
  let end = 0;
  while (
    end < after.length - start &&
    same(was[was.length - 1 - end], after[after.length - 1 - end])
  )
    end++;
  events.push({
    type: "messages.changed",
    start,
    deleteCount: was.length - start - end,
    messages: after.slice(start, after.length - end),
  });
  return events;
}

/** Why where the User stands at a Company changed, when an event says it. */
function companyChange(
  prior: CompanyState,
  c: CompanyState,
): AgentEvent | undefined {
  if (
    c.signedIn &&
    (!prior.signedIn || c.consentVersion > prior.consentVersion)
  )
    return { type: "signin.completed", company: ref(c) };
  if (c.accessLost && !prior.accessLost)
    return { type: "access.lost", company: ref(c) };
  if (!c.signedIn && prior.signedIn && !c.accessLost)
    return { type: "signout", company: ref(c) };
  if (prior.signingIn && !c.signingIn)
    return { type: "signin.failed", company: ref(c) };
  return undefined;
}

/**
 * What changed between two readings of a conversation, in the order a
 * channel should show it: `before` read at `since`, `after` at `now`. A
 * Company holds terms until their time and nothing is written when that
 * passes, so a proposal has run out when its time came between the two.
 *
 * Applied to `before` in order (`applyEvent`), the events give `after`:
 * any visible change to a Company, a message or a proposal is told, an
 * earlier message that changed by `messages.changed`, and when what they
 * say can't rebuild it (a proposal withdrawn), `messages.replaced`
 * carries the whole of `after` in place of the message events.
 */
export function eventsBetween(
  before: ConversationState,
  after: ConversationState,
  { since = Date.now(), now = since }: { since?: number; now?: number } = {},
): AgentEvent[] {
  const companies: AgentEvent[] = [];
  const was = new Map(before.companies.map((c) => [c.origin, c]));
  const is = new Map(after.companies.map((c) => [c.origin, c]));
  for (const c of after.companies)
    if (!was.has(c.origin))
      companies.push({ type: "company.added", company: c });
  for (const c of before.companies)
    if (!is.has(c.origin))
      companies.push({ type: "company.removed", company: ref(c) });
  for (const c of after.companies) {
    const prior = was.get(c.origin);
    if (!prior || same(prior, c)) continue;
    const why = companyChange(prior, c);
    if (why) companies.push(why);
    companies.push({ type: "company.updated", company: c });
  }
  // Messages, each compared whole: what is new, and what changed before it.
  let messages = messageEvents(before.messages, after.messages);
  const proposals: AgentEvent[] = [];
  const prior = new Map(before.proposals.map((p) => [key(p), p]));
  for (const p of after.proposals) {
    const old = prior.get(key(p));
    if (!old) proposals.push({ type: "proposal.created", proposal: p });
    else if (expired(p, now) && !expired(old, since))
      proposals.push({ type: "proposal.expired", proposal: p });
    else if (
      p.revision !== old.revision ||
      (p.state === "superseded" && old.state !== "superseded")
    )
      proposals.push({ type: "proposal.replaced", proposal: p });
    else if (!same(p, old))
      proposals.push({ type: "proposal.updated", proposal: p });
  }
  const ended: AgentEvent[] =
    before.active && !after.active
      ? [
          {
            type: "conversation.ended",
            ...(after.keptUntil ? { keptUntil: after.keptUntil } : {}),
          },
        ]
      : [];
  const told = () => [...companies, ...messages, ...proposals, ...ended];
  // What no event says (a proposal withdrawn with a lost sign-in, an
  // ended conversation's Companies signed out) still reaches the channel.
  if (!same(told().reduce(applyEvent, before), after))
    messages = [{ type: "messages.replaced", state: after }];
  return told();
}

/** A stream's sign-in is checked again after this many readings. */
const CHECK_EVERY = 5;

/**
 * The conversation's events, read every `every` milliseconds, from the
 * state it is in when called: first `state`, then what changes. Stops when
 * `signal` aborts, when the conversation ends, or after `lasting`
 * milliseconds; a channel opens it again from a new `state`. `signedIn`
 * says why the request's sign-in no longer holds, if it doesn't: it is
 * asked every few readings, and the stream ends with `session.ended`.
 */
export async function* conversationEvents(
  caller: Caller,
  id: string,
  options: {
    signal?: AbortSignal;
    every?: number;
    lasting?: number;
    /** After each reading, changed or not: a stream's keep-alive. */
    onRead?: () => void;
    signedIn?: () => Promise<SessionEnded | undefined>;
  } = {},
): AsyncGenerator<AgentEvent> {
  const every = options.every ?? 2000;
  const until = Date.now() + (options.lasting ?? STREAM_MS);
  const first = await getConversation(caller, id);
  if (!first.ok) return;
  let last = first.value;
  let checked = Date.now();
  let readings = 0;
  yield { type: "state", state: last };
  while (!options.signal?.aborted && Date.now() < until && last.active) {
    // One listener a reading, gone when the reading comes: a stream of
    // five minutes would otherwise leave 150 on the request's signal.
    await new Promise<void>((resolve) => {
      const stop = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        options.signal?.removeEventListener("abort", stop);
        resolve();
      }, every);
      options.signal?.addEventListener("abort", stop, { once: true });
    });
    if (options.signal?.aborted) return;
    if (options.signedIn && ++readings % CHECK_EVERY === 0) {
      const ended = await options.signedIn();
      if (ended) {
        yield { type: "session.ended", code: ended };
        return;
      }
    }
    const next = await getConversation(caller, id);
    if (!next.ok) return;
    options.onRead?.();
    const now = Date.now();
    for (const event of eventsBetween(last, next.value, {
      since: checked,
      now,
    }))
      yield event;
    last = next.value;
    checked = now;
  }
}

// ---- Open streams ----------------------------------------------------------

/** A stream lasts at most this long; a client opens it again. */
export const STREAM_MS = 5 * 60000;
/** An account has at most this many streams open, on all its devices. */
export const MAX_STREAMS = 10;
/** A browser not signed in to an account has at most this many streams open. */
export const MAX_VISITOR_STREAMS = 4;
type Open = { id: string; until: number };
export type StreamTarget = { bucket: string; backend: Backend; limit: number };

/**
 * Holds one open-stream slot, or answers undefined when `limit` streams are
 * open already. Passing an account ID holds one of that account's
 * `MAX_STREAMS` slots in `accountBackend()`; passing `{ bucket, backend,
 * limit }` holds a slot in another bucket (such as an anonymous visitor's).
 * The list is one record, changed with a compare-and-set, so two tabs or
 * devices opening at once can't both take the last place. A stream that
 * never said it closed (its isolate went) frees its place when its time is
 * up.
 */
export async function holdStream(target: string | StreamTarget) {
  const { bucket, backend, limit } =
    typeof target === "string"
      ? {
          bucket: `account:${target}`,
          backend: accountBackend(),
          limit: MAX_STREAMS,
        }
      : target;
  const key = "streams";
  const change = async (edit: (open: Open[]) => Open[] | undefined) => {
    for (let attempt = 0; attempt < limit + 5; attempt++) {
      const entry = await backend.get(bucket, key);
      const now = Date.now();
      const open = ((entry?.value as Open[] | undefined) ?? []).filter(
        (s) => s.until > now,
      );
      const next = edit(open);
      if (!next) return false;
      if (
        await backend.put(
          bucket,
          key,
          next,
          entry?.version ?? null,
          Math.max(now, ...next.map((s) => s.until)),
        )
      )
        return true;
    }
    return false;
  };
  const id = opaqueId();
  const held = await change((open) =>
    open.length < limit
      ? [...open, { id, until: Date.now() + STREAM_MS + 60000 }]
      : undefined,
  );
  if (!held) return undefined;
  return {
    release: () =>
      change((open) => open.filter((s) => s.id !== id)).catch(() => false),
  };
}
