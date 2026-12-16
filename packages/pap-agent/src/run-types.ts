import type { SessionKey } from "@poppy-lab/pap-client";
import type { DiscoveredCompany, TasksResponse } from "@poppy-lab/pap-core";
import type { JWK } from "jose";
import type { Asking } from "./chat-questions";
import type { Removing } from "./company-commands";
import type { ConversationState } from "./conversations";
import type { KeptLine } from "./inspector-log";
import type { Language } from "./language";
import type { NativeReadEvidence } from "./native-evidence";
import type { OfferedTool } from "./routing";
import type { TaskMemory } from "./task-memory";
import type { RoutingTask } from "./task-routing-context";
import type { TranscriptEntry } from "./transcript";

/**
 * `declined`: by the User, locally. `refused`: the Company declined it.
 * `superseded`: the Company answered its approval with another operation.
 */
export const OPERATION_STATES = [
  "proposed",
  "succeeded",
  "declined",
  "refused",
  "expired",
  "superseded",
  "uncertain",
] as const;
export type OperationState = (typeof OPERATION_STATES)[number];
export const isOperationState = (value: unknown): value is OperationState =>
  OPERATION_STATES.some((state) => state === value);

/**
 * An Operations v3 operation (§3) plus this playground's local state. The
 * Company keeps no state for us: `state` records only what Poppy observed,
 * and `request` is the exact request to resend with the User's approval.
 */
export type Operation<State extends OperationState = OperationState> = {
  operation_id: string;
  revision: string;
  /** Optional in Operations v3; `terms` are always there. */
  summary?: string;
  terms?: Record<string, unknown>;
  expires_at: string;
  state: State;
  result?: { summary: string } | null;
  /**
   * An approval was sent, nothing was performed, and terms wait for the
   * User: the Company `refused` the request, or answered it with these
   * `new_terms`. Gone once the operation changes or another approval is sent.
   */
  notPerformed?: "refused" | "new_terms";
  /**
   * When this last changed here, in milliseconds: its terms came, the User
   * declined it, or an approval of it was sent. The operations keep the
   * order they first came in, so the guide reads the newest from this.
   */
  changed?: number;
  /** Per-connection write order to break ties between same-millisecond offers. */
  recordedOrder?: number;
  /**
   * When this revision first came, in milliseconds: kept when the same
   * revision comes again, new with a new one. Says which of two revisions
   * the Company offered last (`releaseRun`), which `changed` can't once
   * the earlier one changes later, and `expires_at` can't when the later
   * one is held for less time. Never sent to the page. Absent for one
   * stored before revisions were timed.
   */
  offered?: number;
  /**
   * The approval as first sent (Operations v3 §6), reused for a retry: who
   * approved (the User, or Iris on the User's standing instruction), when,
   * and the ledger reference shown to the Company.
   */
  approval?: {
    approver?: "user" | "agent";
    approved_at: number;
    reference: string;
    /** How the User answered, when it wasn't a tap: `typed`, in words. */
    input_type?: "typed";
  };
  /**
   * The User's own word on an approval whose outcome was unknown, once
   * they checked with the Company (Operations v3 §7 lets the agent find
   * out another way): `done` (it is `succeeded`) or `not_done` (it is
   * `expired`, and its approval is never sent again). Recorded as theirs,
   * when they said it; never inferred, and never the Company's.
   */
  userSaid?: { outcome: "done" | "not_done"; at: number };
  /** Identifies a settled send without keeping an approval that could be retried. */
  settledApprovalReference?: string;
  /** Private fence for this checkpoint, never part of the wire approval. */
  authorityClaim?: string;
  /** This first send was protected by the replacement-aware authority protocol. */
  authorityV2?: true;
  /**
   * The Company's own names for its terms' fields, from its description
   * of the endpoint that answered with the operation (`term-labels.ts`).
   * Company content, shown as text.
   */
  labels?: Record<string, string>;
  /** Who approved a performed operation, and the rule it was approved under. */
  approvedBy?: {
    approver: "user" | "agent";
    rule?: string;
    reference?: string;
  };
  /**
   * Who declined it, when it wasn't the User with a control: the agent,
   * after the User's own words no longer wanted these terms
   * (`decline-tool.ts`). Absent for the User's own decline.
   */
  declinedBy?: { decider: "agent" };
  /**
   * The Company declined an agent approval (§6): the User decides now, with
   * a new approval of their own. Iris never resends the declined one.
   */
  agentDeclined?: { reason?: string };
  /** The Company rejected the User's approval. Do not delegate a new revision. */
  requiresHumanApproval?: true;
  /** Explicit review only; no typed decision or standing instruction. */
  tapOnly?: true;
  /**
   * The Company answered an agent approval with a new revision (§5). Iris
   * doesn't approve the new terms on the same instruction: the User decides.
   */
  agentSuperseded?: true;
  /**
   * Why the User's standing instruction left these terms to them, as the
   * Inspector's line said it (`notAppliedLine`). Kept so the line is
   * written once for each reason, whatever the page asks after a reload.
   */
  notApplied?: string;
  /**
   * Proposed in the User's Direct Conversation (§8.10), which the model
   * doesn't read. Kept once that thread is over, so the model is never told
   * how the operation ended in the Company's words.
   */
  direct?: true;
  /**
   * Iris's own name for the account signed in at the Company when these
   * terms came (`Connection.companyAccount`). The model is told what the
   * operation was in the Company's words only while that account is the
   * one signed in there (`wordsAllowed`). Never sent to the page.
   */
  account?: string;
  /** Whether the terms can still be attributed to the accounts that supplied them. */
  accountWords?: "tracked" | "withheld";
  /** Reconciliation no longer grants access to the earlier account’s cards or receipts. */
  accountContextLost?: true;
  /** An API request to resend, or the conversation the operation is in (§8). */
  request?:
    | { url: string; body: unknown; conversation?: undefined }
    | { conversation: { endpoint: string; id: string }; url?: undefined };
};
/**
 * What Iris holds for one Company over PAP 1.0: the Session, the sign-in and
 * everything read or proposed there. `sessionId` is the client-chosen `sid`;
 * `user` the User ID for the Company's identifier. The access/refresh tokens
 * are plain OAuth and independent of the Session. Every function that talks
 * to a Company takes its connection, so a token only ever goes to the
 * Company it was issued by.
 */
