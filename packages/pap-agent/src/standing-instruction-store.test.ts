import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import {
  configureBackend,
  memoryBackend,
  snapshotRows,
  restoredRows,
} from "./runs";
import {
  activeInstruction,
  clearStandingInstructions,
  importStandingInstructions,
  instructionStatus,
  loadStandingInstruction,
  MAX_INSTRUCTIONS,
  recentAgentApprovals,
  recordAgentApproval,
  releaseAgentApproval,
  reserveAgentApproval,
  saveStandingInstruction,
  setStandingInstruction,
  standingInstructionsView,
  TooManyInstructions,
} from "./standing-instruction-store";
import type { Connection, Run } from "./run-types";

// The Companies this agent may sign in to, as a deployment names them.
beforeAll(() =>
  vi.stubEnv(
    "PAP_ACCOUNT_ORIGINS",
    "https://food-demo.poppylab.dev https://bank-demo.poppylab.dev https://air-demo.poppylab.dev https://power-demo.poppylab.dev",
  ),
);
afterAll(() => vi.unstubAllEnvs());
afterEach(() => configureBackend(memoryBackend()));

const lantern = "https://food-demo.poppylab.dev";
const signedIn = (companyAccount?: string): Connection =>
  ({
    url: lantern,
    user: "u",
    accountToken: "refresh",
    ...(companyAccount ? { companyAccount } : {}),
    company: { document: { organization: { name: "Lantern" } } },
  }) as Connection;
const rule = { maxCents: 5000, currency: "USD" };

it("applies an instruction only to the Company account it was set for", async () => {
  const a = signedIn();
  await setStandingInstruction("user-1", a, rule, 1000);
  // A sign-in kept from before sign-ins were named gets its name.
  expect(a.companyAccount).toMatch(/^[A-Za-z0-9_-]{22}$/);
  expect(await loadStandingInstruction("user-1", lantern)).toEqual({
    ...rule,
    companyAccount: a.companyAccount,
    at: 1000,
  });
  expect(await activeInstruction("user-1", a)).toEqual(rule);
  // Another account at the same Company, for the same agent user: off.
  const b = signedIn("someone-else");
  expect(await activeInstruction("user-1", b)).toBeUndefined();
  // Signed out there: off.
  const { accountToken, ...signedOut } = a;
  expect(accountToken).toBe("refresh");
  expect(await activeInstruction("user-1", signedOut)).toBeUndefined();
  // Another agent user has no instruction at all.
  expect(await activeInstruction("user-2", a)).toBeUndefined();
  expect(await activeInstruction(undefined, a)).toBeUndefined();
  // Confirmed for B, it is B's and no longer A's.
  await setStandingInstruction("user-1", b, rule);
  expect(await activeInstruction("user-1", b)).toEqual(rule);
  expect(await activeInstruction("user-1", a)).toBeUndefined();
  // Removed.
  await setStandingInstruction("user-1", b, null);
  expect(await loadStandingInstruction("user-1", lantern)).toBeUndefined();
});

it("says whether an instruction applies, and why not", () => {
  expect(instructionStatus({ companyAccount: "a" }, signedIn("a"))).toBe("on");
  expect(instructionStatus({ companyAccount: "a" }, signedIn("b"))).toBe(
    "other_account",
  );
  expect(instructionStatus({}, signedIn("a"))).toBe("unconfirmed");
  expect(instructionStatus({ companyAccount: "a" }, signedIn())).toBe(
    "signed_out",
  );
  expect(
    instructionStatus({ companyAccount: "a" }, { companyAccount: "a" }),
  ).toBe("signed_out");
});

it("takes a browser's instructions once, unconfirmed, and never over one kept here", async () => {
  await setStandingInstruction("user-1", signedIn("a"), rule);
  expect(
    await importStandingInstructions(
      "user-1",
      {
        [lantern]: { maxCents: 100, currency: "USD" },
        "https://bank-demo.poppylab.dev": { maxCents: 2000, currency: "USD" },
        // Not an origin, a limit over the most, a limit of nothing.
        "https://bank-demo.poppylab.dev/x": { maxCents: 2000, currency: "USD" },
        "https://air-demo.poppylab.dev": { maxCents: 200_000, currency: "USD" },
        "https://power-demo.poppylab.dev": { maxCents: 0, currency: "USD" },
      },
      5,
    ),
  ).toBe(1);
  expect(await loadStandingInstruction("user-1", lantern)).toMatchObject({
    ...rule,
    companyAccount: "a",
  });
  const bank = await loadStandingInstruction(
    "user-1",
    "https://bank-demo.poppylab.dev",
  );
  expect(bank).toEqual({ maxCents: 2000, currency: "USD", at: 5 });
  // Unconfirmed: it approves nothing, whoever is signed in.
  expect(
    await activeInstruction("user-1", {
      ...signedIn("a"),
      url: "https://bank-demo.poppylab.dev",
    }),
  ).toBeUndefined();
  expect(await importStandingInstructions("user-1", "nonsense")).toBe(0);
});

