/**
 * The agent's channel-neutral API: conversations, messages in and out,
 * proposals and their decisions, sign-in, and the events that come later.
 * A channel (the playground's /api/v1, later an MCP server, a messaging
 * bot or a mobile app) calls these with a `Caller`, which says who the
 * user is, and gets typed results back. The playground's page keeps its
 * own wire contract (`chat`, `account`); these speak in plainer terms over
 * the same turns, so both see the same conversations.
 *
 * `openapi.ts` describes these as HTTP (`api-http.ts`).
 */
import { accountAction, accountReading } from "./account";
import type { ModelChoiceInput } from "./api-contract/index.ts";
import type { TurnStream } from "./answer-stream";
import { chatTurn } from "./chat";
import type { Answer, Choice } from "./company-commands";
import type { AgentStep } from "./agent-steps";
import { connectCompany } from "./connecting";
import { originOf, type CompanyRef } from "./connections";
import type { ConnectionView, FormerView } from "./conversation-view";
import { allowedLocalOrigins, publicMode, serving } from "./deployment";
import { conversationNotFound, overBudget } from "./limits";
import { spokenProposal } from "./approval-question";
import { hideLinkSecrets } from "./link-display";
import { spokenText } from "./spoken";
import { isLanguage, languageOf, localeOf, type Language } from "./language";
import { notSaved, RunNotSaved } from "./run-size";
import type { PendingItem } from "./pending";
import { pendingFor } from "./pending-runs";
import {
  ConversationLimit,
  ConversationReadConflict,
  conversationLimit,
  conversationReadConflict,
  createRun,
  discardRun,
  readConversation as storedConversation,
  releaseRun,
  saveRun,
} from "./runs";
import { isOperationState } from "./run-types";
import type { Operation, Run } from "./runtime";
import { summaryView } from "./session-memory";
import { shownOperationStatus, type ShownOperation } from "./shown-operation";
import {
  standingInstructionsView,
  type InstructionView,
} from "./standing-instruction-store";
import type { Instruction } from "./standing-instructions";
import type { Caller, Reply } from "./web";
import { PapDiscoveryError } from "@poppy-lab/pap-core";

export type { Answer, Choice, CompanyRef, PendingItem };

/** What went wrong, in words a channel can show the User as they are. */
export type ApiError = {
  status: number;
  code?: string;
  error: string;
  operationState?: Operation["state"];
  dispatchState?: "not_dispatched";
  retryAfter?: string;
};
export type Result<T> = { ok: true; value: T } | ({ ok: false } & ApiError);

/** One of the conversation's Companies, and where the User stands there. */
export type CompanyState = CompanyRef & {
  url: string;
  signedIn: boolean;
  /** The permissions granted there, as the Company names them. */
  scopes?: string;
  /** A sign-in is under way there: started, and not back within five minutes. */
  signingIn: boolean;
  /** Goes up with each completed sign-in there. */
  consentVersion: number;
  /** The Company no longer takes the sign-in: sign in again. */
  accessLost: boolean;
  /** §8.10: the User is talking with the Company directly, or is asked to. */
  direct: { open: boolean; invitation: string | null };
};

/**
 * A proposal a Company holds for the User's approval (Operations v3), with
 * its exact terms. Nothing is performed until the User approves it.
 */
