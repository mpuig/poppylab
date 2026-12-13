/**
 * Request bounds, single-writer persistence and the security headers every
 * response carries.
 */
import type { Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { Ctx } from "./context.ts";
import { MCP_PATH, type Changes } from "./types.ts";

const MAX_REQUEST_BODY_BYTES = 16 * 1024;
const TENANT_ACTIVITY_CHECKPOINT_MS = 60 * 60 * 1000;
const HSTS_MAX_AGE_SECONDS = 365 * 24 * 60 * 60;
const STORAGE_RETRY_AFTER_SECONDS = "60";
const RATE_LIMIT_RETRY_AFTER_SECONDS = "60";

const securityHeaders = (formTargets: string[], https: boolean) => ({
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
  "Content-Security-Policy":
    `default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self' ${formTargets.join(" ")}`.trim(),
  // Without includeSubDomains or preload: a Company answers for its own
  // host only, and a preload is slow to undo.
  ...(https
    ? { "Strict-Transport-Security": `max-age=${HSTS_MAX_AGE_SECONDS}` }
    : {}),
});

/**
 * Only a public HTTPS origin asks browsers to remember HTTPS: a localhost
 * one is a developer's, which their browser would then refuse over HTTP.
 */
const keepsHttps = (origin: string) => {
  const { protocol, hostname } = new URL(origin);
  return (
    protocol === "https:" &&
    hostname !== "localhost" &&
    !hostname.endsWith(".localhost")
  );
};

const storageUnavailable = (c: Context) =>
  c.json({ error: "storage_unavailable_restart_required" }, 503, {
    "Retry-After": STORAGE_RETRY_AFTER_SECONDS,
  });

export function mountPersistence(app: Hono, ctx: Ctx) {
  const { state, store, replay, flags, deploy, savedTenantActivity } = ctx;
  const formTargets = new Set(
    (deploy.httpClients ?? []).map((client) => new URL(client).origin),
  );
  const headers = Object.entries(
    securityHeaders([...formTargets], keepsHttps(deploy.origin)),
  );
  // Outermost, so this also covers errors from the body limit and storage.
  app.use("*", async (c, next) => {
    await next();
    for (const [key, value] of headers)
      if (!c.res.headers.has(key)) c.header(key, value);
    if (c.res.status === 429 && !c.res.headers.has("Retry-After"))
      c.header("Retry-After", RATE_LIMIT_RETRY_AFTER_SECONDS);
  });

  // Counted on the stream, so a chunked body can't skip the limit. Before
  // persistence, because it may replace c.req.raw, which later middleware keys on.
  app.use(
    "*",
    bodyLimit({
      maxSize: MAX_REQUEST_BODY_BYTES,
      onError: (c) => c.json({ error: "request_too_large" }, 413),
    }),
  );

  const liveTouch = (request: Request) => {
    const touched = ctx.tenantsTouched.get(request);
    return touched && state.tenants[touched.key] === touched.tenant
      ? touched
      : undefined;
  };
  const needsSave = (request: Request) => {
    if (ctx.dirty.has(request) || ctx.removed.length) return true;
    const tenant = liveTouch(request)?.tenant;
    if (!tenant) return false;
    const saved = savedTenantActivity.get(tenant);
    return (
      saved === undefined ||
      tenant.used - saved >= TENANT_ACTIVITY_CHECKPOINT_MS
    );
  };

  // Serialize writes, not handlers. Recheck a queued checkpoint at its turn:
  // an earlier save may already have included that activity, or the tenant
  // may have been replaced while the request waited.
  let writes = Promise.resolve();
  const saveFor = (request: Request) => {
    const write = writes.then(async () => {
      if (flags.failed || !needsSave(request)) return;
      state.replays = replay.snapshot();
      const touched = liveTouch(request);
      const used = touched?.tenant.used;
      const removed = [...ctx.removed];
      const changes: Changes = {
        tenants: touched ? [touched.key] : [],
        removed,
      };
      try {
        await store.save(changes);
      } catch {
        flags.failed = true;
        // The host creates another gateway from the store, when it can.
        deploy.discard?.();
        return;
      }
      // Activity while the store awaited was not necessarily saved in this write.
      if (touched && used !== undefined)
        savedTenantActivity.set(touched.tenant, used);
      ctx.removed.splice(0, removed.length);
    });
    writes = write;
    return write;
  };

  /**
   * Save at the end of non-GETs (except public MCP reads), Session requests,
   * and requests that explicitly changed state. Other tenant reads only save
   * when the live idle clock is an hour ahead of its last saved value.
   */
  app.use("*", async (c, next) => {
    if (flags.failed) return storageUnavailable(c);
    const request = c.req.raw;
    if (
      (c.req.method !== "GET" && !(ctx.mcp && c.req.path === MCP_PATH)) ||
      c.req.header("poppy-session")
    )
      ctx.markDirty(request);
    await next();
    if (!flags.failed && needsSave(request)) await saveFor(request);
    if (flags.failed) c.res = storageUnavailable(c);
  });
}