it("lists the conversation's instructions with their status, and a reset removes them all", async () => {
  const bank = {
    ...signedIn("b"),
    url: "https://bank-demo.poppylab.dev",
    company: { document: { organization: { name: "Harborline" } } },
  } as Connection;
  await setStandingInstruction("user-1", signedIn("a"), rule);
  await importStandingInstructions("user-1", {
    "https://bank-demo.poppylab.dev": { maxCents: 2000, currency: "USD" },
  });
  const run = { connections: [signedIn("a"), bank] } as Run;
  expect(await standingInstructionsView("user-1", run)).toEqual([
    {
      company: { origin: lantern, name: "Lantern" },
      ...rule,
      status: "on",
    },
    {
      company: { origin: "https://bank-demo.poppylab.dev", name: "Harborline" },
      maxCents: 2000,
      currency: "USD",
      status: "unconfirmed",
    },
  ]);
  expect(await standingInstructionsView(undefined, run)).toEqual([]);
  await clearStandingInstructions("user-1");
  expect(await standingInstructionsView("user-1", run)).toEqual([]);
});

it("keeps instructions across a restart of a Node process", async () => {
  const backend = memoryBackend();
  configureBackend(backend);
  await setStandingInstruction("user-1", signedIn("a"), rule, 7);
  const rows = snapshotRows(backend.data);
  expect(rows).toContainEqual([
    "user-1",
    `instruction:${lantern}`,
    { ...rule, companyAccount: "a", at: 7 },
  ]);
  expect(restoredRows(rows)).toEqual(rows);
});

it("takes only Companies the agent may sign in to, and keeps at most a few", async () => {
  // Not one the agent may sign in to: never kept.
  expect(
    await importStandingInstructions("user-1", {
      "https://elsewhere.example": rule,
    }),
  ).toBe(0);
  expect(
    await loadStandingInstruction("user-1", "https://elsewhere.example"),
  ).toBeUndefined();
  // Full: one more Company is refused, by import and by a set alike.
  for (let i = 0; i < MAX_INSTRUCTIONS; i++)
    await saveStandingInstruction("user-1", `https://c${i}.example`, {
      ...rule,
      at: 0,
    });
  expect(await importStandingInstructions("user-1", { [lantern]: rule })).toBe(
    0,
  );
  await expect(
    setStandingInstruction("user-1", signedIn("a"), rule),
  ).rejects.toBeInstanceOf(TooManyInstructions);
  // One already kept can still be changed.
  await saveStandingInstruction("user-1", "https://c0.example", {
    maxCents: 100,
    currency: "USD",
    at: 1,
  });
  expect(
    await loadStandingInstruction("user-1", "https://c0.example"),
  ).toMatchObject({ maxCents: 100 });
  // A removed instruction's version is still fenced, but its slot is free.
  await saveStandingInstruction("user-1", "https://c0.example", null);
  await setStandingInstruction("user-1", signedIn("a"), rule);
  expect(await activeInstruction("user-1", signedIn("a"))).toEqual(rule);
});

it("keeps the hour's agent approvals per user and Company, whatever the conversation", async () => {
  const now = Date.now();
  const record = (at: number, cents: number) =>
    recordAgentApproval("user-1", lantern, { at, cents }, now);
  await record(now - 7_200_000, 1);
  await record(now - 1000, 200);
  await record(now - 500, 300);
  // Only the last hour's count, and only this user's at this Company.
  expect(await recentAgentApprovals("user-1", lantern, now)).toEqual([
    { at: now - 1000, cents: 200 },
    { at: now - 500, cents: 300 },
  ]);
  expect(await recentAgentApprovals("user-2", lantern, now)).toEqual([]);
  expect(
    await recentAgentApprovals("user-1", "https://bank-demo.poppylab.dev", now),
  ).toEqual([]);
  expect(await recentAgentApprovals(undefined, lantern, now)).toEqual([]);
  // A reset of the demo data never widens the allowance.
  await clearStandingInstructions("user-1");
  expect(await recentAgentApprovals("user-1", lantern, now)).toHaveLength(2);
});

it("gives the hour's last place to one of two agent approvals taken at once, and takes it back only when asked", async () => {
  const now = Date.now();
  const limits = { count: 2, cents: 1000 };
  await recordAgentApproval("user-3", lantern, { at: now - 1000, cents: 100 });
  const taken = await Promise.all([
    reserveAgentApproval("user-3", lantern, 100, limits, now),
    reserveAgentApproval("user-3", lantern, 100, limits, now),
  ]);
  expect(taken.filter((t) => typeof t === "object")).toHaveLength(1);
  expect(taken).toContain("count");
  expect(await recentAgentApprovals("user-3", lantern, now)).toHaveLength(2);
  // Given back: the place is free again, and the others stay.
  const place = taken.find((t) => typeof t === "object")!;
  await releaseAgentApproval("user-3", lantern, place.id, now);
  expect(await recentAgentApprovals("user-3", lantern, now)).toEqual([
    { at: now - 1000, cents: 100 },
  ]);
  // The total holds one back as well.
  expect(await reserveAgentApproval("user-3", lantern, 950, limits, now)).toBe(
    "total",
  );
});
