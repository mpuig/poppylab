import { withAgentIdentity } from "@/lib/agent-identity";
import { identity } from "@poppy-lab/pap-agent/runtime";
export const dynamic = "force-dynamic";
export async function GET() {
  return withAgentIdentity(async () =>
    Response.json(
      { keys: [(await identity()).publicKey] },
      { headers: { "Cache-Control": "public, max-age=300" } },
    ),
  );
}
