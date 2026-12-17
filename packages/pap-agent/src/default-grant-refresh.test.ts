import { protocolRequest, ProtocolError } from "@poppy-lab/pap-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clientFor, identity } from "./agent-keys";
import { discovered } from "./company-fixture";
import { defaultGrantStamp, matchesDefaultGrant } from "./default-grant";
import type { Connection } from "./run-types";
import { papRequest, renewAccount } from "./transport";

vi.mock(import("@poppy-lab/pap-client"), async (original) => ({
  ...(await original()),
  assertion: vi.fn(async () => "assertion"),
  proof: vi.fn(async () => "proof"),
  protocolRequest: vi.fn(),
}));
vi.mock(import("./agent-keys"), async (original) => ({
  ...(await original()),
  identity: vi.fn(async () => ({ publicKey: {}, privateKey: {} })),
}));
vi.mock(import("./session"), async (original) => ({
  ...(await original()),
  sessionHeaders: vi.fn(async () => ({
    "Poppy-Version": "1.0",
    "Signature-Agent": "agent",
    "Signature-Input": "input",
    Signature: "signature",
    "Poppy-Session": "session",
  })),
}));

const issuer = "https://company.example";
const tokenEndpoint = `${issuer}/oauth/token`;
const tokenResponse = { access_token: "next-access", token_type: "DPoP" };
const request = vi.mocked(protocolRequest);

function grant() {
  const c: Connection = {
    url: issuer,
    company: discovered(issuer, "Company"),
    incarnation: "incarnation",
    user: "user",
    companyAccount: "account",
    consentVersion: 1,
    dpop: { kty: "EC", crv: "P-256", x: "x", y: "y", d: "d" },
    token: "access",
    tokenType: "DPoP",
    tokenExpires: Date.now() - 1,
    accountToken: "refresh",
    scopes: "poppy:read poppy:write",
  };
  stamp(c);
  return c;
}

