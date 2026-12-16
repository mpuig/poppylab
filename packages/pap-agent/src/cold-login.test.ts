import { createIdentity } from "@poppy-lab/pap-client";
import { decodeJwt } from "jose";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { userFor } from "./agent-keys";
import { startSignIn } from "./api";
import { discovered } from "./company-fixture";
import { matchesDefaultGrant } from "./default-grant";
import {
  configureBackend,
  createRun,
  loadRun,
  memoryBackend,
  releaseRun,
  visitorOf,
} from "./runs";
import { signInCallback } from "./sign-in-callback";
import type { Caller, CookieStore } from "./web";

// Only the Company transport is simulated. Sign-in, connect, Session signing,
// the run store and the callback all use their real implementations.
const wire = vi.hoisted(() => ({
  discover: vi.fn(),
  request: vi.fn(),
  forbid: vi.fn(() => {
    throw Error("Unexpected network I/O");
  }),
}));
vi.mock("@poppy-lab/pap-client", async (original) => ({
  ...(await original<typeof import("@poppy-lab/pap-client")>()),
  discoverCompany: wire.discover,
  protocolRequest: wire.request,
  publicFetch: wire.forbid,
}));

const company = "https://food.papsandbox.com";
const agent = "https://agent.example";
const tasks = `${company}/poppy/tasks`;
const token = `${company}/oauth/token`;

function cookies(state: string): CookieStore {
  return {
    get: (name) => ({
      value: name.includes("visitor") ? "v".repeat(43) : state,
    }),
    set: () => {},
  };
}

const visitor = visitorOf(cookies(""))!;
const caller: Caller = {
  authentic: true,
  localDev: true,
  origin: agent,
  ip: "127.0.0.1",
  user: () => visitor,
  signIns: { holds: () => false, bind: () => {}, release: () => {} },
};

async function begin(id: string) {
  const started = await startSignIn(caller, id, { company });
  if (!started.ok) throw Error(started.error);
  const state = new URL(started.value.url).searchParams.get("state")!;
  const saved = (await loadRun(visitor, id))!.run.connections[0]!;
  expect(wire.discover.mock.calls.map(([url]) => url)).toEqual([company]);
  expect(wire.request.mock.calls.map(([url]) => url)).toEqual([tasks]);
  const headers = new Headers(wire.request.mock.calls[0]![1].headers);
  const session = decodeJwt(headers.get("Poppy-Session")!);
  return { state, saved, session };
}

describe("Direct Sign-In on a cold connection", () => {
  beforeEach(async () => {
    configureBackend(memoryBackend());
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("AGENT_PUBLIC_ORIGIN", agent);
    vi.stubEnv("POPPY_IDENTITY", JSON.stringify(await createIdentity()));
    wire.forbid.mockClear();
    vi.stubGlobal("fetch", wire.forbid);
    const declaration = discovered(company, "Market");
    // Only the tasks endpoint is needed to observe the candidate's Session.
    delete declaration.document.apis;
    declaration.profile.tasksEndpoint = tasks;
    wire.discover.mockReset().mockImplementation(async (url) => {
      if (url !== company) throw Error("Unexpected discovery URL");
      return declaration;
    });
    wire.request.mockReset().mockImplementation(async (url, init) => {
      if (url === tasks && init.method === "GET")
        return { excluded_tasks: [], skills: [] };
      if (url !== token || init.method !== "POST")
        throw Error("Unexpected protocol request");
      expect(new Headers(init.headers).has("DPoP")).toBe(true);
      const body = new URLSearchParams(init.body);
      expect(body.get("grant_type")).toBe("authorization_code");
      for (const parameter of ["resource", "audience", "session_id"])
        expect(body.has(parameter)).toBe(false);
      return {
        access_token: "fixture-access",
        refresh_token: "fixture-refresh",
        token_type: "DPoP",
        scope: "poppy:read",
        expires_in: 3600,
      };
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    configureBackend(memoryBackend());
    expect(wire.forbid).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    "reuses only the candidate PAP user and stamps the callback's DPoP grant (public discovery already saved: %s)",
    async (hasDiscovery) => {
      const held = await createRun(visitor, company);
      if (hasDiscovery)
        held.run.connections[0]!.company = discovered(company, "Market");
      const user = await userFor(visitor, company, held.run.epoch);
      expect(held.run.connections[0]!.user).toBe("");
      expect(await releaseRun(visitor, held)).toBe(true);

      const { state, saved, session } = await begin(held.id);
      expect(session).toMatchObject({ sub: user, sid: expect.any(String) });
      expect(saved.user).toBe(user);
      for (const key of [
        "sessionId",
        "sessionKey",
        "tasks",
        "token",
        "accountToken",
        "defaultGrantStamp",
      ])
        expect(saved).not.toHaveProperty(key);

      const response = await signInCallback(
        new Request(
          `${agent}/api/account/callback?${new URLSearchParams({ state, code: "fixture-code", iss: company })}`,
        ),
        cookies(state),
      );
      expect(response.headers.get("Location")).toBe("/playground/sign-in/done");
      expect(wire.request.mock.calls.map(([url]) => url)).toEqual([
        tasks,
        token,
      ]);
      const signedIn = (await loadRun(visitor, held.id))!.run.connections[0]!;
      expect(signedIn.user).toBe(user);
      expect(signedIn.sessionId).toEqual(expect.any(String));
      expect(signedIn.sessionId).not.toBe(session.sid);
      expect(matchesDefaultGrant(signedIn)).toBe(true);
    },
  );

  it.each(["identifier", "discoveryUrl"] as const)(
    "does not import the candidate's user when discovery changes the %s",
    async (changed) => {
      const declaration = discovered(company, "Market");
      delete declaration.document.apis;
      declaration.profile.tasksEndpoint = tasks;
      if (changed === "identifier")
        declaration.profile.identifier = `${company}/different`;
      else
        declaration.discoveryUrl =
          "https://elsewhere.invalid/.well-known/poppy.json";
      wire.discover.mockResolvedValue(declaration);
      const held = await createRun(visitor, company);
      expect(await releaseRun(visitor, held)).toBe(true);

      const { saved, session } = await begin(held.id);
      expect(session.sub).toBe(
        await userFor(visitor, declaration.profile.identifier, held.run.epoch),
      );
      expect(saved.user).toBe("");
    },
  );

  it.each([
    ["existing PAP user", { user: "existing-user" }],
    [
      "existing account",
      { companyAccount: "existing-account", accountToken: "existing-refresh" },
    ],
    ["prior consent", { consentVersion: 1 }],
    ["legacy row", { incarnation: undefined }],
    ["different visitor", { visitor: "different-visitor" }],
    ["different epoch", { epoch: "different-epoch" }],
    [
      "different prior Company",
      { company: discovered("https://elsewhere.invalid", "Elsewhere") },
    ],
  ] as const)(
    "does not import the candidate's user for %s",
    async (_case, fields) => {
      const held = await createRun(visitor, company);
      const at = held.run.connections[0]!;
      Object.assign(at, fields);
      const originalUser = at.user;
      const candidateUser = await userFor(at.visitor!, company, at.epoch);
      expect(await releaseRun(visitor, held)).toBe(true);

      const { saved, session } = await begin(held.id);
      expect(session.sub).toBe(candidateUser);
      expect(saved.user).toBe(originalUser);
      expect(saved.companyAccount).toBe(at.companyAccount);
      expect(saved.accountToken).toBe(at.accountToken);
      expect(saved.defaultGrantStamp).toBeUndefined();
    },
  );
});