export type Connection = {
  /** Stable for a connection's lifetime, including sign-ins; absent on legacy records. */
  incarnation?: string;
  /** Digests only: a completed action must not reopen after its card is discarded. */
  retiredActions?: string[];
  /** Digests of explicitly closed (operation ID, revision) pairs, scoped to this connection. */
  closedRevisions?: string[];
  /** Server-only digests and flags; must survive the loss of proposal cards. */
  operationEvidence?: {
    /** Null means concurrent records disagreed about these immutable terms. */
    revisions: Record<string, string | null>;
    manual: Record<
      string,
      { declined?: true; superseded?: true; refused?: true; tapOnly?: true }
    >;
    saturated?: true;
  };
  /** The Company's address, as it was connected. Its origin names it. */
  url: string;
  /**
   * The conversation's visitor and demo epoch, copied here so that the User
   * ID for this Company can be worked out from the connection alone
   * (`userFor`).
   */
  visitor?: string;
  epoch?: string;
  user: string;
  sessionId?: string;
  /** Delegated key for this User ID only (§5.2). */
  sessionKey?: SessionKey;
  /** Approvals Iris sent on the User's standing instruction, for its limits. */
  agentApprovals?: Array<{ at: number; cents: number }>;
  /** §9: the tasks response for the current Session only. */
  tasks?: { sid: string; value: TasksResponse };
  /**
   * The tools its last turn loaded, by name and description, for working
   * out which Company the next turn is for (`routing.ts`).
   */
  offered?: OfferedTool[];
  /** §9.3: tasks reported in this Session, so each is reported once. */
  reported?: { sid: string; tasks: string[] };
  /** §4.5: each service's own resource, from its metadata (absent = default token). */
  services?: Record<string, { resource?: string; until: number }>;
  /** §4.5: tokens for services with their own resource, or that refuse one. */
  resourceTokens?: Record<
    string,
    | { value: string; type: "DPoP" | "Bearer"; expires: number }
    | { unavailable: true; until: number }
  >;
  /** The OpenAPI server base, the service its tools call. */
  apiBase?: string;
  /** DPoP key for access tokens, when the issuer binds them. */
  dpop?: JWK;
  token?: string;
  tokenType?: "DPoP" | "Bearer";
  tokenExpires?: number;
  accountToken?: string;
  /** Private exchange continuity digest, not authority. Absent on legacy grants. */
  defaultGrantStamp?: string;
  /**
   * Iris's own opaque name for the Company account this sign-in is for: a
   * new one for each sign-in, kept across a sign-in the Company's answers
   * show to be for the same account (`sign-in-callback.ts`). The Company
   * never says which account a token is for, so this is how a standing
   * instruction knows the account it was set for
   * (`standing-instruction-store.ts`). Gone at sign-out.
   */
  companyAccount?: string;
  consentVersion?: number;
  accountUnavailable?: boolean;
  scopes?: string;
  /**
   * Use FDX: the User chose to declare `poppylab.dev/fdx` v1 and use its
   * FDX-shaped tools at this Company (off when absent). Fixed for a Session
   * (§3.4): changing it starts a new one.
   */
  fdx?: boolean;
  /** `poppylab.dev/fdx` v1: the consent id from the last token response. */
  fdxConsent?: string;
  /**
   * Use ESPI: the same choice for `poppylab.dev/espi` v1 and its
   * ESPI-shaped tools, at a Company that lists it.
   */
  espi?: boolean;
  /**
   * `poppylab.dev/espi` v1: the subscription (`resourceURI`) and its
   * authorization (`authorizationURI`) from the last token response, each
   * checked against the entry (`espiUri`).
   */
  espiResourceUri?: string;
  espiAuthorizationUri?: string;
  company?: DiscoveredCompany;
  auth?:
    | {
        state: string;
        verifier: string;
        expires: number;
        issuer: string;
        scopes: string;
        /** Wait at authorization start. Null means none; absent on old sign-ins. */
        resumeId?: string | null;
        dpop?: JWK;
      }
    | undefined;
  operations?: Record<string, Operation>;
  /**
   * For each of its proposals that could hold another Company's account
   * data, by operation ID: the origins of the Companies whose accounts
   * could be in it (`operation-store.ts`). A reset of one of those
   * accounts takes the proposal back (`transcript.ts`). Kept beside the
   * proposals and not in them: the page is sent each proposal whole, and
   * is never told whose accounts are in anything.
   */
  operationAccounts?: Record<string, string[]>;
  /** The conversation with the Company's own agent (§8), if any. */
  conversation?: ConversationState;
  /**
   * The model's turns from before any access to this Company's account:
   * safe to go back to when a sign-in may be for another account.
   */
  publicHistory?: Turn[];
  /**
   * The User's request a turn stopped for, for want of something only
   * the User can do here (`account-needs.ts`): a sign-in, a sign-in
   * again, or a permission the grant lacks. `access` is the consent to
   * ask for, and `scopes` the exact ones the Company named, which that
   * consent asks for too. Kept so that once it completes the agent can
   * ask whether to go on with it (`chat-questions.ts`). One at a time: a
   * newer turn here replaces it, and an answer, a sign-out or the
   * conversation's end takes it away. `at` is when it was asked.
   */
  resume?: {
    asked: string;
    /** Opaque token for this wait's Continue button; absent on old records. */
    resumeId?: string;
    taskId?: string;
    /** Request generation within the task, even before an answer is recorded. */
    taskRevision?: number;
    /** Ordered participants of this request, not of its topic. */
    companies?: readonly string[];
    access: "read" | "write";
    at: number;
    scopes?: string[];
    /** The request only reads: the agent goes on with it without asking. */
    read?: true;
  };
};
/**
 * One turn of the model's context. `company` is the origin of the Company
 * the turn was with, so a sign-in or sign-out there takes back its turns
 * and no other Company's. `accounts` lists the Companies whose accounts
 * could be in the turn (`connections.ts`): a sign-in or sign-out at any
 * of them takes it back too. The model is sent the role and the words only.
 */
