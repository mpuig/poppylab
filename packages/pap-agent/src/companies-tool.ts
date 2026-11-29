/**
 * "Connect with Lantern" in any language, or with a typo: the request the
 * User's own words make before any model (`connect-command.ts`) reads
 * English only, so a model turn can ask for the same with this tool. The
 * model gives the Company's name alone, and the request is carried out as
 * the typed one is: the name is matched against the catalog's Companies and
 * the conversation's (`namedCommand`) and against nothing else, never made
 * into an address, and `performCommand` connects or removes it.
 *
 * Connecting is discovery, signed out: no sign-in starts, and the User
 * signs in on the Company's own page when a request needs it. Removing is
 * never done on the model's word: Iris asks, with the buttons the typed
 * "remove …" gives, and only the User's answer removes anything.
 *
 * The connected Company's tools are no part of the turn that connects it:
 * the model is told that the next message can ask it.
 */
import type { ApiTool } from "@poppy-lab/pap-client";
import { agentName } from "./agent";
import type { HeldTurn } from "./chat-turn";
import { performCommand, type Choice } from "./company-commands";
import { namedCommand } from "./connect-command";
import { companyName, MAX_CONNECTIONS, originOf } from "./connections";
import { allowedLocalOrigins } from "./deployment";
import { nameable } from "./company-catalog";
import { languageOf } from "./language";
import { spokenText } from "./spoken";

/** What the tool did in a turn, for the answer after it. */
export type CompaniesUse = {
  /** The model called it: the turn is about the conversation's Companies. */
  used: boolean;
  /** Iris's question, with its buttons, to show after the model's answer. */
  question?: { text: string; spoken: string; choices: Choice[] };
  /** The Inspector's lines, by the Company each was for, kept already. */
  lines: Array<{ company: string; line: string }>;
};

export const newCompaniesUse = (): CompaniesUse => ({ used: false, lines: [] });

/** Calls in one turn: as many as a conversation holds Companies. */
const MOST = MAX_CONNECTIONS;

/** An address, or anything that reads like one: never a name. */
const ADDRESS = /:\/\/|[/\\@]|^\S+\.[a-z]{2,}(?::\d+)?$/i;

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
    const result = await carryOutCommand(action, command);
    results.set(key, result);
    return result;
  };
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
          : done.offer
            ? {
                note: `Nothing was connected: the name fits none exactly. ${agentName()} asks the user itself, right after your answer, whether they meant the company it names; never name a button or control.`,
              }
            : {}),
    };
  }
  return {
    description: `Connect a company to this conversation, or remove one, when the user asks for it in any language ("conéctate con …", "connecte-toi à …", "treu …"). Give the company's name, as listed here or as the conversation calls it, never an address. ${offered} Connecting reads the company's public discovery and nothing else; removing only asks the user, who confirms it. A conversation holds at most ${MOST} companies: past that, ${agentName()} asks the user whether to remove the one used least recently. Then tell the user what happened, from the result, in your own words: the result is yours, not any company's, so never quote it as a company's.`,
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
