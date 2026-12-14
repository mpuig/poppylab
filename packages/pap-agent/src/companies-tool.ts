/**
 * Iris's own tools for the conversation's Companies and the User's
 * sign-ins, for a model turn: `connect_company` and `ask_account`. They
 * cover what the reading of the User's message (`message-reading.ts`)
 * didn't carry out before the turn, such as when it came too late.
 *
 * `connect_company`: the model gives a Company's name alone, matched
 * exactly against the catalog's Companies and the conversation's
 * (`namedCommand`) and against nothing else, never made into an address,
 * and `performCommand` connects or removes it.
 *
 * Connecting is discovery, signed out: no sign-in starts, and the User
 * signs in on the Company's own page when a request needs it. It goes
 * ahead only for a Company the User asked for this turn (`userAskedFor`):
 * their yes to Iris's offer of it, or a request in which the reading finds
 * the User naming it, or asking to connect it, and in whose words its
 * exact name is. Any other the model would connect is never connected:
 * it is offered instead, with the button and the open question a yes
 * answers. A turn the reading says asks nothing of a Company (a note, a
 * question about the conversation) has no such tool at all (`chat.ts`).
 * Removing is never done on the model's word: Iris asks, with the
 * buttons a removal's question has, and only the User's answer removes
 * anything.
 *
 * `ask_account`: a sign-in, a sign-out, change permission or access at a
 * connected Company, which the model only ever asks the User about, with
 * Iris's own question and button (`accountAsk`): nothing is signed in or
 * out, and no permission changes, until the User answers.
 *
 * The connected Company's tools are no part of the turn that connects it:
 * the model is told that the next message can ask it.
 */
import type { ApiTool } from "@poppy-lab/pap-client";
import { agentName } from "./agent";
import type { HeldTurn } from "./chat-turn";
import { accountAsk, type AccountVerb } from "./chat-sign-in";
import {
  connectOfferChoice,
  performCommand,
  type Choice,
} from "./company-commands";
import { namedBy, pointsAt, type Nameable } from "./company-names";
import { namedCommand } from "./connect-command";
import {
  companyName,
  connectionAt,
  MAX_CONNECTIONS,
  originOf,
} from "./connections";
import { allowedLocalOrigins } from "./deployment";
import { nameable } from "./company-catalog";
import { languageOf } from "./language";
import { say } from "./lines";
import { asksNothing } from "./message-reading";
import type { Connection } from "./runtime";
import { spokenText } from "./spoken";

/** What the tool did in a turn, for the answer after it. */
export type CompaniesUse = {
  /** The model called it: the turn is about the conversation's Companies. */
  used: boolean;
  /**
   * Iris's question about the conversation's Companies (a removal, a swap,
   * which one) or the User's sign-ins, with its buttons, to show after
   * the model's answer, kept with the Company it is about and its accounts.
   */
  question?: {
    text: string;
    spoken: string;
    choices: Choice[];
    about?: Connection;
    accounts?: string[];
  };
  /**
   * Iris's offer of a Company the model would have connected
   * (`offerInstead`), and the open question a yes answers: asked only when
   * nothing else is (`chat.ts`), as the turn's one question.
   */
  offer?: {
    text: string;
    spoken: string;
    choices: Choice[];
    company: Nameable;
    asking: { company: string; name: string; asked: string };
  };
  /** A call connected, removed or asked about a Company besides an offer. */
  acted?: boolean;
  /**
   * Some of the model's words were streamed before the offer: they are
   * the answer's, and the offer can't take their place.
   */
  streamed?: boolean;
  /** The Inspector's lines, by the Company each was for, kept already. */
  lines: Array<{ company: string; line: string }>;
};

export const newCompaniesUse = (): CompaniesUse => ({ used: false, lines: [] });

/** Calls in one turn: as many as a conversation holds Companies. */
const MOST = MAX_CONNECTIONS;

/** An address, or anything that reads like one: never a name. */
const ADDRESS = /:\/\/|[/\\@]|^\S+\.[a-z]{2,}(?::\d+)?$/i;

/**
 * Whether the User asked for this Company this turn: their yes to Iris's
 * offer of it (`HeldTurn.offer`); or their own typed words, in a message
 * the reading says asks something of a Company, name it or ask to
 * connect it (`Reading.mentions`, a `connect` command), and hold its
 * full name (`pointsAt` of its whole names: "Lantern Noodle Bar"). The
 * one consent every way of connecting a Company shares: the routing
 * question's offer, a typed command and `connect_company`. Never the
 * model's reading alone, never on a note or a question about the
 * conversation, and never a word that only begins a name ("lantern", in
 * a sentence about a festival) or one for what a Company sells ("my
 * restaurant budget"): that asks for no Company, and none is connected
 * for it, only offered.
 */
