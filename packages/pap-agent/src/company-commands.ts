import { appendTrace, joinTrace } from "./protocol-event";
/**
 * Carries out what the User asked about the conversation's Companies
 * (`connect-command.ts`): connects the ones they named, or removes them,
 * and says what happened in Iris's words, with what the User can do next.
 *
 * Connecting is discovery and nothing else: no sign-in is started and
 * nothing is sent on the User's behalf. Removing a signed-in Company
 * revokes its grant there, as the page's own button does, and drops its
 * waiting proposals. So Iris asks before any removal the User asked for in
 * words, read by a model or typed (`sure` is only their answer to Iris's
 * question or its button): nothing is revoked or removed until the User
 * confirms.
 *
 * A conversation that already has as many Companies as it works with
 * (`MAX_CONNECTIONS`) connects one more only in place of another: Iris asks
 * once whether to remove the one used least recently and connect the new
 * one, and offers to choose another or to keep things as they are. The
 * question is the removal question, with the same rules: nothing is
 * removed or connected until the User answers.
 */
import { PapDiscoveryError } from "@poppy-lab/pap-core";
import { languageOf, type Language } from "./language";
import { say } from "./lines";
import { proposalName, type ProposalRef } from "./approval-question";
import { RESUME_ID_PATTERN, type ResumeAnswer } from "./resume-answer";
import { approvalAmountLabel } from "./operation-presentation";
import { consentKind, type CompanyRef } from "./pending";
import type { Nameable } from "./company-names";
import type { CatalogCompany } from "./company-catalog";

/** A permission's name, as a Company names it: visible ASCII, no spaces. */
const SCOPE = /^[!-~]{1,128}$/;
import { capabilityNotice } from "./company-topics";
import type { ConnectCommand } from "./connect-command";
import { connectCompany } from "./connecting";
import {
  companyName,
  connectionAt,
  MAX_CONNECTIONS,
  MAX_TURN_COMPANIES,
  nameFor,
  originOf,
} from "./connections";
import { keepLines } from "./inspector-log";
import { removalRefusal, removeCompany, type Removal } from "./removing";
import type { Connection, Run } from "./runtime";

/**
 * What a button of Iris's answers when it is pressed. It names Companies
 * by origin and is never words to read again: a Company's name is text
 * the Company supplies, and a name sent back as the User's message could
 * read as a request ("Disconnect from Harborline Bank").
 *
 * - `company`: the Company the request that waits is for.
 * - `together`: the Companies the request that waits is for, the turn's
 *   own last: the User said yes to Iris asking whether to look at another
 *   one too.
 * - `connect`: connect this Company, one of the catalog's.
 * - `remove`: take these Companies out of the conversation.
 * - `keep`: leave them in.
 * - `swap`: at a conversation that has as many Companies as it can hold,
 *   remove `remove` and connect `connect` in its place; without `remove`,
 *   ask which one to remove for it.
 * - `message`: one of demo mode's scripted examples, sent as the User's
 *   message. Its words are the demo's own (`demo-examples.ts`), and the
 *   chat route takes no others. With `company`, the Company it runs at:
 *   the one whose answer offered it, where it is that Company's example.
 * - `approve`, `decline`: the User's decision on the proposal the agent
 *   asked about, at that exact revision (`chat-decisions.ts`).
 * - `wait`: leave that proposal waiting, at that revision: the answer to
 *   the agent asking whether to withdraw it (`askWithdrawal`).
 * - `signin`: open this Company's sign-in. Only the User's browser or app
 *   can open it, so a channel carries it out itself (the page opens the
 *   Company's tab); sent to the chat, it is answered with the same button.
 *   `scopes` are the exact permissions it asks for besides `access`, the
 *   ones the request that waits there needs: what to say it asks for. The
 *   sign-in asks for what the agent keeps with that request, whatever an
 *   answer sent back says.
 * - `signout`: sign out at this Company.
 * - `resume`: go on with the request that waited for the sign-in there.
 * - `invitation`: accept or decline the Company's invitation to a Direct
 *   Conversation (§8.10).
 */
export type Answer =
  | { company: string }
  | { together: string[] }
  | { connect: string; offerId?: string }
  | { remove: string[] }
  | { keep: string[] }
  | { swap: { connect: string; remove?: string | undefined } }
  | { message: string; company?: string | undefined }
  | { approve: ProposalRef }
  | { decline: ProposalRef }
  | { wait: ProposalRef }
  | {
      signin: {
        company: string;
        access: "read" | "write";
        scopes?: string[] | undefined;
      };
    }
  | { signout: string }
  | ResumeAnswer
  | { invitation: { company: string; accept: boolean } };

