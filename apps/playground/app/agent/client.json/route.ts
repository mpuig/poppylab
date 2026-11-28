import { withAgentIdentity } from "@/lib/agent-identity";
import { agentName } from "@poppy-lab/pap-agent/agent";
import { configuredAgentOrigin } from "@poppy-lab/pap-agent/runtime";
import { publicMode } from "@poppy-lab/pap-agent/deployment";
import { LOCAL_AGENT_ORIGIN } from "@poppy-lab/pap-core";

export function GET(request: Request) {
  return withAgentIdentity(() => {
    const configured = configuredAgentOrigin();
    const origin =
      publicMode() ||
      request.headers.get("x-pap-public-identity") === "1" ||
      new URL(request.url).origin === configured
        ? configured
        : LOCAL_AGENT_ORIGIN;
    return Response.json(
      {
        client_id: `${origin}/agent/client.json`,
        client_name: agentName(),
        jwks_uri: `${origin}/agent/jwks.json`,
        redirect_uris: [`${origin}/api/account/callback`],
        token_endpoint_auth_method: "private_key_jwt",
      },
      { headers: { "Cache-Control": "public, max-age=300" } },
    );
  });
}
