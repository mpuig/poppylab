import type { ApprovalDispatch } from "./account-request";
import { accountUnavailableNotice } from "./account-recovery";
import type { Addressed } from "./addressed";
import type { ProposalRef } from "./approval-question";
import type { TurnStream } from "./answer-stream";
import type { Before } from "./chat-decisions";
import type { Asking } from "./chat-questions";
import type { Choice, Performed, Removing } from "./company-commands";
import { namePool } from "./connect-command";
import { originOf } from "./connections";
import { companiesView } from "./conversation-view";
import { directState } from "./direct-state";
import type { FreeTurn } from "./free-model";
import { nameable, type CatalogCompany } from "./company-catalog";
import { languageNote, languageOf, localeOf, type Language } from "./language";
import { asksNothing, readLanguage, type Reading } from "./message-reading";
import type { Connection, Operation, Run, Turn } from "./runtime";
import type { Part } from "./several";
import { shownSkills, shownTasks } from "./shown-tasks";
import { shownOperations } from "./shown-operation";
import { spokenText } from "./spoken";
import { rememberedTasks } from "./task-memory";
import { readContinuingTopic } from "./task-routing-context";
import {
  offerChoices,
  recordTurn,
  type Shown,
  type ReadKind,
  type TranscriptEntry,
} from "./transcript";
import { json, type Reply } from "./web";

/**
 * What a chat turn knows as it goes. Its parts write here, and its error
 * answer (`failedTurn`) and the bookkeeping after it read it, however the
 * turn ended.
 */
export type TurnScope = {
  run?: Run;
  /**
   * The Company this turn is for (`turnConnection`). None for a turn Iris
   * answers by itself: nothing is then sent to any Company.
   */
  connection?: Connection | undefined;
  /**
   * The turn went to `connection` for no reason in the request: it is the
   * conversation's only Company, or the last turn's (`Routed.fallback`).
   * Otherwise it was chosen for this request, by the User, the model's
   * choice, a name in it or a scripted example (`addressed.ts`).
   */
  fallback?: boolean;
  /**
   * A turn the task needs several Companies for (`several.ts`): one part
   * for each, the one `connection` names among them, each with what the
   * turn did there. None for a turn with one Company.
   */
  parts: Part[];
  /**
   * The Company a call of such a turn failed at, with its error, so the
   * answer names that Company and not the one the turn ended at.
   */
  failure?: { connection: Connection; error: unknown };
  stage: string;
  /**
   * Iris already knew, before this turn, that the Company no longer takes
   * the sign-in. A turn in which it learns that drops what it showed with
   * the account (`forgetLostAccount`).
   */
  knewLost: boolean;
  /**
   * The proposals the turn's Company had when the turn began: the ones it
   * leaves besides are this turn's (`noteOperationAccounts`).
   */
  proposals?: Set<Operation>;
  /**
   * What Iris did this turn. A turn that fails answers with it too, so the
   * Inspector lists the request the Company refused. Every answer of a run
   * carries it, and the run keeps it.
   */
  trace: string[];
  /** The turns a model was sent this turn; the demo's rules are sent none. */
  context?: Turn[];
  /**
   * What the User's words did to the conversation's Companies before the
   * turn was asked of one ("connect with Lantern and show me the menu"):
   * Iris's line about it, whether the Companies changed, what the
   * conversation still shows after a removal, and how many of the trace's
   * lines are kept with the conversation already. Every answer carries
   * these, a failed turn's too.
   */
  did: {
    before?: string;
    changed: boolean;
    left?: Performed["left"];
    kept: number;
  };
  /**
   * The proposals and invitations the conversation had before the turn:
   * the agent asks about what is new once it answers (`askAfter`).
   */
  before?: Before;
  /** The request "try again" asks again if the turn fails, and where. */
  /** A scoped turn can offer sign-in but never re-enter ordinary routing. */
  retry?: "fresh_only" | { asked: string; company?: string };
};

/**
 * Conversational voice style note, added when a voice client sends
 * `Poppy-Voice: 1`. Inspired by real-time voice agent prompts: crisp,
 * warm, natural spoken replies without markdown or long lists.
 */
export const VOICE_STYLE_NOTE = [
  "Voice style note: this is a live spoken voice conversation (audio is synthesized aloud).",
  "Keep replies warm, natural, and concise: usually 1 to 2 short spoken sentences, never a long paragraph or bullet list.",
  "Use natural conversational openings when they fit (for example in Spanish: 'Claro', 'Vale', 'A ver', 'Perfecto', 'Entiendo'; in English: 'Sure', 'Got it', 'Makes sense'), varying them instead of repeating the same one.",
  "Expect minor speech-to-text transcription mistakes and interruptions; infer the user's intent gracefully and ask at most one short follow-up question when needed.",
  "Write plain spoken prose with no markdown, asterisks, or raw URLs, while staying completely accurate on facts, amounts, and approvals.",
].join(" ");

