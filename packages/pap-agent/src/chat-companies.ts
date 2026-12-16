import { appendTrace } from "./protocol-event";
import { askModel } from "./observed-model";
import type { ChatRequest } from "./chat-body";
import { ownTurn } from "./chat-own";
import { severalTurn } from "./chat-several";
import { accountCommandOf, readFirst } from "./chat-answers";
import { accountWords } from "./chat-sign-in";
import { userAskedFor } from "./companies-tool";
import {
  dropRequest,
  holdRequest,
  ownAnswer,
  readingOf,
  replaceRequest,
  typedBy,
  type HeldTurn,
} from "./chat-turn";
import { areasOf } from "./company-topics";
import {
  answers,
  choice,
  companiesAt,
  connectFor,
  connectOfferChoice,
  keepCompanies,
  performCommand,
  swapCompanies,
  type Answer,
  type Performed,
} from "./company-commands";
import { namePool, typedAddress, type ConnectCommand } from "./connect-command";
import {
  companyName as nameOf,
  connectionAt,
  MAX_CONNECTIONS,
  MAX_TURN_COMPANIES,
  originOf,
} from "./connections";
import type { Nameable } from "./company-names";
import { asksNothing } from "./message-reading";
import { demoGuided } from "./chat-demo";
import { demoExamplesFor } from "./demo-examples";
import { allowedLocalOrigins } from "./deployment";
import { modelProvider } from "./free-model";
import { catalogKeys, nameable } from "./company-catalog";
import { languageOf } from "./language";
import { say } from "./lines";
import {
  directConnection,
  localTaskRoute,
  ROUTING_ASK,
  turnConnection,
} from "./routing";
import { boundHistory } from "./session-memory";
import { taskControlReply } from "./task-control-reply";
import { changeTask } from "./task-memory";
import { TASK_CANCELLED, TASK_RESUMED } from "./task-routing-context";
import { appendHistory } from "./history-provenance";
import { recordOwn } from "./transcript";
import { json, type Reply } from "./web";

/**
 * Which Company the turn is for, before anything is asked of one: the
 * Direct Conversation the User acts on, the Company a button or their
 * answer to Iris's question names, or the one `turnConnection` works out.
 * The User's own words can connect a Company or remove one first. Sets
 * the turn's connection, what it asks there and the other Companies its
 * task needs; or answers in Iris's own words, sending nothing to any
 * Company.
 */
