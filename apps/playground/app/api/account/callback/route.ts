/**
 * Where a Company's consent page sends the browser back (§4.2). The sign-in
 * is completed by the agent core (`@poppy-lab/pap-agent/sign-in-callback`).
 */
import { signInCallback, withAgentRuntime } from "@/lib/server";
import { cookies } from "next/headers";

export const runtime = "nodejs";

export async function GET(request: Request) {
  return withAgentRuntime(async () => signInCallback(request, await cookies()));
}
