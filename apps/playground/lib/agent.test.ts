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
});