/**
 * A reply the page offers as a button. Pressing it sends `answer` back to
 * the chat route in place of a message, and the page shows `label` as
 * what the User said. `label` is text to show and nothing else.
 */
export type Choice = {
  label: string;
  answer: Answer;
  /** An open question, not just a button to connect a directory listing. */
  connectOffer?: CompanyRef;
};

/** A removal Iris asked the User to confirm, kept until they answer. */
export type Removing = {
  /** The Companies to remove, by origin. */
  remove: string[];
  /** What else the message asked, to ask once they are removed. */
  rest?: string;
  /**
   * The Company to connect in their place, by its address: one of the
   * catalog's, or an address the User typed. Connected once they are removed.
   */
  connect?: string;
  /**
   * Iris asked which of `remove` to remove for `connect` ("Choose
   * another"): a button answers it, a "no" keeps them all, and a "yes"
   * says nothing about which.
   */
  which?: true;
};

export type Performed = {
  /** Iris's answer as the page shows it. */
  say: string;
  /**
   * The same for the model, without a Company's own words: how its
   * discovery describes it is for the User to read, not for the model to
   * take as Iris's.
   */
  told: string;
  /** The Company the answer is about: the last one connected or removed. */
  about?: Pick<Connection, "url">;
  choices?: Choice[];
  /** The conversation's Companies are no longer what they were. */
  changed: boolean;
  /** After a removal: what the conversation still shows. */
  left?: Pick<Extract<Removal, { removed: unknown }>, "history" | "log">;
  /** The Inspector's lines, already kept with the conversation. */
  trace: string[];
  /** What else the message asks, still to be asked. */
  rest?: string;
  /** The Company to ask it of, when connecting one settled that. */
  at?: Connection;
  /** Iris asked whether to remove these: nothing was removed yet. */
  ask?: Removing;
  /**
   * Iris asked whether to connect this Company, and go on with `asked`
   * once it is: nothing was connected yet (`Asking`'s `connect`).
   */
  offer?: { company: string; name: string; asked: string };
};

/** "A", "A and B", "A, B and C". */
export const listed = (names: readonly string[], last: "and" | "or") =>
  names.length < 2
    ? (names[0] ?? "")
    : `${names.slice(0, -1).join(", ")} ${last} ${names.at(-1)}`;

const offeredLine = (language: Language, catalog: readonly Nameable[]) =>
  say(language, "offeredCompanies", { names: catalog.map((c) => c.name) });

/**
 * An answer as a request carries it: one kind, with one origin, or one to
 * three for a removal; a demo example's words may come with the origin of
 * the Company they run at. Nothing for anything else, words included.
 */