export async function chooseCompany(
  turn: HeldTurn,
  request: ChatRequest,
): Promise<Reply | undefined> {
  const { scope, conversation: run, catalog, provider, message } = turn;
  const { body, direct, pressed } = request;
  const own = (text: string, choices?: Parameters<typeof ownAnswer>[2]) =>
    ownAnswer(turn, text, choices);
  const hint = turn.resumeCompanies?.at(-1) ?? body.company ?? body.url;
  const hinted = hint === undefined ? undefined : connectionAt(run, hint);
  // What Iris was asked before it asked which Company: this message may
  // say which, and otherwise that request is dropped.
  const waiting = run.waiting;
  dropRequest(run);
  // The removal Iris asked the User to confirm: this message or button
  // may answer it, and otherwise the question is dropped.
  const removing = run.removing;
  delete run.removing;
  if (direct) {
    // §8.10: the User's own words or choice. Never worked out from them.
    const target = directConnection(run, direct, hint);
    if ("code" in target)
      return json(target, {
        status: 400,
        headers: { "Cache-Control": "no-store" },
      });
    scope.connection = target;
    return undefined;
  }
  if (!pressed && !request.example && turn.asked === message) {
    const local = localTaskRoute(run, message);
    if (local) return replyToTaskControl(turn, local);
  }
  // The button for one of the Companies Iris asked about, or the User's
  // words that picked it (`which_company`): the request that waited is
  // asked there. A button of a question that is no longer open has
  // nothing to ask.
  const picked =
    pressed && "company" in pressed ? pressed.company : turn.picked;
  if (picked !== undefined && (!pressed || "company" in pressed)) {
    if (!waiting) {
      const words = say(languageOf(run), "noRequestWaiting");
      recordOwn(run, undefined, message, words, false);
      return own(words);
    }
    scope.connection = connectionAt(run, picked);
    replaceRequest(turn, waiting, { show: message });
    return undefined;
  }
  // The User's answer to Iris asking whether to look at another Company
  // too: the Companies they chose, by a button or a yes or no typed.
  const together =
    pressed && "together" in pressed ? pressed.together : turn.together;
  if (together && waiting) {
    const at = together.flatMap((origin) => connectionAt(run, origin) ?? []);
    if (at.length) {
      scope.connection = at.at(-1)!;
      turn.also = at.slice(0, -1);
      replaceRequest(turn, waiting, { show: message });
      return undefined;
    }
  }
  if (pressed && "together" in pressed) {
    const words = say(languageOf(run), "noRequestWaiting");
    recordOwn(run, undefined, message, words, false);
    return own(words);
  }
  // What the User answers about a removal: a button, by origin, or their
  // words while Iris's question is open, as the reading found them
  // (`chat-answers.ts`, which answered the agent's other questions too).
  const typedAnswerTo = removing && !pressed ? turn.removal : undefined;
  // The question Iris asked was whether to make room for another Company:
  // a yes is that swap, a no keeps the Companies and connects nothing.
  const swapping = removing?.connect;
  const decided:
    | Extract<
        Answer,
        | { connect: string }
        | { remove: string[] }
        | { keep: string[] }
        | { swap: { connect: string; remove?: string | undefined } }
      >
    | undefined =
    pressed &&
    ("connect" in pressed ||
      "remove" in pressed ||
      "keep" in pressed ||
      "swap" in pressed)
      ? pressed
      : typedAnswerTo && "remove" in typedAnswerTo && swapping
        ? { swap: { connect: swapping, remove: typedAnswerTo.remove[0]! } }
        : typedAnswerTo;
  // Typed words Iris answers herself, in the language the reading finds.
  if (!pressed && (typedAnswerTo || waiting || turn.offer))
    await readingOf(turn);
  if (decided && "keep" in decided) {
    const asked = !!removing && answers(removing, decided.keep);
    const done = keepCompanies(
      run,
      decided.keep,
      asked ? removing.rest : undefined,
      asked ? removing.connect : undefined,
      catalog,
    );
    recordOwn(run, done.about, message, done.say, done.told);
    boundHistory(run);
    return own(done.say);
  }
  // Confirmed only when it is the removal Iris asked about. A button
  // of a question that is no longer open asks again when it has to.
  const confirmed =
    !!decided &&
    "remove" in decided &&
    !!removing &&
    !swapping &&
    answers(removing, decided.remove);
  // A button's answer, or the User's answer to Iris's question about a
  // removal, is carried out with the Companies it names.
  const command: ConnectCommand | undefined =
    decided && "swap" in decided
      ? undefined
      : decided
        ? "connect" in decided
          ? {
              verb: "connect",
              sure: true,
              companies: [
                catalog.find(
                  (c) => originOf(c) === originOf({ url: decided.connect }),
                ) ?? { url: decided.connect, name: decided.connect },
              ],
              rest: "",
            }
          : {
              verb: "remove",
              sure: true,
              companies: companiesAt(run, decided.remove),
              rest: (confirmed && removing?.rest) || "",
            }
        : undefined;
  // What Iris did about the Companies, said as its own line. When the
  // message asks for something else as well, the turn carries on with
  // that, and the line is shown first.
  const performed = (done: Performed) => performedFor(turn, done);
  if (turn.offer) {
    // Yes to Iris's question whether a Company is the one meant: one that
    // is connected already is asked the request, or its name.
    const already = connectionAt(run, turn.offer.company);
    if (already) {
      scope.connection = already;
      replaceRequest(turn, turn.offer.asked || nameOf(already), {
        show: message,
      });
      return undefined;
    }
    // Any other is connected as "connect with" it is, and the request that
    // waited goes on there.
    const at = originOf({ url: turn.offer.company });
    const company: Nameable = catalog.find((c) => originOf(c) === at) ?? {
      url: turn.offer.company,
      name: nameOf({ url: at }),
    };
    scope.stage = "connect";
    // The page shows the User's yes once, with Iris's line; the request
    // that waited is then asked as the rest of that message is.
    const answered = performed(
      await performCommand(
        run,
        {
          verb: "connect",
          sure: true,
          companies: [company],
          rest: turn.offer.asked,
        },
        catalog,
        [...allowedLocalOrigins()],
      ),
    );
    return answered;
  }
  if (decided && "swap" in decided) {
    // The Company to connect: one of the catalog's, or the address the User
    // typed, which Iris asked about (`chat.ts` refuses any other).
    const at = originOf({ url: decided.swap.connect });
    // The Company of the question that was open, whoever's it is.
    const askedAbout = !!swapping && originOf({ url: swapping }) === at;
    const already = connectionAt(run, at);
    const company: Nameable =
      catalog.find((c) => originOf(c) === at) ??
      (already
        ? nameable(already, catalog)
        : { url: askedAbout ? swapping : at, name: nameOf({ url: at }) });
    // The very swap Iris asked about, with what removing that Company
    // takes with it: the User's answer confirms it. A pick from the list
    // of "Choose another" confirms nothing yet.
    const asked =
      askedAbout &&
      !removing!.which &&
      decided.swap.remove !== undefined &&
      answers(removing!, [decided.swap.remove]);
    const rest = (askedAbout && removing?.rest) || "";
    scope.stage = "connect";
    // With room, it is connected at once; without, and no Company named
    // to remove, Iris asks which.
    const answered = performed(
      await swapCompanies(
        run,
        decided.swap.remove,
        company,
        rest,
        asked,
        catalog,
        [...allowedLocalOrigins()],
      ),
    );
    if (answered) return answered;
  }
  if (command) {
    scope.stage = "connect";
    const answered = performed(
      await performCommand(
        run,
        command,
        catalog,
        [...allowedLocalOrigins()],
        confirmed,
      ),
    );
    if (answered) return answered;
  }
  if (scope.connection) return undefined;
  const resumeCompanies = turn.resumeCompanies;
  const resumed = resumeCompanies?.flatMap((at) => connectionAt(run, at) ?? []);
  if (resumed && resumed.length !== resumeCompanies?.length) {
    const words = say(languageOf(run), "nothingToResume", {});
    recordOwn(run, undefined, message, words, false);
    return own(words);
  }
  if (resumed?.length && provider !== "demo") {
    scope.connection = resumed.at(-1)!;
    turn.also = resumed.slice(0, -1);
    return undefined;
  }
  const asked = turn.asked;
  const typed = turn.typed;
  // A removal in this very turn can leave a new request to route.
  const chose = hinted && !run.connections.includes(hinted) ? undefined : hint;
  // Demo mode runs its scripted examples and nothing else: a message is
  // one only when it has an example's own words, and its Company is the
  // example's; nothing else of the message is read. Any other message,
  // whichever Company the User chose, is answered by Iris with the
  // examples to try, and nothing is sent.
  const keyOf = (c: { url: string }) =>
    catalog.find((l) => originOf(l) === originOf(c))?.key;
  const keys = run.connections.flatMap((c) => keyOf(c) ?? []);
  const chosen = chose === undefined ? undefined : keyOf({ url: chose });
  const examples =
    provider === "demo"
      ? demoExamplesFor(asked, catalogKeys(catalog)).filter((e) => {
          if (resumed) {
            const keys = e.with ? [e.with, e.company] : [e.company];
            return (
              resumed.length === keys.length &&
              resumed.every((c, index) => keyOf(c) === keys[index])
            );
          }
          return (
            chose === undefined ||
            (chosen !== undefined &&
              (e.company === chosen || e.with === chosen))
          );
        })
      : [];
  if (provider === "demo" && !examples.length) return demoGuided(turn);
  // The same words can be an example at several Companies ("my
  // orders"): the connected one is meant, and with several connected
  // Iris asks which; with none, the first is connected.
  const connected = examples.filter((e) => keys.includes(e.company));
  if (connected.length > 1) {
    const names = connected.map(
      (e) => catalog.find((c) => c.key === e.company)!.name,
    );
    const words = say(languageOf(run), "isItFor", {
      names,
      why: names.length > 2 ? "each" : "both",
    });
    const origins = connected.map((e) =>
      originOf(catalog.find((c) => c.key === e.company)!),
    );
    holdRequest(run, asked, typedBy(turn, asked));
    run.asking = { which_company: origins };
    recordOwn(run, undefined, asked, words, false, typed !== null);
    return own(
      words,
      origins.map((company) => choice(run, { company }, catalog)),
    );
  }
  const example = connected[0] ?? examples[0];
  // An example across two Companies needs both in the conversation.
  // Iris connects neither by itself: it says what is missing, with a
  // button for each to connect, or to make room for it.
  const pair = example?.with
    ? [example.with, example.company].map((key) =>
        catalog.find((c) => c.key === key)!,
      )
    : undefined;
  if (pair?.every(Boolean)) {
    const absent = pair.filter((c) => !connectionAt(run, c.url));
    if (!absent.length)
      return await severalTurn(
        turn,
        pair.map((c) => connectionAt(run, c.url)!),
        connectionAt(run, pair[1]!.url)!,
      );
    const room = MAX_CONNECTIONS - run.connections.length;
    const others = run.connections.filter(
      (c) => !pair.some((p) => originOf(p) === originOf(c)),
    );
    const words = say(languageOf(run), "needsTwo", {
      reads: pair[0]!.name,
      pays: pair[1]!.name,
      absent: absent.map((c) => c.name),
      have: run.connections.length,
      remove: absent.length > room ? absent.length - room : 0,
    });
    recordOwn(run, undefined, asked, words, false, typed !== null);
    boundHistory(run);
    return own(
      words,
      absent.length > room
        ? others.map((c) => choice(run, { remove: [originOf(c)] }, catalog))
        : absent.map((c) => choice(run, { connect: originOf(c) }, catalog)),
    );
  }
  if (example) {
    // The example's own Company: connected, or connected for it as
    // "connect with" it does, with the example asked there. Only a page
    // that shows several Companies can show another.
    const company = catalog.find((c) => c.key === example.company)!;
    const at = connectionAt(run, company.url);
    if (at) {
      scope.connection = at;
      return undefined;
    }
    if (body.companies !== true) return demoGuided(turn);
    scope.stage = "connect";
    return performed(
      await connectFor(
        run,
        company,
        asked,
        [...allowedLocalOrigins()],
        catalog,
      ),
    );
  }
  // With one Company connected, its discovery and Session start now,
  // while the routing question is asked (`HeldTurn.prepare`): its answer
  // only decides whether to offer another, or to go elsewhere.
  if (run.connections.length === 1 && (chose === undefined || hinted))
    turn.prepare?.(run.connections[0]!);
  // The routing question, asked now: the reading of the User's words runs
  // alongside it, and is waited for only where it decides something.
  const routing = turnConnection(run, asked, chose, {
    // Only a page that shows several Companies can show another.
    ...(body.companies === true ? { catalog } : {}),
    ask: (question) =>
      askModel(
        modelProvider(provider),
        question,
        turn.modelConfig,
        ROUTING_ASK,
      ),
    reading: () => readingOf(turn),
    taskControls: false,
  });
  const route = await routing;
  if ("taskControl" in route) return replyToTaskControl(turn, route);
  // One of the agent's own commands, as the reading found it in the
  // User's typed words (`typedCommands`). For a Company chosen, the turn
  // reads it once the Company's discovery has started (`chat.ts`), so the
  // two overlap; for anything else, here, before Iris answers or asks.
  if (body.companies === true && turn.read) {
    if ("connection" in route) turn.commands = true;
    else {
      const commanded = await typedCommands(turn);
      if (commanded || scope.connection) return commanded;
    }
  }
  // What the reading decides, which ran while the routing question did:
  // a forget or a thanks, before Iris answers or asks anything here. A
  // Company chosen goes on, and the turn decides it there (`chat.ts`).
  const first = "connection" in route ? undefined : await readFirst(turn);
  if (first) return first;
  // About no Company (a greeting, a note to keep, a request to forget):
  // the model answers with Iris's own tools, before any "which Company?".
  if ("none" in route) return await ownTurn(turn);
  if ("offer" in route) {
    // One of the catalog's that isn't connected looks like the one. The
    // User's own words for it, its exact name in a request the reading
    // says is about it, connect it, as "connect with" it does, and the
    // request is asked there. Otherwise Iris asks once whether to, and
    // the request waits with the question. A message that was its name
    // alone asks nothing more of it.
    await readingOf(turn);
    const company = route.offer;
    const rest = route.alone ? "" : asked;
    if (userAskedFor(turn, company)) {
      scope.stage = "connect";
      return performed(
        await connectFor(
          run,
          company,
          rest,
          [...allowedLocalOrigins()],
          catalog,
        ),
      );
    }
    const words = say(languageOf(run), "offerConnect", {
      name: company.name,
      goOn: !!rest,
    });
    run.asking = {
      connect: { company: company.url, name: company.name, asked: rest },
    };
    recordOwn(run, undefined, asked, words, words, typed !== null);
    boundHistory(run);
    return own(words, [connectOfferChoice(run, company, catalog)]);
  }
  if (!run.connections.length) {
    const words = say(languageOf(run), "noCompanyToAsk", {
      names: catalog.map((c) => c.name),
    });
    recordOwn(run, undefined, asked, words, words, typed !== null);
    boundHistory(run);
    return own(
      words,
      catalog.map((c) => choice(run, { connect: originOf(c) }, catalog)),
    );
  }
  if ("ask" in route) {
    // Nothing is sent to any Company. The request waits for the
    // answer, which a button or the User's own words can give, as the
    // reading finds the option they pick (`which_company`).
    const names = route.ask.map(nameOf);
    // Three or more of the catalog's are asked between by the kind of task
    // each is for ("pedidos, banco o viajes"), with a button for each;
    // two, or any other Company, by name.
    const areas =
      route.ask.length > 2 &&
      areasOf(
        route.ask.map((c) => catalog.find((l) => originOf(l) === originOf(c))),
        languageOf(run),
      );
    const words = areas
      ? say(languageOf(run), "whichArea", { areas })
      : say(languageOf(run), "isItFor", {
          names,
          why:
            route.why === "none" ? "none" : names.length > 2 ? "each" : "both",
        });
    holdRequest(run, asked, typedBy(turn, asked));
    run.asking = { which_company: route.ask.map(originOf) };
    recordOwn(run, undefined, asked, words, false, typed !== null);
    return own(
      words,
      route.ask.map((c) => choice(run, { company: originOf(c) }, catalog)),
    );
  }
  if ("tooMany" in route) {
    // More Companies than one turn works with: Iris says so, and nothing
    // is sent to any of them.
    const words = say(languageOf(run), "tooManyAtOnce", {
      names: route.tooMany.map(nameOf),
      most: MAX_TURN_COMPANIES,
    });
    recordOwn(run, undefined, asked, words, words, typed !== null);
    boundHistory(run);
    return own(words);
  }
  scope.connection = route.connection;
  if (route.fallback) scope.fallback = true;
  turn.also = route.also ?? [];
  return undefined;
}

