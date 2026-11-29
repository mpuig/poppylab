/**
 * The chat, as the page speaks it (docs/chat-continuity.md). The turn
 * itself is the agent core's (`@poppy-lab/pap-agent/chat`).
 */
import { chat, withAgentRuntime } from "@/lib/server";
import { cookies } from "next/headers";

export const runtime = "nodejs";

export async function POST(request: Request) {
  return withAgentRuntime(async () => chat(request, await cookies()));
}
