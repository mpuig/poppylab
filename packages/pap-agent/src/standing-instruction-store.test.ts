import { afterEach, expect, it } from "vitest";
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
  setStandingInstruction,
  standingInstructionsView,
} from "./standing-instruction-store";
import type { Connection, Run } from "./run-types";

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