export function userAskedFor(
  turn: Pick<HeldTurn, "offer" | "reading" | "written">,
  company: Nameable,
): boolean {
  const origin = originOf(company);
  if (turn.offer && originOf({ url: turn.offer.company }) === origin)
    return true;
  const { reading, written } = turn;
  if (!reading || written === undefined || asksNothing(reading)) return false;
  const command = reading.command;
  const meant =
    reading.mentions.includes(origin) ||
    (!!command &&
      command !== "forget" &&
      command.verb === "connect" &&
      command.companies.includes(origin));
  return meant && pointsAt(written, company, true);
}

/**
 * The tool, for a turn on a page that shows several Companies. Calls are
 * carried out one at a time, in the order the model made them.
 */
export function companiesTool(turn: HeldTurn, use: CompaniesUse): ApiTool {
  const { conversation: run, catalog } = turn;
  const offered = catalog.length
    ? `The companies offered by name are ${catalog.map((c) => c.name).join(", ")}.`
    : "No company is offered by name here: only connected companies can be named.";
  let queue: Promise<unknown> = Promise.resolve();
  let calls = 0;
  /** What each request of this turn did, by what it asked. */
  const results = new Map<string, Record<string, unknown>>();
  const known = () => ({
    connected: run.connections.map((c) => nameable(c, catalog)),
    catalog,
  });
  const carryOut = async (input?: Record<string, unknown>) => {
    const { company, action = "connect" } = (input ?? {}) as {
      company?: unknown;
      action?: unknown;
    };
    if (
      typeof company !== "string" ||
      !company.trim() ||
      company.length > 120 ||
      (action !== "connect" && action !== "remove")
    )
      return {
        done: false,
        reason:
          "Give action connect or remove, and the company's name, at most 120 characters.",
      };
    use.used = true;
    if (++calls > MOST)
      return {
        done: false,
        reason: `At most ${MOST} companies are connected or removed in one turn.`,
      };
    if (ADDRESS.test(company.trim()))
      return {
        done: false,
        reason: `Companies are connected by name, never by an address. ${offered} The user can connect another company by giving its address in their own message ("connect to https://…").`,
      };
    const command = namedCommand(action, company, known());
    // The same Company twice in one turn: the User asked once, and what
    // was done the first time is what happened.
    const key = `${action} ${
      "companies" in command
        ? command.companies.map((c) => originOf(c)).join(" ")
        : company.trim().toLowerCase()
    }`;
    const before = results.get(key);
    if (before)
      return {
        ...before,
        note: "Already done in this turn, as the result says: nothing more was changed. Say what happened once.",
      };
    // A Company the User didn't ask for this turn is offered, never
    // connected: the model's reading of a message is no request.
    const unasked =
      action === "connect" && "companies" in command
        ? command.companies.find(
            (c) => !connectionAt(run, c.url) && !userAskedFor(turn, c),
          )
        : undefined;
    const result = unasked
      ? offerInstead(unasked)
      : await carryOutCommand(action, command);
    results.set(key, result);
    return result;
  };
  /**
   * The agent's offer of a Company the model would have connected, with
   * its button: the open question a yes answers (`Asking.connect`), as
   * for a request that looks like one for it. Nothing is connected.
   */
  function offerInstead(company: Nameable): Record<string, unknown> {
    const language = languageOf(run);
    // The User's request waits with the question: their yes connects it
    // and goes on with the request there, with no second offer.
    const asked = turn.asked.trim();
    const words = say(language, "offerConnect", {
      name: company.name,
      goOn: !!asked,
    });
    use.offer = {
      text: words,
      spoken: spokenText(words, language),
      choices: [connectOfferChoice(run, company, catalog)],
      company,
      asking: { company: company.url, name: company.name, asked },
    };
    return {
      done: "not_connected",
      companies_now: run.connections.map((c) => ({ name: companyName(c) })),
      note: `Nothing was connected: the user's message doesn't ask for ${company.name}. When you answer anything else too, ask once, in one sentence, whether to connect it and go on with their request; ${agentName()} adds the choice. Never say it is connected, and never name a button or control.`,
    };
  }
  async function carryOutCommand(
    action: "connect" | "remove",
    command: ReturnType<typeof namedCommand>,
  ): Promise<Record<string, unknown>> {
    const done = await performCommand(
      run,
      command,
      catalog,
      [...allowedLocalOrigins()],
      false,
    );
    use.acted = true;
    // The same bookkeeping as the typed request's (`chooseCompany`).
    if (done.ask) run.removing = done.ask;
    if (done.offer) run.asking = { connect: done.offer };
    if (done.changed) turn.scope.did.changed = true;
    if (done.choices?.length && (done.ask || done.offer || "which" in command))
      use.question = {
        text: done.say,
        spoken: spokenText(done.say, languageOf(run)),
        choices: done.choices,
      };
    if (done.about)
      for (const line of done.trace)
        use.lines.push({ company: originOf(done.about), line });
    const connected = run.connections.map((c) => ({
      name: companyName(c),
      signed_in: !!c.accountToken && !c.accountUnavailable,
    }));
    return {
      done: done.changed
        ? action === "connect"
          ? "connected"
          : "removed"
        : done.ask?.connect
          ? "swap_waits_for_the_user"
          : done.ask
            ? "removal_waits_for_the_user"
            : "nothing_changed",
      // Iris's words for what happened, without a Company's own.
      what_happened: done.told,
      companies_now: connected,
      ...(done.changed && action === "connect"
        ? {
            note: "Discovery was read and nothing else was sent: the user is signed out there, and signing in is offered on that company's own page when a request needs their account. Its tools aren't part of this turn: the user's next message can ask it.",
          }
        : {}),
      ...(done.ask?.connect
        ? {
            note: `The conversation holds as many companies as it can. Nothing was removed or connected: ${agentName()} asks the user itself, right after your answer, whether to remove one to make room. Say in one sentence that it is full; never name a button or control.`,
          }
        : done.ask
          ? {
              note: `Nothing was removed. ${agentName()} asks the user itself, right after your answer, to confirm or keep it; never name a button or control.`,
            }
          : {}),
    };
  }
  return {
    description: `Connect a company to this conversation, or remove one, when the user asks for it, in any language and however they word it. Give the company's name, as listed here or as the conversation calls it, never an address. ${offered} Connecting reads the company's public discovery and nothing else, and only for a company the user asked for or agreed to: for any other, call it too: nothing is connected, and its result says how to offer it. Removing only asks the user, who confirms it. A conversation holds at most ${MOST} companies: past that, ${agentName()} asks the user whether to remove the one used least recently. Then tell the user what happened, from the result, in your own words: the result is yours, not any company's, so never quote it as a company's.`,
    schema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["connect", "remove"] },
        company: {
          type: "string",
          maxLength: 120,
          description: 'The company\'s name, such as "Lantern Noodle Bar".',
        },
      },
      required: ["action", "company"],
      additionalProperties: false,
    },
    execute: (input) => {
      const next = queue.then(() => carryOut(input));
      queue = next.catch(() => {});
      return next;
    },
  };
}