export function readAnswer(value: unknown): Answer | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value))
    return undefined;
  const origin = (one: unknown): one is string =>
    typeof one === "string" && !!one && one.length <= 2048;
  // A demo example's words, and the Company it runs at when it says one.
  if ("message" in value) {
    const { message, company, ...other } = value as Record<string, unknown>;
    return typeof message === "string" &&
      message.trim() &&
      message.length <= 2000 &&
      !Object.keys(other).length &&
      (company === undefined || origin(company))
      ? { message, ...(company !== undefined ? { company } : {}) }
      : undefined;
  }
  if ("resume" in value) {
    const { resume, resumeId, ...other } = value as Record<string, unknown>;
    if (
      !origin(resume) ||
      Object.keys(other).length ||
      (resumeId !== undefined &&
        (typeof resumeId !== "string" || !RESUME_ID_PATTERN.test(resumeId)))
    )
      return undefined;
    return { resume, ...(resumeId !== undefined ? { resumeId } : {}) };
  }
  if ("offerId" in value) {
    const { connect, offerId, ...other } = value as Record<string, unknown>;
    return origin(connect) &&
      typeof offerId === "string" &&
      RESUME_ID_PATTERN.test(offerId) &&
      !Object.keys(other).length
      ? { connect, offerId }
      : undefined;
  }
  const [[kind, named] = [], ...more] = Object.entries(value);
  if (more.length) return undefined;
  const fields = (one: unknown) =>
    one && typeof one === "object" && !Array.isArray(one)
      ? (one as Record<string, unknown>)
      : undefined;
  if (kind === "approve" || kind === "decline" || kind === "wait") {
    const ref = fields(named);
    const short = (one: unknown): one is string =>
      typeof one === "string" && !!one && one.length <= 256;
    if (
      !ref ||
      Object.keys(ref).length !== 3 ||
      !origin(ref.company) ||
      !short(ref.proposal) ||
      !short(ref.revision)
    )
      return undefined;
    const proposal = {
      company: ref.company,
      proposal: ref.proposal,
      revision: ref.revision,
    };
    return kind === "approve"
      ? { approve: proposal }
      : kind === "decline"
        ? { decline: proposal }
        : { wait: proposal };
  }
  if (kind === "signin") {
    const asked = fields(named);
    const scopes = asked?.scopes;
    const named16 =
      scopes === undefined ||
      (Array.isArray(scopes) &&
        scopes.length >= 1 &&
        scopes.length <= 16 &&
        scopes.every((s) => typeof s === "string" && SCOPE.test(s)));
    return asked &&
      Object.keys(asked).length === (scopes === undefined ? 2 : 3) &&
      named16 &&
      origin(asked.company) &&
      (asked.access === "read" || asked.access === "write")
      ? {
          signin: {
            company: asked.company,
            access: asked.access,
            ...(scopes ? { scopes: [...(scopes as string[])] } : {}),
          },
        }
      : undefined;
  }
  if (kind === "invitation") {
    const asked = fields(named);
    return asked &&
      Object.keys(asked).length === 2 &&
      origin(asked.company) &&
      typeof asked.accept === "boolean"
      ? { invitation: { company: asked.company, accept: asked.accept } }
      : undefined;
  }
  if (kind === "signout") return origin(named) ? { signout: named } : undefined;
  if (kind === "swap") {
    const asked = fields(named);
    const keys = asked ? Object.keys(asked) : [];
    return asked &&
      origin(asked.connect) &&
      keys.every((key) => key === "connect" || key === "remove") &&
      (asked.remove === undefined || origin(asked.remove))
      ? {
          swap: {
            connect: asked.connect,
            ...(asked.remove !== undefined ? { remove: asked.remove } : {}),
          },
        }
      : undefined;
  }
  if (kind === "together")
    return Array.isArray(named) &&
      named.length > 1 &&
      named.length <= MAX_TURN_COMPANIES &&
      named.every(origin) &&
      new Set(named).size === named.length
      ? { together: named }
      : undefined;
  if (kind === "company" || kind === "connect")
    return !origin(named)
      ? undefined
      : kind === "company"
        ? { company: named }
        : { connect: named };
  if (
    (kind !== "remove" && kind !== "keep") ||
    !Array.isArray(named) ||
    !named.length ||
    named.length > MAX_CONNECTIONS ||
    !named.every(origin)
  )
    return undefined;
  return kind === "remove" ? { remove: named } : { keep: named };
}

/**
 * A Company's name on a button. Two connected Companies can go by one
 * name, since each chooses its own: they are then told apart by host.
 */
function buttonName(run: Pick<Run, "connections" | "former">, origin: string) {
  const at = originOf({ url: origin });
  const name = nameFor(run, at);
  const same = run.connections.filter((c) => companyName(c) === name);
  if (same.length < 2) return name;
  try {
    return `${name} (${new URL(at).host})`;
  } catch {
    return name;
  }
}

/**
 * What the button for an answer says. The page shows it as the User's
 * line when the button is pressed, and the conversation keeps the same
 * words, worked out here again from the answer and never taken from the
 * request.
 */
