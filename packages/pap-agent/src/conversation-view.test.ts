import { expect, it } from "vitest";
import { connected } from "./company-fixture";
import { companiesView } from "./conversation-view";
import type { Run } from "./runtime";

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