/** A turn once it holds its conversation: what it was asked, and how. */
export type HeldTurn = {
  scope: TurnScope;
  conversation: Run;
  approval?: ApprovalDispatch;
  noDecisions?: boolean;
  /** The conversation's ID, once the turn holds it. */
  id?: string;
  catalog: readonly CatalogCompany[];
  /** `demo`, `free` (the deployment's own model) or the User's provider. */
  voice?: boolean | undefined;
  provider: string;
  modelConfig: {
    apiKey: string | undefined;
    model: string | undefined;
    /** The free model's binding, for a turn `admitFreeTurn` let in. */
    workersAi?: FreeTurn["workersAi"];
  };
  /**
   * What the User said: their words, or the label of the button they
   * pressed, which the page showed as their line.
   */
  message: string;
  /**
   * What the User typed this turn, as they typed it: none for a button,
   * whose label is never the User's words. Only these words can ask Iris
   * to forget (`forget-tool.ts`).
   */
  written?: string;
  /**
   * The reading of what the User typed this turn (`message-reading.ts`),
   * once it has come (`read`): `null` when it was asked and gave no
   * answer, and none when it wasn't asked (a button, a Direct
   * Conversation, demo mode, or a message the agent's code answers with
   * no model on the free model).
   */
  reading?: Reading | null;
  /**
   * Waits for the reading, which runs while the turn goes on, and takes
   * it in once: the conversation's language, the stream's languages and
   * `reading`. Awaited only where the reading decides something; none when
   * no reading was asked.
   */
  read?: () => Promise<Reading | null | undefined>;
  /**
   * The turn has its Company, and reads the agent's own commands in the
   * User's words once that Company's discovery has started
   * (`typedCommands`), so the two overlap.
   */
  commands?: true;
  /**
   * Starts the discovery and Session of the conversation's only Company
   * while the routing question is asked (`chat.ts`): nothing of the
   * User's request goes with them.
   */
  prepare?: (at: Connection) => void;
  /** Whether the reading lists a change whose outcome it could name. */
  outcomesListed?: boolean;
  /** The question of Iris's that was open when the message came. */
  open?: Asking | undefined;
  /**
   * What the reading decides before anything is asked of a Company
   * (`readFirst`): Iris forgets at once, or acknowledges, or nothing.
   */
  first?: Promise<Reply | undefined>;
  /**
   * The request this turn answers, and what the User typed when that is
   * something else: a Company's name in answer to Iris's question, or
   * nothing more (`null`), when the request is the rest of a message the
   * page already shows.
   */
  readonly asked: string;
  readonly typed: string | null | undefined;
  /**
   * The other Companies the turn's task needs, before `connection`, in
   * the order it uses them.
   */
  also: Connection[];
  /** The exact ordered participants of an accepted login continuation. */
  resumeCompanies?: readonly string[];
  /** Typed words replaced a login continuation rather than answering it. */
  correctedLogin?: true;
  /**
   * Iris asked whether to connect this Company, one of the catalog's, and go
   * on with the request that waited (`Asking`'s `connect`): the User said
   * yes, by the button or in their words.
   */
  offer?: { company: string; name: string; asked: string };
  /**
   * The Companies the User chose in answer to Iris asking whether to look
   * at another one too (`Asking`'s `together`), the turn's own last.
   */
  together?: string[];
  /**
   * The Company the User chose in their words, as the reading found it,
   * in answer to Iris asking which one the request that waits is for
   * (`Asking`'s `which_company`): as that Company's button does.
   */
  picked?: string;
  /**
   * The User's answer in their words, as the reading found it, to Iris
   * asking whether to remove Companies (`Run.removing`): as the button.
   */
  removal?: { remove: string[] } | { keep: string[] };
  /**
   * Proposals the User's words approved while asking for more besides:
   * nothing is approved, the rest is asked, and they are asked about
   * again after its answer (`askAfter`).
   */
  reask?: ProposalRef[];
  /**
   * A proposal the User's words declined while asking for more besides,
   * when the words alone can't decline it (no question of Iris's asked
   * about it, or it was one of several): nothing is declined, the rest is
   * asked, and Iris asks once whether to decline it after its answer
   * (`askAfter`).
   */
  redecline?: ProposalRef;
  /**
   * Iris asked its open question again: it stays open, and the request
   * or removal it waits on stays with it.
   */
  askedAgain?: true;
  /**
   * The free model didn't take this turn (its browser check or a limit),
   * which a button's answer needs no model for: a message that waited for
   * the answer goes unasked, and is said so (`notAskedFree`).
   */
  freeRefused?: true;
  /**
   * A sign-out or a removal the User's words picked while asking for more
   * besides: nothing was done, the rest is asked, and this question, as it
   * was shown (`entry`), is asked again after the answer (`askAfter`).
   */
  askLater?: {
    question: { asking: Asking } | { removing: Removing };
    entry: TranscriptEntry;
  };
  /** Where the model's answer goes as it is written, when it is streamed. */
  stream?: TurnStream | undefined;
  /**
   * Terms the model would have declined this turn with no new terms in
   * their place (`decline-tool.ts`), at the revision that waited: declined
   * once new terms for the same change come in the same turn, or else
   * asked about after the answer (`afterDeclines`).
   */
  withdraw?: Array<{ connection: Connection; op: Operation; revision: string }>;
};

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