export function answerLabel(
  run: Pick<Run, "connections" | "former" | "language" | "asking">,
  answer: Answer,
  catalog: readonly Nameable[],
  distinguish?: boolean,
) {
  if ("message" in answer) return answer.message;
  if ("company" in answer) return buttonName(run, answer.company);
  if ("together" in answer)
    return say(languageOf(run), "togetherButton", {
      names: answer.together.map((origin) => buttonName(run, origin)),
    });
  const language = languageOf(run);
  if ("approve" in answer || "decline" in answer) {
    const ref = "approve" in answer ? answer.approve : answer.decline;
    const verb = "approve" in answer ? "approveButton" : "declineButton";
    const connection = connectionAt(run, ref.company);
    const op = connection?.operations?.[ref.proposal];
    const asked = run.asking;
    const multiple =
      distinguish ??
      (asked &&
        "approve" in asked &&
        asked.which &&
        asked.approve.some(
          (item) =>
            item.company === ref.company &&
            item.proposal === ref.proposal &&
            item.revision === ref.revision,
        ));
    if (multiple && connection && op?.revision === ref.revision) {
      const label = say(language, verb, {
        what: proposalName(op, companyName(connection), language, true),
      });
      // Compare and show the same label before and after transcript clipping.
      return label.length > 200 ? `${label.slice(0, 199)}…` : label;
    }
    const name = buttonName(run, ref.company);
    // With several Companies, which one's; with one, as its card says it.
    if (run.connections.length > 1 || !op)
      return say(language, verb, {
        what: op
          ? proposalName(op, name, language)
          : say(language, "proposalAt", { name }),
      });
    const amount =
      "approve" in answer ? approvalAmountLabel(op, language) : undefined;
    return say(language, verb, {
      what: amount ?? say(language, "thisChange"),
    });
  }
  if ("wait" in answer) return say(language, "waitButton");
  if ("signin" in answer) {
    // What the consent is for, by what the User has there now: a sign-in,
    // a sign-in again, change permission, or more access.
    const at = connectionAt(run, answer.signin.company);
    const kind = consentKind(
      { account: !!at?.accountToken, lost: !!at?.accountUnavailable },
      answer.signin.access,
    );
    return say(
      language,
      kind === "again"
        ? "signInAgainButton"
        : kind === "write"
          ? "writeButton"
          : kind === "access"
            ? "accessButton"
            : "signInButton",
      { name: buttonName(run, answer.signin.company) },
    );
  }
  if ("signout" in answer)
    return say(language, "signOutButton", {
      name: buttonName(run, answer.signout),
    });
  if ("resume" in answer) return say(language, "resumeButton");
  if ("invitation" in answer)
    return answer.invitation.accept
      ? say(language, "talkButton", {
          name: buttonName(run, answer.invitation.company),
        })
      : say(language, "notNowButton");
  if ("connect" in answer) return connectName(run, answer.connect, catalog);
  if ("swap" in answer)
    return answer.swap.remove === undefined
      ? say(language, "chooseAnotherButton")
      : say(language, "swapButton", {
          remove: buttonName(run, answer.swap.remove),
          connect: connectName(run, answer.swap.connect, catalog),
        });
  const names = ("remove" in answer ? answer.remove : answer.keep).map(
    (origin) => buttonName(run, origin),
  );
  return say(language, "remove" in answer ? "removeButton" : "keepButton", {
    names,
  });
}

/** The name of a Company to connect: the catalog's for it, or its host. */
function connectName(
  run: Pick<Run, "connections" | "former">,
  url: string,
  catalog: readonly Nameable[],
) {
  const at = originOf({ url });
  return catalog.find((c) => originOf(c) === at)?.name ?? buttonName(run, at);
}

/** The button for an answer. */
export const choice = (
  run: Pick<Run, "connections" | "former" | "language">,
  answer: Answer,
  catalog: readonly Nameable[],
  distinguish = false,
): Choice => ({
  label: answerLabel(run, answer, catalog, distinguish),
  answer,
});

/** The button under a question about connecting one Company and going on. */
export function connectOfferChoice(
  run: Pick<Run, "connections" | "former" | "language">,
  company: Nameable,
  catalog: readonly Nameable[],
  offerId?: string,
): Choice {
  const origin = originOf(company);
  return {
    ...choice(
      run,
      { connect: origin, ...(offerId ? { offerId } : {}) },
      catalog,
    ),
    connectOffer: { origin, name: company.name },
  };
}

/** The Companies an answer names, as a request to remove them names them. */
export const companiesAt = (
  run: Pick<Run, "connections" | "former">,
  origins: readonly string[],
): Nameable[] =>
  origins.map((origin) => ({
    url: origin,
    name: nameFor(run, originOf({ url: origin })),
  }));

/** Whether an answer names the Companies Iris asked about, all of them. */
export const answers = (asked: Removing, origins: readonly string[]) => {
  const named = new Set(origins.map((origin) => originOf({ url: origin })));
  return (
    named.size === asked.remove.length &&
    asked.remove.every((origin) => named.has(origin))
  );
};

/**
 * The User chose to keep the Companies Iris asked about, and so not to
 * connect `instead`, the Company Iris would have connected in their place.
 */
