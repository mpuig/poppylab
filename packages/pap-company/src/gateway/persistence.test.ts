/**
 * A request saves what it changed when it ends, whatever other requests do
 * meanwhile. Tenant reads checkpoint activity without saving on every read.
 */
import { afterEach, expect, it, vi } from "vitest";
import { tokenHash } from "@poppy-lab/pap-client/core";
import { client, origin, setup } from "./test-company.ts";
import {
  emptyState,
  hash,
  SHARED_TENANT,
  type Changes,
  type CompanyDefinition,
} from "./types.ts";

/** A store that keeps what it last saved, as a restart would load it. */
function recording(value = emptyState()) {
  const store = {
    value,
    saves: 0,
    saved: structuredClone(value),
    changes: [] as Changes[],
    save(changes: Changes): void | Promise<void> {
      store.saves++;
      store.changes.push(changes);
      const saved = structuredClone(store.value);
      // Like a split store, tenant rows not in this save keep their old values.
      saved.tenants = { ...store.saved.tenants };
      for (const key of changes.tenants)
        saved.tenants[key] = structuredClone(store.value.tenants[key]!);
      for (const key of changes.removed)
        if (!store.value.tenants[key]) delete saved.tenants[key];
      store.saved = saved;
    },
  };
  return store;
}
/** Signals when the operation waits, so another request can run before release. */
function pause() {
  let arrived!: () => void, release!: () => void;
  const reached = new Promise<void>((done) => (arrived = done));
  const held = new Promise<void>((done) => (release = done));
  return {
    reached,
    release,
    wait: () => {
      arrived();
      return held;
    },
  };
}
function holdMetadata(metadata: { wait?: () => Promise<void> }) {
  const pending = pause();
  metadata.wait = pending.wait;
  return pending;
}
function holdNextSave(store: ReturnType<typeof recording>) {
  const save = store.save;
  const pending = pause();
  store.save = async (changes) => {
    store.save = save;
    await save(changes);
    await pending.wait();
  };
  return pending;
}
const discovery = "/.well-known/oauth-authorization-server";
const minute = 60_000;
const browser = "checkpoint_test_browser_cookie";
const browserKey = `browser:${hash(browser)}`;
const browserHeaders = { cookie: `__Host-pap_browser=${browser}` };
const site: Partial<CompanyDefinition> = {
  mount: (app, ctx) => {
    app.get("/site/activity", (c) => c.json(ctx.state.webSessions ?? {}));
    app.post("/site/activity", (c) => {
      ctx.state.webSessions = {
        session: { account: "elena", expires: Date.now() + 24 * 60 * minute },
      };
      return c.body(null, 204);
    });
  },
};

const expectSecurityHeaders = (response: Response) => {
  expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  expect(response.headers.get("x-frame-options")).toBe("DENY");
  expect(response.headers.get("referrer-policy")).toBe("no-referrer");
  expect(response.headers.get("content-security-policy")).toContain(
    "frame-ancestors 'none'",
  );
  expect(response.headers.get("strict-transport-security")).toBe(
    "max-age=31536000",
  );
};

afterEach(() => vi.useRealTimers());

it("saves a token issued while another request came and went", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const store = recording();
  const x = await setup({ store });
  const first = await x.signIn();
  if ("refused" in first) throw new Error("sign-in refused");
  // Past the 60 seconds the client's metadata is cached for, so the refresh
  // waits for it to be fetched again.
  vi.setSystemTime(Date.now() + 61000);
  const fetch = holdMetadata(x.metadata);
  const refreshing = x.token({
    grant_type: "refresh_token",
    refresh_token: first.refresh_token,
  });
  await fetch.reached;
  // A discovery read, start to end, while the refresh waits.
  const saves = store.saves;
  expect((await x.app.request(discovery)).status).toBe(200);
  expect(store.saves).toBe(saves);
  fetch.release();
  const refreshed = await refreshing;
  // Accepted, so saved: a restart still knows the token it just gave out.
  expect(Object.keys(store.saved.tokens)).toContain(
    tokenHash(refreshed.access_token),
  );
  expect(store.saves).toBe(saves + 1);
});

