import { LOCAL_COMPANY_ORIGINS } from "@poppy-lab/pap-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HeldTurn } from "./chat-turn";
import { companyCatalog } from "./company-catalog";
import { nativeCatalog } from "./native-catalog";
import { runWithAgentRuntime } from "./runtime-config";
import type { Held } from "./runs";

const origin = LOCAL_COMPANY_ORIGINS[0]!;
const other = LOCAL_COMPANY_ORIGINS[1]!;
const outside = "https://outside.example";
const visitor = "catalog-visitor";
const companies = [
  { url: origin, name: "First Demo", topics: ["private topic"] },
  { url: other, name: "Second Demo" },
  { url: outside, name: "Outside" },
];
const configured = <T>(work: () => T) =>
  runWithAgentRuntime({ localOrigins: [origin], companies }, work);

function fixture() {
  const run: Held["run"] = {
    visitor,
    busy: true,
    busyUntil: Date.now() + 30_000,
    expires: Date.now() + 60_000,
    lockId: "catalog-lock",
    calls: 0,
    connections: [],
    history: [],
  };
  const held: Held = {
    id: "catalog-conversation",
    version: 1,
    run,
    baseline: structuredClone(run),
    lockId: run.lockId!,
  };
  const turn = {
    id: held.id,
    conversation: run,
    approval: { visitor, held },
    catalog: companyCatalog(),
  } as HeldTurn;
  return { turn, held, run };
}

type Frame = ReturnType<typeof nativeCatalog>;
const list = async (frame: Frame, input: unknown = {}) =>
  (await frame.metadata.list_services!.execute(
    input as Record<string, unknown>,
  )) as {
    services: { ref: string; name: string; origin: string }[];
  };
const suggest = (frame: Frame, input: unknown) =>
  frame.metadata.suggest_company!.execute(input as Record<string, unknown>);
const onlyRef = async (frame: Frame) => (await list(frame)).services[0]!.ref;

