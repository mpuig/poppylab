import type { ApiTool } from "@poppy-lab/pap-client";
import { needTool, signsIn } from "./account-needs";
import { connectionNote } from "./account-permissions";
import { calculateTool } from "./calculate-tool";
import {
  companyTools,
  readingOf,
  turnInstructions,
  type HeldTurn,
} from "./chat-turn";
import {
  accountTool,
  companiesTool,
  type CompaniesUse,
} from "./companies-tool";
import { declineTool } from "./decline-tool";
import { forgetTool, type Forgot } from "./forget-tool";
import { languageOf } from "./language";
import { asksNothing } from "./message-reading";
import {
  answerConversation,
  recordedTools,
  type ToolResult,
} from "./model-conversation";
import { noAnswer } from "./no-answer";
import {
  operationsNote,
  operationTermsTool,
  waitingReminder,
} from "./operation-note";
import { ProposalsFull } from "./operation-store";
import { outcomeTool } from "./outcome-tool";
import type { Connection, Operation } from "./runtime";
import { accountsIn } from "./transcript";
import type { Caller } from "./web";

/** The changes whose terms the model read with `operation_terms`. */
export type Read = Array<{ connection: Connection; op: Operation }>;

/** Ordinary single-Company chat. Account, proposal and conversation
 * management tools depend on the accounts in the actual model context. */
export async function modelReply(
  turn: HeldTurn,
  connection: Connection,
  tools: Record<string, ApiTool>,
  caller: Caller,
  use: CompaniesUse,
  mode: "single" | "companies",
  questionOpen: boolean,
) {
  const run = turn.conversation;
  const companyName = connection.company!.document.organization.name;
  await readingOf(turn);
  const called = new Set<string>();
  const answered: ToolResult[] = [];
  const read: Read = [];
  const forgot: Forgot = { done: false };
  let full: ProposalsFull | undefined;
  const recorded = recordedTools(
    companyTools(turn, tools),
    answered,
    (error) => {
      if (error instanceof ProposalsFull) full ??= error;
    },
  );
  const text = await answerConversation(turn, {
    prepare(context) {
      const local: Record<string, ApiTool> = {};
      const accounts = accountsIn(run, connection, context);
      if (mode === "companies") {
        if (!asksNothing(turn.reading))
          local.connect_company = companiesTool(turn, use);
        local.ask_account = accountTool(turn, use);
      }
      // Only the user can report an unknown outcome. An open question
      // blocks reports but not a request to withdraw terms.
      const outcome = questionOpen
        ? undefined
        : outcomeTool(turn, caller, use.lines, accounts);
      if (outcome) local.record_outcome = outcome;
      const decline = declineTool(
        turn,
        connection,
        caller,
        use.lines,
        accounts,
      );
      if (decline) local.decline_proposal = decline;
      const terms = operationTermsTool([connection], accounts, (told) =>
        read.push(...told),
      );
      if (terms) local.operation_terms = terms;
      const waiting = waitingReminder([connection]);
      const forget = forgetTool(turn, forgot);
      if (forget) local.forget_earlier = forget;
      local.calculate = calculateTool();
      if (signsIn(connection)) local.ask_user_for_access = needTool(connection);
      const instructions = turnInstructions(
        turn,
        connectionNote(connection),
        operationsNote([connection], Date.now(), !!local.operation_terms),
      );
      // Agent tools always win collisions with Company names.
      const available = Object.fromEntries(
        Object.entries({ ...recorded, ...local }).map(([name, tool]) => [
          name,
          {
            ...tool,
            execute: (input?: Record<string, unknown>) => {
              called.add(name);
              return tool.execute(input);
            },
          },
        ]),
      );
      return { instructions, tools: available, waiting };
    },
    sentence(s) {
      // The page may replace the model's answer with a connection offer.
      if (use.offer) return;
      use.streamed = true;
      turn.stream!.text(s);
    },
    unanswered: () =>
      noAnswer(
        languageOf(run),
        answered.map((a) => ({ ...a, company: companyName })),
      ),
    finish() {
      // Even when the SDK turns the failure into a model-visible result.
      if (full) throw full;
    },
  });
  return {
    text,
    raw: answered.length ? answered : undefined,
    read,
    forgot,
    called,
  };
}
