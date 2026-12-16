/** An explicit host control, not a model tool, chat message or HTTP field.
 * Forget model context, not the visible transcript or operation evidence. */
import { acquireRun, loadRun, saveRun } from "./runs";
import { forgetEarlier } from "./session-memory";
import type { Caller } from "./web";

export async function forgetConversationMemory(
  caller: Caller,
  conversation: string,
): Promise<"forgotten" | "unavailable" | "busy" | "unconfirmed"> {
  if (!caller.authentic || !caller.localDev) return "unavailable";
  const visitor = caller.user(false);
  if (!visitor) return "unavailable";
  try {
    const held = await acquireRun(visitor, conversation);
    if (!held) return "unavailable";
    if (held === "busy") return "busy";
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
