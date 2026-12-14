/**
 * The playground's store on Workers, a Durable Object per visitor, held to
 * the agent's `Backend` contract, bare and sealed as the Worker uses it.
 */
import {
  backendContract,
  type ContractStore,
} from "@poppy-lab/pap-agent/testing";
import { importStateKey, sealedBackend } from "@poppy-lab/pap-agent/sealed";
import {
  inspectOperationRecovery,
  recoverOperationReservations,
} from "@poppy-lab/pap-agent/operation-recovery";
import { expect, it, vi } from "vitest";
import { plainDurableBackend } from "./visitor-storage";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class {
    constructor(
      protected ctx: unknown,
      protected env: unknown,
    ) {}
  },
}));
vi.mock("@opennextjs/cloudflare", () => ({
  getCloudflareContext: () => ({ env: {} }),
}));

type VisitorObject = Parameters<typeof plainDurableBackend>[0] extends (
  visitor: string,
) => infer O
  ? O
  : never;
// Typed for Workers (`tsconfig.worker.json`), so loaded by name: this
// file is checked with the app's types.
const visitorModule = "../worker/visitor";
const { PoppyVisitor } = (await import(/* @vite-ignore */ visitorModule)) as {
  PoppyVisitor: new (ctx: unknown, env: unknown) => VisitorObject;
};

/**
 * Durable Object storage as it behaves: it keeps a structured clone of
 * what is put and hands out a clone of what it keeps. `fail` makes its
 * next write throw, as a storage error does, before anything is kept.
 */
function storage(failing: { next: boolean; after?: number }) {
  let data = new Map<string, unknown>();
  let alarm: number | null = null;
  const write = () => {
    if (
      failing.next ||
      (failing.after !== undefined && failing.after-- === 0)
    ) {
      failing.next = false;
      throw new Error("Durable Object storage operation failed");
    }
  };
  const store = {
    async transaction<T>(apply: (txn: unknown) => Promise<T>) {
      const before = structuredClone(data);
      const previousAlarm = alarm;
      try {
        return await apply(store);
      } catch (error) {
        data = before;
        alarm = previousAlarm;
        throw error;
      }
    },
    async get<T>(key: string) {
      return structuredClone(data.get(key)) as T | undefined;
    },
    async put(key: string, value: unknown) {
      write();
      data.set(key, structuredClone(value));
    },
    async delete(key: string) {
      write();
      return data.delete(key);
    },
    async list<T>({ prefix = "", limit }: { prefix?: string; limit?: number }) {
      const found = [...data].filter(([k]) => k.startsWith(prefix));
      return structuredClone(
        new Map(found.slice(0, limit ?? found.length)),
      ) as Map<string, T>;
    },
    async deleteAll() {
      data.clear();
    },
    async getAlarm() {
      return alarm;
    },
    async setAlarm(time: number) {
      alarm = time;
    },
    async deleteAlarm() {
      alarm = null;
    },
  };
  return store;
}

/**
 * One object per visitor, reached as the Worker reaches it: by RPC, which
 * copies the arguments and the answer.
 */
function durable(
  failing: { next: boolean; after?: number } = { next: false },
): ContractStore {
  const objects = new Map<string, VisitorObject>();
  const stub = (visitor: string) => {
    let object = objects.get(visitor);
    if (!object)
      objects.set(
        visitor,
        (object = new PoppyVisitor({ storage: storage(failing) }, {})),
      );
    const target = object;
    return new Proxy(target, {
      get:
        (o, method: keyof VisitorObject) =>
        async (...args: unknown[]) =>
          structuredClone(
            await (o[method] as (...a: unknown[]) => Promise<unknown>).apply(
              o,
              structuredClone(args),
            ),
          ),
    });
  };
  return {
    backend: plainDurableBackend(stub),
    failNextWrite: () => (failing.next = true),
  };
}

const stateKey = importStateKey(Buffer.alloc(32, 9).toString("base64url"));

it("recovers a sealed preparation after failure on the second transactional write", async () => {
  const failing: { next: boolean; after?: number } = { next: false };
  const inner = durable(failing).backend;
  const backend = sealedBackend(inner, stateKey);
  const origin = "https://store.example";
  const key = `operation-authority:${origin}`;
  const claim = "a".repeat(43);
  const pending = { claim, manual: true };
  await backend.put(
    "bucket",
    key,
    { action: { ...pending, prepareUntil: 1 } },
    null,
  );
  failing.after = 1;
  await expect(
    backend.put("bucket", "run:a", "checkpoint", null, undefined, {
      key,
      version: 1,
      authority: { key, version: 1, replace: { action: pending } },
    }),
  ).rejects.toThrow("storage operation failed");
  expect(await backend.get("bucket", "run:a")).toBeUndefined();
  expect(
    (await inspectOperationRecovery(backend, "bucket", origin)).counts
      .reclaimable,
  ).toBe(1);
  expect(
    (await recoverOperationReservations(backend, "bucket", origin)).recovered,
  ).toBe(1);
  expect(await backend.get("bucket", key)).toEqual({
    version: 2,
    value: { action: true },
  });
});

backendContract("the visitor's Durable Object", durable);
backendContract("the sealed visitor's Durable Object", () => {
  const store = durable();
  return { ...store, backend: sealedBackend(store.backend, stateKey) };
});
