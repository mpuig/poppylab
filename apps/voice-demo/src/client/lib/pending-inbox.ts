import type { AgentEvent } from "../../shared/types.ts";

export function affectsPendingInbox(event: AgentEvent): boolean {
  // Even a transcript edit can open, replace or consume a question. An
  // opening state also covers changes missed since the previous connection.
  // Session termination clears the inbox instead of asking for it again.
  return event.type !== "session.ended";
}
