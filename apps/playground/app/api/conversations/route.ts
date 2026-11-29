/**
 * The visitor's conversations, and the action that starts the demo over.
 * The work is the agent core's (`@poppy-lab/pap-agent/conversation-list`).
 */
import {
  conversationAction,
  conversationList,
  withAgentRuntime,
} from "@/lib/server";
import { cookies } from "next/headers";

export const runtime = "nodejs";

export async function GET() {
  return withAgentRuntime(async () => conversationList(await cookies()));
}

export async function POST(request: Request) {
  return withAgentRuntime(async () =>
    conversationAction(request, await cookies()),
  );
}
