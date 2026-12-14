import type { Held } from "./runs";
import type { Connection, Operation, Run } from "./runtime";
import type { Caller, Reply } from "./web";

/** What the page asks of the account route. */
export type Action = {
  action: string;
  /**
   * The Company the action is for, by origin. A conversation with one
   * Company may leave it out; with several it has to be there.
   */
  company?: unknown;
  access?: unknown;
  id?: string;
  revision?: string;
  /**
   * `approve`, `not_applied`: present when the request is on the User's
   * standing instruction, for an agent approval (§5) or for the line about
   * terms it leaves to the User. Its value is the page's copy and is never
   * trusted: the server reads the instruction set for the account signed
   * in here from its own store (`standing-instruction-store.ts`).
   *
   * `instruction`: the limit to set for the account signed in here, which
   * also confirms one that is off, or null to remove it.
   */
  instruction?: unknown;
  /** `not_applied`: the hour's limit the page says holds the terms back. */
  allowance?: unknown;
  /** `fdx`, `espi`: Use FDX or Use ESPI on or off. */
  enabled?: unknown;
  /** `fdx_statement`: which statement of which shared account. */
  accountId?: unknown;
  statementId?: unknown;
  /**
   * `signin`, in answer to the agent's question about it: what the User
   * typed, or `true` for the question's button (`account-sign-in.ts`).
   */
  said?: unknown;
  /**
   * `approve`: `typed` when the User approved in their own words in the
   * chat, which the approval then says (`input_type`); a button otherwise.
   */
  input?: unknown;
  /**
   * `settle`: what the User found out about an approval whose outcome was
   * unknown, by checking with the Company (Operations v3 §7): `done` or
   * `not_done`. Their own statement; the agent never infers it.
   */
  outcome?: unknown;
};

/** Only a live run holder can dispatch an approval. */
export type ApprovalDispatch = {
  visitor: string;
  held: Held;
  operationState?: Operation["state"];
  /** Monotone for the entire turn, including multi-Company decisions. */
  dispatchState?: "not_dispatched" | "attempted";
};

/**
 * One account action, let in by the route's guard (`account.ts`): its
 * conversation, held, and the connection to the Company it is for.
 */
export type AccountRequest = {
  run: Run;
  connection: Connection;
  caller: Caller;
  body: Action;
  /**
   * The lines this request writes for the Inspector. The answer carries
   * them, and they are kept with the conversation as lines of the account
   * that was signed in when the request began.
   */
  trace: string[];
  /** Lines of one answer, kept as well. */
  said: (...lines: string[]) => string[];
  /**
   * A line the page writes itself, because no answer can carry it: kept
   * in the same words, and never answered, or the page would list it twice.
   */
  written: string[];
  /**
   * Iris already knew that the Company no longer takes the sign-in. An
   * action in which it learns that drops what it showed with the account.
   */
  knewLost: boolean;
  /**
   * The other Companies whose accounts could be in the proposal the
   * action is about: its lines are kept as holding them too.
   */
  others: readonly string[];
  /**
   * An approval went to the Company: a failure with no answer may mean it
   * was performed.
   */
  operationRequested?: Operation;
  approval?: ApprovalDispatch;
};

/** What one action does, once the route's guard let it in. */
export type AccountHandler = (request: AccountRequest) => Promise<Reply>;
