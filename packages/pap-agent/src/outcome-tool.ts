/**
 * The User's word on an approval whose outcome is unknown, given in their
 * own words to a model turn. The model says which change the User meant,
 * and this tool records it.
 *
 * The model only names the change. The guardrails are here, in code:
 *
 * - Recorded only when this turn's reading of the User's own message
 *   (`message-reading.ts`) names that change, as what the User reports,
 *   with the same outcome: the reading had no Company content, and the
 *   model's call alone, which may follow what a Company wrote, records
 *   nothing.
 * - Offered only while an approval in the conversation has an unknown
 *   outcome, and never while a question of the agent's is open, since a
 *   reply is that question's first and an outcome can't be taken back.
 * - One operation per call, found by its ID among this conversation's own
 *   operations and nowhere else, never one proposed in the User's Direct
 *   Conversation (§8.10), which the model is told nothing of. Each is
 *   named from its terms only where the model may be told them
 *   (`wordsAllowed`); otherwise by ID alone.
 * - Recorded through the account route's own `settle`, with its checks:
 *   an operation whose outcome is known is answered `outcome_known`, as the
 *   page's buttons and `/api/v1` are, and nothing is sent to the Company.
 */
import type { ApiTool } from "@poppy-lab/pap-client";
import { actOn } from "./account";
import { proposalName } from "./approval-question";
import { readingOf, type HeldTurn } from "./chat-turn";
import { reportedIn } from "./chat-outcomes";
import type { CompaniesUse } from "./companies-tool";
import { companyName, originOf } from "./connections";
import {
  outsideDirectConversation,
  wordsAllowed,
} from "./operation-disclosure";
import type { Connection, Operation } from "./runtime";
import type { Caller } from "./web";

/** The approvals the description lists, at most. */
const LISTED = 20;

/** Every approval in the conversation whose outcome is unknown. */
const unknownOutcomes = (connections: readonly Connection[]) =>
  connections.flatMap((connection) =>
    Object.values(connection.operations ?? {})
      .filter((op) => op.state === "uncertain" && outsideDirectConversation(op))
      .map((op) => ({ connection, op })),
  );

/**
 * The tool for a model turn, or none: no approval's outcome is unknown, or
 * a question of the agent's is open. The Inspector's lines of what it
 * records go to `lines`, kept already, under the Company each is for.
 */
export function outcomeTool(
  turn: HeldTurn,
  caller: Caller,
  lines: CompaniesUse["lines"],
  /** The accounts the turn holds (`accountsIn`), for `wordsAllowed`. */
  accounts: readonly string[],
): ApiTool | undefined {
  const run = turn.conversation;
  if (run.asking || turn.noDecisions) return undefined;
  const unknown = unknownOutcomes(run.connections);
  if (!unknown.length) return undefined;
  const listed = unknown
    .slice(0, LISTED)
    .map(({ connection, op }) => {
      const name = companyName(connection);
      return wordsAllowed(connection, op, accounts)
        ? `${op.operation_id} at ${name}: ${proposalName(op, name)}`
        : `${op.operation_id} at ${name}`;
    })
    .join("; ");
  return {
    description: `Records what the user found when they checked with the Company about one approval whose outcome is unknown: whether that change was done. Call it only when the user has said, for that one change, whether it was done; when it isn't clear which change they mean or what they found, ask them instead. One change per call. Nothing is sent to the Company: it is kept as the user's word. The approvals whose outcome is unknown now: ${listed}.`,
    schema: {
      type: "object",
      properties: {
        operation_id: { type: "string", maxLength: 256 },
        outcome: { type: "string", enum: ["done", "not_done"] },
        company: {
          type: "string",
          maxLength: 120,
          description:
            "The Company's name, only when two Companies list the same ID.",
        },
      },
      required: ["operation_id", "outcome"],
      additionalProperties: false,
    },
    execute: async (input) => {
      const { operation_id, outcome, company } = (input ?? {}) as Record<
        string,
        unknown
      >;
      if (
        typeof operation_id !== "string" ||
        (outcome !== "done" && outcome !== "not_done") ||
        (company !== undefined && typeof company !== "string")
      )
        return {
          recorded: false,
          note: "Give one operation_id from the list, and outcome done or not_done. Nothing was recorded.",
        };
      // This conversation's operations only, as they are now.
      const found: Array<{ connection: Connection; op: Operation }> =
        run.connections.flatMap((connection) => {
          const op = connection.operations?.[operation_id];
          return op &&
            outsideDirectConversation(op) &&
            (company === undefined ||
              company.trim().toLowerCase() ===
                companyName(connection).toLowerCase() ||
              originOf({ url: company }) === originOf(connection))
            ? [{ connection, op }]
            : [];
        });
      if (!found.length)
        return {
          recorded: false,
          reason: "not_found",
          note: "No approval in this conversation has that ID. Nothing was recorded.",
        };
      if (found.length > 1)
        return {
          recorded: false,
          reason: "ambiguous",
          note: "Two Companies list that ID: give the Company's name too. Nothing was recorded.",
        };
      const { connection, op } = found[0]!;
      // The User's own word, not the model's: this turn's reading of
      // their message names this change, as what they report, with the
      // same outcome.
      const reading = await readingOf(turn);
      const read = reading?.outcome;
      if (
        !read ||
        !reportedIn(turn, reading.because) ||
        read.kind !== "reports" ||
        read.found !== outcome ||
        read.about.op.operation_id !== op.operation_id ||
        originOf(read.about.connection) !== originOf(connection)
      )
        return {
          recorded: false,
          reason: "not_reported",
          note: "Nothing was recorded: the user's own message doesn't say that for this change. Don't say that it was recorded; ask the user what they found, if it isn't clear.",
        };
      // The same handler as the page's buttons and `/api/v1`'s `settle`.
      const answer = await actOn(
        run,
        connection,
        {
          action: "settle",
          company: connection.url,
          id: op.operation_id,
          revision: op.revision,
          outcome,
        },
        caller,
        turn.approval,
      );
      const body = (answer.body ?? {}) as {
        code?: unknown;
        error?: unknown;
        trace?: unknown;
      };
      if (Array.isArray(body.trace))
        for (const line of body.trace)
          if (typeof line === "string")
            lines.push({ company: originOf(connection), line });
      if (answer.status !== 200)
        return {
          recorded: false,
          ...(typeof body.code === "string" ? { reason: body.code } : {}),
          note: `${typeof body.error === "string" ? body.error : "It couldn't be recorded."} Nothing was recorded.`,
        };
      // What the page shows of every Company, this one's operation too.
      turn.scope.did.changed = true;
      return {
        recorded: true,
        operation_id: op.operation_id,
        outcome,
        note: `Recorded as the user's word: ${companyName(connection)} didn't confirm it, and nothing was sent to it. ${outcome === "done" ? "That approval won't be sent again." : "That approval won't be sent again; the user can ask for the change again."} Say so in one sentence.`,
      };
    },
  };
}
