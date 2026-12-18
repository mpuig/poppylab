/** An explicit host control, not a model tool, chat message or HTTP field.
 * Forget model context, not the visible transcript or operation evidence. */
import { acquireRun, loadRun, saveRun } from "./runs";
import { forgetEarlier } from "./session-memory";
import type { Caller } from "./web";

export async function forgetConversationMemory(
  caller: Caller,
  conversation: string,
  snapshot?: { version: number; before: number },
): Promise<"forgotten" | "unavailable" | "busy" | "unconfirmed"> {
  if (!caller.authentic || !caller.localDev) return "unavailable";
  const visitor = caller.user(false);
  if (!visitor) return "unavailable";
  try {
    const held = await acquireRun(visitor, conversation, snapshot?.version);
    if (!held) return "unavailable";
    if (held === "busy") return "busy";
    if (snapshot)
      held.statusSnapshot = { version: held.version, before: snapshot.before };
    forgetEarlier(held.run);
    const generation = held.run.memoryGeneration;
    await saveRun(visitor, held);
    const saved = await loadRun(visitor, conversation);
    return generation && saved?.run.memoryGeneration === generation
      ? "forgotten"
      : "unconfirmed";
  } catch {
    // Ambiguous writes are not success and must not trigger another reset.
    return "unconfirmed";
  }
}