export type Turn = {
  role: "user" | "assistant";
  content: string;
  company?: string;
  /** Ordered Companies of a multi-company user turn, ending at company. */
  using?: string[];
  /** Routing-only topic of the task this user turn continued. */
  continuingTopic?: RoutingTask["topic"];
  /** Internal association; not part of the model or transcript message. */
  taskId?: string;
  /** Routing-only snapshot written on a successful local resume reply. */
  resumedTask?: RoutingTask;
  /** Internal Native read observations, never written to the transcript or model. */
  nativeReadEvidence?: NativeReadEvidence;
  accounts?: string[];
  /**
   * How an approval ended, in the Company's words (`recordOutcome`): the
   * model is told, and the conversation's summary never takes it in. The
   * operations note says what was done.
   */
  outcome?: true;
  /** Written only after checking the contributing accounts at reconciliation. */
  disclosureChecked?: true;
  /** Iris's line about a Direct Conversation (§8.10), never summarized. */
  direct?: true;
  /** The conversation's summary, as the model is sent it (`session-memory.ts`). */
  summary?: true;
};
/**
 * What the model remembers of the turns that no longer go to it word for
 * word (`session-memory.ts`): a summary the conversation's model wrote
 * from the User's words and the agent's answers, updated each time more
 * turns fall out. Never authoritative about what was done.
 */
export type SessionSummary = {
  text: string;
  /**
   * How many of the User's requests it was written from: never a line
   * about a Direct Conversation, nor the requests of turns that went
   * without a summary.
   */
  through: number;
  /** When it was last written, in milliseconds. */
  at: number;
  /** The origins of the Companies whose turns it covers. */
  companies: string[];
  /** The origins of the Companies whose accounts could be in it. */
  accounts: string[];
  /**
   * For each of `accounts`, Iris's name for the account signed in there
   * when the summary took in its turns (`Connection.companyAccount`): it
   * is sent only while each is still the one signed in.
   */
  held: Record<string, string | undefined>;
};
export type DisplacedApproval = {
  origin: string;
  operation_id: string;
  revision: string;
  reference?: string;
  approved_at?: number;
};