it("saves nothing for a read that another request's change overlapped", async () => {
  const store = recording();
  const x = await setup({ store });
  // A consent page nobody gets (the redirect isn't the client's): it waits
  // for the client's metadata and changes nothing.
  const fetch = holdMetadata(x.metadata);
  const reading = x.app.request(
    `/oauth/authorize?${new URLSearchParams({
      client_id: client,
      redirect_uri: "https://elsewhere.test/callback",
      response_type: "code",
      scope: "things:read",
      state: "s".repeat(32),
      code_challenge: "c".repeat(43),
      code_challenge_method: "S256",
    })}`,
  );
  await fetch.reached;
  // A POST, start to end, while the read waits: saved, as any POST is.
  const posted = await x.form(
    "/oauth/authorize",
    { nonce: "unknown" },
    { origin },
  );
  expect(posted.status).toBe(400);
  expect(store.saves).toBe(1);
  fetch.release();
  expect((await reading).status).toBe(400);
  expect(store.saves).toBe(1);
});

it("answers 503 from a failed save on, until a restart", async () => {
  const store = recording();
  const x = await setup({ store });
  store.save = () => {
    throw new Error("disk full");
  };
  const failed = await x.form("/oauth/authorize", { nonce: "unknown" });
  expect(failed.status).toBe(503);
  expectSecurityHeaders(failed);
  expect(await failed.json()).toEqual({
    error: "storage_unavailable_restart_required",
  });
  // Even a read that would save nothing, and even once the store works.
  store.save = () => {};
  const later = await x.app.request(discovery);
  expect(later.status).toBe(503);
  expectSecurityHeaders(later);
  expect(later.headers.get("retry-after")).toBe("60");
});

it("keeps browsers on HTTPS at an HTTPS origin, and only there", async () => {
  const hsts = async (deploy: { origin?: string }, path = discovery) =>
    (await (await setup(deploy)).app.request(path)).headers.get(
      "strict-transport-security",
    );
  // Every answer, an error too; no subdomains, no preload list.
  expect(await hsts({})).toBe("max-age=31536000");
  expect(await hsts({}, "/nowhere")).toBe("max-age=31536000");
  expect(await hsts({ origin: "http://juniper.localhost:4100" })).toBeNull();
  expect(await hsts({ origin: "https://localhost:8443" })).toBeNull();
  expect(await hsts({ origin: "https://shop.localhost" })).toBeNull();
});

it("checkpoints a regularly read tenant and restores it before idle expiry", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const start = Date.now();
  const store = recording();
  const deploy = { isolation: "visitor" as const, tenantIdleMs: 90 * minute };
  const { app } = await setup({ ...deploy, store }, site);
  const read = () => app.request("/site/activity", { headers: browserHeaders });
  const login = () =>
    app.request("/site/activity", { method: "POST", headers: browserHeaders });
  expect((await login()).status).toBe(204);
  for (const elapsed of [20, 40, 59]) {
    vi.setSystemTime(start + elapsed * minute);
    expect((await read()).status).toBe(200);
    expect(store.saves).toBe(1);
  }
  vi.setSystemTime(start + 60 * minute);
  await read();
  expect(store.saves).toBe(2);
  expect(store.saved.tenants[browserKey]!.used).toBe(Date.now());
  vi.setSystemTime(start + 95 * minute);
  await read();
  expect(store.saves).toBe(2);

  const restartedStore = recording(structuredClone(store.saved));
  const restarted = await setup({ ...deploy, store: restartedStore }, site);
  const answer = await restarted.app.request("/site/activity", {
    headers: browserHeaders,
  });
  expect(await answer.json()).toMatchObject({ session: { account: "elena" } });
  expect(restartedStore.saves).toBe(0);
});

it("counts an ordinary tenant write as a checkpoint, not an unrelated save", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const start = Date.now();
  const store = recording();
  const { app } = await setup(
    { store },
    {
      mount(sub) {
        sub.on(["GET", "POST"], "/activity", (c) => c.body(null, 204));
      },
    },
  );
  await app.request("/activity");
  vi.setSystemTime(start + 45 * minute);
  await app.request("/activity", { method: "POST" });
  vi.setSystemTime(start + 90 * minute);
  await app.request("/activity");
  expect(store.saves).toBe(2);
  expect(store.saved.tenants[SHARED_TENANT]!.used).toBe(start + 45 * minute);
  await app.request("/oauth/authorize", { method: "POST" });
  vi.setSystemTime(start + 105 * minute);
  await app.request("/activity");
  expect(store.saves).toBe(4);
  expect(store.saved.tenants[SHARED_TENANT]!.used).toBe(Date.now());
});