/** Presentation instructions are the same for each conversation mode. */
export function turnInstructions(
  turn: Pick<HeldTurn, "voice" | "reading">,
  ...notes: (string | undefined)[]
) {
  return [
    ...notes,
    turn.voice ? VOICE_STYLE_NOTE : undefined,
    languageNote(turn.reading?.language),
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** Switch the effective request and its transcript provenance together.
 * Only the original input can have `typed === undefined`: reusing the
 * reading of a choice for the request it unlocks would change task identity.
 * Keep the turn object live for tools prepared before the choice settled. */
export function replaceRequest(
  turn: Mutable<Pick<HeldTurn, "asked" | "typed">>,
  asked: string,
  transcript: { show: string } | "already-shown",
) {
  turn.asked = asked;
  turn.typed = transcript === "already-shown" ? null : transcript.show;
}

/**
 * Keeps a request waiting for the User to say which Company it is for
 * (`Run.waiting`), and whether it is their own typed words (`typed`):
 * only then is it sent to the reading of their next message. Every writer
 * of `Run.waiting` goes through here, so a label or a Company's name never
 * passes for the User's words.
 */
export function holdRequest(
  run: Pick<Run, "waiting" | "waitingTyped">,
  request: string,
  typed: boolean,
) {
  run.waiting = request;
  if (typed) run.waitingTyped = true;
  else delete run.waitingTyped;
}

/** Lets go of the request that waited, and of what was known of it. */
export function dropRequest(run: Pick<Run, "waiting" | "waitingTyped">) {
  delete run.waiting;
  delete run.waitingTyped;
}

/**
 * What the User's message is, by the button they pressed or as the
 * reading found it: an answer to a question, a command, or a request.
 */
export function messageKind(
  turn: Pick<HeldTurn, "written" | "reading" | "correctedLogin">,
): ReadKind {
  if (turn.written === undefined) return "answer";
  if (turn.correctedLogin) return "request";
  const reading = turn.reading;
  if (reading?.answer && "option" in reading.answer) return "answer";
  if (reading?.only_acknowledges) return "answer";
  if (reading?.command) return "command";
  return "request";
}

/**
 * What the turn's request is: the User's message, as `messageKind` reads
 * it, or a request of theirs that waited for it, or the rest of it.
 */
export const askedKind = (
  turn: Pick<
    HeldTurn,
    "written" | "reading" | "asked" | "message" | "correctedLogin"
  >,
): ReadKind => (turn.asked === turn.message ? messageKind(turn) : "request");

/** Whether these words are the User's own, typed this turn. */
export const typedBy = (turn: Pick<HeldTurn, "written">, words: string) =>
  turn.written !== undefined && !!words && turn.written.includes(words);

/**
 * The reading of the User's typed message, once it has come: at once
 * when it came already or none was asked.
 */
export const readingOf = (
  turn: Pick<HeldTurn, "read" | "reading">,
): Promise<Reading | null | undefined> =>
  turn.read ? turn.read() : Promise.resolve(turn.reading);

/** Record the typed request's routing evidence, never a reading of different words. */
export function recordCompanyTurn(
  turn: Pick<
    HeldTurn,
    "written" | "asked" | "typed" | "conversation" | "reading"
  >,
  connection: Connection,
  answer: string,
  shown: Omit<Shown, "continuingTopic"> = {},
) {
  const continuingTopic =
    turn.written === turn.asked && turn.typed === undefined
      ? readContinuingTopic(
          rememberedTasks(turn.conversation).active,
          (shown.turn ?? [connection]).map(originOf),
          turn.asked,
          turn.reading,
        )
      : undefined;
  recordTurn(turn.conversation, connection, turn.asked, answer, {
    ...shown,
    continuingTopic,
  });
}

/**
 * The language the turn's answer is said in (`spokenText`), when it is
 * known: the conversation's for the demo's rules, which write in it, and
 * for a turn no reading was asked for (a button's, whose label is in it);
 * for a model's answer to the User's typed words, the one the reading
 * found. None when the reading found another, or gave no answer: the
 * answer's amounts are then left as written.
 */
export function answerLanguage(
  turn: Pick<HeldTurn, "provider" | "reading" | "conversation">,
): Language | undefined {
  if (turn.provider === "demo" || turn.reading === undefined)
    return languageOf(turn.conversation);
  return readLanguage(turn.reading);
}

/**
 * What the turn was asked, and of whom, for the tools of each Company it
 * uses (`addressed.ts`): `at` are the Companies it was asked of, the one
 * it is for last. A turn that went to its Company only as the fallback
 * chose none of them for the request.
 */
export function turnAddressed(
  turn: HeldTurn,
  at: readonly Connection[],
  aboutCompanies?: () => boolean,
): Addressed {
  const { conversation: run, catalog, scope } = turn;
  // Read when a tool is called, not when the Company's tools are made: a
  // discovery started before the routing question answered is asked of
  // the request and the choice the turn settles on.
  return {
    get asked() {
      return turn.asked;
    },
    companies: () =>
      namePool({
        connected: run.connections.map((c) => nameable(c, catalog)),
        catalog,
      }),
    get chosen() {
      return scope.fallback && at.length < 2 ? [] : at.map(originOf);
    },
    ...(aboutCompanies ? { aboutCompanies } : {}),
  };
}

/**
 * The Company tools a turn offers the model. A message the reading says
 * asks nothing of a Company (a note to keep, a question about the
 * conversation: `asksNothing`) gets only those that only read
 * (`ApiTool.readOnly`), so a question can still be checked: nothing that
 * reports to the Company (`report_unsupported_task`), writes to its
 * agent or proposes a change. Any other message gets them all.
 */
export function companyTools<T extends { readOnly?: boolean | undefined }>(
  turn: Pick<HeldTurn, "reading">,
  tools: Record<string, T>,
): Record<string, T> {
  return asksNothing(turn.reading) ? readOnlyTools(tools) : tools;
}

export function readOnlyTools<T extends { readOnly?: boolean | undefined }>(
  tools: Record<string, T>,
) {
  return Object.fromEntries(
    Object.entries(tools).filter(([, tool]) => tool.readOnly === true),
  );
}

/**
 * One Company's state as a chat answer carries it: its Session, sign-in,
 * proposals, what its Session read (§9.1, §9.4; never for the model) and
 * its Direct Conversation. For a conversation with no Company, none.
 */
export const turnState = (connection: Connection | undefined, run: Run) => ({
  sessionId: connection?.sessionId,
  signedIn: !!connection?.accountToken && !connection.accountUnavailable,
  scopes: connection?.scopes,
  recovery: connection?.accountUnavailable
    ? accountUnavailableNotice
    : undefined,
  operations: shownOperations(connection, run),
  excludedTasks: connection ? shownTasks(connection) : [],
  skills: connection ? shownSkills(connection) : [],
  ...directState(connection ?? {}),
});

/**
 * What an answer says of the conversation's Companies when the User's
 * words changed them: Iris's line about it when the turn went on to a
 * Company, the Companies as they are now, and what the conversation
 * still shows after a removal.
 */
export const companiesNow = (turn: HeldTurn) => ({
  ...(turn.scope.did.changed ? companiesView(turn.conversation) : {}),
  ...turn.scope.did.left,
});

/**
 * An answer of Iris's own, about the conversation and from no Company.
 * The page that shows one Company gets the first one's state with it,
 * as a reload does. Its buttons are kept with it, for a reload.
 */
export function ownAnswer(
  turn: HeldTurn,
  text: string,
  choices: Choice[] = [],
  /** More of what the answer says: what an approval did, say. */
  extra: Record<string, unknown> = {},
) {
  const { conversation, scope } = turn;
  offerChoices(conversation, text, choices);
  return json(
    {
      text,
      // For a voice: made from the same words, by fixed rules.
      spoken: spokenText(
        text,
        languageOf(conversation),
        localeOf(conversation),
      ),
      ...(scope.did.before ? { before: scope.did.before } : {}),
      trace: scope.trace,
      // The agent's own words, under no name of its own: the page reads
      // `"iris"`, what it was before, the same until 31 January 2027.
      mode: "own",
      // The conversation's language, for the page's own lines in it.
      language: languageOf(conversation),
      ...(choices.length ? { choices } : {}),
      ...turnState(conversation.connections[0], conversation),
      company: [],
      ...companiesNow(turn),
      ...extra,
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