export function keepCompanies(
  run: Run,
  origins: readonly string[],
  rest?: string,
  instead?: string,
  catalog: readonly Nameable[] = [],
): Performed {
  const kept = origins.flatMap((origin) => {
    const connection = connectionAt(run, origin);
    return connection ? [connection] : [];
  });
  const names = kept.map(companyName);
  const language = languageOf(run);
  const words = [
    instead
      ? say(language, "swapKept", { name: connectName(run, instead, catalog) })
      : kept.length
        ? say(language, "kept", {
            names,
            revoked: kept.some((c) => c.accountToken),
          })
        : say(language, "nothingRemoved"),
    ...(rest ? [say(language, "restDropped")] : []),
  ].join(" ");
  // Keeping them all, to connect nothing, is about no Company of them.
  const about = instead ? undefined : kept.at(-1);
  return {
    say: words,
    told: words,
    ...(about ? { about } : {}),
    changed: false,
    trace: [],
  };
}

/**
 * Carries out a request about the conversation's Companies. `confirmed`
 * says the User answered Iris's question about this very removal: without
 * it a removal that needs asking is asked, not done.
 */
export async function performCommand(
  run: Run,
  command: ConnectCommand,
  catalog: readonly Nameable[],
  allowedPrivateOrigins: string[],
  confirmed = false,
): Promise<Performed> {
  const connecting = command.verb === "connect";
  const language = languageOf(run);
  if ("which" in command) {
    const names = command.which.map((c) => c.name);
    const words = say(language, "whichOneMeant", { names });
    return {
      say: words,
      told: words,
      changed: false,
      trace: [],
      choices: command.which.map((c) =>
        choice(
          run,
          connecting ? { connect: originOf(c) } : { remove: [originOf(c)] },
          catalog,
        ),
      ),
    };
  }
  if ("unknown" in command) {
    const connected = run.connections.map(companyName);
    const words = connecting
      ? `${say(language, "noSuchCompany", { named: command.unknown || undefined })} ${offeredLine(language, catalog)}`
      : command.unknown
        ? say(language, "noSuchConnected", {
            named: command.unknown,
            names: connected,
          })
        : connected.length
          ? say(language, "whichToRemove", { names: connected })
          : say(language, "noneToRemove");
    return {
      say: words,
      told: words,
      changed: false,
      trace: [],
      choices: connecting
        ? catalog
            .filter((c) => !connectionAt(run, c.url))
            .map((c) => choice(run, { connect: originOf(c) }, catalog))
        : command.unknown
          ? []
          : run.connections.map((c) =>
              choice(run, { remove: [originOf(c)] }, catalog),
            ),
    };
  }
  if (connecting && command.offer) {
    // A Company the User's words don't name exactly: offered, never
    // connected, with the others connected first. The rest of the
    // message waits with the question, and a yes goes on with it there.
    const offer = command.offer;
    const done = command.companies.length
      ? await connect(
          run,
          command.companies,
          "",
          allowedPrivateOrigins,
          catalog,
        )
      : undefined;
    // No room for the others: that question is the one asked.
    if (done?.ask) return done;
    const asked = say(language, "offerConnect", {
      name: offer.name,
      goOn: !!command.rest,
    });
    return {
      ...(done ?? { changed: false, trace: [] }),
      say: done ? `${done.say} ${asked}` : asked,
      told: done ? `${done.told} ${asked}` : asked,
      choices: [connectOfferChoice(run, offer, catalog)],
      offer: { company: offer.url, name: offer.name, asked: command.rest },
    };
  }
  return connecting
    ? connect(
        run,
        command.companies,
        command.rest,
        allowedPrivateOrigins,
        catalog,
      )
    : remove(
        run,
        command.companies,
        command.rest,
        command.sure,
        confirmed,
        catalog,
      );
}

/** The proposals of a Company that still wait for the User. */
const waitingAt = (connection: Connection) =>
  Object.values(connection.operations ?? {}).filter(
    (op) => op.state === "proposed" && Date.parse(op.expires_at) > Date.now(),
  ).length;

/**
 * Iris's question before a removal, with what the removal takes with it:
 * the access the User gave, what was read with it, a waiting proposal.
 */
function removalQuestion(
  language: Language,
  found: readonly Connection[],
  rest: string,
) {
  const one = found.length === 1;
  const signedIn = found.filter((c) => c.accountToken).map(companyName);
  const waiting = found.reduce((sum, c) => sum + waitingAt(c), 0);
  return [
    say(language, "removeAsk", { names: found.map(companyName) }),
    ...(signedIn.length
      ? [say(language, "removeRevokes", { at: one ? undefined : signedIn })]
      : []),
    ...(waiting
      ? [
          say(language, "removeDropsProposals", {
            count: waiting,
            many: !one,
          }),
        ]
      : []),
    ...(!signedIn.length && !waiting
      ? [say(language, "connectAgainAnyTime", { many: !one })]
      : []),
    ...(rest ? [say(language, "restAfter")] : []),
  ].join(" ");
}

