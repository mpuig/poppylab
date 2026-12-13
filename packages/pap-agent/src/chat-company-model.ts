import type { ApiTool } from "@poppy-lab/pap-client";
import { companyProfile } from "@poppy-lab/pap-core";
import { runModel } from "@poppy-lab/llm-adapters/server";
import { agentName } from "./agent";
import { needTool, signsIn } from "./account-needs";
import { accountNote } from "./account-permissions";
import {
  companyTools,
  readingOf,
  VOICE_STYLE_NOTE,
  type HeldTurn,
} from "./chat-turn";
import {
  accountTool,
  companiesTool,
  type CompaniesUse,
} from "./companies-tool";
import { modelProvider } from "./free-model";
import { languageNote, languageOf } from "./language";
import { asksNothing } from "./message-reading";
import { noAnswer } from "./no-answer";
import {
  operationsNote,
  operationTermsTool,
  waitingReminder,
} from "./operation-note";
import { ProposalsFull } from "./operation-store";
import { outcomeTool } from "./outcome-tool";
import { declineTool } from "./decline-tool";
import { forgetTool, type Forgot } from "./forget-tool";
import { calculateTool } from "./calculate-tool";
import { amountCheck } from "./amount-check";
import { type Connection, type Operation } from "./runtime";
import { watched, withMemory } from "./session-memory";
import { accountsIn } from "./transcript";
import { type Caller } from "./web";

/**
 * The model's turn with one Company: its tools, the conversation's last
 * turns and what the User has there. `raw` keeps what each tool it
 * called answered, in order, for "Data".
 */