async function replyToTaskControl(
  turn: HeldTurn,
  route: NonNullable<ReturnType<typeof localTaskRoute>>,
): Promise<Reply> {
  const { conversation: run, asked, typed } = turn;
  await readingOf(turn);
  const words = taskControlReply(languageOf(run), route.taskControl);
  if (route.taskControl === "resumed")
    changeTask(run, "resumed", route.task.id);
  else if (
    route.taskControl === "cancelled" ||
    route.taskControl === "completed" ||
    route.taskControl === "suspended"
  )
    changeTask(run, route.taskControl);
  recordOwn(run, undefined, asked, words, false, typed !== null);
  if (route.taskControl === "resumed")
    appendHistory(
      run,
      undefined,
      [],
      { role: "user", content: asked },
      {
        role: "assistant",
        content: TASK_RESUMED[route.task.topic],
        resumedTask: {
          topic: route.task.topic,
          companies: [...route.task.companies],
        },
      },
    );
  else if (route.taskControl === "cancelled")
    appendHistory(
      run,
      undefined,
      [],
      { role: "user", content: asked },
      { role: "assistant", content: TASK_CANCELLED },
    );
  boundHistory(run);
  return ownAnswer(turn, words);
}

/**
 * What Iris did about the conversation's Companies, said as its own line.
 * When the message asks for something else as well, the turn carries on
 * with that, at the Company it settled (`scope.connection`), and the line
 * is shown first: no reply then.
 */
