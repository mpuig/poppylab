/**
 * Guides the model to explicit confirmation on the approval card. A
 * matching reading and tool call don't prove a user checked: both models
 * can misread the same status question as a report. This tool never
 * settles the operation or releases its approval fence.
 */
import type { ApiTool } from "@poppy-lab/pap-client";
import { proposalName } from "./approval-question";
import { readingOf, type HeldTurn } from "./chat-turn";
import { reportedIn } from "./chat-outcomes";
import { companyName, originOf } from "./connections";
import {
  outsideDirectConversation,
  wordsAllowed,
} from "./operation-disclosure";
import type { Connection, Operation } from "./runtime";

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
 * a question of the agent's is open.
 */
export function outcomeTool(
  turn: HeldTurn,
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
    description: `Directs the user to confirm the outcome of one approval after checking with the Company. This tool cannot record or confirm an outcome. The approvals whose outcome is unknown now: ${listed}.`,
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
      // Only give targeted guidance when the reading and call agree on
      // the change and outcome. Agreement isn't confirmation.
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
      if (op.state !== "uncertain")
        return {
          recorded: false,
          reason: "outcome_known",
          note: "This approval no longer has an unknown outcome. Nothing was recorded.",
        };
      return {
        recorded: false,
        reason: "confirmation_required",
        note: "Nothing was recorded. The outcome is still unknown here. Once the user has checked with the Company, direct them to confirm the outcome on the approval itself. Don't claim they already checked or that the change was done or not done.",
      };
    },
  };
}
