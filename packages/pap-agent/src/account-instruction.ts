import type { AccountRequest } from "./account-request";
import { companyName } from "./connections";
import { parseInstruction } from "./standing-instructions";
import {
  setStandingInstruction,
  standingInstructionsView,
} from "./standing-instruction-store";
import { json } from "./web";

const headers = { "Cache-Control": "no-store" };

/**
 * `instruction`: the User's standing instruction at this Company. A limit
 * sets it for the account signed in here, and setting it again confirms
 * one that is off (`standing-instruction-store.ts`); null removes it.
 * Answers every instruction the conversation's Companies have, as each
 * applies now. Nothing goes to the Company: the instruction is the
 * User's, kept by their agent.
 */
export async function setInstruction({
  run,
  connection,
  caller,
  body,
}: AccountRequest) {
  const user = caller.user();
  const next =
    body.instruction === null ? null : parseInstruction(body.instruction);
  if (!user || (body.instruction !== null && !next))
    return json(
      {
        code: "invalid_request",
        error:
          "Send a limit in whole cents, above 0 and at most 100000, with a three-letter currency code, or null to remove it.",
      },
      { status: 400, headers },
    );
  if (next && (!connection.accountToken || connection.accountUnavailable))
    return json(
      {
        code: "signin_required",
        next: "signin",
        error: `Sign in at ${companyName(connection)} first: a standing instruction is set for the account you are signed in with there.`,
      },
      { status: 409, headers },
    );
  await setStandingInstruction(user, connection, next);
  return json(
    { instructions: await standingInstructionsView(user, run) },
    { headers },
  );
}
