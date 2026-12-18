import { appendTrace } from "./protocol-event";
import {
  beginRoutedTask,
  dropWaitingRequest,
  waitingRequest,
} from "./task-memory";
import { askModel } from "./observed-model";
import { observe, hasAnswerText } from "./observe";
import { consentFor, forgetNeed, needOfError } from "./account-needs";
import {
  answerStream,
  turnEvents,
  wantsEvents,
  type TurnStream,
} from "./answer-stream";
import { withoutTerms } from "./approval-question";
import { answerQuestion, askAfter, asksAfter, readFirst } from "./chat-answers";
import {
  answerWithState,
  askAboutBrought,
  before,
  freshProposals,
} from "./chat-decisions";
import { companyChoiceState, keepRequest } from "./chat-questions";
import { currentResume, matchesResumeAnswer } from "./chat-resume";
import { checkChatBody } from "./chat-body";
import {
  AccountScopeReduced,
  lostScopesAt,
  scopeLossSignal,
} from "./scope-loss";
import { chooseCompany, typedCommands } from "./chat-companies";
import { outcomeTurn } from "./chat-outcomes";
import { modelReply, type Read } from "./chat-company-model";
import { ChatCapacity } from "./chat-capacity";
import { modelUseFor, taskNavigationIdle } from "./chat-model-policy";
import { demoGuided, demoKey, demoReply } from "./chat-demo";
import { demoExampleAt } from "./demo-examples";
import { askAfterLostAccess, failedTurn } from "./chat-failure";
import { severalTurn } from "./chat-several";
import {
  answerLanguage,
  askedKind,
  dropRequest,
  messageKind,
  recordCompanyTurn,
  companiesNow,
  turnAddressed,
  turnState,
  type HeldTurn,
  type TurnScope,
} from "./chat-turn";
import { newCompaniesUse, type CompaniesUse } from "./companies-tool";
import { answerLabel, type Choice } from "./company-commands";
import {
  companyName,
  companyRef,
  connectionAt,
  connectionNamed,
  newConnection,
  originOf,
} from "./connections";
import { lostAccess } from "./conversation-view";
import type { CompanyEntry, DirectAction } from "./conversations";
import { publicMode, serving } from "./deployment";
import { directState } from "./direct-state";
import { admitFreeTurn, modelProvider, type FreeTurn } from "./free-model";
import { keepLines } from "./inspector-log";
import { companyCatalog, type CatalogCompany } from "./company-catalog";
import {
  hintFor,
  isLanguage,
  languageOf,
  localeOf,
  type Language,
} from "./language";
import {
  READING_ASK,
  readingInput,
  startReading,
  type Reading,
} from "./message-reading";
import { say } from "./lines";
import { conversationEnded, conversationNotFound, overBudget } from "./limits";
import { noteOperationAccounts } from "./operation-store";
import { afterDeclines } from "./decline-tool";
import { keepForgotten, type Forgot } from "./forget-tool";
import { offeredTools } from "./routing";
import { notSaved, RunNotSaved } from "./run-size";
import { acquireRun, createRun, releaseRun, saveRun, type Held } from "./runs";
import {
  connect,
  directConversation,
  type Connection,
  type Operation,
  type Run,
} from "./runtime";
import { shownSkills, shownTasks } from "./shown-tasks";
import { shownOperations } from "./shown-operation";
import { boundHistory, summaryView, wouldSummarize } from "./session-memory";
import { spokenText } from "./spoken";
import { sentencesOf } from "./sentences";
import { pointsAt, type Nameable } from "./company-names";
import {
  accountsIn,
  beginTurn,
  endTurn,
  forgetLostAccount,
  forgetReducedScope,
  noteKind,
  offerChoices,
  recordAsked,
  recordDirect,
  recordOwnTurn,
  shownTranscript,
  turnAccounts,
} from "./transcript";
import { UserFacingError } from "./user-error";
import {
  browserCaller,
  json,
  readJson,
  toResponse,
  type Caller,
  type CookieStore,
  type Reply,
} from "./web";

const capacity = new ChatCapacity();

/** Internal only. The engine still owns local admission, lease and final save. */
type ChannelAdmission =
  | {
      channel: "local" | "buffered-voice";
      admit: LocalAdmission;
    }
  | {
      channel: "startup";
      choose(
        request: Parameters<LocalAdmission>[0],
        catalog: HeldTurn["catalog"],
        run?: Run,
      ): NonNullable<ReturnType<LocalAdmission>> | "addressed" | undefined;
      resume?(
        request: Parameters<LocalAdmission>[0],
        held: Held,
        connection: Connection,
        waited: NonNullable<ReturnType<typeof waitingRequest>>,
      ): NonNullable<ReturnType<LocalAdmission>> | undefined;
    };
export type LocalAdmission = (
  request: import("./chat-body").ChatRequest,
  held: Held | undefined,
) => {
  preserveQuestion: boolean;
  execute(turn: HeldTurn): Promise<Reply>;
} | null;
/** What `reply` tells `chatTurn` besides its answer. */
type Outcome = {
  /** The conversation the turn was in. */
  id?: string;
  /** The transcript entries this turn added, captured under the run lock. */
  entries?: ReturnType<typeof shownTranscript>;
  /** The conversation's language at the end of the turn. */
  language?: Language;
  locale?: string | undefined;
  /** Why the conversation couldn't be saved after the turn, if it wasn't. */
  unsaved?: ReturnType<typeof notSaved>;
  /** A scope loss discovered before the locked turn finished. */
  scopeFailure?: Reply;
  operationState?: Operation["state"];
  dispatchState?: "not_dispatched";
  /** Whether the conversation had a summary the page could show before the turn. */
  summarized?: boolean;
  /**
   * The conversation's summary after the turn, for the page's Inspector:
   * `null` when the turn took away the one there was, and nothing to say
   * when there was none before or after.
   */
  summary?: ReturnType<typeof summaryView> | null;
};
/**
 * One request of the chat: the User's message, or the answer one of the
 * buttons under Iris's own answer carries, or an action on a Direct
 * Conversation. `read` gives its body (`ChatBody`), and is called once
 * the request is let in; `conversation` names the conversation it is in,
 * if any.
 */