it("coalesces overlapping checkpoints without crediting activity during the write", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const start = Date.now();
  const store = recording();
  const { app } = await setup({ isolation: "visitor", store }, site);
  const read = () => app.request("/site/activity", { headers: browserHeaders });
  await app.request("/site/activity", {
    method: "POST",
    headers: browserHeaders,
  });
  const pending = holdNextSave(store);
  vi.setSystemTime(start + 60 * minute);
  const first = read();
  await pending.reached;
  vi.setSystemTime(start + 65 * minute);
  const second = read();
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(store.saves).toBe(2);
  pending.release();
  expect((await first).status).toBe(200);
  expect((await second).status).toBe(200);
  expect(store.saves).toBe(2);
  expect(store.saved.tenants[browserKey]!.used).toBe(start + 60 * minute);
  vi.setSystemTime(start + 120 * minute);
  await read();
  expect(store.saves).toBe(3);
});

it("does not save a replacement tenant on behalf of an older request", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const start = Date.now();
  const store = recording();
  const { app } = await setup(
    { isolation: "visitor", tenantIdleMs: 90 * minute, store },
    site,
  );
  const request = (method: string) =>
    app.request("/site/activity", { method, headers: browserHeaders });
  await request("POST");
  const original = store.value.tenants[browserKey];
  const pending = holdNextSave(store);
  vi.setSystemTime(start + 60 * minute);
  const first = request("GET");
  await pending.reached;
  const queued = request("GET");
  await new Promise<void>((resolve) => setImmediate(resolve));
  vi.setSystemTime(start + 151 * minute);
  const replacement = request("POST");
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(store.value.tenants[browserKey]).not.toBe(original);
  pending.release();
  expect((await first).status).toBe(200);
  expect((await queued).status).toBe(200);
  expect((await replacement).status).toBe(204);
  expect(store.changes.slice(2)).toEqual([
    { tenants: [], removed: [browserKey] },
    { tenants: [browserKey], removed: [] },
  ]);
  expect(store.saved.tenants[browserKey]!.used).toBe(Date.now());
  await request("GET");
  expect(store.saves).toBe(4);
});

it("fails a checkpoint without saving queued writes, and retries it after restart", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const store = recording();
  const discard = vi.fn();
  const deploy = { isolation: "visitor" as const };
  const { app } = await setup({ ...deploy, store, discard }, site);
  const request = (method: string) =>
    app.request("/site/activity", { method, headers: browserHeaders });
  await request("POST");
  const savedAt = Date.now();
  vi.setSystemTime(savedAt + 60 * minute);
  const pending = pause();
  const fail = vi.fn(async () => {
    await pending.wait();
    throw new Error("disk full");
  });
  store.save = fail;
  const checkpoint = request("GET");
  await pending.reached;
  const queued = request("POST");
  await new Promise<void>((resolve) => setImmediate(resolve));
  pending.release();
  for (const response of await Promise.all([checkpoint, queued])) {
    expect(response.status).toBe(503);
    expectSecurityHeaders(response);
  }
  expect(discard).toHaveBeenCalledTimes(1);
  expect(fail).toHaveBeenCalledTimes(1);
  expect(store.saved.tenants[browserKey]!.used).toBe(savedAt);

  const restartedStore = recording(structuredClone(store.saved));
  const restarted = await setup({ ...deploy, store: restartedStore }, site);
  const response = await restarted.app.request("/site/activity", {
    headers: browserHeaders,
  });
  expect(response.status).toBe(200);
  expect(restartedStore.saves).toBe(1);
  expect(restartedStore.saved.tenants[browserKey]!.used).toBe(Date.now());
});

it.each([true, false])(
  "adds security headers to 413 (content-length present: %s) without entering persistence",
  async (hasLength) => {
    const store = recording();
    const { app } = await setup({
      store,
      httpClients: ["http://agent.localhost:4100/client.json"],
    });
    const body = "x".repeat(16 * 1024 + 1);
    const response = await app.request("/oauth/authorize", {
      method: "POST",
      ...(hasLength
        ? { headers: { "content-length": String(body.length) } }
        : {}),
      body,
    });
    expect(response.status).toBe(413);
    expectSecurityHeaders(response);
    expect(response.headers.get("content-security-policy")).toContain(
      "form-action 'self' http://agent.localhost:4100",
    );
    expect(await response.json()).toEqual({ error: "request_too_large" });
    expect(store.saves).toBe(0);
  },
);
