import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { connected } from "./company-fixture";
import { nativeReadDiscovery } from "./native-discovery";
import { DEMO_KEY } from "./run-record";
import {
  acquireRun,
  checkpointNativeRead,
  configureBackend,
  createRun,
  loadRun,
  memoryBackend,
  moveConversations,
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

async function stagedRead(withEpoch = true) {
  if (withEpoch) expect(await resetDemo(visitor)).toBe(true);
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
  expect(row.version).toBe(held.version);

  // Execute the competing holder's steps after the epoch CAS but before the
  // reset scan touches the run. No transport (or new runtime guard) is used.
  const list = vi.fn(async (user: string, prefix: string) => {
    expect(await backend.get(visitor, DEMO_KEY)).toMatchObject({
      version: demo.version + 1,
    });
    expect(await backend.get(visitor, key)).toEqual(row);
    expect(Date.now()).toBeLessThan(before);

    expect(await checkpointNativeRead(visitor, held)).toBe(false);
    expect(held.version).toBe(row.version);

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

  vi.setSystemTime(before);
  expect(frame.current()).toBe(false);
  expect(await backend.get(visitor, key)).toEqual(row);
  expect(await backend.get(visitor, DEMO_KEY)).toEqual(demo);
  expect(await checkpointNativeRead(visitor, held)).toBe(false);

  const successor = await acquireRun(visitor, held.id);
  if (!successor || successor === "busy")
    throw Error("Expected lease replacement");
  expect(successor.lockId).not.toBe(held.lockId);
  const replacement = await backend.get(visitor, key);
  expect(replacement).toMatchObject({ version: row.version + 1 });
  expect(await checkpointNativeRead(visitor, held)).toBe(false);
  expect(held.version).toBe(row.version);

  held.run.history.push({ role: "assistant", content: "Tide height: 4 m" });
  await expect(saveRun(visitor, held)).rejects.toMatchObject({
    reason: "conflict",
  });
  expect(await backend.get(visitor, key)).toEqual(replacement);
});

it.each([true, false])(
  "checkpoints only the stored row and still saves staged state (epoch row: %s)",
  async (withEpoch) => {
    const { held, key } = await stagedRead(withEpoch);
    const row = (await backend.get(visitor, key))!;
    const demo = await backend.get(visitor, DEMO_KEY);
    expect(!!demo).toBe(withEpoch);
    const turn = { role: "assistant", content: "Tide height: 4 m" } as const;
    held.run.history.push(turn);
    held.run.connections[0]!.token = "staged-private-token";

    expect(await checkpointNativeRead(visitor, held)).toBe(true);
    expect(held.version).toBe(row.version + 1);
    expect(await backend.get(visitor, key)).toEqual({
      ...row,
      version: held.version,
    });
    expect(await backend.get(visitor, DEMO_KEY)).toEqual(demo);
    await saveRun(visitor, held);
    expect(await loadRun(visitor, held.id)).toMatchObject({
      version: row.version + 2,
      run: {
        busy: false,
        history: [turn],
        connections: [{ token: "staged-private-token" }],
      },
    });
  },
);

it.each([true, false])(
  "vetoes a reset between the checkpoint reads and the CAS (epoch row: %s)",
  async (withEpoch) => {
    const { held, key } = await stagedRead(withEpoch);
    const row = (await backend.get(visitor, key))!;
    const demo = await backend.get(visitor, DEMO_KEY);
    const put = vi.fn<typeof backend.put>(async (...args) => {
      // Publish the reset but delay its scan, leaving the run CAS unchanged.
      expect(
        await backend.put(
          visitor,
          DEMO_KEY,
          { epoch: "reset" },
          demo?.version ?? null,
        ),
      ).toBe(true);
      expect(await backend.get(visitor, key)).toEqual(row);
      return backend.put(...args);
    });
    configureBackend({ ...backend, put });
    expect(await checkpointNativeRead(visitor, held)).toBe(false);
    expect(put).toHaveBeenCalledExactlyOnceWith(
      visitor,
      key,
      row.value,
      row.version,
      undefined,
      {
        key: DEMO_KEY,
        version: demo?.version ?? null,
        before: held.run.busyUntil,
      },
    );
    expect(held.version).toBe(row.version);
    expect(await backend.get(visitor, key)).toEqual(row);
  },
);

it("vetoes lease expiry between the checkpoint reads and the CAS", async () => {
  const { held, key } = await stagedRead();
  const row = (await backend.get(visitor, key))!;
  const put = vi.fn<typeof backend.put>(async (...args) => {
    vi.setSystemTime(held.run.busyUntil!);
    return backend.put(...args);
  });
  configureBackend({ ...backend, put });
  expect(await checkpointNativeRead(visitor, held)).toBe(false);
  expect(put).toHaveBeenCalledTimes(1);
  expect(held.version).toBe(row.version);
  expect(await backend.get(visitor, key)).toEqual(row);
});

it("does not retry when a same-lock version change wins the CAS", async () => {
  const { held, key } = await stagedRead();
  const row = (await backend.get(visitor, key))!;
  const put = vi.fn<typeof backend.put>(async (...args) => {
    expect(await backend.put(visitor, key, row.value, row.version)).toBe(true);
    return backend.put(...args);
  });
  configureBackend({ ...backend, put });
  expect(await checkpointNativeRead(visitor, held)).toBe(false);
  expect(await checkpointNativeRead(visitor, held)).toBe(false);
  expect(put).toHaveBeenCalledTimes(1);
  expect(held.version).toBe(row.version);
  expect(await backend.get(visitor, key)).toEqual({
    ...row,
    version: row.version + 1,
  });
});

it("rejects a moved run even when its new holder is current", async () => {
  const { held, key } = await stagedRead();
  const target = "native-read-fence-account";
  expect(await moveConversations(visitor, target)).toEqual({
    moved: 0,
    skipped: 1,
  });
  vi.setSystemTime(held.run.busyUntil!);
  expect(await moveConversations(visitor, target)).toEqual({
    moved: 1,
    skipped: 0,
  });
  expect(await checkpointNativeRead(visitor, held)).toBe(false);
  const moved = await acquireRun(target, held.id);
  if (!moved || moved === "busy") throw Error("Expected a new holder");
  expect(moved.run.visitor).toBe(visitor);
  expect(moved.run.storageEpoch).toBeNull();
  const row = await backend.get(target, key);
  expect(await checkpointNativeRead(target, moved)).toBe(false);
  expect(await backend.get(target, key)).toEqual(row);
});

it("rejects a legacy row without stored visitor identity", async () => {
  const { held, key } = await stagedRead(false);
  delete held.run.visitor;
  await saveRun(visitor, held);
  const legacy = await acquireRun(visitor, held.id);
  if (!legacy || legacy === "busy") throw Error("Expected a legacy holder");
  const row = await backend.get(visitor, key);
  expect(await checkpointNativeRead(visitor, legacy)).toBe(false);
  expect(await backend.get(visitor, key)).toEqual(row);
});

it("fails closed once on a storage error without changing the held version", async () => {
  let fail = false;
  backend = memoryBackend({
    persist: () => {
      if (fail) throw Error("storage error");
    },
  });
  configureBackend(backend);
  const { held, key } = await stagedRead();
  const row = (await backend.get(visitor, key))!;
  const put = vi.spyOn(backend, "put");
  fail = true;
  expect(await checkpointNativeRead(visitor, held)).toBe(false);
  expect(put).toHaveBeenCalledTimes(1);
  expect(held.version).toBe(row.version);
  expect(await backend.get(visitor, key)).toEqual(row);
});