export type ChatInput = {
  read: () => Promise<unknown>;
  conversation?: string | undefined;
  /** API turns must stay in the named conversation, even if it disappears. */
  requireConversation?: boolean;
  /** Where the model's answer goes as it is written, for a client that streams it. */
  stream?: TurnStream | undefined;
  /** Transport interruption is not cancellation of an account operation. */
  signal?: AbortSignal | undefined;
  /** Live spoken voice client: ask the model for concise conversational prose. */
  voice?: boolean | undefined;
};
/** The answer, and the conversation it was in (new or the one named). */
export type ChatTurn = Reply & {
  conversation?: string;
  /** The transcript entries this turn added, captured under the run lock. */
  entries?: ReturnType<typeof shownTranscript>;
  /** The conversation's language at the end of the turn. */
  language?: Language;
  locale?: string | undefined;
};
/**
 * A turn of the chat, for any channel. A turn whose conversation couldn't
 * be saved is answered as that and not with its answer: a reload wouldn't
 * show the answer, and a proposal in it couldn't be approved.
 */
export async function chatTurn(
  input: ChatInput,
  caller: Caller,
): Promise<ChatTurn> {
  // Fail closed rather than silently widening an internal Native turn.
  if (
    "nativeDiscovery" in input ||
    "nativeServiceRead" in input ||
    "nativeTaskNavigation" in input ||
    "nativeRead" in input ||
    "nativeReview" in input ||
    "nativeWindow" in input ||
    "nativeAside" in input ||
    "nativePrepare" in input
  )
    return json(
      {
        code: "unsupported_native_turn",
        error: "Use the local experiment entry point.",
      },
      { status: 400 },
    );
  return runChat(input, caller);
}

export async function runChat(
  input: ChatInput,
  caller: Caller,
  capture?: () => ChannelAdmission,
): Promise<ChatTurn> {
  const startTime = performance.now();
  const started: Outcome = {};
  let answer: Reply;
  try {
    answer = await reply(input, caller, started, capture);
    answer = started.scopeFailure ?? answer;
  } catch (error) {
    observe("turn.error", startTime);
    throw error;
  }
  const failed = started.unsaved;
  const status = failed?.status ?? answer.status;
  observe(
    status >= 500
      ? "turn.error"
      : status >= 400
        ? "turn.refused"
        : "turn.success",
    startTime,
  );
  if (!input.stream && status < 400 && hasAnswerText(answer.body))
    observe("first_text.final", startTime);
  // What Iris remembers of the earlier part, for the Inspector to show.
  const remembered =
    started.summary !== undefined &&
    answer.body &&
    typeof answer.body === "object"
      ? { ...answer, body: { ...answer.body, summary: started.summary } }
      : answer;
  return {
    ...(failed
      ? json(
          {
            code: failed.code,
            error: failed.error,
            stage: "save",
            trace: [],
            ...(started.dispatchState
              ? { dispatchState: started.dispatchState }
              : {}),
            ...(started.operationState
              ? { operationState: started.operationState }
              : {}),
          },
          { status: failed.status, headers: { "Cache-Control": "no-store" } },
        )
      : remembered),
    ...(started.id ? { conversation: started.id } : {}),
    ...(!failed && started.entries !== undefined
      ? {
          entries: started.entries,
          language: started.language,
          locale: started.locale,
        }
      : {}),
  };
}
/**
 * `POST /api/chat` as the playground's page speaks it: the conversation
 * in the `X-Poppy-Conversation` header, both ways, so the page can keep
 * its address (docs/chat-continuity.md).
 */
export async function chat(request: Request, cookies: CookieStore) {
  return browserChat(request, cookies, chatTurn);
}

/** Internal channel adapter. The application binds the turn function, never
 * the request, cookies, model or conversation. */
export async function browserChat(
  request: Request,
  cookies: CookieStore,
  execute: typeof chatTurn,
) {
  const input: ChatInput = {
    read: () => readJson(request, 6000),
    conversation: request.headers.get("x-poppy-conversation") ?? undefined,
  };
  const caller = await browserCaller(request, cookies);
  const answer = (turn: ChatTurn) => {
    const response = toResponse(turn);
    if (turn.conversation)
      response.headers.set("X-Poppy-Conversation", turn.conversation);
    return response;
  };
  if (!wantsEvents(request)) return answer(await execute(input, caller));
  // The page shows the model's answer as it is written, and the rest of
  // the turn whole, from the event that ends the stream: `answer`, with
  // the status, headers and body the response would have had.
  return turnEvents(async (send) => {
    const { stream } = answerStream(send);
    let lines = 0;
    const turn = await execute(
      {
        ...input,
        stream: {
          text: stream.text,
          language: stream.language,
          // Iris's own line before the answer, whole, which the page shows
          // as its own words and not as an answer.
          line: (text) =>
            send({
              type: "message.delta",
              message: `own-${++lines}`,
              index: 0,
              text,
              own: true,
            } as { type: string }),
        },
      },
      caller,
    );
    return {
      last: {
        type: "answer",
        status: turn.status,
        headers: {
          ...turn.headers,
          ...(turn.conversation
            ? { "X-Poppy-Conversation": turn.conversation }
            : {}),
        },
        body: turn.body,
      },
      instead: () => answer(turn),
    };
  });
}
/**
 * One turn, from the guards that let it in to the bookkeeping after it:
 * the body is checked (`checkChatBody`), the conversation held, the
 * Company chosen (`chooseCompany`), and the turn asked of it, of several
 * (`severalTurn`), of the demo's rules (`demoReply`) or of the model.
 */
