/**
 * Tenancy: one mounted copy of the Company's business routes per tenant
 * (the shared copy, or one per agent user with `isolation: "visitor"`), the
 * Operations v3 gate, grant access for the Company website and for a
 * request's own grant, and the final dispatch that routes website browsers
 * to their copy.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { Hono, type Context } from "hono";
import { randomId } from "@poppy-lab/pap-client/core";
import { approvals, type OperationRecord } from "../approvals.ts";
import { activityOf, agentActivity, keepActivity } from "./activity.ts";
import { browserJoin, joinedBrowser } from "./browser-session.ts";
import type { MountedCtx } from "./context.ts";
import { when } from "./feedback.ts";
import {
  emptyBusiness,
  hash,
  SHARED_TENANT,
  type CompanyState,
  type ConversationHandler,
  type Gate,
  type Grant,
  type GrantAccess,
  type GrantView,
  type InitializableState,
  type Refused,
  type Tenant,
  type WebSessionsView,
  viewOf,
} from "./types.ts";

const BROWSER_PREFIX = "browser:";
const GUEST_TENANT = "guest:";
const DEFAULT_MAX_TENANTS = 500;
const MAX_BROWSER_TENANTS = 200;
const DEFAULT_TENANT_IDLE_MS = 24 * 60 * 60 * 1000;
const isBrowserTenant = (key: string) => key.startsWith(BROWSER_PREFIX);
const isAgentTenant = (key: string) =>
  key !== SHARED_TENANT && !isBrowserTenant(key);
const isReadOnly = (method: string) =>
  method === "GET" || method === "HEAD" || method === "OPTIONS";

export function createTenancy<
  State extends InitializableState<State> = CompanyState,
>(ctx: MountedCtx<State>) {
  const { def, deploy, origin, state, isolated } = ctx;
  const maxTenants = deploy.maxTenants ?? DEFAULT_MAX_TENANTS,
    maxBrowserTenants = Math.min(maxTenants, MAX_BROWSER_TENANTS),
    idleMs = deploy.tenantIdleMs ?? DEFAULT_TENANT_IDLE_MS;
  const ownerOf = (c: Context) => {
    const s = ctx.sessionFor(c);
    return {
      client: s.client,
      user: s.user,
      account: s.account ?? def.defaultAccount,
    };
  };
  const gate: Gate = (c, action) => {
    const outcome = enter(c.req.raw).engine.gate(
      ownerOf(c),
      c.req.header("poppy-approval"),
      action,
    );
    return c.json(outcome.body, outcome.status);
  };
  const refused: Refused = (c, refusal) =>
    enter(c.req.raw).engine.refused(
      ownerOf(c),
      c.req.header("poppy-approval"),
      refusal,
    );
  /**
   * The browser a website request comes from (hash of `pap_browser`), while
   * the tenant's routes answer it. A tenant's routes are mounted once and
   * answer every browser that sees that copy, so what only one of those
   * browsers may see can't go by tenant.
   */
  const viewer = new AsyncLocalStorage<string | undefined>();
  /**
   * Whether a tenant's website has that grant: all in shared mode, else
   * the tenant's own. A grant has no holder until the agent first uses it;
   * until then only the browser that approved its consent has it, so the
   * customer sees the agent they allowed without waiting for its next
   * request, and nobody else's copy shows a grant that isn't theirs yet.
   */
  const has = (tenant: string, g: Grant) =>
    !isolated ||
    (g.holder
      ? g.holder === tenant
      : !!g.browser && g.browser === viewer.getStore());
  // Grants on a tenant's website, for the account its browser is logged in to.
  const grantsOf = (tenant: string): GrantAccess => ({
    list: (account) =>
      Object.values(state.grants)
        .filter(
          (g) =>
            g.account === account && g.expires > Date.now() && has(tenant, g),
        )
        .map((g) => {
          const expires_at = new Date(g.expires).toISOString();
          return {
            id: g.id,
            client: g.client,
            ...(g.name ? { name: g.name } : {}),
            host: new URL(g.client).host,
            scopes: g.scopes,
            ...(g.resources ? { resources: [...g.resources] } : {}),
            expires_at,
            expires: when(expires_at),
          };
        }),
    revoke(account, id) {
      const found = Object.entries(state.grants).find(
        ([, g]) => g.account === account && g.id === id && has(tenant, g),
      );
      if (!found) return false;
      delete state.grants[found[0]];
      for (const [k, t] of Object.entries(state.tokens))
        if (t.grant === found[0]) delete state.tokens[k];
      return true;
    },
  });
  /**
   * Whether the agent of a tenant's operation can still reach its account:
   * it holds a grant for that account that hasn't ended, as that User, or
   * one no agent user has used yet (a consent just approved). Disconnect,
   * the agent's own revocation and the grant's end all take the grant away.
   */
  const reaches = (tenant: string) => (r: OperationRecord) =>
    Object.values(state.grants).some(
      (g) =>
        g.client === r.client &&
        g.account === r.account &&
        g.expires > Date.now() &&
        has(tenant, g) &&
        (!g.holder || g.holder === ctx.holderOf(r.client, r.user)),
    );
  /**
   * The grant behind a request's access token, for the tenant `key`. The
   * Session middleware already refused a token of another client, holder,
   * or an expired one; this checks again, so a view is never another
   * tenant's, client's, User's or account's, whatever request a Company's
   * code passes in.
   */
  const grantFor =
    (key: string) =>
    (c: Context): GrantView | undefined => {
      const s = ctx.sessions.get(c.req.raw);
      if (!s?.grant || (ctx.tenantKeys.get(c.req.raw) ?? SHARED_TENANT) !== key)
        return undefined;
      const g = state.grants[s.grant];
      if (
        !g ||
        g.expires < Date.now() ||
        g.client !== s.client ||
        g.account !== s.account ||
        g.holder !== ctx.holderOf(s.client, s.user)
      )
        return undefined;
      return viewOf(g);
    };
  type Entry = {
    app: Hono;
    engine: ReturnType<typeof approvals>;
    tenant: Tenant<State>;
    converse?: ConversationHandler;
  };
  const apps = new Map<string, Entry>();
  let guest: Entry | undefined;
  function mountEntry(key: string, tenant: Tenant<State>): Entry {
    tenant.operations ??= {};
    const kept = (tenant.activity ??= activityOf(tenant.operations));
    const sub = new Hono();
    const created: Entry = {
      app: sub,
      engine: approvals(tenant.operations, {
        finished: (entry) => keepActivity(kept, entry),
      }),
      tenant,
    };
    def.mount(sub, {
      sessionFor: ctx.sessionFor,
      state: tenant.business,
      gate,
      refused,
      grants: grantsOf(key),
      grantFor: grantFor(key),
      origin,
      operations: () => tenant.operations,
      activity: (account) =>
        agentActivity(
          account,
          tenant.operations,
          kept,
          Date.now(),
          reaches(key),
        ),
      converse: (handler) => {
        created.converse = handler;
      },
      feedback: () => tenant.feedback ?? [],
      // Only on this tenant's own requests, as `grantFor`.
      browser: (c) =>
        (ctx.tenantKeys.get(c.req.raw) ?? SHARED_TENANT) === key
          ? browserJoin(ctx, c)
          : undefined,
    });
    return created;
  }
  /**
   * Ephemeral read-only tenant app for unauthenticated read-only website
   * requests when a browser has neither a linked tenant nor an existing
   * `browser:` tenant yet. Never persisted in `state.tenants`.
   */
  function guestApp() {
    return (guest ??= mountEntry(GUEST_TENANT, {
      business: emptyBusiness<State>(),
      operations: {},
      used: 0,
    }));
  }
  /** The request's tenant (created or renewed), recorded for persistence. */
  function enter(request: Request) {
    const key = ctx.tenantKeys.get(request) ?? SHARED_TENANT;
    const entry = tenantApp(key, request);
    ctx.tenantsTouched.set(request, { key, tenant: entry.tenant });
    return entry;
  }
  function tenantApp(key: string, request: Request) {
    const now = Date.now();
    let tenant = state.tenants[key];
    if (
      tenant &&
      isolated &&
      key !== SHARED_TENANT &&
      now - tenant.used > idleMs
    ) {
      delete state.tenants[key];
      apps.delete(key);
      ctx.removed.push(key);
      tenant = undefined;
    }
    if (!tenant) {
      if (key !== SHARED_TENANT) {
        const browserTenant = isBrowserTenant(key);
        const cap = browserTenant ? maxBrowserTenants : maxTenants;
        // Evict only within the same pool: `browser:` tenants never evict
        // agent-user tenants, and neither evicts `SHARED_TENANT`.
        const pool = Object.keys(state.tenants).filter((k) =>
          browserTenant ? isBrowserTenant(k) : isAgentTenant(k),
        );
        if (pool.length >= cap) {
          const order = pool.sort(
            (a, b) => state.tenants[a]!.used - state.tenants[b]!.used,
          );
          for (const k of order.slice(0, pool.length - cap + 1)) {
            delete state.tenants[k];
            apps.delete(k);
            ctx.removed.push(k);
          }
        }
      }
      tenant = state.tenants[key] = {
        business: emptyBusiness<State>(),
        operations: {},
        used: now,
      };
      ctx.markDirty(request);
    }
    tenant.used = now;
    let entry = apps.get(key);
    if (!entry) {
      entry = mountEntry(key, tenant);
      apps.set(key, entry);
    }
    return entry;
  }
  // The Company website: each browser gets its own copy, or the agent
  // user's copy once that browser approved the agent's consent.
  const website = (path: string) =>
    path === "/account" || path.startsWith("/site/");
  /**
   * A browser that approved an agent's consent sees the agent user's copy
   * from then on, and nothing leads back to its own. Its website logins
   * (`webSessions` in a Company's state, see `mount`) move with it, so
   * connecting an agent doesn't log the customer out of the website, and
   * its own copy is dropped.
   */
  function follow(request: Request, own: string, to: Tenant<State>) {
    const from = state.tenants[own];
    if (!from || from === to) return;
    const logins = from.business.webSessions;
    if (logins && typeof logins === "object") {
      const target: WebSessionsView = to.business;
      Object.assign((target.webSessions ??= {}), logins);
    }
    delete state.tenants[own];
    apps.delete(own);
    ctx.removed.push(own);
    ctx.markDirty(request);
  }
  function mountDispatch(app: Hono) {
    app.all("*", async (c) => {
      const path = c.req.path;
      let cookie: string | undefined,
        own: string | undefined,
        browser: string | undefined,
        ephemeral = false;
      // §6: a browser joined to a Session sees the copy of that Session's
      // agent user while the Session's cookie works, whatever it saw before
      // and will see again after. It is given no cookie of its own for that.
      const joined =
        isolated && website(path) ? joinedBrowser(ctx, c) : undefined;
      if (joined) {
        browser = ctx.browserOf(c);
        ctx.tenantKeys.set(c.req.raw, joined.holder);
      } else if (isolated && website(path)) {
        browser = ctx.browserOf(c);
        if (!browser) {
          const raw = randomId();
          cookie = ctx.browserCookie(raw);
          browser = hash(raw);
        }
        const linked = state.links?.[browser];
        if (linked) linked.used = Date.now();
        own = `${BROWSER_PREFIX}${browser}`;
        if (linked) {
          ctx.tenantKeys.set(c.req.raw, linked.tenant);
        } else {
          const existing = Object.hasOwn(state.tenants, own)
            ? state.tenants[own]
            : undefined;
          const active = !!existing && Date.now() - existing.used <= idleMs;
          const crossOrigin =
            c.req.header("origin") !== undefined &&
            c.req.header("origin") !== origin;
          if (active || (!isReadOnly(c.req.method) && !crossOrigin))
            ctx.tenantKeys.set(c.req.raw, own);
          else ephemeral = true;
        }
      }
      const createdBrowser =
        !!own &&
        !ephemeral &&
        ctx.tenantKeys.get(c.req.raw) === own &&
        !Object.hasOwn(state.tenants, own);
      const entry = ephemeral ? guestApp() : enter(c.req.raw);
      if (own && !ephemeral) follow(c.req.raw, own, entry.tenant);
      const response = await viewer.run(browser, () =>
        entry.app.fetch(c.req.raw),
      );
      if (
        createdBrowser &&
        own &&
        state.tenants[own] === entry.tenant &&
        response.status >= 400 &&
        !Object.keys(entry.tenant.operations).length &&
        !Object.keys(entry.tenant.business.webSessions ?? {}).length
      ) {
        delete state.tenants[own];
        apps.delete(own);
        // An overlapping request may already have saved this tenant.
        ctx.removed.push(own);
        ctx.tenantsTouched.delete(c.req.raw);
      }
      if (!cookie) return response;
      const copy = new Response(response.body, response);
      copy.headers.append("Set-Cookie", cookie);
      return copy;
    });
  }
  /** The grant behind a request's token, in the request's own tenant. */
  const grantOf = (c: Context) =>
    grantFor(ctx.tenantKeys.get(c.req.raw) ?? SHARED_TENANT)(c);
  /**
   * A verified request for a business route, made by the gateway itself
   * (an MCP tool call), answered by its tenant's routes as if it came in.
   */
  const forward = (request: Request) =>
    viewer.run(undefined, () => enter(request).app.fetch(request));
  return { enter, gate, grantOf, mountDispatch, forward };
}
export type Tenancy = ReturnType<typeof createTenancy<WebSessionsView>>;
