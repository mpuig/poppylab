import { afterEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  workers: true,
  env: {} as Record<string, unknown>,
  importKey: vi.fn(async (secret: string | undefined) => ({
    secret,
  })),
}));

vi.mock("@opennextjs/cloudflare", () => ({
  getCloudflareContext: () => ({ env: state.env }),
}));

vi.mock("@poppy-lab/pap-client", async (actual) => ({
  ...(await actual<typeof import("@poppy-lab/pap-client")>()),
  onWorkers: () => state.workers,
}));

vi.mock("@poppy-lab/pap-agent/sealed", async (actual) => ({
  ...(await actual<typeof import("@poppy-lab/pap-agent/sealed")>()),
  importStateKey: (secret: string | undefined) => state.importKey(secret),
}));

import {
  accountOrigins,
  allowedLocalOrigins,
  publicMode,
  serving,
} from "@poppy-lab/pap-agent/deployment";
import { agentName } from "@poppy-lab/pap-agent/agent";
import { companyCatalog } from "@poppy-lab/pap-agent/company-catalog";
import { buildPlaygroundRuntimeConfig, withAgentRuntime } from "./agent";

const fakeNamespace = () => ({
  idFromName: (name: string) => name,
  get: () => ({
    getEntry: vi.fn(),
    putEntry: vi.fn(),
    removeEntry: vi.fn(),
    listEntries: vi.fn(),
    count: vi.fn(),
  }),
});

afterEach(() => {
  state.importKey.mockClear();
  state.env = {};
  state.workers = true;
});

describe("playground Worker runtime provider", () => {
  it("exports only when the operator explicitly enables conversation metrics", () => {
    state.env = {
      POPPY_STATE_KEY: "private",
      POPPY_VISITORS: fakeNamespace(),
      POPPY_ACCOUNTS: fakeNamespace(),
    };
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    try {
      expect(buildPlaygroundRuntimeConfig().observe).toBeUndefined();
      state.env.POPPY_CONVERSATION_METRICS = "true";
      const sample = {
        schema: "poppy.conversation.v1",
        metric: "turn.success",
        ms: 100,
      } as const;
      buildPlaygroundRuntimeConfig().observe?.(sample);
      expect(info.mock.calls).toEqual([[JSON.stringify(sample)]]);
    } finally {
      info.mockRestore();
    }
  });
  it("builds the full request snapshot from Cloudflare bindings and caches importStateKey by secret", () => {
    const ai = { run: vi.fn() };
    state.env = {
      POPPY_PUBLIC: "true",
      AGENT_PUBLIC_ORIGIN: "https://poppylab.dev",
      PAP_ACCOUNT_ORIGINS:
        "https://grocery-demo.poppylab.dev https://food-demo.poppylab.dev",
      TURNSTILE_SITE_KEY: "site-key",
      TURNSTILE_SECRET_KEY: "secret-key",
      FREE_MODEL_DAILY_NEURONS: "7000",
      FREE_MODEL_PAID_USD_PER_DAY: "0",
      POPPY_STATE_KEY: "test-state-secret",
      POPPY_VISITORS: fakeNamespace(),
      POPPY_ACCOUNTS: fakeNamespace(),
      AI: ai,
    };

    const config = buildPlaygroundRuntimeConfig();
    expect(config.publicMode).toBe(true);
    expect(config.publicOrigin).toBe("https://poppylab.dev");
    expect(config.accountOrigins).toEqual([
      "https://grocery-demo.poppylab.dev",
      "https://food-demo.poppylab.dev",
    ]);
    expect(config.freeModel).toEqual({
      binding: ai,
      turnstileSiteKey: "site-key",
      turnstileSecretKey: "secret-key",
      dailyNeurons: 7000,
      paidUsdPerDay: 0,
    });
    expect(config.storage).toBeDefined();
    expect(config.accountStorage).toBeDefined();
    // Both visitorStorage and accountStorage share the same cached key import.
    expect(state.importKey).toHaveBeenCalledTimes(1);

    // Calling again for a second request with the same secret reuses the cache.
    withAgentRuntime(() => {
      expect(agentName()).toBe("Iris");
      expect(publicMode()).toBe(true);
      expect(serving()).toBe(true);
      expect(allowedLocalOrigins()).toEqual([]);
      expect(accountOrigins()).toEqual([
        "https://grocery-demo.poppylab.dev",
        "https://food-demo.poppylab.dev",
      ]);
    });
    expect(state.importKey).toHaveBeenCalledTimes(1);
  });

  it("offers the lab's five Companies, at poppylab.dev's addresses when deployed and the local ones on the developer's machine", () => {
    state.env = {
      POPPY_PUBLIC: "true",
      AGENT_PUBLIC_ORIGIN: "https://poppylab.dev",
    };
    const deployed = buildPlaygroundRuntimeConfig().companies ?? [];
    expect(deployed.map((c) => [c.key, c.url])).toEqual([
      ["juniper", "https://grocery-demo.poppylab.dev"],
      ["lantern", "https://food-demo.poppylab.dev"],
      ["harborline", "https://bank-demo.poppylab.dev"],
      ["northwind", "https://airline-demo.poppylab.dev"],
      ["fernwick", "https://energy-demo.poppylab.dev"],
    ]);
    // Every one refuses a second account in a Session (§5.4).
    expect(deployed.every((c) => c.oneAccountPerSession)).toBe(true);
    withAgentRuntime(() =>
      expect(companyCatalog().map((c) => c.name)).toEqual([
        "Juniper Market",
        "Lantern Noodle Bar",
        "Harborline Bank",
        "Northwind Air",
        "Fernwick Power & Light",
      ]),
    );

    state.workers = false;
    const local = buildPlaygroundRuntimeConfig().companies ?? [];
    expect(local.map((c) => c.url)).toEqual([
      "http://juniper.localhost:4100",
      "http://noodles.localhost:4200",
      "http://harbor.localhost:4300",
      "http://northwind.localhost:4400",
      "http://fernwick.localhost:4500",
    ]);
    // The same catalog each request, so the agent checks it once.
    expect(buildPlaygroundRuntimeConfig().companies).toBe(local);
  });
});