/**
 * Connects one of the catalog's Companies that a request is clearly for and
 * that the conversation isn't connected to (`turnConnection`), as typing
 * "connect with" it does, and the request is then asked there. Iris says
 * so in one line. Signed out: the request is asked without the User's
 * account until they sign in there. At as many Companies as the
 * conversation works with, Iris asks whether to make room for it first.
 */
export async function connectFor(
  run: Run,
  company: Nameable,
  rest: string,
  allowedPrivateOrigins: string[],
  catalog: readonly Nameable[] = [],
): Promise<Performed> {
  const done = await connect(
    run,
    [company],
    rest,
    allowedPrivateOrigins,
    catalog,
  );
  if (!done.changed || !done.at) return done;
  const words = say(languageOf(run), "connectedFor", {
    name: companyName(done.at),
  });
  return { ...done, say: words, told: words };
}

/**
 * The one of these Companies the User has used least recently: the one
 * whose last entry in the conversation is the oldest, and of those with
 * none, the one connected first.
 */
export function leastRecent(
  run: Pick<Run, "connections" | "transcript" | "history">,
  among: readonly Connection[],
): Connection | undefined {
  const entries = run.transcript ?? run.history;
  const last = (connection: Connection) => {
    const origin = originOf(connection);
    for (let i = entries.length - 1; i >= 0; i--)
      if (entries[i]!.company === origin) return i;
    return -1;
  };
  return [...among].sort(
    (a, b) =>
      last(a) - last(b) ||
      run.connections.indexOf(a) - run.connections.indexOf(b),
  )[0];
}

/** What a removal takes with it, said after Iris's question about it. */
function removalCosts(language: Language, connection: Connection) {
  const waiting = waitingAt(connection);
  return [
    ...(connection.accountToken ? [say(language, "removeRevokes", {})] : []),
    ...(waiting
      ? [say(language, "removeDropsProposals", { count: waiting, many: false })]
      : []),
  ];
}

/**
 * At a conversation that has as many Companies as it works with, a request
 * to connect one more: Iris asks once whether to remove `remove`, or the
 * one used least recently, and connect `company` in its place, saying what
 * the removal takes with it. The buttons remove that one, choose another,
 * or keep things as they are; "yes" and "no" answer it too. Nothing is
 * removed or connected until the User answers (`swapCompanies`). A Company
 * with an approval out, whose outcome is unknown, can't be removed, and
 * isn't offered.
 */
export function swapQuestion(
  run: Run,
  company: Nameable,
  rest: string,
  catalog: readonly Nameable[],
  remove?: Connection,
): Performed {
  const language = languageOf(run);
  const removable = run.connections.filter((c) => !removalRefusal(c));
  const target =
    remove && removable.includes(remove) ? remove : leastRecent(run, removable);
  const name = connectName(run, company.url, catalog);
  if (!target) {
    const words = [
      say(language, "noRoomLeft", { name, most: run.connections.length }),
      ...(rest ? [say(language, "restDropped")] : []),
    ].join(" ");
    return { say: words, told: words, changed: false, trace: [] };
  }
  const origin = originOf(target);
  const words = [
    say(language, "swapAsk", {
      name,
      most: run.connections.length,
      remove: companyName(target),
      least: !remove,
    }),
    ...removalCosts(language, target),
    ...(rest ? [say(language, "restAfter")] : []),
  ].join(" ");
  return {
    say: words,
    told: words,
    changed: false,
    trace: [],
    choices: [
      choice(run, { swap: { remove: origin, connect: company.url } }, catalog),
      ...(removable.length > 1
        ? [choice(run, { swap: { connect: company.url } }, catalog)]
        : []),
      choice(run, { keep: [origin] }, catalog),
    ],
    ask: {
      remove: [origin],
      connect: company.url,
      ...(rest ? { rest } : {}),
    },
  };
}

/**
 * "Choose another": which of the conversation's Companies to remove for
 * `company`, with a button for each that can be removed. The question is
 * kept as the removal question is (`Removing.which`), with the Company to
 * connect, which may be an address the User typed, and what else the
 * message asked.
 */