export type Proposal = {
  id: string;
  company: CompanyRef;
  revision: string;
  /** The Company's own words: show them as the Company's, never as the agent's. */
  summary?: string;
  terms: Record<string, unknown>;
  /**
   * The Company's own names for fields of `terms`, by key, as it
   * publishes them (`term-labels.ts`): what to label each with. Company
   * content, shown as text. A field without one is labelled from its key.
   */
  labels?: Record<string, string>;
  state: Operation["state"];
  expiresAt: string;
  /** Stored operation change time, in milliseconds; not an execution time. */
  changedAt?: number;
  /** Evidence not available for action (for example, from a removed connection). */
  informational?: true;
  /** A decision requires the card, even when Voice recognizes these terms. */
  tapOnly?: true;
  /** How it ended, in the Company's words or the agent's. */
  result?: string;
  /**
   * Who approved it, once it was performed (or the User said it was
   * done): the User, or the agent on the User's standing instruction,
   * with the instruction's words (`rule`) and the approval's reference.
   */
  approvedBy?: {
    approver: "user" | "agent";
    rule?: string;
    reference?: string;
  };
  /**
   * Who declined it, when it wasn't the User: the agent, after the
   * User's own words in the chat no longer wanted these terms. Absent
   * when the User declined it themselves.
   */
  declinedBy?: { decider: "agent" };
  /**
   * The User's own word on an approval whose outcome was unknown, once
   * they checked with the Company (`settle`): `done` (it is `succeeded`)
   * or `not_done` (it is `expired`, and that approval is never sent
   * again). The Company didn't confirm it.
   */
  userSaid?: { outcome: "done" | "not_done"; at: number };
  /**
   * What it is, said aloud in the agent's words, from its terms: the
   * Company, what it wants and how much. Never the Company's summary.
   */
  spoken: string;
};

/** Something said in the conversation. */
export type AgentMessage = {
  /**
   * In a turn's answer streamed with `Accept: text/event-stream`, on each
   * of the agent's messages: the ID its `message.delta` events named.
   */
  id?: string;
  /**
   * `user`: the User's words (or the label of the choice they pressed).
   * `agent`: the agent's answer; with `company`, to a turn with that
   * Company, and without, in its own voice about the conversation.
   * `company`: a Company's own content (its agent's reply, a note), shown
   * as the Company's words.
   */
  from: "user" | "agent" | "company";
  text: string;
  /**
   * The agent's words in a form to read aloud: one or two short
   * sentences, with no markdown or identifier and amounts as they are
   * said. Made by fixed rules from the same words or facts, never by a
   * model. Only on the agent's messages: a Company's are its own.
   */
  spoken?: string;
  /** The Company it came from or the turn was with. */
  company?: CompanyRef;
  /** A turn with several Companies: each, in the order the task used them. */
  using?: CompanyRef[];
  /** For a Company's content: who there wrote it. */
  author?: string;
  /** Said in a Direct Conversation (§8.10), between the User and the Company. */
  direct?: boolean;
  /**
   * Quick replies: send one's `answer` to `answerChoice`, never its label
   * as words. The User can also answer in words, with `sendMessage`. A
   * `signin` answer starts the sign-in, and the turn's result says what
   * to open (`TurnResult.signIn`).
   */
  choices?: Choice[];
  /**
   * The agent goes on by itself with the request this message names, a
   * read the User asked for before signing in: send this answer with
   * `answerChoice` as soon as the message is shown, without waiting for
   * the User. It is one of `choices`, for a client that can't.
   */
  goOn?: Answer;
  /** The addresses in the text, with any token or signature in them hidden. */
  links?: string[];
  /** What the agent did for this answer. */
  steps?: Array<Omit<AgentStep, "event">>;
  /** The Companies' exact answers behind the text, as JSON. */
  data?: string;
  /**
   * The proposals that arrived with this message, at the revision they
   * came with: a client that shows a proposal as a card shows it after
   * this message, and leaves it there once it is decided. Find each in
   * `ConversationState.proposals` by its Company and ID.
   */
  proposals?: ProposalRef[];
};

/** One proposal at one Company, at the exact revision a question named. */
export type ProposalRef = {
  company: string;
  proposal: string;
  revision: string;
};

