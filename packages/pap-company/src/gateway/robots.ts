/**
 * What search engines may index. A Company's website (its landing and
 * pages) is public. Its sign-in, consent, device, account and portal pages
 * are not: a fictional bank's login page in search results looks like
 * phishing to people. So every response under those paths says
 * `X-Robots-Tag: noindex`.
 *
 * robots.txt disallows nothing. A search engine reads that header only on a
 * page it may fetch, and lists a disallowed address it finds linked anyway.
 * And agents that honour robots.txt, fetching for a person, must reach what
 * `poppy.json` points to: the OpenAPI contracts, `/poppy/tasks`, the skills
 * and the MCP server.
 */
import type { Hono } from "hono";
import type { Ctx } from "./context.ts";
import { DEVICE_PAGE } from "./device.ts";
import { MCP_PATH } from "./types.ts";

/**
 * The paths of the gateway and of the portal every Company on it has, as
 * prefixes no search engine should index: the OAuth endpoints and the consent page
 * (`/oauth/authorize`), the Device Sign-In page, the protocol's own
 * endpoints (`/poppy/browser-session`, feedback, tasks, skills), the MCP
 * server, the customer portal (`/site/login` and the rest) and its account
 * page, the business API and the OpenAPI contracts.
 */
export const GATEWAY_PRIVATE_PATHS = [
  "/oauth/",
  DEVICE_PAGE,
  "/poppy/",
  MCP_PATH,
  "/site/",
  "/account",
  "/api/",
  "/openapi",
];

export const NOINDEX = "noindex, nofollow";

/** The gateway's paths, then the Company's own, each once. */
export const privatePaths = (ctx: Ctx) => [
  ...new Set([...GATEWAY_PRIVATE_PATHS, ...(ctx.def.privatePaths ?? [])]),
];

/**
 * Whether a path is one no search engine should index, by prefix.
 */
export const isPrivatePath = (paths: string[], path: string) =>
  paths.some((prefix) => path.startsWith(prefix));

/** The file: everything may be fetched; the header keeps pages out of search. */
export function robotsTxt(ctx: Ctx) {
  return [
    `# ${ctx.def.name} is a fictional Company in Poppy Lab. Its sign-in,`,
    "# consent and account pages carry X-Robots-Tag: noindex.",
    "User-agent: *",
    "Disallow:",
    "",
  ].join("\n");
}

/**
 * Before every route, so the header reaches pages that other middleware
 * answers early too, such as the browser guard's.
 */
export function mountRobots(app: Hono, ctx: Ctx) {
  const paths = privatePaths(ctx);
  const body = robotsTxt(ctx);
  app.use("*", async (c, next) => {
    await next();
    if (isPrivatePath(paths, c.req.path))
      c.res.headers.set("X-Robots-Tag", NOINDEX);
  });
  app.get("/robots.txt", (c) =>
    c.text(body, 200, { "Cache-Control": "public, max-age=300" }),
  );
}
