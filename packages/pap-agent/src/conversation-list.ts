/**
 * The visitor's conversations, or the agent account's when the browser is
 * signed in to one: a list for the Conversations view, and the one action
 * that starts the demo over, and the one that hands the server the
 * standing instructions a browser kept. Only names and times leave here;
 * a conversation's words come from `/api/account?conversation=`.
 */
import { serving } from "./deployment";
import { ConversationReadConflict, listConversations, resetDemo } from "./runs";
import { overBudget, conversationReadConflictReply } from "./limits";
import {
  clearStandingInstructions,
  importStandingInstructions,
} from "./standing-instruction-store";
import {
  browserCaller,
  browserUser,
  readJson,
  toResponse,
  type CookieStore,
} from "./web";

const headers = { "Cache-Control": "no-store" };
const disabled = () =>
  Response.json(
    { error: "Conversations are disabled on this deployment." },
    { status: 403, headers },
  );

/** `GET /api/conversations`. */
export async function conversationList(cookies: CookieStore) {
  if (!serving()) return disabled();
  const visitor = await browserUser(cookies);
  try {
    return Response.json(
      { conversations: visitor ? await listConversations(visitor) : [] },
      { headers },
    );
  } catch (error) {
    if (error instanceof ConversationReadConflict)
      return toResponse(conversationReadConflictReply());
    throw error;
  }
}

/**
 * `POST /api/conversations`: `{ action: "reset-demo" }`, which also
 * removes the standing instructions, or `{ action: "import-instructions",
 * instructions }`, the ones a browser kept before the agent kept them,
 * by Company origin, each taken once and unconfirmed
 * (`importStandingInstructions`).
 */
export async function conversationAction(
  request: Request,
  cookies: CookieStore,
) {
  if (!serving()) return disabled();
  const caller = await browserCaller(request, cookies);
  if (!caller.authentic)
    return Response.json(
      { error: "Same-origin requests required" },
      { status: 403, headers },
    );
  const visitor = caller.user(true);
  const limited = await overBudget(caller.ip, visitor, "account");
  if (limited) return toResponse(limited);
  let body: { action?: unknown; instructions?: unknown } | null;
  try {
    body = (await readJson(request, 4096)) as typeof body;
  } catch {
    body = null;
  }
  if (body?.action === "import-instructions")
    return Response.json(
      {
        imported: await importStandingInstructions(visitor, body.instructions),
      },
      { headers },
    );
  if (body?.action !== "reset-demo")
    return Response.json({ error: "Unknown action" }, { status: 400, headers });
  const complete = await resetDemo(visitor);
  // Even a partial reset may have changed the test customers' accounts.
  await clearStandingInstructions(visitor);
  if (!complete)
    return Response.json(
      {
        code: "conversation_reset_conflict",
        error: "The reset could not finish. Reload and try again.",
      },
      { status: 409, headers },
    );
  return Response.json({ reset: true }, { headers });
}
