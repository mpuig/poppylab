export {
  listConnectedCompanies,
  projectConnectionStatus,
} from "./connection-status";

import type {
  AgentMessage,
  CompanyRef,
  CompanyState,
  ConversationState,
  Proposal,
} from "./api";

export type {
  AgentMessage,
  Answer,
  Choice,
  CompanyRef,
  CompanyState,
  ConversationState,
  Proposal,
  ProposalRef,
  TurnResult,
} from "./api";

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

export const companyRefForEvent = ({
  origin,
  name,
}: CompanyRef): CompanyRef => ({ origin, name });
export const proposalKey = (p: Proposal) => `${p.company.origin} ${p.id}`;

/**
 * A proposal in its place: a reload lists each Company's proposals in the
 * order the Companies are, and a removed Company's after them all.
 */
function withProposal(
  state: ConversationState,
  proposal: Proposal,
): ConversationState {
  const at = state.proposals.findIndex(
    (p) => proposalKey(p) === proposalKey(proposal),
  );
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
          companyRefForEvent(event.company),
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