beforeEach(() => {
  vi.stubEnv("NODE_ENV", "development");
  vi.stubEnv("POPPY_PUBLIC", "false");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("nativeCatalog", () => {
  it("projects exact configured local origins and stages a suggestion without I/O or changing the run", () =>
    configured(async () => {
      const fetch = vi.fn(() => {
        throw Error("Unexpected I/O");
      });
      vi.stubGlobal("fetch", fetch);
      const { turn, held } = fixture();
      turn.catalog = [
        ...turn.catalog,
        { ...turn.catalog[0]!, url: `${origin}/`, name: "Trailing slash" },
        {
          ...turn.catalog[0]!,
          url: origin.replace(/[^/]+\.localhost/, "127.0.0.1"),
          name: "Alias",
        },
      ];
      const before = structuredClone(held);
      const frame = nativeCatalog(turn);
      expect(frame.consulted()).toBe(false);
      expect(Object.keys(frame.metadata)).toEqual([
        "list_services",
        "suggest_company",
      ]);
      expect(frame.metadata.list_services!.schema).toEqual({
        type: "object",
        properties: {},
        required: [],
        additionalProperties: false,
      });
      expect(frame.metadata.suggest_company!.schema).toMatchObject({
        properties: { ref: { type: "string" } },
        required: ["ref"],
        additionalProperties: false,
      });
      const result = await list(frame);
      expect(frame.consulted()).toBe(true);
      expect(result).toEqual({
        services: [{ ref: expect.any(String), name: "First Demo", origin }],
      });
      const service = result.services[0]!;
      const ref = service.ref;
      service.origin = outside;
      service.name = "Injected name";
      expect(await suggest(frame, { ref })).toEqual({ staged: true });
      expect(frame.suggestion()).toBeUndefined();
      frame.close();
      expect(frame.suggestion()).toBe(turn.catalog[0]);
      expect(await list(frame)).toEqual({ services: [] });
      expect(await suggest(frame, { ref })).toEqual({ staged: false });
      expect(held).toEqual(before);
      expect(fetch).not.toHaveBeenCalled();
    }));

  it("never uses refs from another frame or a raw origin", () =>
    configured(async () => {
      const { turn } = fixture();
      const a = nativeCatalog(turn);
      const b = nativeCatalog(turn);
      const aRef = await onlyRef(a);
      const bRef = await onlyRef(b);
      expect(aRef).not.toBe(bRef);
      expect(await suggest(a, { ref: bRef })).toEqual({ staged: false });
      expect(await suggest(b, { ref: origin })).toEqual({ staged: false });
      expect(await suggest(a, { ref: aRef })).toEqual({ staged: false });
      for (const frame of [a, b]) {
        frame.close();
        expect(frame.suggestion()).toBeUndefined();
      }
    }));

  it("discards staged suggestions on repeated or combined catalog attempts", () =>
    configured(async () => {
      const { turn } = fixture();
      const repeatedList = nativeCatalog(turn);
      const [first, second] = await Promise.all([
        list(repeatedList),
        list(repeatedList),
      ]);
      expect(first.services).toHaveLength(1);
      expect(second).toEqual({ services: [] });
      expect(
        await suggest(repeatedList, { ref: first.services[0]!.ref }),
      ).toEqual({ staged: false });
      for (const repeat of ["list", "suggest"]) {
        const frame = nativeCatalog(turn);
        const ref = await onlyRef(frame);
        expect(await suggest(frame, { ref })).toEqual({ staged: true });
        if (repeat === "list")
          expect(await list(frame)).toEqual({ services: [] });
        else expect(await suggest(frame, { ref })).toEqual({ staged: false });
        frame.close();
        expect(frame.suggestion()).toBeUndefined();
      }
    }));

  it("discards a suggestion if stale at close, even if the lease recovers", () =>
    configured(async () => {
      const { turn, held } = fixture();
      const frame = nativeCatalog(turn);
      expect(await suggest(frame, { ref: await onlyRef(frame) })).toEqual({
        staged: true,
      });
      held.version++;
      frame.close();
      held.version--;
      expect(frame.current()).toBe(true);
      expect(frame.suggestion()).toBeUndefined();
    }));

  it("does not count post-close calls as catalog consultation", () =>
    configured(async () => {
      const frame = nativeCatalog(fixture().turn);
      frame.close();
      expect(await list(frame)).toEqual({ services: [] });
      expect(await suggest(frame, { ref: origin })).toEqual({ staged: false });
      expect(frame.consulted()).toBe(false);
    }));

  it("rejects invalid inputs and suggest-before-list without reading accessors", () =>
    configured(async () => {
      const { turn } = fixture();
      const early = nativeCatalog(turn);
      expect(await suggest(early, { ref: "too early" })).toEqual({
        staged: false,
      });
      expect(early.consulted()).toBe(true);
      expect(await list(early)).toEqual({ services: [] });
      for (const input of [
        null,
        [],
        { ref: origin },
        Object.create({ inherited: true }),
        new Proxy({}, {}),
      ]) {
        const frame = nativeCatalog(turn);
        expect(await list(frame, input)).toEqual({ services: [] });
        expect(frame.consulted()).toBe(true);
        expect(await list(frame)).toEqual({ services: [] });
      }
      const getter = vi.fn();
      for (const invalid of [
        (ref: string) => ({ ref, origin }),
        (ref: string) => ({ ref: [ref] }),
        (ref: string) => ({ ref, [Symbol()]: true }),
        () => Object.defineProperty({}, "ref", { get: getter }),
      ]) {
        const frame = nativeCatalog(turn);
        const ref = await onlyRef(frame);
        expect(await suggest(frame, invalid(ref))).toEqual({ staged: false });
        frame.close();
        expect(frame.suggestion()).toBeUndefined();
      }
      expect(getter).not.toHaveBeenCalled();
    }));

  it("lists each eligible origin with a distinct ref and stages only one choice", async () => {
    await runWithAgentRuntime(
      { localOrigins: [origin, other], companies },
      async () => {
        const { turn } = fixture();
        const frame = nativeCatalog(turn);
        const { services } = await list(frame);
        expect(services.map((service) => service.origin)).toEqual([
          origin,
          other,
        ]);
        expect(services[0]!.ref).not.toBe(services[1]!.ref);
        expect(await suggest(frame, { ref: services[1]!.ref })).toEqual({
          staged: true,
        });
        frame.close();
        expect(frame.suggestion()).toBe(turn.catalog[1]);
      },
    );
  });

  it("rejects an ambiguous catalog rather than narrowing it to one choice", async () => {
    await runWithAgentRuntime(
      { localOrigins: [origin, other], companies },
      async () => {
        for (const duplicate of [
          { url: origin, name: "New Name" },
          { url: other, name: "Fîrst demo" },
        ]) {
          const { turn } = fixture();
          turn.catalog = [
            turn.catalog[0]!,
            { ...turn.catalog[0]!, ...duplicate },
          ];
          const frame = nativeCatalog(turn);
          expect(await list(frame)).toEqual({ services: [] });
          frame.close();
          expect(frame.suggestion()).toBeUndefined();
        }
      },
    );
  });

  it("does not offer the catalog in public or non-development mode", async () => {
    vi.stubEnv("POPPY_PUBLIC", "true");
    await configured(async () => {
      expect(await list(nativeCatalog(fixture().turn))).toEqual({
        services: [],
      });
    });
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("POPPY_PUBLIC", "false");
    const publicCompanies = [{ url: outside, name: "Outside" }];
    await runWithAgentRuntime(
      { localOrigins: [origin], companies: publicCompanies },
      async () => {
        const { turn } = fixture();
        turn.catalog = [{ ...turn.catalog[0]!, url: origin }];
        expect(await list(nativeCatalog(turn))).toEqual({ services: [] });
      },
    );
  });

  it("requires a matching live empty lease from creation through publication", () =>
    configured(async () => {
      vi.useFakeTimers();
      const invalidAtStart = {
        missing: ({ turn }: ReturnType<typeof fixture>) => {
          delete turn.approval;
        },
        busy: ({ run }: ReturnType<typeof fixture>) => {
          run.busy = false;
        },
        connection: ({ run }: ReturnType<typeof fixture>) => {
          run.connections.push({ url: origin, user: "" });
        },
      };
      for (const change of Object.values(invalidAtStart)) {
        const record = fixture();
        change(record);
        expect(await list(nativeCatalog(record.turn))).toEqual({
          services: [],
        });
      }
      for (const change of [
        ...Object.values(invalidAtStart),
        ({ held }: ReturnType<typeof fixture>) => {
          held.version++;
        },
        ({ held }: ReturnType<typeof fixture>) => {
          held.lockId = "replacement";
        },
        ({ run }: ReturnType<typeof fixture>) => {
          run.epoch = "replacement";
        },
        ({ run }: ReturnType<typeof fixture>) => {
          run.selectionGeneration = "replacement";
        },
        ({ run }: ReturnType<typeof fixture>) => {
          run.archived = true;
        },
        ({ run }: ReturnType<typeof fixture>) => {
          run.busyUntil! += 1;
        },
        ({ run }: ReturnType<typeof fixture>) =>
          vi.setSystemTime(run.busyUntil!),
      ]) {
        for (const phase of ["before suggestion", "before publication"]) {
          const record = fixture();
          const frame = nativeCatalog(record.turn);
          const ref = await onlyRef(frame);
          if (phase === "before suggestion") {
            change(record);
            expect(await suggest(frame, { ref })).toEqual({ staged: false });
            frame.close();
          } else {
            expect(await suggest(frame, { ref })).toEqual({ staged: true });
            frame.close();
            change(record);
          }
          expect(frame.suggestion()).toBeUndefined();
        }
      }
    }));
});