export function swapWhich(
  run: Run,
  company: Nameable,
  catalog: readonly Nameable[],
  rest?: string,
): Performed {
  const language = languageOf(run);
  const removable = run.connections.filter((c) => !removalRefusal(c));
  const name = connectName(run, company.url, catalog);
  if (!removable.length) return swapQuestion(run, company, rest ?? "", catalog);
  const words = say(language, "swapWhich", {
    name,
    names: removable.map(companyName),
  });
  return {
    say: words,
    told: words,
    changed: false,
    trace: [],
    choices: removable.map((c) =>
      choice(
        run,
        { swap: { remove: originOf(c), connect: company.url } },
        catalog,
      ),
    ),
    ask: {
      remove: removable.map(originOf),
      connect: company.url,
      which: true,
      ...(rest ? { rest } : {}),
    },
  };
}

/**
 * The User's answer to the swap: remove the Company at `removeOrigin`,
 * then connect `company` and ask the rest of the message there. The
 * removal goes by the removal's own rules: unless `confirmed` (the User
 * answered Iris's question about this very swap), a Company that is
 * signed in or has a proposal waiting is asked about first, with what the
 * removal takes with it; one with an approval whose outcome is unknown is
 * refused, and nothing is connected.
 */
export async function swapCompanies(
  run: Run,
  removeOrigin: string | undefined,
  company: Nameable,
  rest: string,
  confirmed: boolean,
  catalog: readonly Nameable[],
  allowedPrivateOrigins: string[],
): Promise<Performed> {
  const language = languageOf(run);
  const name = connectName(run, company.url, catalog);
  const already = connectionAt(run, company.url);
  // Room was made, or the Company was connected, since Iris asked.
  if (already || run.connections.length < MAX_CONNECTIONS)
    return connect(run, [company], rest, allowedPrivateOrigins, catalog);
  // None named to remove: Iris asks which.
  if (removeOrigin === undefined) return swapWhich(run, company, catalog, rest);
  const target = connectionAt(run, removeOrigin);
  if (!target) return swapQuestion(run, company, rest, catalog);
  const removal = await remove(
    run,
    [{ url: target.url, name: companyName(target) }],
    "",
    true,
    confirmed,
    catalog,
  );
  // Signed in there, or a proposal waits: asked first, with what it takes.
  if (removal.ask) return swapQuestion(run, company, rest, catalog, target);
  if (!removal.changed) {
    const words = [
      removal.say,
      say(language, "notConnectedThen", { names: [name] }),
      ...(rest ? [say(language, "restDropped")] : []),
    ].join(" ");
    return { ...removal, say: words, told: words };
  }
  const added = await connect(
    run,
    [company],
    rest,
    allowedPrivateOrigins,
    catalog,
  );
  return {
    say: `${removal.say} ${added.say}`,
    told: `${removal.told} ${added.told}`,
    ...(added.about ? { about: added.about } : {}),
    changed: true,
    ...(removal.left ? { left: removal.left } : {}),
    trace: joinTrace(removal.trace, added.trace),
    ...(added.rest ? { rest: added.rest } : {}),
    ...(added.at ? { at: added.at } : {}),
  };
}

