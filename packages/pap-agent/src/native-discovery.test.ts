import { afterEach, describe, expect, it, vi } from "vitest";
import { connected } from "./company-fixture";
import {
  nativeDiscovery,
  nativeReadDiscovery,
  nativePairDiscovery,
} from "./native-discovery";
import type { Held } from "./runs";

const origin = "https://private-origin.example";
const other = "https://other-origin.example";
const apiDescription = "Charts, maps, and compass readings.";
const conversationDescription = "Ask about changing your itinerary.";

function fixture(): Held {
  const target = connected(origin, "North Star", "private-scope");
  Object.assign(target, {
    incarnation: "private-incarnation",
    user: "private-user",
    companyAccount: "private-account",
    consentVersion: 17,
    offered: [{ name: "private_offer", description: "private tool history" }],
  });
  const doc = target.company!.document;
  doc.apis![0]!.description = apiDescription;
  doc.agent = {
    protocols: [
      {
        type: "pap",
        endpoint: `${origin}/conversation`,
        description: conversationDescription,
        access: "private-access",
      },
    ],
  };
  Object.assign(doc, {
    arbitrary: "arbitrary secret",
    schema: { secret: true },
  });
  const signedOut = connected(other, "South Star");
  signedOut.incarnation = "other-incarnation";
  const run: Held["run"] = {
    expires: Date.now() + 60_000,
    busyUntil: Date.now() + 30_000,
    calls: 0,
    busy: true,
    lockId: "test-lock",
    visitor: "private-visitor",
    epoch: "test-epoch",
    connections: [target, signedOut],
    history: [{ role: "user", content: "private history" }],
  };
  return {
    id: "test-conversation",
    run,
    lockId: "test-lock",
    version: 1,
    baseline: structuredClone(run),
  };
}