function performedFor(turn: HeldTurn, done: Performed): Reply | undefined {
  const { conversation: run, scope, message } = turn;
  const { trace, did } = scope;
  if (done.ask) run.removing = done.ask;
  if (done.offer) run.asking = { connect: done.offer };
  appendTrace(trace, done.trace);
  Object.assign(did, {
    changed: done.changed,
    ...(done.left ? { left: done.left } : {}),
    kept: trace.length,
  });
  recordOwn(run, done.about, message, done.say, done.told);
  boundHistory(run);
  if (!done.rest) return ownAnswer(turn, done.say, done.choices);
  // After the line about the free model, when the turn has one.
  did.before = did.before ? `${did.before} ${done.say}` : done.say;
  replaceRequest(turn, done.rest, "already-shown");
  scope.connection = done.at;
  return undefined;
}

/**
 * One of the agent's own commands, as the reading found it in the User's
 * typed words, carried out with its guardrails: a sign-in, a sign-out,
 * change permission or access is only ever asked about (`accountWords`);
 * a removal too; a Company to connect is connected only by the User's own
 * words for it, its exact name or an address they typed, and offered
 * otherwise (`companyCommand`). Iris's answer, or none: no command, or one
 * whose rest goes on at the Company it set (`scope.connection`).
 */
