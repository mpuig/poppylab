/**
 * Discovery documents (§3, RFC 8414, RFC 9728), the Company's logo, the
 * tasks response (§9), the OpenAPI contract and health.
 */
import type { Hono } from "hono";
import type { Ctx } from "./context.ts";
import { DEVICE_ENDPOINT } from "./device.ts";
import { mountLogo } from "./logo.ts";
import { mountSkills } from "./skills.ts";
import { DEVICE_GRANT } from "./types.ts";

export function mountDiscovery(app: Hono, ctx: Ctx) {
  const { def, origin, both } = ctx;
  const device = def.deviceSignIn !== false;
  // Metadata is public and changes only with a deployment.
  const cached = { "Cache-Control": "public, max-age=300" };
  app.get("/.well-known/poppy.json", (c) =>
    c.json(def.discovery(origin, new URL(origin).host), 200, cached),
  );
  mountLogo(app, def.logo, cached);
  app.get("/.well-known/oauth-protected-resource", (c) =>
    c.json(
      {
        resource: origin,
        authorization_servers: [origin],
        scopes_supported: both,
      },
      200,
      cached,
    ),
  );
  app.get("/.well-known/oauth-authorization-server", (c) =>
    c.json(
      {
        issuer: origin,
        authorization_endpoint: `${origin}/oauth/authorize`,
        // RFC 9126: offered, not required (§4.2).
        pushed_authorization_request_endpoint: `${origin}/oauth/par`,
        require_pushed_authorization_requests: false,
        // §4.3, RFC 8628: Device Sign-In, on the same consent page, unless
        // the Company offers only Direct Sign-In.
        ...(device
          ? { device_authorization_endpoint: `${origin}${DEVICE_ENDPOINT}` }
          : {}),
        token_endpoint: `${origin}/oauth/token`,
        revocation_endpoint: `${origin}/oauth/revoke`,
        // §3.2: the domain, and the MCP server, whose tokens are its own.
        protected_resources: [origin, ...(ctx.mcp ? [ctx.mcp] : [])],
        grant_types_supported: [
          "authorization_code",
          ...(device ? [DEVICE_GRANT] : []),
          "refresh_token",
        ],
        response_types_supported: ["code"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["private_key_jwt"],
        token_endpoint_auth_signing_alg_values_supported: ["ES256", "PS384"],
        revocation_endpoint_auth_methods_supported: ["private_key_jwt"],
        authorization_response_iss_parameter_supported: true,
        client_id_metadata_document_supported: true,
        scopes_supported: both,
        dpop_signing_alg_values_supported: ["ES256"],
      },
      200,
      cached,
    ),
  );
  app.get("/openapi.json", (c) =>
    c.json({
      openapi: "3.1.0",
      info: { title: def.name, version: "1.0.0" },
      servers: [{ url: origin }],
      security: [{ dpop: [] }],
      components: {
        securitySchemes: { dpop: { type: "http", scheme: "DPoP" } },
      },
      paths: def.paths,
    }),
  );
  // §9: the same for every Session, so it's served without verifying the
  // Session header and may be cached. Every Company takes feedback (§9.3).
  // §9.4: a Company with skills lists them, and their files are served.
  const skillIndex = mountSkills(app, def.skills, cached);
  app.get("/poppy/tasks", (c) =>
    c.json(
      {
        excluded_tasks: def.excludedTasks?.(origin) ?? [],
        ...(skillIndex ? { skill_index: skillIndex } : {}),
        feedback: { endpoint: `${origin}/poppy/feedback` },
      },
      200,
      cached,
    ),
  );
  const pageHeaders = def.pageHeaders ?? {};
  if (def.landing)
    app.get("/", (c) => c.html(def.landing!(origin), 200, pageHeaders));
  for (const [path, page] of Object.entries(def.pages ?? {}))
    app.get(path, (c) => c.html(page(origin), 200, pageHeaders));
  app.get("/health", (c) => c.json({ status: "ok", protocol: "1.0" }));
}