/** A conversation as a channel shows it. */
export type ConversationState = {
  id: string;
  /** Running; otherwise ended and read-only until `keptUntil`. */
  active: boolean;
  keptUntil?: number;
  companies: CompanyState[];
  /** Companies removed from it, whose words it still shows. */
  removed: CompanyRef[];
  messages: AgentMessage[];
  /** Every Company's proposals, waiting or ended. */
  proposals: Proposal[];
  /**
   * What the agent remembers of the conversation's earlier part, once it
   * no longer sends those messages to the model word for word: a summary
   * the conversation's model wrote from the User's words and the agent's
   * answers (`session-memory.ts`). Absent until there is one. It may be
   * incomplete and never says whether a change was made: `proposals` do.
   * `through`: how many of the User's requests it was written from (fewer
   * than came before when turns had to go without a summary); `at`: when
   * it was last written. "Forget what came before",
   * typed, clears it.
   */
  summary?: { text: string; through: number; at: number };
};

/** What a message or an answer did. */
export type TurnResult = {
  conversation: string;
  /** What this turn added, the User's line first. */
  messages: AgentMessage[];
  /**
   * The conversation took back what it showed before this turn (a
   * Company stopped taking the sign-in, or a Company was removed): show
   * `state.messages` in place of what is on screen.
   */
  replaced: boolean;
  state: ConversationState;
  /**
   * The User said yes to a sign-in, typed or with its `signin` choice:
   * the same as `startSignIn` gives. For an app's API session, `url` is
   * the one-time link to open in its browser sheet, with `expiresAt` and
   * `endUrl`; for a browser, the Company's own page. `signin.completed`
   * follows on the events.
   */
  signIn?: {
    company: string;
    access: "read" | "write";
    url: string;
    expiresAt?: number;
    endUrl?: string;
  };
};

/**
 * The model a turn is asked of; demo mode when none is given. `free` is
 * the deployment's own small model (`free-model.ts`), which takes no key
 * but a Turnstile token for each turn; without a good one, or past its
 * limits, the turn runs in demo mode and says why.
 */
export type ModelChoice = ModelChoiceInput;

// ---- Mapping ---------------------------------------------------------------

