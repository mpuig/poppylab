/**
 * Session caps, expired-session eviction, and concurrent first-request
 * handling (`sessions.ts`, §5.3–§5.5).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  newSessionId,
  proof,
  signSessionHeader,
} from "@poppy-lab/pap-client/core";
import { memoryStore } from "../memory.ts";
import { client, origin, setup } from "./test-company.ts";
import { hash, SESSION_MS, type CompanyDefinition } from "./types.ts";

const twoPersonas: Partial<CompanyDefinition<{ count?: number }>> = {
  persona: (id) => (id === "elena" || id === "marcus" ? { id } : undefined),
  mount: (app, ctx) => {
    app.get("/api/account/things", (c) => {
      ctx.state.count = (ctx.state.count ?? 0) + 1;
      return c.json({
        account: ctx.sessionFor(c).account,
        count: ctx.state.count,
      });
    });
    app.get("/api/ping", (c) => c.json({ user: ctx.sessionFor(c).user }));
  },
};

describe("session caps and eviction", () => {
  it("counts only live sessions against the client share cap, not expired sessions retained for 24h", async () => {
    const store = memoryStore();
    const now = Date.now();
    // 400 expired sessions (one client's full 20% share of 2000) retained
    // within the 24h window.
    const retainedSid = newSessionId();
    const retainedKey = hash(`${client}\n${retainedSid}\nusr_retained`);
    store.value.sessions[retainedKey] = {
      client,
      user: "usr_retained",
      expires: now - 60_000,
    };
    for (let i = 1; i < 400; i++)
      store.value.sessions[`expired_${i}`] = {
        client,
        user: `usr_${i}`,
        expires: now - 60_000 - i,
      };
    const x = await setup({ store }, twoPersonas);

    // Reusing a retained expired session still returns session_ended (§5.5).
    const reused = await x.call("/api/ping", {
      session: retainedSid,
      user: "usr_retained",
    });
    expect(reused.status).toBe(400);
    expect(await reused.json()).toEqual({ error: "session_ended" });

    // Starting a new session succeeds because 0 sessions are live.
    const fresh = await x.call("/api/ping", {
      session: newSessionId(),
      user: "usr_fresh",
    });
    expect(fresh.status).toBe(200);
    expect(Object.keys(store.value.sessions)).toHaveLength(401);
  });

  it("still enforces the client share cap for live sessions", async () => {
    const store = memoryStore();
    const now = Date.now();
    for (let i = 0; i < 400; i++)
      store.value.sessions[`live_${i}`] = {
        client,
        user: `usr_${i}`,
        expires: now + SESSION_MS,
      };
    const x = await setup({ store }, twoPersonas);

    const refused = await x.call("/api/ping", {
      session: newSessionId(),
      user: "usr_over",
    });
    expect(refused.status).toBe(429);
  });

  it("evicts the oldest expired sessions first when total stored sessions reach 2000", async () => {
    const store = memoryStore();
    const now = Date.now();
    // 10 live sessions plus 1990 expired sessions retained within 24h.
    for (let i = 0; i < 10; i++)
      store.value.sessions[`live_${i}`] = {
        client,
        user: `usr_live_${i}`,
        expires: now + SESSION_MS,
      };
    for (let i = 0; i < 1990; i++)
      store.value.sessions[`expired_${i}`] = {
        client: "https://other.test/client.json",
        user: `usr_exp_${i}`,
        // expired_0 is the oldest expired session; expired_1989 is the newest.
        expires: now - 10_000_000 + i * 1000,
      };
    const x = await setup({ store }, twoPersonas);

    const first = await x.call("/api/ping", {
      session: newSessionId(),
      user: "usr_new_1",
    });
    expect(first.status).toBe(200);
    expect(Object.keys(store.value.sessions)).toHaveLength(2000);
    expect(store.value.sessions.expired_0).toBeUndefined();
    expect(store.value.sessions.expired_1).toBeDefined();
    expect(store.value.sessions.expired_1989).toBeDefined();
    for (let i = 0; i < 10; i++)
      expect(store.value.sessions[`live_${i}`]).toBeDefined();

    // A second new session evicts expired_1 next.
    const second = await x.call("/api/ping", {
      session: newSessionId(),
      user: "usr_new_2",
    });
    expect(second.status).toBe(200);
    expect(Object.keys(store.value.sessions)).toHaveLength(2000);
    expect(store.value.sessions.expired_1).toBeUndefined();
    expect(store.value.sessions.expired_2).toBeDefined();
  });

  it("refuses new sessions with 429 when all 2000 sessions are live without evicting any", async () => {
    const store = memoryStore();
    const now = Date.now();
    for (let i = 0; i < 2000; i++)
      store.value.sessions[`live_${i}`] = {
        client: `https://agent-${i % 10}.test/client.json`,
        user: `usr_${i}`,
        expires: now + SESSION_MS,
      };
    const x = await setup({ store }, twoPersonas);

    const refused = await x.call("/api/ping", {
      session: newSessionId(),
      user: "usr_over",
    });
    expect(refused.status).toBe(429);
    expect(Object.keys(store.value.sessions)).toHaveLength(2000);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("treats expires === now as live for reuse, share caps, and eviction", async () => {
    vi.useFakeTimers();
    const now = 1_700_000_000_000;
    vi.setSystemTime(now);

    // 1. Reuse: a session with expires === now is accepted (not session_ended).
    const reuseStore = memoryStore();
    const boundarySid = newSessionId();
    const boundaryKey = hash(`${client}\n${boundarySid}\nusr_boundary`);
    reuseStore.value.sessions[boundaryKey] = {
      client,
      user: "usr_boundary",
      expires: now,
    };
    const reuse = await setup({ store: reuseStore }, twoPersonas);
    const ok = await reuse.call("/api/ping", {
      session: boundarySid,
      user: "usr_boundary",
    });
    expect(ok.status).toBe(200);
    expect(reuseStore.value.sessions[boundaryKey]?.expires).toBe(
      now + SESSION_MS,
    );

    // 2. Cap: 400 sessions with expires === now count as live and fill the share.
    const capStore = memoryStore();
    for (let i = 0; i < 400; i++)
      capStore.value.sessions[`boundary_${i}`] = {
        client,
        user: `usr_${i}`,
        expires: now,
      };
    const cap = await setup({ store: capStore }, twoPersonas);
    const over = await cap.call("/api/ping", {
      session: newSessionId(),
      user: "usr_over",
    });
    expect(over.status).toBe(429);

    // 3. Eviction: at 2000 rows, expires === now is never evicted; only expires < now is.
    const evictStore = memoryStore();
    evictStore.value.sessions.boundary = {
      client: "https://other.test/client.json",
      user: "usr_boundary",
      expires: now,
    };
    evictStore.value.sessions.just_expired = {
      client: "https://other.test/client.json",
      user: "usr_expired",
      expires: now - 1,
    };
    for (let i = 0; i < 1998; i++)
      evictStore.value.sessions[`live_${i}`] = {
        client: `https://agent-${i % 10}.test/client.json`,
        user: `usr_${i}`,
        expires: now + SESSION_MS,
      };
    const evict = await setup({ store: evictStore }, twoPersonas);
    const added = await evict.call("/api/ping", {
      session: newSessionId(),
      user: "usr_new",
    });
    expect(added.status).toBe(200);
    expect(evictStore.value.sessions.just_expired).toBeUndefined();
    expect(evictStore.value.sessions.boundary).toBeDefined();
    expect(Object.keys(evictStore.value.sessions)).toHaveLength(2000);
  });
});

describe("concurrent first-request race", () => {
  it("prevents two concurrent first requests for the same sid from overwriting each other with a different account", async () => {
    const x = await setup({}, twoPersonas);
    const elenaTokens = await x.signIn("things:read", { account: "elena" });
    const marcusTokens = await x.signIn("things:read", { account: "marcus" });
    if ("refused" in elenaTokens || "refused" in marcusTokens)
      throw new Error("sign-in refused");

    const path = "/api/account/things";
    const sharedSessionId = newSessionId();
    const userId = "usr_race";

    // Pre-sign both requests so they enter verify() in the same tick and
    // overlap across `await ctx.proofOf(...)`.
    const makeHeaders = async (accessToken: string) => ({
      "Poppy-Version": "1.0",
      "Poppy-Session": await signSessionHeader({
        key: x.sessionKey,
        clientId: client,
        audience: origin,
        sessionId: sharedSessionId,
        userId,
        method: "GET",
        url: origin + path,
        accessToken,
      }),
      Authorization: `DPoP ${accessToken}`,
      DPoP: await proof(x.dpop.privateKey, origin + path, "GET", accessToken),
    });

    const [h1, h2] = await Promise.all([
      makeHeaders(elenaTokens.access_token),
      makeHeaders(marcusTokens.access_token),
    ]);

    const [r1, r2] = await Promise.all([
      x.app.request(path, { headers: h1 }),
      x.app.request(path, { headers: h2 }),
    ]);

    const statuses = [r1.status, r2.status].sort((a, b) => a - b);
    expect(statuses).toEqual([200, 400]);

    const winner = r1.status === 200 ? r1 : r2;
    const loser = r1.status === 200 ? r2 : r1;
    const winnerBody = (await winner.json()) as { account: string };
    expect(await loser.json()).toEqual({ error: "session_ended" });

    // The stored session keeps the winning account and was never overwritten.
    const sid = hash(`${client}\n${sharedSessionId}\n${userId}`);
    expect(x.store.value.sessions[sid]?.account).toBe(winnerBody.account);
  });

  it("allows two concurrent first requests for the same sid and same account to share one session", async () => {
    const x = await setup({}, twoPersonas);
    const elenaTokens = await x.signIn("things:read", { account: "elena" });
    if ("refused" in elenaTokens) throw new Error("sign-in refused");

    const path = "/api/account/things";
    const sharedSessionId = newSessionId();
    const userId = "usr_same";

    const makeHeaders = async () => ({
      "Poppy-Version": "1.0",
      "Poppy-Session": await signSessionHeader({
        key: x.sessionKey,
        clientId: client,
        audience: origin,
        sessionId: sharedSessionId,
        userId,
        method: "GET",
        url: origin + path,
        accessToken: elenaTokens.access_token,
      }),
      Authorization: `DPoP ${elenaTokens.access_token}`,
      DPoP: await proof(
        x.dpop.privateKey,
        origin + path,
        "GET",
        elenaTokens.access_token,
      ),
    });

    const [h1, h2] = await Promise.all([makeHeaders(), makeHeaders()]);
    const [r1, r2] = await Promise.all([
      x.app.request(path, { headers: h1 }),
      x.app.request(path, { headers: h2 }),
    ]);

    expect([r1.status, r2.status]).toEqual([200, 200]);
    const sid = hash(`${client}\n${sharedSessionId}\n${userId}`);
    expect(x.store.value.sessions[sid]?.account).toBe("elena");
  });

  it("rejects a concurrent first request with a different agentId for the same sid", async () => {
    const x = await setup({}, twoPersonas);
    const elenaTokens = await x.signIn("things:read", { account: "elena" });
    if ("refused" in elenaTokens) throw new Error("sign-in refused");

    const path = "/api/account/things";
    const sharedSessionId = newSessionId();
    const userId = "usr_agent_race";

    const makeHeaders = async (agentId: string) => ({
      "Poppy-Version": "1.0",
      "Poppy-Session": await signSessionHeader({
        key: x.sessionKey,
        clientId: client,
        audience: origin,
        sessionId: sharedSessionId,
        userId,
        agentId,
        method: "GET",
        url: origin + path,
        accessToken: elenaTokens.access_token,
      }),
      Authorization: `DPoP ${elenaTokens.access_token}`,
      DPoP: await proof(
        x.dpop.privateKey,
        origin + path,
        "GET",
        elenaTokens.access_token,
      ),
    });

    const [h1, h2] = await Promise.all([
      makeHeaders("agent_a"),
      makeHeaders("agent_b"),
    ]);
    const [r1, r2] = await Promise.all([
      x.app.request(path, { headers: h1 }),
      x.app.request(path, { headers: h2 }),
    ]);

    const statuses = [r1.status, r2.status].sort((a, b) => a - b);
    expect(statuses).toEqual([200, 400]);
    const loser = r1.status === 200 ? r2 : r1;
    expect(await loser.json()).toEqual({ error: "invalid_session" });
  });
});