export async function typedCommands(
  turn: HeldTurn,
): Promise<Reply | undefined> {
  await readingOf(turn);
  const account = accountCommandOf(turn);
  if (account)
    return accountWords(turn, account.verb, account.named, turn.message).reply;
  const command = companyCommand(turn);
  if (!command) return undefined;
  turn.scope.stage = "connect";
  return performedFor(
    turn,
    await performCommand(turn.conversation, command, turn.catalog, [
      ...allowedLocalOrigins(),
    ]),
  );
}

/**
 * A request to connect or remove Companies, as the reading found it in
 * the User's own typed words, carried out by the agent's code with its
 * guardrails: a removal is never `sure`, so Iris only asks; a Company is
 * connected only on the User's consent: its full name in their message
 * (`userAskedFor`) or an address they typed (`typedAddress`), never on a
 * note or a question about the conversation, and any other
 * the reading says they meant is offered, with the rest of the message
 * waiting on the answer. Nothing for any other message, or for a request
 * that waited and that this message only goes on with.
 */
function companyCommand(turn: HeldTurn): ConnectCommand | undefined {
  const { conversation: run, catalog, reading, written } = turn;
  const command = reading?.command;
  if (
    !command ||
    command === "forget" ||
    written === undefined ||
    turn.asked !== turn.message ||
    (command.verb !== "connect" && command.verb !== "remove")
  )
    return undefined;
  const rest = reading.besides ?? "";
  const named = command.companies.flatMap((origin): Nameable[] => {
    const at = connectionAt(run, origin);
    if (at) return [nameable(at, catalog)];
    const listed = catalog.find((c) => originOf(c) === origin);
    return listed ? [listed] : [];
  });
  if (command.verb === "remove")
    return named.length
      ? { verb: "remove", sure: false, companies: named, rest }
      : { verb: "remove", sure: false, unknown: "" };
  // A note, or a question about the conversation, never connects a
  // Company, whatever command the reading found in it: the turn goes on
  // as the message it is.
  if (asksNothing(reading)) return undefined;
  // An address the User typed: connected as the page's field for an
  // address connects it, by discovery. One of the Companies known goes
  // by its own name.
  const typed = command.address ? typedAddress(command.address) : undefined;
  const at =
    typed &&
    (namePool({
      connected: run.connections.map((c) => nameable(c, catalog)),
      catalog,
    }).find((c) => originOf(c) === originOf(typed)) ??
      typed);
  // Connected one by one only on the User's consent (`userAskedFor`):
  // its full name in their words.
  const exact = named.filter(
    (c) => !!connectionAt(run, c.url) || userAskedFor(turn, c),
  );
  const unsure = named.filter((c) => !exact.includes(c));
  const companies = [
    ...exact,
    ...(at && !exact.some((c) => originOf(c) === originOf(at)) ? [at] : []),
  ];
  if (!companies.length && !unsure.length)
    return { verb: "connect", sure: true, unknown: "" };
  return {
    verb: "connect",
    sure: true,
    companies,
    rest,
    ...(unsure[0] ? { offer: unsure[0] } : {}),
  };
}
