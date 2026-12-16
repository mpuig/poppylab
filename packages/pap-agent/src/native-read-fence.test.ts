import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { connected } from "./company-fixture";
import { nativeReadDiscovery } from "./native-discovery";
import { DEMO_KEY } from "./run-record";
import {
  acquireRun,
  configureBackend,
  createRun,
  loadRun,
  memoryBackend,
  resetDemo,
  saveRun,
} from "./runs";

const visitor = "native-read-fence-visitor";
const origin = "https://tides.example";
const operation = "readTideHeight";
let backend: ReturnType<typeof memoryBackend>;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
  vi.spyOn(console, "error").mockImplementation(() => {});
  backend = memoryBackend();
  configureBackend(backend);
});

afterEach(() => {
  configureBackend(memoryBackend());
  vi.restoreAllMocks();
  vi.useRealTimers();
});

async function stagedRead() {
  expect(await resetDemo(visitor)).toBe(true);
  const initial = await createRun(visitor, origin);
  Object.assign(initial.run.connections[0]!, {
    ...connected(origin, "Tides", "poppy:read"),
    visitor,
    companyAccount: "tides-account",
    consentVersion: 1,
  });
  initial.run.title = "Tides conversation";
  await saveRun(visitor, initial);

  const held = await acquireRun(visitor, initial.id);
  if (!held || held === "busy") throw Error("Expected to hold the run");
  const frame = nativeReadDiscovery(held, new Map([[origin, operation]]));
  const listed = (await frame.list.execute({})) as {
    services: Array<{ ref: string; operation: string }>;
  };
  expect(listed.services).toMatchObject([
    { ref: expect.any(String), operation },
  ]);
  expect(frame.claim({ ref: listed.services[0]!.ref })).toBe(origin);
  frame.close();
  expect(frame.current()).toBe(true);
  return { held, frame, key: `run:${held.id}` };
}

it("lets the reset epoch veto a storage checkpoint and result even before run cleanup", async () => {
  const { held, key } = await stagedRead();
  const row = (await backend.get(visitor, key))!;
  const demo = (await backend.get(visitor, DEMO_KEY))!;
  const before = held.run.busyUntil!;
  const guard = { key: DEMO_KEY, version: demo.version, before };
  expect(row.version).toBe(held.version);

  // Execute the competing holder's steps after the epoch CAS but before the
  // reset scan touches the run. No transport (or new runtime guard) is used.
  const list = vi.fn(async (user: string, prefix: string) => {
    expect(await backend.get(visitor, DEMO_KEY)).toMatchObject({
      version: demo.version + 1,
    });
    expect(await backend.get(visitor, key)).toEqual(row);
    expect(Date.now()).toBeLessThan(before);

    // The earlier successful local check cannot authorize dispatch here.
    // This is the backend's write-time CAS, not a GET authorization API:
    // the run CAS alone still matches, but the epoch guard vetoes it.
    expect(
      await backend.put(visitor, key, row.value, row.version, undefined, guard),
    ).toBe(false);

    held.run.history.push({ role: "assistant", content: "Tide height: 4 m" });
    await expect(saveRun(visitor, held)).rejects.toMatchObject({
      reason: "conflict",
    });
    expect(await backend.get(visitor, key)).toEqual(row);
    return backend.list(user, prefix);
  });
  configureBackend({ ...backend, list });
  expect(await resetDemo(visitor)).toBe(true);
  expect(list).toHaveBeenCalledExactlyOnceWith(visitor, "run:");
  expect(await loadRun(visitor, held.id)).toBeUndefined();
});

it("vetoes a checkpoint at the lease deadline and a result after lease replacement", async () => {
  const { held, frame, key } = await stagedRead();
  const row = (await backend.get(visitor, key))!;
  const demo = (await backend.get(visitor, DEMO_KEY))!;
  const before = held.run.busyUntil!;
  const guard = { key: DEMO_KEY, version: demo.version, before };

  vi.setSystemTime(before);
  expect(frame.current()).toBe(false);
  expect(await backend.get(visitor, key)).toEqual(row);
  expect(await backend.get(visitor, DEMO_KEY)).toEqual(demo);
  expect(
    await backend.put(visitor, key, row.value, row.version, undefined, guard),
  ).toBe(false);

  const successor = await acquireRun(visitor, held.id);
  if (!successor || successor === "busy")
    throw Error("Expected lease replacement");
  expect(successor.lockId).not.toBe(held.lockId);
  const replacement = await backend.get(visitor, key);
  expect(replacement).toMatchObject({ version: row.version + 1 });
  expect(await backend.put(visitor, key, row.value, row.version)).toBe(false);

  held.run.history.push({ role: "assistant", content: "Tide height: 4 m" });
  await expect(saveRun(visitor, held)).rejects.toMatchObject({
    reason: "conflict",
  });
  expect(await backend.get(visitor, key)).toEqual(replacement);
});