async function reply(
  input: ChatInput,
  caller: Caller,
  started: Outcome,
  capture: (() => ChannelAdmission) | undefined,
): Promise<Reply> {
  if (!serving())
    return json(
      { error: "Chat is disabled on this deployment." },
      { status: 403 },
    );
  if (!caller.authentic)
    return json(
      { error: "Same-origin browser requests required" },
      { status: 403 },
    );
  const release = capacity.acquire(publicMode());
  if (!release)
    return json({ error: "Chat is busy; retry in a minute." }, { status: 429 });
  try {
    return await executeTurn(input, caller, started, capture?.());
  } finally {
    release();
  }
}

async function executeTurn(
  input: ChatInput,
  caller: Caller,
  started: Outcome,
  binding: ChannelAdmission | undefined,
): Promise<Reply> {
  const scope: TurnScope = {
    parts: [],
    stage: "request",
    knewLost: false,
    trace: [],
    did: { changed: false, kept: 0 },
  };
  const { trace } = scope;
  let held: Held | undefined;
  let visitor: string | undefined;
  let free: FreeTurn | undefined;
  let turnTag: symbol | undefined;
  let heldTurn: HeldTurn | undefined;
  try {
    const request = checkChatBody(await input.read(), caller);
    if ("refused" in request) return request.refused;
    const { body, pressed } = request;
    let direct = request.direct;
    visitor = caller.user(true);
    const limited = await overBudget(caller.ip, visitor, "chat");
    if (limited) return limited;
    const named = input.conversation;
    const current = await acquireRun(visitor, named);
    if (current === "busy")
      throw new UserFacingError("Wait for the current response.");
    held = current;
    // One that ended is still on the page that names it: the page is told,
    // and nothing is answered in another conversation under its messages.
    const over = held ? undefined : await conversationEnded(visitor, named);
    if (over) return over;
    // A conversation unknown here continues as a new one, and so does one
    // that isn't connected to the Company the page shows.
    const fresh =
      !held || (body.url !== undefined && !connectionAt(held.run, body.url));
    if (input.requireConversation && fresh) {
      const { status, ...body } = conversationNotFound;
      return json(body, { status, headers: { "Cache-Control": "no-store" } });
    }
    // The Companies of the conversation the turn would be in: the one
    // named, or a new one's, which starts with the Company at `url`.
    const within: Pick<Run, "connections"> =
      held && !fresh
        ? held.run
        : {
            connections:
              body.url === undefined ? [] : [newConnection({}, body.url)],
          };
    const catalog = companyCatalog();
    // What follows is refused before a conversation is started, so a
    // refusal leaves none behind.
    const refuse = (refusal: object) => {
      if (held && !fresh) started.id = held.id;
      return json(refusal, {
        status: 400,
        headers: { "Cache-Control": "no-store" },
      });
    };
    // The experiment never falls through to ordinary routing, consumes a
    // pending question, or gives a model a choice among private Companies.
    // The host binds the channel. Neither a Voice header nor a body field
    // can opt a request into another admission policy.
    const eligible =
      binding?.channel === "local"
        ? caller.localDev && !input.voice
        : binding?.channel === "buffered-voice" &&
          input.voice === true &&
          caller.account?.via === "bearer" &&
          !caller.localDev &&
          input.requireConversation === true;
    // Choose before starting any interpretation. An addressed turn may
    // still need the ordinary connect workflow; never retry a chosen turn.
    const admission =
      binding?.channel === "startup"
        ? caller.localDev &&
          !input.voice &&
          !publicMode() &&
          ((!held && named === undefined) ||
            (held && !fresh && taskNavigationIdle(held.run)))
          ? binding.choose(request, catalog, held?.run)
          : undefined
        : binding?.admit(
            request,
            eligible && !publicMode() && named && !fresh && !input.stream
              ? held
              : undefined,
          );
    let strategy = typeof admission === "string" ? undefined : admission;
    if (strategy === null)
      return refuse({
        code: "unsupported_native_turn",
        error: "Expected an ordinary local text turn without pending work.",
      });
    // The Company the request names has to be one of the conversation's,
    // and so has the Company a button picks.
    const picked =
      pressed && "company" in pressed ? pressed.company : body.company;
    if (picked !== undefined && !connectionAt(within, picked))
      return refuse(connectionNamed(within, picked));
    // So has each Company a button for several picks.
    const outside =
      pressed && "together" in pressed
        ? pressed.together.find((origin) => !connectionAt(within, origin))
        : undefined;
    if (outside !== undefined) return refuse(connectionNamed(within, outside));
    // Check under the lease, before beginTurn consumes the current question.
    // With no question or waiting input, keep the existing no-request reply.
    if (
      held &&
      !fresh &&
      pressed &&
      ("company" in pressed || "together" in pressed) &&
      companyChoiceState(held.run, pressed) === "stale"
    )
      return refuse({
        code: "invalid_answer",
        error:
          "That choice doesn't match the current question. Use the latest options or send a new message.",
      });
    // A button connects a Company of the catalog's and no other: an address
    // is never taken from a request as something to read. One that is
    // connected already is answered so. A button that makes room for one
    // connects the catalog's, or the address the User typed themselves, which
    // Iris asked about and keeps (`Run.removing`).
    // A connect-only button in a stale tab must never accept a newer
    // question that would forward a request to the same Company.
    if (pressed && "connect" in pressed) {
      const open = held && !fresh ? held.run.asking : undefined;
      const offer = open && "connect" in open ? open.connect : undefined;
      if (
        (pressed.offerId ||
          (offer?.offerId &&
            originOf({ url: pressed.connect }) === offer.company)) &&
        (!offer ||
          offer.asked !== "" ||
          offer.company !== pressed.connect ||
          offer.offerId !== pressed.offerId)
      )
        return refuse({
          code: "invalid_answer",
          error:
            "This connection offer is no longer current. Reload the conversation before deciding.",
        });
    }
    const toConnect =
      pressed && "connect" in pressed
        ? pressed.connect
        : pressed && "swap" in pressed
          ? pressed.swap.connect
          : undefined;
    const typedAddress =
      held && !fresh ? held.run.removing?.connect : undefined;
    if (
      toConnect !== undefined &&
      !catalog.some((c) => originOf(c) === originOf({ url: toConnect })) &&
      !connectionAt(within, toConnect) &&
      !(
        pressed &&
        "swap" in pressed &&
        typedAddress !== undefined &&
        originOf({ url: typedAddress }) === originOf({ url: toConnect })
      )
    )
      return refuse({
        code: "invalid_answer",
        error:
          pressed && "swap" in pressed
            ? "That question is no longer open, so nothing was removed or connected. To connect that company, give its address again."
            : "That button is for a company this agent doesn't offer. To connect another company, give its address in a message.",
      });
    // An obsolete Continue is not the next answer to the current question.
    // Check under the lock, before starting a turn or consuming anything.
    if (pressed && "resume" in pressed) {
      const run = held?.run;
      const resumed =
        !fresh && run && matchesResumeAnswer(run.asking, pressed)
          ? currentResume(run, run.asking)
          : undefined;
      if (!resumed) {
        if (held) started.id = held.id;
        started.entries = [];
        started.language = languageOf(run);
        started.locale = localeOf(run);
        const connection = run && connectionAt(run, pressed.resume);
        const text = say(started.language, "nothingToResume", {
          name: connection ? companyName(connection) : undefined,
        });
        return json(
          {
            text,
            spoken: spokenText(text, started.language, started.locale),
            mode: "own",
            language: started.language,
            trace: [],
          },
          { headers: { "Cache-Control": "no-store" } },
        );
      }
      if (
        !strategy &&
        binding?.channel === "startup" &&
        binding.resume &&
        caller.localDev &&
        !input.voice &&
        !publicMode() &&
        held
      ) {
        const waited = waitingRequest(held.run, resumed.connection);
        if (waited?.taskId)
          strategy = binding.resume(request, held, resumed.connection, waited);
      }
    }
    // A conversation with no Company yet is for a page that can show one
    // and let the User choose its Companies. A page that shows one
    // Company names it, as it always had to.
    if (fresh && body.url === undefined && body.companies !== true)
      throw new UserFacingError(
        "Enter a Company URL and a message of at most 2000 characters.",
      );
    if (fresh) {
      if (held) await releaseRun(visitor, held).catch(() => {});
      held = await createRun(visitor, body.url);
    }
    if (!held) throw new Error("No conversation for the turn");
    started.id = held.id;
    const run = (scope.run = held.run);
    const grant = scopeLossSignal(run);
    started.summarized = !!summaryView(run);
    turnTag = beginTurn(run);
    // The request's hint (the page's language or the device's locale), for
    // Iris's lines while the conversation has no language of its own: kept
    // as its own field, so a reload says them as this turn did, and never
    // told to the reading as the language of the User's words.
    hintFor(run, body.language);
    // What the User said: their words, or the label of the button they
    // pressed, which the page showed as their line. The label is worked
    // out again here: nothing a button sends is ever taken as words.
    const message = pressed
      ? answerLabel(run, pressed, catalog)
      : request.written;
    if (!pressed) run.title ??= message.trim().slice(0, 80);
    // The agent's own question, open until this message, which may answer
    // it; and what the conversation held before, for the question after.
    const open = run.asking;
    if (!strategy?.preserveQuestion) delete run.asking;
    scope.before = before(run);
    let provider = request.provider;
    let modelConfig: HeldTurn["modelConfig"] = request.modelConfig;
    let freeRefused = false;
    // Admission follows the cheap pre-flight guards and never charges an action-only turn.
    if (provider === "free") {
      const modelUse = modelUseFor(request, run, open);
      if (modelUse === "scripted-example") {
        provider = "demo";
      } else if (modelUse === "model" || modelUse === "decision-continuation") {
        const admitted = await admitFreeTurn(
          caller,
          visitor,
          request.turnstile,
          Date.now(),
          languageOf(run),
          // A turn that summarizes first makes two calls of the model.
          wouldSummarize(run, message),
        );
        if ("notice" in admitted) {
          provider = "demo";
          // A decision's button needs no model: it is made all the same, and
          // only the message that waited for it goes unasked, said so after
          // the decision (`notAskedFree`). Any other turn says why first.
          if (modelUse === "decision-continuation") freeRefused = true;
          else scope.did.before = admitted.notice;
        } else {
          free = admitted;
          modelConfig = { ...modelConfig, workersAi: admitted.workersAi };
        }
      }
    }
    // The User's typed words, read once by the selected model, past the
    // free model's checks: their language, the answer to Iris's question,
    // a command, an outcome, a thanks (`message-reading.ts`). Never for a
    // button, a Direct Conversation or demo mode. Started here and not
    // waited for here: routing can overlap it. Company discovery waits
    // when the reading can tell us to answer locally.
    // A demo example's button sends the example's own words, which are
    // the demo's, not the User's: never read.
    const reads =
      !strategy &&
      !direct &&
      !pressed &&
      !request.example &&
      provider !== "demo";
    const reading = reads
      ? readTyped(
          request.written,
          run,
          open,
          catalog,
          { provider, modelConfig },
          // Only a page that shows several Companies can show another.
          body.companies === true,
          admission === "addressed",
        )
      : undefined;
    const turn: HeldTurn = {
      scope,
      conversation: run,
      id: held.id,
      approval: { visitor, held },
      noDecisions: !!strategy || body.noDecisions === true,
      catalog,
      provider,
      modelConfig,
      message,
      // The User's own words, typed: never a button's label.
      ...(pressed || direct ? {} : { written: request.written }),
      ...(reading ? { outcomesListed: reading.listed } : {}),
      ...(typeof admission === "string" ? { localReading: admission } : {}),
      open,
      asked: message,
      typed: undefined,
      also: [],
      stream: strategy ? undefined : input.stream,
      voice: input.voice,
      ...((binding?.channel === "buffered-voice" ||
        binding?.channel === "local") &&
      input.signal
        ? { modelSignal: input.signal }
        : {}),
      ...(freeRefused ? { freeRefused: true as const } : {}),
    };
    heldTurn = turn;
    // What the turn's sentences are said in: the agent's own lines in the
    // conversation's language, the answer in its own. With a reading, once
    // it has come, which is before any of them.
    const languages = () =>
      input.stream?.language?.(
        languageOf(run),
        answerLanguage(turn),
        localeOf(run),
      );
    // What the User's message is, for each line of theirs the turn keeps:
    // a button's answer, or typed words, a request until the reading says.
    noteKind(run, pressed ? "answer" : "request");
    // Keep lease, failure handling and save in this envelope. Native has
    // no ordinary reader, question handler, router or action workflow.
    if (strategy) {
      turn.modelSignal?.throwIfAborted();
      input.stream?.language?.(languageOf(run), undefined, localeOf(run));
      return await strategy.execute(turn);
    }
    if (reading) {
      let taken: Promise<Reading | null> | undefined;
      turn.read = () =>
        (taken ??= reading.answer.then(async (read) => {
          // The conversation's language, for the agent's own lines, once
          // the reading names one of the four; any other, or none, keeps
          // the one before. In a conversation with no language yet, a
          // reading that came too late to decide anything is waited for
          // a little longer for its language alone
          // (`READING_ASK.languageWait`, `readTyped`): every line of the
          // agent's is said after this. Once it has one, never longer.
          const language = read ? read.language : await reading.language;
          if (language && language !== "other") run.language = language;
          turn.reading = read;
          noteKind(run, messageKind(turn));
          languages();
          return read;
        }));
    } else languages();
    // What the turn shows of its Company's own words, and what the model
    // does about the conversation's Companies this turn.
    const shown: CompanyEntry[] = [];
    const use = newCompaniesUse();
    // The User's answer to that question, read before any model or rule
    // of the demo sees the message.
    const answered = await answerQuestion(turn, request, open, caller);
    if (answered && "reply" in answered) {
      // Iris asking its question again, or asking again whether to look
      // at another Company too, keeps what waits for the answer.
      if (!turn.askedAgain) {
        if (!(run.asking && "together" in run.asking)) dropRequest(run);
        delete run.removing;
      }
      return answered.reply;
    }
    if (answered) {
      // "Yes" to a Company's invitation: the User's own §8.10 action.
      dropRequest(run);
      delete run.removing;
      direct = answered.direct;
      scope.connection = answered.connection;
    } else {
      const chosen = await chooseCompany(turn, request);
      if (chosen) return chosen;
    }
    let connection = scope.connection;
    if (!connection) throw new Error("No connection for the turn");
    // Demo mode runs the plan of the example the message is, at this
    // Company, and reads nothing else of it: any other message is
    // answered with the examples to try, and nothing is sent.
    const example =
      turn.provider === "demo" && !direct
        ? demoExampleAt(turn.asked, demoKey(turn, connection))
        : undefined;
    if (turn.provider === "demo" && !direct && (!example || turn.also.length))
      return demoGuided(turn);
    // The turn's Company, ready for the request. Task waits are replaced
    // only once the request's final participant group is known.
    const begin = (at: Connection) => {
      if (direct) dropWaitingRequest(run, at);
      forgetNeed(at);
      // What "try again" asks again, should the turn fail. A User's words
      // to a Company in a Direct Conversation are theirs to send again.
      if (!direct) scope.retry = { asked: turn.asked, company: originOf(at) };
      scope.knewLost = !!at.accountUnavailable;
      scope.proposals = new Set(Object.values(at.operations ?? {}));
    };
    begin(connection);
    // Local answers and commands can finish the turn or change its target.
    const first = await readFirst(turn);
    if (first) return first;
    if (turn.commands) {
      const commanded = await typedCommands(turn);
      if (commanded) return commanded;
      if (scope.connection && scope.connection !== connection) {
        connection = scope.connection;
        delete scope.fallback;
        turn.also = [];
        begin(connection);
      }
    }
    // A question about how one change of the conversation ended: answered
    // from the agent's record, by its code, with no model or Company asked.
    if (!direct) {
      const told = await outcomeTurn(turn);
      if (told) return told;
    }
    grant.throwIfAborted();
    if (turn.also.length && !direct)
      return await severalTurn(turn, [...turn.also, connection], connection);
    if (!direct) beginRoutedTask(run, turn.asked, [originOf(connection)]);
    // Each tool is this Company's only while the request was asked of it.
    scope.stage = "pap";
    const tools = await connect(
      connection,
      trace,
      shown,
      turnAddressed(turn, [connection], () => use.used),
    );
    grant.throwIfAborted();
    connection.offered = offeredTools(tools);
    run.calls++;
    // Which Company the answer and each piece of Company content came from.
    const from = companyRef(run, originOf(connection));
    if (direct) return await directReply(turn, connection, direct, shown);
    // A model's answer keeps what each tool it called answered.
    const {
      text: written,
      raw,
      read,
      forgot,
      called,
      choices,
    }: {
      text: string;
      raw: unknown;
      read?: Read;
      forgot?: Forgot;
      called?: ReadonlySet<string>;
      choices?: Choice[];
    } = example
      ? await demoReply(connection, tools, example)
      : await modelReply(
          turn,
          connection,
          tools,
          caller,
          use,
          body.companies === true ? "companies" : "single",
          // A question of Iris's was open when the message came, though
          // the message went on past it: its words were for it first.
          !!open,
        );
    grant.throwIfAborted();
    // What the model would have declined: declined only in place of new
    // terms this turn brought for the same change, else asked about.
    const withdraw = await afterDeclines(turn, caller, use.lines);
    grant.throwIfAborted();
    // One question after the answer: new terms this turn brought are it.
    // A question Iris's own tools would have asked besides (a sign-out, a
    // removal, which Company) is left unasked, and nothing of it stays
    // open for the User's next words to answer: they can ask for it again.
    if (
      use.question &&
      turn.provider !== "demo" &&
      freshProposals(run, scope.before!).length
    ) {
      delete use.question;
      delete run.removing;
      delete run.asking;
    }
    // Iris's offer of a Company the model would have connected is asked
    // only when nothing else is: a question about the Companies, new
    // terms, terms to withdraw, a sign-in or an invitation comes first,
    // and the offer can come in a later turn. Asked, it is the turn's one
    // offer: in place of the model's words when they add nothing to it
    // (`offerAlone`), else as those words' choice, never a second
    // question after them.
    const asksFirst =
      !!use.offer &&
      (!!use.question ||
        asksAfter(turn, scope.before!, [{ connection }], withdraw));
    const replaced =
      !!use.offer &&
      !asksFirst &&
      offerAlone(use, called ?? new Set(), written);
    // When another question comes first, the model's own words about the
    // offer go with it: the button that answers them isn't there.
    const modelText = replaced
      ? use.offer!.text
      : use.offer && asksFirst && !use.streamed
        ? withoutOffer(written, use.offer.company)
        : written;
    const exact =
      raw !== undefined ? JSON.stringify(raw).slice(0, 20000) : undefined;
    // The agent's question about the proposals this turn brought says
    // their terms exactly, with their cards: a model's answer doesn't say
    // them again. What else it said stays, in its words.
    const brought =
      turn.provider === "demo" || use.question
        ? []
        : freshProposals(run, scope.before!);
    // The state of what waits, from the agent's record, after an answer
    // that read its terms; and the model's copy of a turn that proposed.
    const { text, told } = answerWithState(
      brought.length
        ? withoutTerms(modelText, brought, languageOf(run)) ||
            say(languageOf(run), "changeReady")
        : modelText,
      read ?? [],
      brought,
      languageOf(run),
    );
    // An answer about the conversation's Companies and nothing else: the
    // model connected or removed one with Iris's tool, or forgot what came
    // before, and asked this Company nothing. It is Iris's own, as the
    // typed request's is, and carries no Company's label.
    const own =
      (!!use.used || !!forgot?.done) && raw === undefined && !shown.length;
    // Said in the language the answer is in, and kept with it.
    const spokenIn = answerLanguage(turn);
    const spoken = spokenText(text, spokenIn, localeOf(run));
    // The model's context gets the two turns. The page's transcript also
    // keeps what this turn shows, to show it again after a reload.
    if (own)
      recordOwnTurn(run, connection, turn.asked, text, {
        context: scope.context,
        typed: turn.typed,
        spokenIn: spokenIn ?? null,
      });
    else
      recordCompanyTurn(turn, connection, text, {
        company: shown,
        trace,
        demo: turn.provider === "demo",
        data: exact,
        context: scope.context,
        typed: turn.typed,
        told,
        spokenIn: spokenIn ?? null,
      });
    // The examples the demo's answer offers next, kept with it for a reload.
    if (choices?.length) offerChoices(run, text, choices);
    boundHistory(run);
    // The model forgot what came before at the User's word: this turn too.
    if (forgot) keepForgotten(turn, forgot);
    // What waits for the User now, asked in the agent's own words: the
    // removal the model asked for comes first, as the typed one would.
    const asked = use.question;
    if (asked) recordAsked(run, asked.about, asked.accounts ?? [], asked);
    const question = asked
      ? { text: asked.text, spoken: asked.spoken, choices: asked.choices }
      : askAfter(turn, scope.before!, [{ connection }], withdraw);
    // The offer, when nothing else asks: its open question, and its button
    // with the answer, for a reload and `/api/v1` as for the page.
    const offer = !question ? use.offer : undefined;
    if (offer) {
      run.asking = { connect: offer.asking };
      offerChoices(run, text, offer.choices);
    }
    // The turn ended with an answer though the access went during it: what
    // the page showed with the account goes all the same, this turn too.
    const lost = lostAccess(run, connection, scope.knewLost);
    return json(
      {
        text,
        spoken,
        // The conversation's language, for the page's own lines in it.
        language: languageOf(run),
        ...(question ? { question } : {}),
        ...(offer ? { choices: offer.choices } : {}),
        // Offered while the demo's answer is the last thing said.
        ...(choices?.length && !question ? { choices } : {}),
        ...(exact !== undefined ? { data: exact } : {}),
        trace,
        // A Company the model connected has its own lines, under its name.
        ...(use.lines.length
          ? {
              traces: [
                ...use.lines.map(({ company, line }) => ({
                  from: companyRef(run, company),
                  trace: [line],
                })),
                { from, trace },
              ],
            }
          : {}),
        // Iris's own answer is from no Company (`own`); any other is the
        // turn's Company's: the answer came from there, and the state that
        // follows is that Company's.
        ...(own ? { mode: "own" } : { mode: turn.provider, from }),
        // Iris's own line from before it asked the Company, to show first.
        ...(scope.did.before ? { before: scope.did.before } : {}),
        ...turnState(connection, run),
        company: shown.map((entry) => ({ ...entry, from })),
        ...companiesNow(turn),
        ...lost,
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    if (scope.run && scopeLossSignal(scope.run).aborted)
      return (started.scopeFailure = scopeFailure());
    if (heldTurn?.modelSignal?.aborted && error === heldTurn.modelSignal.reason)
      return json(
        {
          code: "turn_interrupted",
          error:
            binding?.channel === "buffered-voice"
              ? "The voice turn was interrupted."
              : "The turn was interrupted.",
        },
        { status: 409 },
      );
    if (error instanceof RunNotSaved) started.unsaved = notSaved(error);
    // "Try again", typed next, asks the same request again.
    if (scope.run && scope.retry && scope.retry !== "fresh_only") {
      scope.run.asking = { retry: scope.retry };
      // A refusal the User can fix at the Company, such as a sign-in it
      // no longer takes, ends the turn: the request waits all the same,
      // and once the User has signed in again the agent asks to go on.
      const at = scope.failure?.connection ?? scope.connection;
      const need = at ? needOfError(at, error) : undefined;
      const consent = at && need ? consentFor(at, need) : undefined;
      if (at && consent)
        keepRequest(
          scope.run,
          at,
          scope.retry.asked,
          consent,
          false,
          heldTurn ? askedKind(heldTurn) : "request",
        );
    }
    // Proposals the turn brought before it failed are shown and asked
    // about all the same: none waits that the User hasn't seen.
    const brought =
      heldTurn && scope.before
        ? askAboutBrought(heldTurn, scope.before)
        : undefined;
    // A sign-in the Company no longer takes: the agent asks to sign in
    // again, as it asks for any other need, and the request waits.
    const asked =
      heldTurn && !brought ? askAfterLostAccess(heldTurn, error) : undefined;
    if (asked) return asked;
    const failed = failedTurn(error, scope);
    return brought && failed.body && typeof failed.body === "object"
      ? {
          ...failed,
          body: {
            ...failed.body,
            question: brought,
            proposals: brought.proposals,
            // For the cards: the turn's Company's proposals as they are.
            operations: shownOperations(scope.connection, scope.run),
          },
        }
      : failed;
  } finally {
    // The reading has come before the conversation is kept: its language
    // is the conversation's from this turn on. It never fails.
    if (heldTurn?.read) await heldTurn.read();
    const { run, connection, parts, context, proposals, did, knewLost } = scope;
    // Whose accounts what the turn did could hold: in a turn with several
    // Companies, what it read at any of them.
    const accounts =
      run && connection
        ? parts.length
          ? turnAccounts(
              run,
              parts.map((part) => part.connection),
              context,
            )
          : accountsIn(run, connection, context)
        : [];
    // A proposal this turn left can hold what a model read with another
    // Company's account, as the turn's answer can: it is listed with the
    // same accounts, and goes when one of them is reset.
    if (run && connection && proposals)
      noteOperationAccounts(connection, proposals, accounts);
    for (const part of parts)
      noteOperationAccounts(part.connection, part.proposals, accounts);
    // The lines stay with the conversation, for a reload and History, each
    // with the Company it was written for.
    if (run && connection) {
      const newLines: string[] = [];
      appendTrace(newLines, trace, did.kept);
      keepLines(
        run,
        connection,
        newLines,
        Date.now(),
        !!connection.accountToken,
        accounts,
      );
    }
    for (const part of parts)
      if (run)
        keepLines(
          run,
          part.connection,
          part.trace,
          Date.now(),
          !!part.connection.accountToken,
          accounts,
        );
    // However the turn ended: an error of another kind can follow the
    // request in which the Company refused the sign-in. After the lines
    // are kept, so those written with the account go with the rest.
    if (run && connection) forgetLostAccount(run, connection, knewLost);
    for (const part of parts)
      if (run && part.connection !== connection)
        forgetLostAccount(run, part.connection, part.knewLost);
    if (run && scopeLossSignal(run).aborted) {
      // Account attribution above can identify tool effects created while the
      // loss was being observed. Invalidate those too, retaining reconciliation.
      for (const at of lostScopesAt(run)) forgetReducedScope(run, at);
      started.scopeFailure ??= scopeFailure();
    }
    if (run && turnTag) {
      started.entries = endTurn(run, turnTag);
      started.language = languageOf(run);
      started.locale = localeOf(run);
      const summary = summaryView(run);
      if (summary) started.summary = summary;
      else if (started.summarized) started.summary = null;
    }
    if (held && visitor)
      await saveRun(visitor, held).catch((error: unknown) => {
        started.unsaved = notSaved(error, heldTurn?.approval?.operationState);
      });
    if (started.unsaved && heldTurn?.approval) {
      if (heldTurn.approval.operationState)
        started.operationState = heldTurn.approval.operationState;
      if (heldTurn.approval.dispatchState === "not_dispatched")
        started.dispatchState = "not_dispatched";
    }
    // What the free model cost, however the turn ended.
    if (free) await free.settle().catch(() => {});
  }
}

function scopeFailure() {
  return json(
    { code: "account_scope_reduced", error: new AccountScopeReduced().message },
    { status: 409, headers: { "Cache-Control": "no-store" } },
  );
}

/**
 * The reading of the User's typed message by the turn's model, with the
 * agent's own data about the conversation and nothing else
 * (`message-reading.ts`), started now: its answer, `null` when none came
 * in time, and whether it lists a change whose outcome it could name.
 */
function readTyped(
  written: string,
  run: Run,
  open: Run["asking"],
  catalog: readonly CatalogCompany[],
  model: Pick<HeldTurn, "provider" | "modelConfig">,
  /** The catalog's other Companies are listed, to connect. */
  offered: boolean,
  addressedStartup: boolean,
) {
  const { input, ids, options, companies } = readingInput(
    run,
    open,
    catalog,
    Date.now(),
    offered,
  );
  if (addressedStartup) input.identify_target = true;
  // A late reading's language is waited for only while the conversation
  // has none of its own: once it has one, a reading that doesn't come in
  // its time leaves it as it is, and the turn waits no longer than that.
  const languageWait = isLanguage(run.language)
    ? READING_ASK.timeout
    : READING_ASK.languageWait;
  const { reading, language } = startReading(
    (question, abortSignal) =>
      askModel(modelProvider(model.provider), question, model.modelConfig, {
        maxOutputTokens: READING_ASK.maxOutputTokens,
        reasoning: READING_ASK.reasoning,
        abortSignal,
      }),
    written,
    input,
    ids,
    options,
    { timeout: READING_ASK.timeout, languageWait },
    companies,
  );
  return { answer: reading, language, listed: ids.size > 0 };
}

/**
 * §8.10: the User's own action on a Direct Conversation, not the model's.
 * Their words go to the Company as written; Iris adds only a line about
 * what happened.
 */
async function directReply(
  turn: HeldTurn,
  connection: Connection,
  direct: DirectAction,
  shown: CompanyEntry[],
) {
  const { scope, conversation: run, message } = turn;
  const { trace } = scope;
  const companyName = connection.company!.document.organization.name;
  const from = companyRef(run, originOf(connection));
  const result = (await directConversation(
    connection,
    direct,
    direct === "say" || direct === "start" ? message : undefined,
    trace,
    shown,
  )) as { note?: string; error?: string };
  const language = languageOf(run);
  const name = { name: companyName };
  const text =
    result.note ??
    {
      accept: say(language, "directOpen", name),
      start: say(language, "directOpen", name),
      say: "",
      decline: say(language, "directDeclined", name),
      close: say(language, "directClosed", name),
    }[direct];
  // Their words are kept for the page, never for the model. They count
  // as sent only when the Company answered and Iris has nothing to say
  // about it: an error, or a note such as "this message wasn't sent",
  // may mean they never reached the Company.
  recordDirect(
    run,
    connection,
    companyName,
    direct,
    message,
    text,
    !result.error && !result.note,
    // What the page shows this turn, to show it again after a reload.
    { company: shown, trace },
  );
  boundHistory(run);
  const lost = lostAccess(run, connection, scope.knewLost);
  return json(
    {
      text,
      ...(text ? { spoken: spokenText(text, language, localeOf(run)) } : {}),
      trace,
      sessionId: connection.sessionId,
      mode: "direct",
      // The Company the User is talking with, whose state this is.
      from,
      signedIn: !!connection.accountToken && !connection.accountUnavailable,
      scopes: connection.scopes,
      operations: shownOperations(connection, run),
      company: shown.map((entry) => ({ ...entry, from })),
      excludedTasks: shownTasks(connection),
      skills: shownSkills(connection),
      ...directState(connection),
      ...lost,
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}

/**
 * The sentences of the model's words that are about the Company offered:
 * those that say its name, as the catalog gives it (in full, or by the
 * words it begins with). A word for its kind ("restaurant") or one word of
 * its name ("noodle") is no mention: an answer about a restaurant budget
 * isn't about Lantern Noodle Bar.
 */
const aboutOffer = (sentence: string, company: Nameable) =>
  pointsAt(sentence, company);

/** The model's sentences, each with its space, and the words in it. */
const sentencesIn = (written: string) =>
  sentencesOf(written).filter((s) => s.trim());

/**
 * Whether the model's words add nothing to Iris's offer, so the offer can
 * take their place: the refused connection was all the model did (no
 * other tool, no other change to the Companies), none of its words were
 * streamed before the offer, and each of its sentences is about the
 * Company offered (`aboutOffer`). An answer from memory, a question about
 * something else, or anything more keeps its words, and the offer is
 * their choice.
 */
function offerAlone(
  use: CompaniesUse,
  called: ReadonlySet<string>,
  written: string,
) {
  const offer = use.offer;
  if (!offer || use.acted || use.streamed) return false;
  if ([...called].some((name) => name !== "connect_company")) return false;
  const sentences = sentencesIn(written);
  return sentences.every((sentence) => aboutOffer(sentence, offer.company));
}

/**
 * The model's words without its sentences about the Company offered, by
 * the same reading as `offerAlone`; all of them when nothing else is left.
 */
function withoutOffer(written: string, company: Nameable) {
  const kept = sentencesIn(written)
    .filter((sentence) => !aboutOffer(sentence, company))
    .join("")
    .trim();
  return kept || written;
}
