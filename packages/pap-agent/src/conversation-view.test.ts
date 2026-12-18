import { expect, it } from "vitest";
import { connected } from "./company-fixture";
import { turnState } from "./chat-turn";
import { companiesView, connectionState } from "./conversation-view";
import { runWithAgentRuntime } from "./deployment";
import type { Connection, Run } from "./runtime";

const origin = "https://unseen.example";
const liveRun = (...connections: Connection[]): Run => ({
  expires: Date.now() + 120_000,
  busy: false,
  calls: 0,
  connections,
  history: [],
});

it("exposes signInEligible for an unseen Company allowed by the exact configured origin", () => {
  const company = connected(origin, "Unseen Company");
  const other = connected(`${origin}:8443`, "Different Origin");
  const run = liveRun(company, other);
  runWithAgentRuntime({ accountOrigins: [origin] }, () => {
    expect(connectionState(run, company).signInEligible).toBe(true);
    expect(turnState(company, run).signInEligible).toBe(true);
    expect(turnState(other, run).signInEligible).toBe(false);
    expect(companiesView(run).connections.map((c) => c.signInEligible)).toEqual(
      [true, false],
    );
  });
});

it("does not preserve eligibility after policy removal, even for a catalog Company", () => {
  const name = "Unseen Company";
  const company = connected(origin, name);
  const run = liveRun(company);
  const before = runWithAgentRuntime({ accountOrigins: [origin] }, () =>
    connectionState(run, company),
  );
  expect(before.signInEligible).toBe(true);
  Object.assign(company, { signInEligible: before.signInEligible });
  runWithAgentRuntime({ companies: [{ url: origin, name }] }, () => {
    expect(connectionState(run, company).signInEligible).toBe(false);
  });
});

it("ignores a spoofed metadata flag and requires compatible Direct Sign-In configuration", () => {
  const company = connected(origin, "Unseen Company");
  const discovery = company.company!;
  const metadata = discovery.metadata!;
  const run = liveRun(company);
  Object.assign(metadata, { signInEligible: true });
  discovery.profile.signIn.direct = false;
  runWithAgentRuntime({ accountOrigins: [origin] }, () => {
    expect(connectionState(run, company).signInEligible).toBe(false);
    discovery.profile.signIn.direct = true;
    metadata.authorization_endpoint = "https://different.example/authorize";
    expect(connectionState(run, company).signInEligible).toBe(false);
  });
});

it("only exposes signInEligible for an attached discovery, never positive on expired or archived runs", () => {
  const company = connected(origin, "Unseen Company");
  const run = liveRun(company);
  runWithAgentRuntime({ accountOrigins: [origin] }, () => {
    expect(connectionState(undefined, company)).not.toHaveProperty(
      "signInEligible",
    );
    expect(connectionState(liveRun(), company)).not.toHaveProperty(
      "signInEligible",
    );
    expect(connectionState(run, undefined)).not.toHaveProperty(
      "signInEligible",
    );
    const cold = { url: origin, user: "" };
    expect(connectionState(liveRun(cold), cold)).not.toHaveProperty(
      "signInEligible",
    );
    expect(
      connectionState({ ...run, expires: 0 }, company).signInEligible,
    ).toBe(false);
    expect(
      connectionState({ ...run, archived: true }, company).signInEligible,
    ).toBe(false);
  });
});

it("exposes only a safe per-Company hint for live consent, not generic busy work", () => {
  const bank = "https://bank.example";
  const shop = "https://shop.example";
  const now = Date.now();
  const conn = connected(bank, "Bank");
  const other = connected(shop, "Shop");
  conn.consentVersion = 4;
  conn.auth = {
    state: "private state",
    verifier: "private verifier",
    issuer: bank,
    scopes: "read",
    expires: now + 60_000,
  };
  const run: Run = {
    expires: now + 120_000,
    busy: true,
    calls: 0,
    connections: [conn, other],
    history: [],
  };

  const { connections } = companiesView(run);
  expect(connections[0]).toMatchObject({
    signInExpiresAt: conn.auth.expires,
    consentVersion: 4,
  });
  const serialized = JSON.stringify(connections);
  expect(serialized).not.toContain("private state");
  expect(serialized).not.toContain("private verifier");
  expect(connections[1]).toMatchObject({ authPending: true });
  // Turn replies do not inherit the current chat lease as pending consent.
  expect(turnState(conn, run).authPending).toBe(true);
  expect(turnState(other, run).authPending).toBeUndefined();
  expect(connections[1]).not.toHaveProperty("signInExpiresAt");

  run.expires = now - 1;
  expect(companiesView(run).connections[0]).not.toHaveProperty(
    "signInExpiresAt",
  );
  run.expires = now + 120_000;
  conn.auth.expires = now - 1;
  expect(companiesView(run).connections[0]).not.toHaveProperty(
    "signInExpiresAt",
  );
});