type Frame = ReturnType<typeof nativeDiscovery>;
async function list(frame: Frame) {
  return (await frame.metadata.list_services!.execute({})) as {
    services: Array<{ ref: string; name: string; descriptions: string[] }>;
  };
}
const suggest = (frame: Frame, input: Record<string, unknown>) =>
  frame.metadata.suggest_company!.execute(input);

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("nativeDiscovery", () => {
  it("projects only existing PAP names and descriptions without I/O or selection", async () => {
    const fetch = vi.fn(() => {
      throw Error("Unexpected I/O");
    });
    vi.stubGlobal("fetch", fetch);
    const held = fixture();
    held.run.connections.push({
      url: "https://not-discovered.example",
      user: "",
    });
    const before = structuredClone(held);
    const frame = nativeDiscovery(held);
    expect(Object.keys(frame.metadata)).toEqual([
      "list_services",
      "suggest_company",
    ]);
    const result = await list(frame);
    const [first, second] = result.services;
    expect(result).toEqual({
      services: [
        {
          ref: expect.any(String),
          name: "North Star",
          descriptions: [apiDescription, conversationDescription],
        },
        {
          ref: expect.any(String),
          name: "South Star",
          descriptions: ["What South Star offers to agents."],
        },
      ],
    });
    expect(JSON.stringify(frame.metadata)).not.toContain(first!.ref);
    expect(JSON.stringify(frame.metadata)).not.toContain("North Star");
    expect(second!.ref).not.toBe(first!.ref);
    expect(await suggest(frame, { ref: second!.ref })).toEqual({
      staged: true,
    });
    expect(frame.suggestion()).toBeUndefined();
    frame.close();
    expect(frame.suggestion()).toBe(other);
    expect(await list(frame)).toEqual({ services: [] });
    expect(await suggest(frame, { ref: first!.ref })).toEqual({
      staged: false,
    });
    expect(frame.suggestion()).toBe(other);
    expect(held).toEqual(before);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("keeps fresh opaque refs private to each frame and isolates returned lists", async () => {
    const held = fixture();
    const a = nativeDiscovery(held);
    const b = nativeDiscovery(held);
    const firstList = await list(a);
    const ref = firstList.services[0]!.ref;
    firstList.services[0]!.ref = origin;
    firstList.services[0]!.descriptions.length = 0;
    expect((await list(a)).services[0]).toEqual({
      ref,
      name: "North Star",
      descriptions: [apiDescription, conversationDescription],
    });
    const bResult = await list(b);
    expect(bResult.services.every((service) => service.ref !== ref)).toBe(true);
    expect(await suggest(b, { ref })).toEqual({ staged: false });
    expect(await suggest(b, { ref: bResult.services[0]!.ref })).toEqual({
      staged: false,
    });
    b.close();
    expect(b.suggestion()).toBeUndefined();
    expect(await suggest(a, { ref })).toEqual({ staged: true });
    a.close();
    expect(a.suggestion()).toBe(origin);
  });

  it("fails closed on out-of-order and malformed calls", async () => {
    const early = nativeDiscovery(fixture());
    expect(await suggest(early, { ref: origin })).toEqual({ staged: false });
    expect(await list(early)).toEqual({ services: [] });
    early.close();
    expect(early.suggestion()).toBeUndefined();

    const badList = nativeDiscovery(fixture());
    expect(await badList.metadata.list_services!.execute({ extra: 1 })).toEqual(
      { services: [] },
    );
    expect(await list(badList)).toEqual({ services: [] });

    for (const invalid of [
      (ref: string) => ({ ref, origin }),
      () => ({ ref: origin }),
      () => ({ ref: 1 }),
      () => ({}),
      (ref: string) => Object.create({ ref }),
      () =>
        Object.defineProperty({}, "ref", {
          get: () => {
            throw Error("Getter invoked");
          },
        }),
    ]) {
      const frame = nativeDiscovery(fixture());
      const { ref } = (await list(frame)).services[0]!;
      expect(await suggest(frame, invalid(ref))).toEqual({ staged: false });
      expect(await suggest(frame, { ref })).toEqual({ staged: false });
      frame.close();
      expect(frame.suggestion()).toBeUndefined();
    }
  });

  it.each(["replay", "conflict", "invalid"])(
    "invalidates a staged suggestion on a second (%s) attempt even in one batch",
    async (attempt) => {
      const frame = nativeDiscovery(fixture());
      const {
        services: [a, b],
      } = await list(frame);
      const ref =
        attempt === "replay"
          ? a!.ref
          : attempt === "conflict"
            ? b!.ref
            : origin;
      expect(
        await Promise.all([
          suggest(frame, { ref: a!.ref }),
          suggest(frame, { ref }),
        ]),
      ).toEqual([{ staged: true }, { staged: false }]);
      frame.close();
      expect(frame.suggestion()).toBeUndefined();
    },
  );

  it("does not allow a suggestion for duplicate origins or missing incarnation", async () => {
    const held = fixture();
    held.run.connections.push(structuredClone(held.run.connections[0]!));
    delete held.run.connections[1]!.incarnation;
    const frame = nativeDiscovery(held);
    const { services } = await list(frame);
    expect(services.map(({ name }) => name)).toEqual(["South Star"]);
    expect(await suggest(frame, { ref: services[0]!.ref })).toEqual({
      staged: false,
    });
    frame.close();
    expect(frame.suggestion()).toBeUndefined();
  });

  const drift: Record<string, (held: Held) => void> = {
    "run ID": (held) => {
      held.id = "changed";
    },
    "run identity": (held) => {
      held.run = structuredClone(held.run);
    },
    visitor: (held) => {
      held.run.visitor = "changed";
    },
    epoch: (held) => {
      held.run.epoch = "changed";
    },
    "memory reset": (held) => {
      held.run.memoryGeneration = "changed";
    },
    "selection change": (held) => {
      held.run.selectionGeneration = "changed";
    },
    archival: (held) => {
      held.run.archived = true;
    },
    version: (held) => {
      held.version++;
    },
    "holder lock": (held) => {
      held.lockId = "changed";
    },
    "run lock": (held) => {
      held.run.lockId = "changed";
    },
    "unlocked run": (held) => {
      held.run.busy = false;
    },
    "removed connection": (held) => {
      held.run.connections.shift();
    },
    "replaced connection": (held) => {
      held.run.connections[0] = structuredClone(held.run.connections[0]!);
    },
    incarnation: (held) => {
      held.run.connections[0]!.incarnation = "changed";
    },
    account: (held) => {
      held.run.connections[0]!.companyAccount = "changed";
    },
    "sign-out": (held) => {
      delete held.run.connections[0]!.accountToken;
    },
    consent: (held) => {
      held.run.connections[0]!.consentVersion = 19;
    },
    "company identity": (held) => {
      held.run.connections[0]!.url = other;
    },
    "API description": (held) => {
      held.run.connections[0]!.company!.document.apis![0]!.description +=
        " changed";
    },
    "protocol endpoint": (held) => {
      held.run.connections[0]!.company!.document.agent!.protocols[0]!.endpoint +=
        "/changed";
    },
    "other company's catalog": (held) => {
      held.run.connections[1]!.company!.document.organization.name +=
        " changed";
    },
  };
  it.each(Object.keys(drift))(
    "revalidates %s drift after close",
    async (kind) => {
      const held = fixture();
      const frame = nativeDiscovery(held);
      expect(
        await suggest(frame, { ref: (await list(frame)).services[0]!.ref }),
      ).toEqual({ staged: true });
      frame.close();
      drift[kind]!(held);
      expect(frame.suggestion()).toBeUndefined();
    },
  );

  it("rejects stale metadata before listing or staging", async () => {
    const held = fixture();
    const beforeListing = nativeDiscovery(held);
    const beforeStaging = nativeDiscovery(held);
    const { ref } = (await list(beforeStaging)).services[0]!;
    held.run.connections[0]!.company!.document.apis![0]!.description +=
      " updated";
    expect(await list(beforeListing)).toEqual({ services: [] });
    expect(await suggest(beforeStaging, { ref })).toEqual({ staged: false });
    beforeStaging.close();
    expect(beforeStaging.suggestion()).toBeUndefined();
  });

  it.each(["expires", "busyUntil"] as const)(
    "never extends the original %s deadline",
    async (key) => {
      vi.useFakeTimers();
      const held = fixture();
      held.run[key] = Date.now() + 1_000;
      const frame = nativeDiscovery(held);
      expect(
        await suggest(frame, { ref: (await list(frame)).services[0]!.ref }),
      ).toEqual({ staged: true });
      held.run[key] += 10_000;
      frame.close();
      vi.advanceTimersByTime(1_000);
      expect(frame.suggestion()).toBeUndefined();
    },
  );

  it("bounds field counts and JSON bytes even for Unicode and escaped controls", async () => {
    const held = fixture();
    const name = "界".repeat(119) + "😀".repeat(600);
    const unicode = "界😀".repeat(800);
    const controls = "\x01".repeat(1_200);
    held.run.connections = Array.from({ length: 15 }, (_, i) => {
      const c = connected(`https://company-${i}.example`, name);
      const doc = c.company!.document;
      const api = doc.apis![0]!;
      doc.apis = Array.from({ length: 32 }, (_, n) => ({
        ...api,
        description: n % 2 ? unicode : controls,
      }));
      doc.agent = {
        protocols: Array.from({ length: 16 }, () => ({
          type: "pap",
          endpoint: c.url,
          description: unicode,
        })),
      };
      return c;
    });
    const result = await list(nativeDiscovery(held));
    expect(result.services).toHaveLength(6);
    expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThan(16_000);
    for (const service of result.services) {
      expect(service.name).toBe("界".repeat(119));
      expect(service.descriptions.length).toBeGreaterThan(0);
      expect(service.descriptions.length).toBeLessThanOrEqual(6);
      expect(service.descriptions.every((value) => value.length <= 240)).toBe(
        true,
      );
    }
  });
});

describe("nativeReadDiscovery", () => {
  const operations = new Map([
    [other, "readForecast"],
    [origin, "readCompass"],
  ]);
  function readFixture() {
    const held = fixture();
    Object.assign(held.run.connections[1]!, {
      ...connected(other, "South Star", "private-scope"),
      companyAccount: "other-account",
      consentVersion: 1,
    });
    return held;
  }
  async function listReads(
    frame: Pick<ReturnType<typeof nativeReadDiscovery>, "list">,
  ) {
    return (await frame.list.execute({})) as {
      services: Array<{
        ref: string;
        name: string;
        descriptions: string[];
        operation: string;
      }>;
    };
  }

  it("consumes the pair attempt without evaluating malformed or duplicate refs", async () => {
    const getter = vi.fn();
    for (const invalid of [
      (refs: string[]) => ({ refs: refs.slice(1) }),
      (refs: string[]) => ({ refs: [...refs, refs[0]] }),
      (refs: string[]) => ({ refs: [refs[0], refs[0]] }),
      (refs: string[]) => ({ refs: [refs[0], "unknown"] }),
      (refs: string[]) => ({ refs: new Proxy(refs, {}) }),
      (refs: string[]) => ({
        refs: Object.defineProperty([...refs], 0, { get: getter }),
      }),
      () => Object.defineProperty({}, "refs", { get: getter }),
      (refs: string[]) => ({ refs, query: "x" }),
    ]) {
      const frame = nativePairDiscovery(readFixture(), operations);
      const { services } = await listReads(frame);
      const refs = services.map(({ ref }) => ref);
      expect(frame.claim(invalid(refs))).toBeUndefined();
      expect(frame.claim({ refs })).toBeUndefined();
      frame.close();
      expect(await frame.checkpoint(other)).toBe(false);
    }
    expect(getter).not.toHaveBeenCalled();
  });

  it("claims a pair once in host order from a null-prototype input", async () => {
    const frame = nativePairDiscovery(readFixture(), operations);
    const { services } = await listReads(frame);
    const refs = services.map(({ ref }) => ref);
    const input = Object.defineProperty(Object.create(null), "refs", {
      value: refs,
    });
    expect(frame.claim(input)).toEqual([other, origin]);
    expect(frame.claim(input)).toBeUndefined();
    expect(await listReads(frame)).toEqual({ services: [] });
    expect(frame.current()).toBe(true);
  });

  it("projects only authorized connected services in run order without I/O", async () => {
    const fetch = vi.fn(() => {
      throw Error("Unexpected I/O");
    });
    vi.stubGlobal("fetch", fetch);
    const held = readFixture();
    const unlisted = connected("https://unlisted.example", "Unlisted");
    unlisted.incarnation = "unlisted-incarnation";
    held.run.connections.splice(1, 0, unlisted);
    const before = structuredClone(held);
    const frame = nativeReadDiscovery(held, operations);
    expect(Object.keys(frame)).toEqual([
      "list",
      "claim",
      "checkpoint",
      "current",
      "close",
    ]);
    // The storage checkpoint stays host-only and requires a closed claim.
    expect(await frame.checkpoint()).toBe(false);
    expect(frame.list.schema).toEqual({
      type: "object",
      properties: {},
      required: [],
      additionalProperties: false,
    });
    expect(await listReads(frame)).toEqual({
      services: [
        {
          ref: expect.any(String),
          name: "North Star",
          descriptions: [apiDescription, conversationDescription],
          operation: "readCompass",
        },
        {
          ref: expect.any(String),
          name: "South Star",
          descriptions: ["What South Star offers to agents."],
          operation: "readForecast",
        },
      ],
    });
    expect(held).toEqual(before);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("claims once across parallel attempts and keeps freshness independent of claim and close", async () => {
    const held = readFixture();
    const frame = nativeReadDiscovery(held, operations);
    const {
      services: [first, second],
    } = await listReads(frame);
    expect(
      await Promise.all(
        [first!, first!, second!].map(async ({ ref }) => frame.claim({ ref })),
      ),
    ).toEqual([origin, undefined, undefined]);
    expect(await listReads(frame)).toEqual({ services: [] });
    expect(frame.current()).toBe(true);
    frame.close();
    expect(frame.current()).toBe(true);
    held.run.connections[1]!.company!.document.organization.name += " changed";
    expect(frame.current()).toBe(false);
  });

  it.each(["before listing", "after close"])(
    "rejects claims %s",
    async (when) => {
      const frame = nativeReadDiscovery(readFixture(), operations);
      const ref =
        when === "after close"
          ? (await listReads(frame)).services[0]!.ref
          : origin;
      if (when === "after close") frame.close();
      expect(frame.claim({ ref })).toBeUndefined();
      expect(await listReads(frame)).toEqual({ services: [] });
      expect(frame.current()).toBe(true);
    },
  );

  it("rejects extra list arguments and malformed, foreign, or accessor claims without invoking traps", async () => {
    const held = readFixture();
    const badList = nativeReadDiscovery(held, operations);
    expect(await badList.list.execute({ operation: "readCompass" })).toEqual({
      services: [],
    });
    expect(await listReads(badList)).toEqual({ services: [] });
    const foreignRef = (await listReads(nativeReadDiscovery(held, operations)))
      .services[0]!.ref;
    const trap = vi.fn(() => {
      throw Error("Input inspected");
    });
    for (const invalid of [
      () => null,
      () => ({ ref: foreignRef }),
      () => ({ ref: origin }),
      () => ({ ref: 1 }),
      () => Object.defineProperty({}, "ref", { get: trap }),
      (ref: string) => Object.create({ ref }),
      (ref: string) => ({ ref, operation: "readForecast" }),
      (ref: string) => ({ ref, [Symbol()]: true }),
      (ref: string) => new Proxy({ ref }, { getPrototypeOf: trap }),
    ]) {
      const frame = nativeReadDiscovery(held, operations);
      const { ref } = (await listReads(frame)).services[0]!;
      expect(frame.claim(invalid(ref))).toBeUndefined();
      expect(frame.claim({ ref })).toBeUndefined();
      expect(await listReads(frame)).toEqual({ services: [] });
      expect(frame.current()).toBe(true);
    }
    expect(trap).not.toHaveBeenCalled();
  });

  it.each([
    "catalog",
    "binding",
    "order",
    "lease",
    "expiry",
    "access token",
    "access expiry",
  ])("rejects stale %s before list and claim", async (kind) => {
    vi.useFakeTimers();
    const held = readFixture();
    if (kind === "expiry") held.run.expires = Date.now() + 1_000;
    if (kind === "access expiry")
      held.run.connections[1]!.tokenExpires = Date.now() + 1_000;
    const beforeList = nativeReadDiscovery(held, operations);
    const beforeClaim = nativeReadDiscovery(held, operations);
    const { ref } = (await listReads(beforeClaim)).services[0]!;
    switch (kind) {
      case "catalog":
        held.run.connections[0]!.company!.document.apis![0]!.description +=
          " changed";
        break;
      case "binding":
        held.run.connections[0]!.scopes = "changed";
        break;
      case "access token":
        delete held.run.connections[1]!.token;
        break;
      case "access expiry":
        vi.advanceTimersByTime(1_000);
        break;
      case "order":
        held.run.connections.reverse();
        break;
      case "lease":
        held.run.busyUntil! += 10_000;
        vi.advanceTimersByTime(30_000);
        break;
      case "expiry":
        held.run.expires += 10_000;
        vi.advanceTimersByTime(1_000);
        break;
    }
    expect(beforeList.current()).toBe(false);
    expect(await listReads(beforeList)).toEqual({ services: [] });
    expect(beforeClaim.claim({ ref })).toBeUndefined();
    expect(await listReads(beforeClaim)).toEqual({ services: [] });
  });

  it.each([
    "duplicate",
    "unbound",
    "oversized",
    "missing catalog",
    "unconnected",
  ])("does not list a partial authorized set for a %s entry", async (kind) => {
    const held = readFixture();
    const second = held.run.connections[1]!;
    const allowed = new Map(operations);
    if (kind === "duplicate")
      held.run.connections.push(structuredClone(second));
    if (kind === "unbound") delete second.incarnation;
    if (kind === "oversized") allowed.set(other, "X".repeat(12_001));
    if (kind === "missing catalog") delete second.company;
    if (kind === "unconnected") held.run.connections.pop();
    const frame = nativeReadDiscovery(held, allowed);
    expect(await listReads(frame)).toEqual({ services: [] });
    expect(frame.current()).toBe(false);
  });

  it("budgets an exact operation name for every authorized entry", async () => {
    const held = readFixture();
    held.run.connections = [];
    const allowed = new Map<string, string>();
    for (let i = 0; i < 6; i++) {
      const url = `https://budget-${i}.example`;
      const c = connected(
        url,
        "界".repeat(119) + "😀".repeat(130),
        "private-scope",
      );
      c.incarnation = `budget-${i}`;
      c.companyAccount = `account-${i}`;
      c.consentVersion = 1;
      const doc = c.company!.document;
      doc.apis = Array.from({ length: 6 }, () => ({
        ...doc.apis![0]!,
        description: "\x01".repeat(500),
      }));
      doc.agent = {
        protocols: Array.from({ length: 6 }, () => ({
          type: "pap",
          endpoint: url,
          description: "😀界".repeat(250),
        })),
      };
      held.run.connections.push(c);
      allowed.set(url, `read${"X".repeat(59)}${i}`);
    }
    const result = await listReads(nativeReadDiscovery(held, allowed));
    expect(result.services.map(({ operation }) => operation)).toEqual(
      Array.from({ length: 6 }, (_, i) => `read${"X".repeat(59)}${i}`),
    );
    expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(
      12_000,
    );
    for (const { name, descriptions } of result.services) {
      expect(name).toBe("界".repeat(119));
      expect(descriptions.length).toBeGreaterThan(0);
      expect(descriptions.length).toBeLessThanOrEqual(6);
      expect(descriptions.every((value) => value.length <= 240)).toBe(true);
    }
  });
});