type PageEntry = {
  role: "user" | "assistant" | "company";
  content: string;
  from?: CompanyRef;
  using?: CompanyRef[];
  author?: string;
  direct?: true;
  choices?: Choice[];
  steps?: AgentStep[];
  data?: string;
  spoken?: string;
  /** The language a model's answer is said in (`TranscriptEntry.spokenIn`). */
  spokenIn?: Language | null;
  proposals?: ProposalRef[];
  goOn?: { auto?: true };
};
const LINK = /https?:\/\/[^\s<>"')\]]+/gi;
/**
 * The kept entries a channel shows as messages. A Company's entry with no
 * words and no data is only the page's note of an event of the Company's
 * (it asked to talk with the User, it asked for a sign-in): what that
 * means is the agent's own message, its question and `companies`, never
 * an empty message of the Company's.
 */
const messagesOf = (
  entries: PageEntry[],
  language: Language,
  locale?: string,
) =>
  entries
    .filter(
      (entry) =>
        entry.role !== "company" || !!entry.content.trim() || !!entry.data,
    )
    .map((entry) => messageOf(entry, language, locale));
/** A kept entry of the page's, as a message any channel can show. */
export function messageOf(
  entry: PageEntry,
  language: Language = "en",
  locale?: string,
): AgentMessage {
  const links = [...entry.content.matchAll(LINK)].map((m) =>
    hideLinkSecrets(m[0]),
  );
  const goOn = entry.goOn?.auto
    ? entry.choices?.find((c) => "resume" in c.answer)?.answer
    : undefined;
  return {
    from:
      entry.role === "assistant"
        ? "agent"
        : entry.role === "company"
          ? "company"
          : "user",
    text: entry.content,
    // The agent's own words only: a Company's are never rewritten.
    ...(entry.role === "assistant"
      ? {
          spoken:
            entry.spoken ??
            spokenText(
              entry.content,
              entry.spokenIn === null
                ? undefined
                : isLanguage(entry.spokenIn)
                  ? entry.spokenIn
                  : language,
              locale,
            ),
        }
      : {}),
    ...(entry.from ? { company: entry.from } : {}),
    ...(entry.using?.length ? { using: entry.using } : {}),
    ...(entry.author ? { author: entry.author } : {}),
    ...(entry.direct ? { direct: true } : {}),
    ...(entry.choices?.length ? { choices: entry.choices } : {}),
    ...(goOn ? { goOn } : {}),
    ...(links.length ? { links } : {}),
    ...(entry.steps?.length
      ? {
          steps: entry.steps.map(
            ({ text, how, access, state, company, args }) => ({
              text,
              how,
              access,
              state,
              ...(company === undefined ? {} : { company }),
              ...(args === undefined ? {} : { args }),
            }),
          ),
        }
      : {}),
    ...(entry.data ? { data: entry.data } : {}),
    ...(entry.proposals?.length
      ? {
          proposals: entry.proposals.map(({ company, proposal, revision }) => ({
            company,
            proposal,
            revision,
          })),
        }
      : {}),
  };
}
const proposalOf = (
  company: CompanyRef,
  op: ShownOperation,
  language: Language = "en",
  informational?: true,
): Proposal => ({
  id: op.operation_id,
  company,
  revision: op.revision,
  ...(op.summary ? { summary: op.summary } : {}),
  terms: op.terms ?? {},
  ...(op.labels ? { labels: op.labels } : {}),
  state: op.state,
  expiresAt: op.expires_at,
  ...(op.changed !== undefined ? { changedAt: op.changed } : {}),
  ...(informational ? { informational } : {}),
  ...(op.tapOnly ? { tapOnly: true as const } : {}),
  ...(op.result?.summary ? { result: op.result.summary } : {}),
  ...(op.approvedBy ? { approvedBy: op.approvedBy } : {}),
  ...(op.declinedBy ? { declinedBy: op.declinedBy } : {}),
  ...(op.userSaid ? { userSaid: op.userSaid } : {}),
  spoken: informational
    ? language === "es"
      ? `Estado de una operación en ${company.name}.`
      : `Status of an operation at ${company.name}.`
    : spokenProposal(op, company.name, language),
});
/**
 * A sign-in waiting for its callback there, and only that. The page's
 * `authPending` also counts a turn under way, which isn't a sign-in.
 */
const waitingSignIn = (run: Run, origin: string) => {
  const auth = run.connections.find((c) => originOf(c) === origin)?.auth;
  return !!auth && auth.expires > Date.now();
};
const companyOf = (c: ConnectionView, run?: Run): CompanyState => ({
  origin: c.origin,
  name: c.name,
  url: c.url ?? "",
  signedIn: c.signedIn,
  ...(c.scopes ? { scopes: c.scopes } : {}),
  signingIn: run ? waitingSignIn(run, c.origin) : c.authPending,
  consentVersion: c.consentVersion,
  accessLost: !!c.recovery,
  direct: {
    open: !!c.directConversation?.direct,
    invitation: c.directConversation?.invitation ?? null,
  },
});
type View = {
  missing: boolean;
  readOnly: boolean;
  keptUntil?: number;
  connections: ConnectionView[];
  former: FormerView[];
  history: PageEntry[];
};
/** The reload's answer (`readAccount`) as a channel shows it. */
export function stateOf(id: string, view: View, run?: Run): ConversationState {
  const language = languageOf(run);
  const summary = run && summaryView(run);
  return {
    id,
    active: !view.readOnly,
    ...(view.keptUntil ? { keptUntil: view.keptUntil } : {}),
    companies: view.connections.map((c) => companyOf(c, run)),
    removed: view.former.map(({ origin, name }) => ({ origin, name })),
    messages: messagesOf(view.history, language, localeOf(run)),
    proposals: [
      ...view.connections.flatMap((c) =>
        c.operations.map((op) =>
          proposalOf({ origin: c.origin, name: c.name }, op, language),
        ),
      ),
      ...view.former.flatMap((f) =>
        f.operations.map((op) =>
          proposalOf({ origin: f.origin, name: f.name }, op, language, true),
        ),
      ),
    ],
    ...(summary ? { summary } : {}),
  };
}

const failure = (reply: Reply): { ok: false } & ApiError => {
  const body = (reply.body ?? {}) as {
    code?: unknown;
    error?: unknown;
    operationState?: unknown;
    dispatchState?: unknown;
  };
  const retryAfter = reply.headers["Retry-After"];
  return {
    ok: false,
    status: reply.status,
    ...(body.dispatchState === "not_dispatched"
      ? { dispatchState: body.dispatchState }
      : {}),
    ...(isOperationState(body.operationState)
      ? { operationState: body.operationState }
      : {}),
    ...(retryAfter ? { retryAfter } : {}),
    ...(typeof body.code === "string" ? { code: body.code } : {}),
    error:
      typeof body.error === "string"
        ? body.error
        : "The request failed. Try again in a moment.",
  };
};
const refused = (
  status: number,
  code: string,
  error: string,
): { ok: false } & ApiError => ({ ok: false, status, code, error });
const NOT_FOUND = { ok: false, ...conversationNotFound } as const;

// ---- Conversations ---------------------------------------------------------

/** The conversation as it is now. */
export async function getConversation(
  caller: Caller,
  id: string,
): Promise<Result<ConversationState>> {
  const read = await readState(caller, id);
  return read.ok ? { ok: true, value: read.value.state } : read;
}
/** `getConversation`, and the language the conversation goes on in. */
async function readState(
  caller: Caller,
  id: string,
): Promise<Result<{ state: ConversationState; language: Language }>> {
  const { reply, run } = await accountReading(id, caller);
  if (reply.status !== 200) return failure(reply);
  const view = reply.body as View;
  if (view.missing) return NOT_FOUND;
  return {
    ok: true,
    value: { state: stateOf(id, view, run), language: languageOf(run) },
  };
}

/**
 * A new conversation, with no Company or with the one at `company`, which
 * is discovered and connected signed out, as the page's first card does.
 */
export async function startConversation(
  caller: Caller,
  input: { company?: string } = {},
): Promise<Result<ConversationState>> {
  if (!serving())
    return refused(
      403,
      "disabled",
      "The agent is disabled on this deployment.",
    );
  if (!caller.authentic)
    return refused(403, "forbidden", "Same-origin requests required.");
  if (
    input.company !== undefined &&
    (typeof input.company !== "string" ||
      !input.company.trim() ||
      input.company.length > 2048)
  )
    return refused(400, "invalid_request", "Enter a valid Company URL.");
  const user = caller.user(true);
  const limited = await overBudget(caller.ip, user, "discover");
  if (limited) return failure(limited);
  let held: Awaited<ReturnType<typeof createRun>>;
  try {
    held = await createRun(user);
  } catch (error) {
    if (!(error instanceof ConversationLimit || error instanceof RunNotSaved))
      throw error;
    const {
      status,
      code,
      error: words,
    } = error instanceof ConversationLimit
      ? conversationLimit
      : notSaved(error);
    return refused(status, code, words);
  }
  if (input.company !== undefined) {
    // A start whose Company can't be connected leaves no conversation.
    const discard = () =>
      discardRun(user, held).catch(() =>
        releaseRun(user, held).catch(() => {}),
      );
    let added: Awaited<ReturnType<typeof connectCompany>>;
    try {
      added = await connectCompany(held.run, input.company, [
        ...allowedLocalOrigins(),
      ]);
    } catch (error) {
      await discard();
      return refused(
        422,
        "discovery_failed",
        error instanceof PapDiscoveryError
          ? error.message
          : "Discovery failed safely.",
      );
    }
    if ("code" in added) {
      await discard();
      return refused(409, added.code, added.error);
    }
  }
  try {
    await saveRun(user, held);
  } catch (error) {
    const { status, code, error: words } = notSaved(error);
    return refused(status, code, words);
  }
  return getConversation(caller, held.id);
}

/** Read the targeted conversation without mistaking contention for absence. */
async function findConversation(
  caller: Caller,
  id: string,
): Promise<Result<{ user: string; run: Run }>> {
  const user = caller.user();
  if (!user) return NOT_FOUND;
  try {
    const run = await storedConversation(user, id);
    return run ? { ok: true, value: { user, run } } : NOT_FOUND;
  } catch (error) {
    if (error instanceof ConversationReadConflict)
      return { ok: false, ...conversationReadConflict };
    throw error;
  }
}

/** A turn of the chat, in the plainer terms: what it added, and the state. */
async function turn(
  caller: Caller,
  id: string,
  body: Record<string, unknown>,
  options: TurnOptions = {},
  messageInput?: {
    text: string;
    noDecisions?: true;
    company?: string;
    model?: ModelChoice;
    language?: string;
  },
): Promise<Result<TurnResult>> {
  const found = await findConversation(caller, id);
  if (!found.ok) return found;
  let done: Awaited<ReturnType<typeof chatTurn>> | undefined;
  if (
    messageInput &&
    options.voice === true &&
    process.env.NODE_ENV === "development" &&
    !publicMode()
  ) {
    const { canUseLocalVoiceNative, localVoiceNativeTurn } =
      await import("./local-native-voice");
    if (
      canUseLocalVoiceNative(caller, found.value.run, messageInput, options)
    ) {
      done = await localVoiceNativeTurn(
        caller,
        id,
        found.value.run,
        messageInput,
        options,
      );
    }
  }
  done ??= await chatTurn(
    {
      read: async () => ({ ...body, companies: true }),
      conversation: id,
      requireConversation: true,
      stream: options.stream,
      voice: options.voice,
      signal: options.signal,
    },
    caller,
  );
  if (done.status !== 200) return failure(done);
  const state = await getConversation(caller, id);
  if (!state.ok) return state;
  const doneBody = done.body && typeof done.body === "object" ? done.body : {};
  const replaced = "history" in doneBody;
  const started = signInOf(doneBody);
  const language = done.language ?? "en";
  const messages =
    done.entries !== undefined
      ? messagesOf(done.entries, language, done.locale)
      : state.value.messages;
  return {
    ok: true,
    value: {
      conversation: state.value.id,
      messages,
      replaced,
      state: state.value,
      ...(started ? { signIn: started } : {}),
    },
  };
}

/** The sign-in a turn's answer started, as `TurnResult.signIn` gives it. */
function signInOf(body: object): TurnResult["signIn"] {
  const started = "signIn" in body ? body.signIn : undefined;
  if (!started || typeof started !== "object") return undefined;
  const { company, access, url, expiresAt, endUrl } = started as Record<
    string,
    unknown
  >;
  return typeof company === "string" &&
    (access === "read" || access === "write") &&
    typeof url === "string"
    ? {
        company,
        access,
        url,
        ...(typeof expiresAt === "number" ? { expiresAt } : {}),
        ...(typeof endUrl === "string" ? { endUrl } : {}),
      }
    : undefined;
}
const model = (choice: ModelChoice | undefined) => ({
  provider: choice?.provider ?? "demo",
  ...(choice?.apiKey !== undefined ? { apiKey: choice.apiKey } : {}),
  ...(choice?.model !== undefined ? { model: choice.model } : {}),
  ...(choice?.turnstile !== undefined ? { turnstile: choice.turnstile } : {}),
});

/**
 * How a channel takes a turn's answer besides its result: `stream` is
 * given the model's answer as it is written (`answer-stream.ts`).
 */
export type TurnOptions = {
  signal?: AbortSignal | undefined;
  stream?: TurnStream | undefined;
  voice?: boolean | undefined;
};

/**
 * The User's message. `company` is the Company the User chose for it, by
 * origin; without it the agent works out which, or asks.
 */
export async function sendMessage(
  caller: Caller,
  id: string,
  input: {
    text: string;
    /** Restricts a message that must not be taken as the User's decision. */
    noDecisions?: true;
    company?: string;
    model?: ModelChoice;
    /** The app's language or the device's locale: a hint (`languageHint`). */
    language?: string;
  },
  options: TurnOptions = {},
): Promise<Result<TurnResult>> {
  if (typeof input.text !== "string")
    return refused(400, "invalid_request", "Send the message as text.");
  return turn(
    caller,
    id,
    {
      message: input.text,
      ...(input.noDecisions === true ? { noDecisions: true } : {}),
      ...(input.company !== undefined ? { company: input.company } : {}),
      ...model(input.model),
      ...(input.language !== undefined ? { language: input.language } : {}),
    },
    options,
    input,
  );
}

/** The answer a choice carries, in place of a message: never its label. */
export async function answerChoice(
  caller: Caller,
  id: string,
  input: { answer: Answer; model?: ModelChoice; language?: string },
  options: TurnOptions = {},
): Promise<Result<TurnResult>> {
  return turn(
    caller,
    id,
    {
      answer: input.answer,
      ...model(input.model),
      ...(input.language !== undefined ? { language: input.language } : {}),
    },
    options,
  );
}

/**
 * Everything that waits for the user in their running conversations: a
 * proposal to approve or decline, a sign-in to finish or do again, a
 * question the agent asked. For a client's inbox; each item names its
 * conversation, to open it there.
 */
export async function listPending(
  caller: Caller,
): Promise<Result<{ items: PendingItem[] }>> {
  if (!serving())
    return refused(
      403,
      "disabled",
      "The agent is disabled on this deployment.",
    );
  const user = caller.user();
  try {
    return { ok: true, value: { items: user ? await pendingFor(user) : [] } };
  } catch (error) {
    if (error instanceof ConversationReadConflict)
      return { ok: false, ...conversationReadConflict };
    throw error;
  }
}

// ---- Proposals and sign-in -------------------------------------------------

async function act(
  caller: Caller,
  id: string,
  body: Record<string, unknown>,
): Promise<Result<Record<string, unknown>>> {
  const found = await findConversation(caller, id);
  if (!found.ok) return found;
  const done = await accountAction(
    { read: async () => body, conversation: id, requireConversation: true },
    caller,
  );
  if (done.status !== 200) return failure(done);
  return { ok: true, value: done.body as Record<string, unknown> };
}

/** A decision on a proposal, and on an approval of it whose outcome is unknown. */
export type Decision = "approve" | "decline" | "retry" | "settle";
const DECISIONS: readonly Decision[] = [
  "approve",
  "decline",
  "retry",
  "settle",
];

/**
 * The User's decision on a proposal, found by its Company and its ID. An
 * approval covers exactly `revision`; the Company performs it at most
 * once. A decline stays here: nothing is sent to the Company.
 *
 * An approval whose outcome is unknown (`uncertain`) is neither approved
 * anew nor declined: `retry` resends that same approval, and `settle`
 * records what the User found at the Company (`outcome`), sending nothing.
 * Both go through the handler the page's own buttons use, with its checks.
 */
export async function decideProposal(
  caller: Caller,
  id: string,
  input: {
    proposal: string;
    company: string;
    revision: string;
    decision: Decision;
    /** With `settle` only: whether the User found the change done. */
    outcome?: "done" | "not_done" | undefined;
  },
): Promise<
  Result<{
    proposal: Proposal;
    state: ConversationState;
    code?: "agent_approval_declined";
  }>
> {
  if (!DECISIONS.includes(input.decision))
    return refused(
      400,
      "invalid_request",
      "Decide approve, decline, retry or settle.",
    );
  const settling = input.decision === "settle";
  if (
    settling !== (input.outcome !== undefined) ||
    (settling && input.outcome !== "done" && input.outcome !== "not_done")
  )
    return refused(
      400,
      "invalid_request",
      "outcome must be done or not_done, with the decision settle only.",
    );
  const done = await act(caller, id, {
    action: input.decision,
    company: input.company,
    id: input.proposal,
    revision: input.revision,
    ...(settling ? { outcome: input.outcome } : {}),
  });
  if (!done.ok) return done;
  const read = await readState(caller, id);
  if (!read.ok) return read;
  const { state } = read.value;
  const op = done.value.operation as ShownOperation;
  const origin = originOf({ url: input.company });
  const proposal = state.proposals.find(
    (p) =>
      p.company.origin === origin &&
      p.id === op.operation_id &&
      p.revision === op.revision &&
      !p.informational,
  );
  // Another request may have revoked disclosure after the decision saved.
  // The completed handler's old card is not authority to disclose it.
  if (proposal)
    return {
      ok: true,
      value: {
        proposal,
        state,
        ...(done.value.code === "agent_approval_declined" &&
        proposal.state === "proposed"
          ? { code: "agent_approval_declined" }
          : {}),
      },
    };
  // A privacy reset or retention may take back the card after the decision
  // was saved. Acknowledge only its status, with no receipt-bearing words.
  const company = [...state.companies, ...state.removed].find(
    (c) => c.origin === origin,
  );
  return {
    ok: true,
    value: {
      proposal: proposalOf(
        { origin, name: company?.name ?? origin },
        shownOperationStatus(op),
        read.value.language,
        true,
      ),
      state,
    },
  };
}

/**
 * Starts a sign-in at one of the conversation's Companies (§4.2): the
 * User opens `url`, the Company's own consent page, and the agent never
 * sees a password. `signin.completed` follows on the events once it
 * comes back. `write` asks for change permission too.
 */
export async function startSignIn(
  caller: Caller,
  id: string,
  input: { company: string; access?: "read" | "write" },
): Promise<Result<{ url: string }>> {
  const done = await act(caller, id, {
    action: "signin",
    company: input.company,
    access: input.access ?? "read",
  });
  if (!done.ok) return done;
  return { ok: true, value: { url: String(done.value.url) } };
}

// ---- Standing instructions -------------------------------------------------

/**
 * The User's standing instructions at the conversation's Companies, each
 * with whether it applies to the sign-in there now. An instruction applies
 * only to the Company account it was set for: after a sign-in that isn't
 * shown to be that account, it is off until the User confirms it again
 * (`putStandingInstruction`).
 */
export async function getStandingInstructions(
  caller: Caller,
  id: string,
): Promise<Result<{ instructions: InstructionView[] }>> {
  if (!serving())
    return refused(
      403,
      "disabled",
      "The agent is disabled on this deployment.",
    );
  const found = await findConversation(caller, id);
  if (!found.ok) return found;
  const { user, run } = found.value;
  return {
    ok: true,
    value: { instructions: await standingInstructionsView(user, run) },
  };
}

/**
 * Sets the User's standing instruction at one of the conversation's
 * Companies, for the account signed in there now, or removes it (null).
 * Setting the same limit again confirms an instruction that is off.
 */
export async function putStandingInstruction(
  caller: Caller,
  id: string,
  input: { company: string; instruction: Instruction | null },
): Promise<Result<{ instructions: InstructionView[] }>> {
  const done = await act(caller, id, {
    action: "instruction",
    company: input.company,
    instruction: input.instruction,
  });
  if (!done.ok) return done;
  return {
    ok: true,
    value: { instructions: done.value.instructions as InstructionView[] },
  };
}