function stamp(c: Connection) {
  const value = defaultGrantStamp(c, issuer, clientFor(c));
  if (!value) throw new Error("Invalid test grant");
  c.defaultGrantStamp = value;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

async function pendingRenewal(c: Connection) {
  const entered = deferred<void>();
  const reply = deferred<typeof tokenResponse>();
  request.mockImplementationOnce(() => {
    entered.resolve();
    return reply.promise;
  });
  const pending = renewAccount(c);
  await entered.promise;
  return { pending, reply };
}

beforeEach(() => {
  vi.stubEnv("PAP_ACCOUNT_ORIGINS", issuer);
  vi.stubEnv("AGENT_PUBLIC_ORIGIN", "https://agent.example");
  request.mockReset();
  request.mockRejectedValue(new Error("Unexpected protocol request"));
});
afterEach(() => vi.unstubAllEnvs());

describe("default grant continuity on account refresh", () => {
  it.each([undefined, "next-refresh"])(
    "carries an expired stamped grant across a default DPoP exchange (refresh token: %s)",
    async (refresh_token) => {
      const c = grant();
      const previous = c.defaultGrantStamp;
      request.mockResolvedValueOnce({ ...tokenResponse, refresh_token });
      await renewAccount(c);
      expect(c.token).toBe("next-access");
      expect(c.accountToken).toBe(refresh_token ?? "refresh");
      expect(c.defaultGrantStamp).not.toBe(previous);
      expect(matchesDefaultGrant(c)).toBe(true);
      expect(request).toHaveBeenCalledTimes(1);
      const [url, init, , dpop] = request.mock.calls[0]!;
      expect(url).toBe(tokenEndpoint);
      expect(dpop?.key).toBe(c.dpop);
      const body = new URLSearchParams(String(init?.body));
      expect(body.get("refresh_token")).toBe("refresh");
      expect(body.get("scope")).toBe("poppy:read poppy:write");
      expect(body.get("client_id")).toBe(clientFor(c));
      expect(body.has("resource")).toBe(false);
    },
  );

  const legacyAndInvalid: Record<string, (c: Connection) => void> = {
    legacy: (c) => {
      delete c.defaultGrantStamp;
    },
    "missing token": (c) => {
      delete c.token;
    },
    "mismatched token": (c) => {
      c.token = "other-access";
    },
    "missing incarnation": (c) => {
      delete c.incarnation;
    },
  };
  it.each(Object.entries(legacyAndInvalid))(
    "refreshes a predecessor with %s without minting a stamp",
    async (_, change) => {
      const c = grant();
      change(c);
      request.mockResolvedValueOnce(tokenResponse);
      await renewAccount(c);
      expect(c.token).toBe("next-access");
      expect(c.defaultGrantStamp).toBeUndefined();
    },
  );

  const interveningChanges: Record<string, (c: Connection) => void> = {
    "changed stamp": (c) => {
      c.defaultGrantStamp = "different-stamp";
    },
    "removed stamp": (c) => {
      delete c.defaultGrantStamp;
    },
    "changed DPoP key": (c) => {
      c.dpop = { ...c.dpop, d: "other-key" };
    },
    "changed client": () => {
      vi.stubEnv("AGENT_PUBLIC_ORIGIN", "https://other-agent.example");
    },
    "unavailable account": (c) => {
      c.accountUnavailable = true;
    },
  };
  it.each(Object.entries(interveningChanges))(
    "does not carry a stamp after %s during the exchange",
    async (_, change) => {
      const c = grant();
      const { pending, reply } = await pendingRenewal(c);
      change(c);
      reply.resolve(tokenResponse);
      await pending;
      expect(c.token).toBe("next-access");
      expect(c.defaultGrantStamp).toBeUndefined();
    },
  );

  it("does not carry continuity for an exchange sent with a different client", async () => {
    const c = grant();
    vi.mocked(identity).mockImplementationOnce(async () => {
      vi.stubEnv("AGENT_PUBLIC_ORIGIN", "https://other-agent.example");
      return { publicKey: {}, privateKey: {} };
    });
    request.mockImplementationOnce(async (_, init) => {
      vi.stubEnv("AGENT_PUBLIC_ORIGIN", "https://agent.example");
      const body = new URLSearchParams(String(init?.body));
      expect(body.get("client_id")).toBe(
        "https://other-agent.example/agent/client.json",
      );
      expect(matchesDefaultGrant(c)).toBe(true);
      return tokenResponse;
    });
    await renewAccount(c);
    expect(c.token).toBe("next-access");
    expect(c.defaultGrantStamp).toBeUndefined();
  });

  it("does not carry a stamp if the binding is repaired only after the request", async () => {
    const c = grant();
    c.token = "other-access";
    const { pending, reply } = await pendingRenewal(c);
    c.token = "access";
    expect(matchesDefaultGrant(c)).toBe(true);
    reply.resolve(tokenResponse);
    await pending;
    expect(c.defaultGrantStamp).toBeUndefined();
  });

  it.each([false, true])(
    "keeps a concurrent sign-in with the same refresh token and scopes (old exchange fails: %s)",
    async (failed) => {
      const c = grant();
      const { pending, reply } = await pendingRenewal(c);
      c.consentVersion = 2;
      c.token = "new-sign-in";
      stamp(c);
      if (failed) reply.reject(new ProtocolError(400, "invalid_grant"));
      else reply.resolve(tokenResponse);
      await expect(pending).rejects.toThrow();
      expect(c.token).toBe("new-sign-in");
      expect(c.accountUnavailable).toBeUndefined();
      expect(matchesDefaultGrant(c)).toBe(true);
    },
  );

  it("invalidates continuity on refresh-token rejection", async () => {
    const c = grant();
    request.mockRejectedValueOnce(new ProtocolError(400, "invalid_grant"));
    await expect(renewAccount(c)).rejects.toMatchObject({
      code: "invalid_grant",
    });
    expect(c.accountUnavailable).toBe(true);
    expect(c.defaultGrantStamp).toBeUndefined();
  });

  it("invalidates continuity on scope loss", async () => {
    const c = grant();
    request.mockResolvedValueOnce({ ...tokenResponse, scope: "poppy:read" });
    await expect(renewAccount(c)).rejects.toMatchObject({
      name: "AccountScopeReduced",
    });
    expect(c.accountToken).toBeUndefined();
    expect(c.defaultGrantStamp).toBeUndefined();
  });

  it("refuses a late service rotation after a default renewal won", async () => {
    const c = grant();
    c.tokenExpires = Date.now() + 3_600_000;
    stamp(c);
    c.apiBase = `${issuer}/api`;
    c.services = {
      [c.apiBase]: { resource: c.apiBase, until: c.tokenExpires },
    };
    const entered = deferred<void>();
    const reply = deferred<typeof tokenResponse & { refresh_token: string }>();
    request.mockImplementationOnce(() => {
      entered.resolve();
      return reply.promise;
    });
    const pending = papRequest(c, `${c.apiBase}/items`, "GET");
    await entered.promise;
    request.mockResolvedValueOnce({
      ...tokenResponse,
      refresh_token: "winner",
    });
    await renewAccount(c);
    reply.resolve({ ...tokenResponse, refresh_token: "late" });
    await expect(pending).rejects.toThrow("Account grant changed");
    expect(c.accountToken).toBe("winner");
    expect(c.defaultGrantStamp).toBeUndefined();
    expect(c.resourceTokens?.[c.apiBase]).toBeUndefined();
    expect(request).toHaveBeenCalledTimes(2);
  });

  it.each([undefined, "refresh", "service-refresh"])(
    "invalidates only on resource-specific rotation (refresh token: %s)",
    async (refresh_token) => {
      const c = grant();
      c.tokenExpires = Date.now() + 3_600_000;
      stamp(c);
      c.apiBase = `${issuer}/api`;
      c.services = {
        [c.apiBase]: { resource: c.apiBase, until: c.tokenExpires },
      };
      request.mockResolvedValueOnce({ ...tokenResponse, refresh_token });
      request.mockResolvedValueOnce({ ok: true });
      await expect(papRequest(c, `${c.apiBase}/items`, "GET")).resolves.toEqual(
        { ok: true },
      );
      expect(request).toHaveBeenCalledTimes(2);
      const body = new URLSearchParams(String(request.mock.calls[0]![1]?.body));
      expect(body.get("resource")).toBe(c.apiBase);
      expect(c.token).toBe("access");
      expect(c.accountToken).toBe(refresh_token ?? "refresh");
      if (refresh_token === "service-refresh")
        expect(c.defaultGrantStamp).toBeUndefined();
      else expect(matchesDefaultGrant(c)).toBe(true);
    },
  );
});