export async function modelReply(
  turn: HeldTurn,
  connection: Connection,
  tools: Record<string, ApiTool>,
  caller: Caller,
  /** What Iris's own tools did this turn, and the lines they kept. */
  use: CompaniesUse,
  /** The tool that connects or removes a Company, when the page can show it. */
  connects: boolean,
  /** A question of Iris's was open when the message came. */
  questionOpen: boolean,
): Promise<{
  text: string;
  raw: unknown;
  read: Read;
  forgot: Forgot;
  /** The tools the model called, by name. */
  called: ReadonlySet<string>;
}> {
  const { scope, conversation: run } = turn;
  const called = new Set<string>();
  const companyName = connection.company!.document.organization.name;
  // The reading's language, for the note and the stream, before any word.
  await readingOf(turn);
  // A note, or a question about the conversation, asks nothing of a
  // Company: no tool that reports to one, connects one or changes
  // anything there is offered, only those that read (`companyTools`).
  const asksOf = !asksNothing(turn.reading);
  const companies = connects && asksOf ? use : undefined;
  const available = companyTools(turn, tools);
  scope.stage = "provider";
  // Each tool's answer as the Company gave it, in the order the model
  // called them, for "Data" as demo mode keeps its one answer. The model
  // itself gets each one cut short.
  const answered: Array<{ tool: string; output: unknown }> = [];
  // A proposal with nowhere to keep it ends the turn with the agent's own
  // words, whatever the model goes on to say (`ProposalsFull`).
  const stop: { full?: ProposalsFull } = {};
  const recorded = Object.fromEntries(
    Object.entries(available).map(([name, tool]) => [
      name,
      {
        ...tool,
        execute: async (input?: Record<string, unknown>) => {
          let output: unknown;
          try {
            output = await tool.execute(input);
          } catch (error) {
            if (error instanceof ProposalsFull) stop.full ??= error;
            throw error;
          }
          answered.push({ tool: name, output });
          return output;
        },
      },
    ]),
  );
  // Iris's own line from before the model, said before its answer.
  if (scope.did.before) turn.stream?.line(scope.did.before);
  // The changes whose terms the model read with `operation_terms`.
  const read: Read = [];
  // Every amount the answer states has to come from what the turn holds.
  const check = amountCheck(
    run,
    scope.trace,
    [turn.message, turn.asked, turn.typed ?? ""],
    turn.asked,
  );
  check.sources.push(scope.did.before ?? "");
  // Whether the model said or did anything: a turn that did is never
  // asked again (`withMemory`).
  const ran = { any: false };
  let wrote = false;
  const stream = turn.stream;
  // Each sentence checked for an amount with no source before it is sent.
  // Once Iris offers a Company the model would have connected, the rest
  // of its words wait for the answer: the offer may take their place, and
  // a stream never says what the answer won't (`offerAlone`).
  const checked = stream
    ? check.streamed((s) => {
        if (use.offer) return;
        use.streamed = true;
        stream.text(s);
      })
    : undefined;
  const onText = checked
    ? (piece: string) => {
        wrote = true;
        checked.push(piece);
      }
    : undefined;
  // Whether the model forgot what came before, at the User's own word.
  const forgot: Forgot = { done: false };
  // The model is sent the conversation's newest turns, after the summary
  // of the earlier ones (`session-memory.ts`), whichever Company each was
  // with, so what it read with any Company's account can be in this
  // answer and in the requests it makes: both are kept as holding those
  // accounts, and Iris's own tools are made for the turns it is sent.
  const text = await withMemory(
    turn,
    scope.trace,
    (context) => {
      scope.context = context;
      const accounts = accountsIn(run, connection, context);
      // The User's word on an approval whose outcome is unknown, which
      // only they can give: offered while one is, and no question is open.
      const outcome = questionOpen
        ? undefined
        : outcomeTool(turn, caller, use.lines, accounts);
      // Terms that waited when the User wrote, which their words may no
      // longer want: offered even when the agent's question about them
      // was open, since words that answered it never reach a model.
      const decline = declineTool(
        turn,
        connection,
        caller,
        use.lines,
        accounts,
      );
      // The Company's own words for the changes asked for here, as a
      // tool's result, marked as Company content: never in the system
      // context.
      const terms = operationTermsTool([connection], accounts, (told) =>
        read.push(...told),
      );
      // What waits for the User, said again next to their message.
      const waiting = waitingReminder([connection]);
      // "Forget what we said", in the User's own words only.
      const forget = forgetTool(turn, forgot);
      // Whether the User is signed in here, and with what: Company
      // content may say what a request needs, never what the User has.
      // Then what became of the changes asked for here, as stored: the
      // model is never left to work out whether one was done. Last, the
      // language the agent's own lines are in.
      const told = [
        accountNote(companyName, {
          signedIn: !!connection.accountToken,
          lost: !!connection.accountUnavailable,
          granted: connection.scopes ?? "",
          profile: companyProfile(connection.company!),
        }),
        operationsNote([connection], Date.now(), !!terms),
        turn.voice ? VOICE_STYLE_NOTE : undefined,
        languageNote(turn.reading?.language),
      ]
        .filter(Boolean)
        .join("\n\n");
      check.sources.push(
        told,
        waiting ?? "",
        ...context.map(({ content }) => content),
      );
      return runModel(
        modelProvider(turn.provider),
        // The roles and the words, without the Company each turn was with.
        [
          ...context.map(({ role, content }) => ({ role, content })),
          ...(waiting ? [{ role: "user" as const, content: waiting }] : []),
          { role: "user", content: turn.asked },
        ],
        // Iris's own tools, last, so no Company's tool takes their names.
        // What they answer is Iris's, not the Company's, and isn't under
        // "Data".
        check.tools(
          watched(
            named(called, {
              ...recorded,
              ...(companies
                ? { connect_company: companiesTool(turn, companies) }
                : {}),
              // A sign-in, a sign-out or a permission the User asks for,
              // which Iris only ever asks them about.
              ...(connects ? { ask_account: accountTool(turn, use) } : {}),
              ...(outcome ? { record_outcome: outcome } : {}),
              ...(decline ? { decline_proposal: decline } : {}),
              ...(terms ? { operation_terms: terms } : {}),
              ...(forget ? { forget_earlier: forget } : {}),
              // Arithmetic on amounts, exact: never the model's own.
              calculate: calculateTool(),
              // What only the User can give at this Company, asked by Iris.
              ...(signsIn(connection)
                ? { ask_user_for_access: needTool(connection) }
                : {}),
            }),
            ran,
          ),
        ),
        {
          ...turn.modelConfig,
          name: agentName(),
          onText,
          // No answer from the model, even asked again: what was done here.
          unanswered: () =>
            noAnswer(
              languageOf(run),
              answered.map((a) => ({ ...a, company: companyName })),
            ),
          // An amount with no source: asked once more, with `calculate`.
          recheck: (answer) => check.recheck(answer),
          context: told,
        },
      );
    },
    () => !ran.any && !wrote,
  ).catch((error: unknown) => {
    throw stop.full ?? error;
  });
  if (stop.full) throw stop.full;
  // The answer's last sentence, which nothing after it ended.
  checked?.end();
  return {
    text: check.final(text, languageOf(run)),
    raw: answered.length ? answered : undefined,
    read,
    forgot,
    called,
  };
}

/** The tools, each noting its name in `called` when the model calls it. */
function named<T extends { execute: (...args: never[]) => unknown }>(
  called: Set<string>,
  tools: Record<string, T>,
): Record<string, T> {
  return Object.fromEntries(
    Object.entries(tools).map(([name, tool]) => [
      name,
      {
        ...tool,
        execute: (...args: never[]) => {
          called.add(name);
          return tool.execute(...args);
        },
      },
    ]),
  );
}

/** The changes whose terms a model read this turn (`operationTermsTool`). */
export type Read = Array<{ connection: Connection; op: Operation }>;
