/**
 * TEST ONLY: what every store of conversations (`Backend`) promises, as a
 * suite each store runs against itself: the memory store, Node's store
 * with its encrypted file, a channel's own (the playground's Durable
 * Object) and `sealedBackend` around each. Do not import from production
 * code.
 */
import { describe, expect, it } from "vitest";
import type { Backend } from "./runs";

export type ContractStore = {
  backend: Backend;
  /**
   * Makes the store's next write (a put or a removal) fail as it would
   * when its storage does: by throwing. Absent for a store that keeps
   * nothing outside the process and has no way to fail.
   */
  failNextWrite?: () => void;
};

const visitor = "contract-visitor";

/** Runs the `Backend` contract against fresh stores from `open`. */
export function backendContract(
  name: string,
  open: () => ContractStore | Promise<ContractStore>,
) {
  describe(`${name} keeps the Backend contract`, () => {
    it("gives each read a copy of its own", async () => {
      const { backend } = await open();
      await backend.put(visitor, "run:a", { title: "Oranges", n: [1] }, null);
      const read = (await backend.get(visitor, "run:a"))!;
      (read.value as { title: string }).title = "changed by the reader";
      (read.value as { n: number[] }).n.push(2);
      expect((await backend.get(visitor, "run:a"))?.value).toEqual({
        title: "Oranges",
        n: [1],
      });
    });

    it("gives each listing copies of its own", async () => {
      const { backend } = await open();
      await backend.put(visitor, "run:a", { title: "Oranges" }, null);
      const listed = (await backend.list(visitor, "run:"))[0]?.[1];
      (listed!.value as { title: string }).title = "changed by the reader";
      expect((await backend.get(visitor, "run:a"))?.value).toEqual({
        title: "Oranges",
      });
    });

    it("keeps a value as it was written, whatever the writer does next", async () => {
      const { backend } = await open();
      const value = { title: "Oranges", n: [1] };
      await backend.put(visitor, "run:a", value, null);
      value.title = "changed after the write";
      value.n.push(2);
      expect((await backend.get(visitor, "run:a"))?.value).toEqual({
        title: "Oranges",
        n: [1],
      });
    });

    it("writes only over the version named, and counts versions from one", async () => {
      const { backend } = await open();
      expect(await backend.put(visitor, "k", "first", null)).toBe(true);
      expect(await backend.get(visitor, "k")).toEqual({
        value: "first",
        version: 1,
      });
      // Absent was expected, but it is there.
      expect(await backend.put(visitor, "k", "again", null)).toBe(false);
      // A version that isn't the stored one.
      expect(await backend.put(visitor, "k", "stale", 2)).toBe(false);
      expect(await backend.get(visitor, "k")).toEqual({
        value: "first",
        version: 1,
      });
      expect(await backend.put(visitor, "k", "second", 1)).toBe(true);
      expect(await backend.get(visitor, "k")).toEqual({
        value: "second",
        version: 2,
      });
    });

    it("atomically guards a write by another version in its bucket and a deadline", async () => {
      const { backend } = await open();
      await backend.put(
        visitor,
        "reservation",
        { opaque: "generation A" },
        null,
      );
      const guard = {
        key: "reservation",
        version: 1,
        before: Date.now() + 60_000,
      };
      expect(
        await backend.put(visitor, "run:a", "first", null, undefined, guard),
      ).toBe(true);
      expect(
        await backend.put(visitor, "run:a", "expired", 1, undefined, {
          ...guard,
          before: Date.now() - 1,
        }),
      ).toBe(false);
      expect(
        await backend.put(
          "another-visitor",
          "run:a",
          "wrong bucket",
          null,
          undefined,
          guard,
        ),
      ).toBe(false);
      await backend.put(visitor, "reservation", { opaque: "generation B" }, 1);
      expect(
        await backend.put(visitor, "run:a", "reassigned", 1, undefined, guard),
      ).toBe(false);
      expect(await backend.get(visitor, "run:a")).toEqual({
        value: "first",
        version: 1,
      });
    });

    it("checks operation authority in the same CAS as instruction and run", async () => {
      const { backend } = await open();
      const guard = {
        key: "instruction:bank",
        version: 1,
        authority: { key: "operation-authority:bank", version: 1 },
      };
      await backend.put(visitor, guard.key, "instruction", null);
      expect(
        await backend.put(visitor, "run:a", "missing", null, undefined, guard),
      ).toBe(false);
      await backend.put(visitor, guard.authority.key, "reserved", null);
      expect(
        await backend.put(visitor, "run:a", "first", null, undefined, guard),
      ).toBe(true);
      await backend.put(visitor, guard.authority.key, "closed", 1);
      expect(
        await backend.put(visitor, "run:a", "stale", 1, undefined, guard),
      ).toBe(false);
      expect(await backend.get(visitor, "run:a")).toEqual({
        version: 1,
        value: "first",
      });
    });

    it("promotes a reservation and checkpoints the run together or neither", async () => {
      const { backend, failNextWrite } = await open();
      if (!backend.atomicAuthority) return;
      const key = "operation-authority:bank";
      const guard = {
        key: "instruction:bank",
        version: 1,
        authority: { key, version: 1, replace: { pending: true } },
      };
      await backend.put(visitor, key, "preparing", null);
      await backend.put(visitor, guard.key, "instruction", null);
      const checkpoint = () =>
        backend.put(visitor, "run:a", "uncertain", null, undefined, guard);
      if (failNextWrite) {
        failNextWrite();
        await expect(checkpoint()).rejects.toThrow();
      }
      expect(
        await backend.put(visitor, "run:a", "expired", null, undefined, {
          ...guard,
          before: Date.now() - 1,
        }),
      ).toBe(false);
      expect(await backend.get(visitor, "run:a")).toBeUndefined();
      expect(await backend.get(visitor, key)).toEqual({
        value: "preparing",
        version: 1,
      });
      expect(await checkpoint()).toBe(true);
      guard.authority.replace.pending = false;
      expect(await backend.get(visitor, key)).toEqual({
        value: { pending: true },
        version: 2,
      });
      expect(await backend.get(visitor, "run:a")).toEqual({
        value: "uncertain",
        version: 1,
      });
      expect(
        await backend.put(visitor, "run:b", "stale", null, undefined, guard),
      ).toBe(false);
      expect(await backend.get(visitor, "run:b")).toBeUndefined();
    });

    it("lists by prefix, and forgets what was removed", async () => {
      const { backend } = await open();
      await backend.put(visitor, "run:a", 1, null);
      await backend.put(visitor, "run:b", 2, null);
      await backend.put(visitor, "demo", 3, null);
      await backend.put("another-visitor", "run:c", 4, null);
      const listed = await backend.list(visitor, "run:");
      expect(listed.map(([k, v]) => [k, v.value]).sort()).toEqual([
        ["run:a", 1],
        ["run:b", 2],
      ]);
      await backend.remove(visitor, "run:a");
      expect(await backend.get(visitor, "run:a")).toBeUndefined();
      // Written again, it starts over.
      expect(await backend.put(visitor, "run:a", 5, null)).toBe(true);
      expect((await backend.get(visitor, "run:a"))?.version).toBe(1);
    });

    it("removes a version only if it is still current", async () => {
      const { backend } = await open();
      await backend.put(visitor, "run:a", "idle", null);
      await backend.put(visitor, "run:a", "locked", 1);
      expect(await backend.remove(visitor, "run:a", 1)).toBe(false);
      expect(await backend.get(visitor, "run:a")).toEqual({
        value: "locked",
        version: 2,
      });
      expect(await backend.remove(visitor, "run:a", 2)).toBe(true);
      expect(await backend.remove(visitor, "run:a", 2)).toBe(false);
      expect(await backend.get(visitor, "run:a")).toBeUndefined();
    });

    it("keeps the previous value and version when a write fails", async (ctx) => {
      const store = await open();
      if (!store.failNextWrite) return ctx.skip();
      const { backend } = store;
      await backend.put(visitor, "run:a", { title: "Oranges" }, null);
      store.failNextWrite();
      await expect(
        backend.put(visitor, "run:a", { title: "x".repeat(1000) }, 1),
      ).rejects.toThrow();
      expect(await backend.get(visitor, "run:a")).toEqual({
        value: { title: "Oranges" },
        version: 1,
      });
      expect((await backend.list(visitor, "run:")).map(([, v]) => v)).toEqual([
        { value: { title: "Oranges" }, version: 1 },
      ]);
      // The next write over that version goes through.
      expect(await backend.put(visitor, "run:a", { title: "Pears" }, 1)).toBe(
        true,
      );
      expect(await backend.get(visitor, "run:a")).toEqual({
        value: { title: "Pears" },
        version: 2,
      });
    });

    it("keeps nothing of a first write that failed", async (ctx) => {
      const store = await open();
      if (!store.failNextWrite) return ctx.skip();
      store.failNextWrite();
      await expect(
        store.backend.put(visitor, "run:a", { title: "Oranges" }, null),
      ).rejects.toThrow();
      expect(await store.backend.get(visitor, "run:a")).toBeUndefined();
      expect(await store.backend.put(visitor, "run:a", 1, null)).toBe(true);
    });

    it("keeps the value when its removal fails", async (ctx) => {
      const store = await open();
      if (!store.failNextWrite) return ctx.skip();
      await store.backend.put(visitor, "run:a", { title: "Oranges" }, null);
      store.failNextWrite();
      await expect(store.backend.remove(visitor, "run:a")).rejects.toThrow();
      expect(await store.backend.get(visitor, "run:a")).toEqual({
        value: { title: "Oranges" },
        version: 1,
      });
    });
  });
}
