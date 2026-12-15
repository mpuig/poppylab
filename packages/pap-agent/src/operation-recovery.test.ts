import { expect, it } from "vitest";
import { fingerprint } from "./operation-evidence";
import {
  inspectOperationRecovery,
  recoverOperationReservations,
} from "./operation-recovery";
import { memoryBackend, OPERATION_AUTHORITY_PREFIX } from "./run-backend";

const visitor = "visitor";
const company = "https://store.example";
const key = OPERATION_AUTHORITY_PREFIX + company;
const claim = fingerprint("opaque");
const expired = { claim, manual: false, prepareUntil: 1 };

it("reclaims capacity without deleting manual-only, legacy, malformed or terminal evidence", async () => {
  const store = memoryBackend();
  const protectedRows = {
    completed: "done",
    human: true,
    legacy: ["legacy"],
    pending: { claim, manual: false },
    invalid: { ...expired, prepareUntil: "1" },
    future: { ...expired, prepareUntil: Date.now() + 60_000 },
    ...Object.fromEntries(
      Array.from({ length: 504 }, (_, i) => [fingerprint(String(i)), "done"]),
    ),
  };
  const full = {
    ...protectedRows,
    release: expired,
    restore: { ...expired, manual: true },
  };
  await store.put(visitor, key, full, null);
  await store.put("other", key, full, null);
  await store.put(visitor, key + ".other", full, null);
  expect(await inspectOperationRecovery(store, visitor, company)).toMatchObject(
    {
      status: "full",
      used: 512,
      counts: {
        manual: 1,
        done: 505,
        pending: 1,
        unmatched: 1,
        legacy: 2,
        reclaimable: 2,
        preparing: 1,
      },
    },
  );
  expect((await store.get(visitor, key))?.version).toBe(1);
  expect(await recoverOperationReservations(store, visitor, company)).toEqual({
    status: "recovered",
    recovered: 2,
  });
  expect(await store.get(visitor, key)).toEqual({
    version: 2,
    value: { ...protectedRows, restore: true },
  });
  expect((await store.get("other", key))?.version).toBe(1);
  expect((await store.get(visitor, key + ".other"))?.version).toBe(1);
  expect(await inspectOperationRecovery(store, visitor, company)).toMatchObject(
    { status: "tracked", used: 511, counts: { manual: 2 } },
  );
});

it("does not trust absence, a saturation sentinel or a backend without paired writes", async () => {
  const store = memoryBackend();
  expect((await inspectOperationRecovery(store, visitor, company)).status).toBe(
    "unavailable",
  );
  await store.put(visitor, key, "saturated", null);
  expect((await inspectOperationRecovery(store, visitor, company)).status).toBe(
    "saturated",
  );
  expect(
    (await recoverOperationReservations(store, visitor, company)).recovered,
  ).toBe(0);
  await store.put(visitor, key, { action: expired }, 1);
  const legacy = { ...store };
  delete legacy.atomicAuthority;
  expect(
    (await recoverOperationReservations(legacy, visitor, company)).status,
  ).toBe("unsupported");
  expect((await store.get(visitor, key))?.version).toBe(2);
});

it("cannot release a checkpoint that wins the race against an inspected preparation", async () => {
  const store = memoryBackend();
  await store.put(visitor, key, { action: expired }, null);
  const put = store.put;
  const promoted = { action: { claim, manual: false } };
  store.put = async (...args) => {
    store.put = put;
    expect(
      await put(visitor, "run:a", "checkpoint", null, undefined, {
        key,
        version: 1,
        authority: { key, version: 1, replace: promoted },
      }),
    ).toBe(true);
    return put(...args);
  };
  expect(await recoverOperationReservations(store, visitor, company)).toEqual({
    status: "conflict",
    recovered: 0,
  });
  expect((await store.get(visitor, key))?.value).toEqual(promoted);
  expect(
    (await recoverOperationReservations(store, visitor, company)).status,
  ).toBe("unchanged");
});

it("requires a fresh read after an ambiguous repair and never repeats a mutation", async () => {
  const store = memoryBackend();
  await store.put(visitor, key, { action: expired }, null);
  const put = store.put;
  store.put = async (...args) => {
    await put(...args);
    throw Error("Lost acknowledgement");
  };
  await expect(
    recoverOperationReservations(store, visitor, company),
  ).rejects.toThrow("Lost acknowledgement");
  expect(
    (await recoverOperationReservations(store, visitor, company)).status,
  ).toBe("unchanged");
  expect(await store.get(visitor, key)).toEqual({ value: {}, version: 2 });
});

it("distinguishes read-only evidence and user reports without returning any source data", async () => {
  const store = memoryBackend();
  const unknown = { state: "uncertain", operation_id: "private" };
  await store.put(
    visitor,
    "run:a",
    {
      expires: Date.now() + 60_000,
      history: [],
      connections: [
        {
          url: company,
          operations: {
            private: unknown,
            a: { state: "succeeded", userSaid: { outcome: "done" } },
            b: { state: "expired", userSaid: { outcome: "not_done" } },
            c: { state: "succeeded" },
          },
        },
      ],
      displacedApprovals: [{ origin: company, operation_id: "old" }],
      former: [{ url: company, operations: { old: unknown } }],
    },
    null,
  );
  const report = await inspectOperationRecovery(store, visitor, company);
  expect(report.evidence).toEqual({
    readOnly: 2,
    settlementOnly: 1,
    retryEvidence: 0,
    confirmed: 1,
    reportedDone: 1,
    reportedNotDone: 1,
  });
  expect(JSON.stringify(report)).not.toMatch(
    /private|store.example|visitor|old/,
  );
});
