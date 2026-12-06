/**
 * What search engines may index. A Company's website (its landing and
 * pages) is public. Its sign-in, consent, device, account and portal pages
 * are not: a fictional bank's login page in search results looks like
 * phishing to people and to the scanners that flag it. So the gateway
 * serves `/robots.txt`, which asks crawlers to keep out of those paths, and
 * tells them not to index any response under them (`X-Robots-Tag`), for a
 * crawler that arrives by a link and reads the page anyway.
 */
import type { Hono } from "hono";
import type { Ctx } from "./context.ts";
import { DEVICE_PAGE } from "./device.ts";
import { MCP_PATH } from "./types.ts";

/**
 * The paths of the gateway and of the portal every Company on it has, as
 * robots.txt prefixes: the OAuth endpoints and the consent page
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
 * Whether a path is one a crawler is asked to keep out of: the same prefix
 * match robots.txt makes, so the file and the header never disagree.
 */
export const isPrivatePath = (paths: string[], path: string) =>
  paths.some((prefix) => path.startsWith(prefix));

/** The file: the website's pages allowed, every private prefix disallowed. */
export function robotsTxt(ctx: Ctx) {
  const { def } = ctx;
  const pages = def.landing ? ["/", ...Object.keys(def.pages ?? {})] : [];
  return [
    `# ${def.name} is a fictional Company in Poppy Lab. Its website may be`,
    "# indexed; its sign-in, consent and account pages may not.",
    "User-agent: *",
    ...pages.map((path) => `Allow: ${path}`),
    ...privatePaths(ctx).map((path) => `Disallow: ${path}`),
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