async function connect(
  run: Run,
  companies: readonly Nameable[],
  rest: string,
  allowedPrivateOrigins: string[],
  catalog: readonly Nameable[] = [],
): Promise<Performed> {
  const added: Connection[] = [];
  /** What else there is to say, each a sentence. */
  const notes: string[] = [];
  const trace: string[] = [];
  const language = languageOf(run);
  let last: Connection | undefined;
  /** The first Company there was no room for, and the ones named after it. */
  let full: Nameable | undefined;
  const after: Nameable[] = [];
  for (const company of companies) {
    const already = connectionAt(run, company.url);
    if (already) {
      notes.push(
        say(language, "alreadyConnected", { name: companyName(already) }),
      );
      last = already;
      continue;
    }
    if (full || run.connections.length >= MAX_CONNECTIONS) {
      if (full) after.push(company);
      else full = company;
      continue;
    }
    try {
      const connection = await connectCompany(
        run,
        company.url,
        allowedPrivateOrigins,
      );
      if ("code" in connection) {
        notes.push(connection.error);
        last = undefined;
        continue;
      }
      added.push(connection);
      last = connection;
      const line = `Connected to ${companyName(connection)} · discovery read at ${new URL(connection.company!.discoveryUrl).pathname}`;
      trace.push(line);
      // Discovery reads public documents: the line names no account data.
      keepLines(run, connection, [line], Date.now(), false);
    } catch (error) {
      // A discovery error's message is ours, as the Connect step shows it.
      notes.push(
        say(language, "couldntConnect", {
          name: company.name,
          why: error instanceof PapDiscoveryError ? error.message : undefined,
        }),
      );
      last = undefined;
    }
  }
  const names = added.map(companyName);
  const many = added.length > 1;
  const lead = added.length ? [say(language, "connected", { names })] : [];
  const offers = added.flatMap((connection) => {
    const configured = catalog.find(
      (entry): entry is CatalogCompany =>
        "topics" in entry && originOf(entry) === originOf(connection),
    );
    return (
      capabilityNotice(companyName(connection), language, configured) ?? []
    );
  });
  if (full) {
    // No room for it: Iris asks whether to make room, and the rest of the
    // message waits with the question.
    const swap = swapQuestion(run, full, rest, catalog);
    const skipped = after.length
      ? [say(language, "notConnectedThen", { names: after.map((c) => c.name) })]
      : [];
    return {
      ...swap,
      say: [...lead, ...offers, ...notes, ...skipped, swap.say].join(" "),
      told: [...lead, ...notes, ...skipped, swap.told].join(" "),
      ...(last ? { about: last } : {}),
      changed: added.length > 0,
      trace,
    };
  }
  // The rest is asked of the Company the User named last, once connected.
  // Its answer says what it needs, a sign-in included, and nothing is said
  // of one before: a request the Company answers signed out needs none.
  const carry = !!rest && !!last;
  const next = !added.length
    ? []
    : carry
      ? []
      : [
          say(language, "askNow", { many }),
          say(language, "signInOffered", { many }),
        ];
  const dropped = rest && !last ? [say(language, "restDropped")] : [];
  const about = last ?? added.at(-1);
  return {
    say: [...lead, ...offers, ...notes, ...next, ...dropped].join(" "),
    told: [...lead, ...offers, ...notes, ...next, ...dropped].join(" "),
    ...(about ? { about } : {}),
    changed: added.length > 0,
    trace,
    ...(carry ? { rest, at: last! } : {}),
  };
}

async function remove(
  run: Run,
  companies: readonly Nameable[],
  rest: string,
  sure: boolean,
  confirmed: boolean,
  catalog: readonly Nameable[],
): Promise<Performed> {
  const notes: string[] = [];
  const trace: string[] = [];
  let about: Pick<Connection, "url"> | undefined;
  let left: Performed["left"];
  let withAccount = false;
  let removed = 0;
  const language = languageOf(run);
  // The ones that can be removed: connected, and with no approval out.
  const found: Connection[] = [];
  for (const company of companies) {
    const connection = connectionAt(run, company.url);
    const refusal = connection && removalRefusal(connection, language);
    if (!connection)
      notes.push(say(language, "notConnectedTo", { name: company.name }));
    else if (refusal) notes.push(refusal.refused.error);
    else if (!found.includes(connection)) found.push(connection);
  }
  // Asked first, all of them in one question: on words that are also
  // said about an order, and whenever access would be revoked or a
  // waiting proposal dropped. Nothing is sent or removed until then.
  if (
    found.length &&
    !confirmed &&
    (!sure || found.some((c) => c.accountToken || waitingAt(c)))
  ) {
    const origins = found.map(originOf);
    const words = [...notes, removalQuestion(language, found, rest)].join(" ");
    return {
      say: words,
      told: words,
      about: { url: found.at(-1)!.url },
      changed: false,
      trace,
      choices: [
        choice(run, { remove: origins }, catalog),
        choice(run, { keep: origins }, catalog),
      ],
      ask: { remove: origins, ...(rest ? { rest } : {}) },
    };
  }
  for (const connection of found) {
    const name = companyName(connection);
    const removal = await removeCompany(run, connection);
    if (removal.refused) {
      notes.push(removal.refused.error);
      continue;
    }
    removed++;
    about = { url: connection.url };
    left = { history: removal.history, log: removal.log };
    appendTrace(trace, removal.trace);
    if (removal.revoked !== undefined) withAccount = true;
    notes.push(
      removal.revoked
        ? say(language, "removedRevoked", { name })
        : `${say(language, "removed", { name })}${removal.notice ? ` ${removal.notice}` : ""}`,
    );
  }
  if (withAccount) notes.push(say(language, "readGone"));
  if (removed)
    notes.push(
      run.connections.length
        ? say(language, "connectAgainAnyTime", { many: removed > 1 })
        : say(language, "noCompanyNow"),
    );
  const words = notes.join(" ");
  return {
    say: words,
    told: words,
    ...(about ? { about } : {}),
    changed: removed > 0,
    ...(left ? { left } : {}),
    trace,
    ...(rest ? { rest } : {}),
  };
}