/**
 * A Company the conversation was connected to and no longer is. Its name
 * stays for what the page still shows from it, and so does an approval
 * that was sent there and whose outcome isn't known, without the request:
 * with no Session or sign-in left it can't be sent again from here.
 */
export type FormerConnection = {
  url: string;
  name: string;
  operations?: Record<string, Operation>;
};
/**
 * One conversation of a visitor with Iris: its lifetime and its words, and
 * a connection for each Company it works with. The words are the
 * conversation's and are kept in the order they were said; what belongs to
 * a Company (its Session, sign-in and proposals) is in that Company's
 * connection and nowhere else.
 */
export type Run = {
  /** Runs of an earlier protocol version are discarded, not migrated. */
  protocol?: "1.0";
  /** SHA-256 of the visitor cookie: the owner of this run. */
  visitor?: string;
  /** While `busy`, the lock lapses after this time (a crashed request). */
  busyUntil?: number;
  /** One holder's identity, unchanged by lost-lock operation merges. */
  lockId?: string;
  expires: number;
  /**
   * How many turns the conversation has had with Iris, whichever Company
   * they went to. A count only: one conversation can go on for months, so
   * no number of turns ends it. Its size is bounded by the transcript's
   * and the run's own limits and its model context by session memory.
   */
  calls: number;
  busy: boolean;
  /** One per Company, in the order they were connected. */
  connections: Connection[];
  /** The Companies that were removed from the conversation. */
  former?: FormerConnection[];
  /** Server-only evidence of unresolved sends that lost their actionable slot in a merge. */
  displacedApprovals?: DisplacedApproval[];
  /**
   * The model's turns, the newest of the conversation: within a budget of
   * tokens, with the earlier ones in `summary` (`session-memory.ts`).
   */
  history: Turn[];
  /** Rotated on explicit forgetting; invalidates local pre-forget capabilities. */
  memoryGeneration?: string;
  /** Local Direct target only. Keep the generation even after deselection. */
  selectionGeneration?: string;
  selectedService?: { origin: string; fingerprint: string };
  taskMemory?: TaskMemory;
  /** What the model remembers of the turns before `history`. */
  summary?: SessionSummary;
  /**
   * What the page shows: `history` keeps the model's newest turns,
   * this keeps the conversation, with the Company content and each
   * answer's label, steps and data that the model is never sent. It resets
   * wherever `history` does. Each entry says which Company it came from.
   */
  transcript?: TranscriptEntry[];
  /**
   * The Inspector's "Session & API calls" lines, kept as the page lists
   * them, each with the Company it was written for.
   */
  log?: KeptLine[];
  /**
   * A request Iris couldn't tell the Company of, kept while it asks the
   * User which one: their next message can say it (`routing.ts`).
   */
  waiting?: string;
  /**
   * `waiting` is the User's own typed words, and only then sent to the
   * reading of their next message (`holdRequest`): never a label or a
   * Company's name.
   */
  waitingTyped?: true;
  /**
   * The Companies the User said no to when Iris asked whether to look
   * there too: not asked about again in this conversation (`routing.ts`).
   */
  notAlso?: string[];
  /**
   * A removal Iris asked the User to confirm, kept while it asks: their
   * next message, or a button, says yes or no (`company-commands.ts`).
   */
  removing?: Removing;
  /**
   * The agent's own question that waits for the User's answer: approve a
   * proposal, sign in, go on with a request, and the like
   * (`chat-questions.ts`). Only the next message can answer it, by a button
   * or in the User's own words; any other message drops it.
   */
  asking?: Asking;
  /**
   * The language the User writes in, as a reading of their typed words
   * found it (`message-reading.ts`): the agent's own lines are in it.
   */
  language?: Language;
  /**
   * The language the last request's hint gave (the page's language or the
   * device's locale): the lines' fallback while `language` is unknown,
   * kept apart so it is never told to a reading as the User's.
   */
  hinted?: Language;
  /** Canonical BCP 47 preference for presentation only, never a model hint. */
  locale?: string;
  /** When the conversation started, and its first request, for the list. */
  created?: number;
  title?: string;
  /** The visitor's demo epoch when it started (see `userFor`). */
  epoch?: string;
  /** After a move, the destination’s reset epoch, apart from Company identity. */
  storageEpoch?: string | null;
  /**
   * An ended conversation: readable until `keepUntil`, with every token,
   * key and Session removed. It can't be continued.
   */
  archived?: boolean;
  keepUntil?: number;
};