/** The tool's actions, as the agent's own code names them (`AccountVerb`). */
const ACCOUNT_ACTIONS: Record<string, AccountVerb> = {
  sign_in: "signin",
  sign_out: "signout",
  change_permission: "write",
  access: "access",
};

/**
 * `ask_account`: the model asks the User about a sign-in, a sign-out,
 * change permission or access at a connected Company, by its name or at
 * the one there is. Iris asks, with its own question and button, right
 * after the model's answer; nothing is done until the User answers.
 */
export function accountTool(turn: HeldTurn, use: CompaniesUse): ApiTool {
  const run = turn.conversation;
  return {
    description: `Ask the user before signing in, signing out, asking for the permission to make changes, or asking for access at a connected company, when the user asks for one of these, in any language and however they word it. It only asks: ${agentName()} asks the user itself, with its own button, right after your answer, and nothing is signed in or out and no permission changes until they answer. Give the company's name as the conversation calls it, or none for the one there is.`,
    schema: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: Object.keys(ACCOUNT_ACTIONS),
        },
        company: { type: "string", maxLength: 120 },
      },
      required: ["action"],
      additionalProperties: false,
    },
    execute: async (input) => {
      const { action, company } = (input ?? {}) as {
        action?: unknown;
        company?: unknown;
      };
      const verb =
        typeof action === "string" ? ACCOUNT_ACTIONS[action] : undefined;
      if (!verb || (company !== undefined && typeof company !== "string"))
        return {
          asked: false,
          reason: `Give an action of ${Object.keys(ACCOUNT_ACTIONS).join(", ")}, and the company's name or none.`,
        };
      use.used = true;
      if (use.question)
        return {
          asked: false,
          reason: `${agentName()} already asks the user something after your answer this turn: one question at a time.`,
        };
      const connected = run.connections.map((c) => ({
        ...nameable(c, turn.catalog),
        item: c,
      }));
      const named =
        typeof company === "string" && company.trim()
          ? namedBy(company, connected).map((c) => c.item)
          : [];
      if (typeof company === "string" && company.trim() && !named.length)
        return {
          asked: false,
          reason: `No connected company goes by that name. Connected: ${run.connections.map(companyName).join(", ") || "none"}.`,
        };
      const asked = accountAsk(turn, verb, named);
      if (!asked.choices.length)
        return { asked: false, what_happened: asked.text };
      use.question = {
        text: asked.text,
        spoken: asked.spoken ?? spokenText(asked.text, languageOf(run)),
        choices: asked.choices,
        ...(asked.about ? { about: asked.about } : {}),
        accounts: asked.accounts,
      };
      return {
        asked: true,
        note: `${agentName()} asks the user itself, right after your answer: say in one sentence what it asks, and never name a button or control.`,
      };
    },
  };
}
