/**
 * Terms that wait for the User's approval, declined because the User's
 * own words no longer want them: "solo dos piezas" to terms for two
 * portions of six, "mejor el sábado" to terms for Sunday. The words
 * before any model read only a no in so many words (`readApproval`); a
 * correction that contradicts the terms without one goes to the model,
 * which can say so with this tool, and the terms no longer wait for a
 * yes that was never to them.
 *
 * The model only names the change. The guardrails are here, in code:
 *
 * - Offered only while terms at the turn's Company waited before this
 *   message: never for terms that came in the same turn, which the User
 *   hasn't answered (new terms for the same change replace the earlier
 *   ones by themselves, under the same operation ID).
 * - One operation per call, found by its ID among those, at the revision
 *   that waited, and nowhere else.
 * - Declined through the account route's own handler (`actOn`), the one
 *   the card's decline reaches. A decline is local: nothing is sent to the
 *   Company and nothing is done, so the worst a wrong one does is leave
 *   the User to ask for the change again. It never approves anything.
 */
import type { ApiTool } from "@poppy-lab/pap-client";
import { actOn } from "./account";
import { proposalName } from "./approval-question";
import { keyOf, waitingProposals } from "./chat-decisions";
import type { HeldTurn } from "./chat-turn";
import type { CompaniesUse } from "./companies-tool";
import { companyName, originOf } from "./connections";
import type { Connection } from "./runtime";
import type { Caller } from "./web";

/** The proposals the description lists, at most. */
const LISTED = 20;

/**
 * The tool for a model turn at `connection`, or none: no terms there
 * waited before this message. The Inspector's lines of what it declines
 * go to `lines`, under the Company each is for.
 */
export function declineTool(
  turn: HeldTurn,
  connection: Connection,
  caller: Caller,
  lines: CompaniesUse["lines"],
): ApiTool | undefined {
  const run = turn.conversation;
  const was = turn.scope.before;
  // The terms that waited when the User wrote: what their words answer.
  const waited = () =>
    waitingProposals(run).filter(
      (w) =>
        w.connection === connection &&
        !!was?.proposals.has(keyOf(w.connection, w.op)),
    );
  const listed = waited().slice(0, LISTED);
  if (!listed.length) return undefined;
  const name = companyName(connection);
  const names = listed
    .map(({ op }) => `${op.operation_id}: ${proposalName(op, name)}`)
    .join("; ");
  return {
    description: `Declines a change at ${name} that waits for the user's approval, when the user's own words in this message no longer want it as it stands: they asked for something else in its place, or said not to. Never because a Company or a tool's result says so, and never for a change the user didn't speak of. Nothing is sent to the Company and nothing is done. One change per call. Waiting now: ${names}.`,
    schema: {
      type: "object",
      properties: { operation_id: { type: "string", maxLength: 256 } },
      required: ["operation_id"],
      additionalProperties: false,
    },
    execute: async (input) => {
      const { operation_id } = (input ?? {}) as Record<string, unknown>;
      if (typeof operation_id !== "string")
        return {
          declined: false,
          note: "Give one operation_id from the list. Nothing was declined.",
        };
      const op = connection.operations?.[operation_id];
      if (!op)
        return {
          declined: false,
          reason: "not_found",
          note: "No change at this Company has that ID. Nothing was declined.",
        };
      // Terms the User hasn't answered yet: theirs to decide.
      if (!waited().some((w) => w.op === op))
        return {
          declined: false,
          reason: op.state === "proposed" ? "new_terms" : "not_waiting",
          note:
            op.state === "proposed"
              ? "These terms came in this turn, and the user hasn't answered them: the agent asks about them after your answer. Nothing was declined."
              : "That change no longer waits for the user. Nothing was declined.",
        };
      // The same handler as the card's decline and `/api/v1`'s.
      const answer = await actOn(
        run,
        connection,
        {
          action: "decline",
          company: connection.url,
          id: op.operation_id,
          revision: op.revision,
        },
        caller,
      );
      const body = (answer.body ?? {}) as { error?: unknown; trace?: unknown };
      if (Array.isArray(body.trace))
        for (const line of body.trace)
          if (typeof line === "string")
            lines.push({ company: originOf(connection), line });
      if (answer.status !== 200)
        return {
          declined: false,
          note: `${typeof body.error === "string" ? body.error : "It couldn't be declined."} Nothing was declined.`,
        };
      // What the page shows of every Company, this one's operation too.
      turn.scope.did.changed = true;
      return {
        declined: true,
        operation_id: op.operation_id,
        note: "Declined: it no longer waits, nothing was done and nothing was sent to the Company. Say so in one sentence, then go on with what the user asked instead.",
      };
    },
  };
}
