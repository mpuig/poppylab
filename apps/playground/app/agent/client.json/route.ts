import {
  agentName,
  configuredAgentOrigin,
  LOCAL_AGENT_ORIGIN,
  publicMode,
  withAgentIdentity,
} from "@/lib/server";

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
