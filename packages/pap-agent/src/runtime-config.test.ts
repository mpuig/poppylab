import { afterEach, describe, expect, it, vi } from "vitest";
import type { WorkersAiBinding } from "@poppy-lab/llm-adapters/server";
import { accountBackend, configureAccountStorage } from "./account-store";
import { agentName, configureAgent, DEFAULT_AGENT_NAME } from "./agent";
import { v1 } from "./api-http";
import {
  accountOrigins,
  configureAgentRuntime,
  isAccountCompany,
  proposalsAllowed,
  publicMode,
  serving,
  withAgentRuntime,
  type AgentRuntimeConfig,
} from "./deployment";
import {
  configureFreeModel,
  dailyNeurons,
  freeModelStatus,
} from "./free-model";
import {
  configureAgentRuntime as indexConfigureAgentRuntime,
  withAgentRuntime as indexWithAgentRuntime,
} from "./index";
import { relyingParty } from "./passkeys";
import {
  configureBackend,
  configureStorage,
  memoryBackend,
  secureCookies,
  storage,
} from "./runs";
import { clearAgentRuntime } from "./runtime-config";
import type { CookieStore } from "./web";

const globalState = globalThis as typeof globalThis & {
  papAgentProfile?: unknown;
  poppyBackend?: unknown;
  poppyStorage?: unknown;
  poppyAccountStorage?: unknown;
  poppyAccountBackend?: unknown;
  papFreeModel?: unknown;
};

afterEach(() => {
  clearAgentRuntime();
  delete globalState.papAgentProfile;
  delete globalState.poppyBackend;
  delete globalState.poppyStorage;
  delete globalState.poppyAccountStorage;
  delete globalState.poppyAccountBackend;
  delete globalState.papFreeModel;
  vi.unstubAllEnvs();
});

const delay = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

const deferred = <T = void>() => {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
};

const emptyCookies = (): CookieStore => ({
  get: () => undefined,
  set: () => {},
});

describe("request-scoped runtime configuration", () => {
  it("exports the same runtime configurators from both index and deployment", () => {
    expect(indexConfigureAgentRuntime).toBe(configureAgentRuntime);
    expect(indexWithAgentRuntime).toBe(withAgentRuntime);
  });

  it("evaluates the provider exactly once per request across repeated reads and async hops", async () => {
    const reqStorage = memoryBackend();
    const reqAccountStorage = memoryBackend();
    const aiBinding: WorkersAiBinding = { run: vi.fn() };
    const provide = vi.fn((): AgentRuntimeConfig => ({
      agentName: "Mira",
      publicMode: true,
      serving: true,
      publicOrigin: "https://mira.example",
      secureCookies: true,
      localOrigins: ["http://juniper.localhost:4100"],
      accountOrigins: [
        "https://grocery-demo.example",
        "http://not-https.example",
      ],
      storage: reqStorage,
      accountStorage: reqAccountStorage,
      freeModel: {
        binding: aiBinding,
        turnstileSiteKey: "site-mira",
        turnstileSecretKey: "secret-mira",
        dailyNeurons: 4200,
        paidUsdPerDay: 0,
      },
    }));
    configureAgentRuntime(provide);

    await withAgentRuntime(async () => {
      const checkAll = () => {
        expect(agentName()).toBe("Mira");
        expect(publicMode()).toBe(true);
        expect(serving()).toBe(true);
        expect(secureCookies()).toBe(true);
        expect(accountOrigins()).toEqual(["https://grocery-demo.example"]);
        expect(isAccountCompany("https://grocery-demo.example")).toBe(true);
        expect(isAccountCompany("http://juniper.localhost:4100")).toBe(true);
        expect(isAccountCompany("https://other.example")).toBe(false);
        expect(proposalsAllowed("https://grocery-demo.example")).toBe(true);
        expect(storage()).toBe(reqStorage);
        expect(accountBackend()).toBe(reqAccountStorage);
        expect(freeModelStatus()).toEqual({
          available: true,
          siteKey: "site-mira",
        });
        expect(dailyNeurons()).toBe(4200);
        expect(relyingParty("http://localhost:3000")).toEqual({
          id: "mira.example",
          origin: "https://mira.example",
        });
      };

      checkAll();
      await Promise.resolve();
      checkAll();
      await delay(5);
      // Nested withAgentRuntime reuses the active snapshot without calling provide again.
      await withAgentRuntime(async () => {
        checkAll();
        await Promise.resolve();
        checkAll();
      });
    });

    expect(provide).toHaveBeenCalledTimes(1);

    // A second independent request evaluates the provider once more.
    await withAgentRuntime(async () => {
      expect(agentName()).toBe("Mira");
    });
    expect(provide).toHaveBeenCalledTimes(2);
  });

  it("keeps two concurrent overlapping requests with different snapshots completely isolated", async () => {
    const storeA = memoryBackend();
    const accountsA = memoryBackend();
    const bindingA: WorkersAiBinding = { run: vi.fn() };
    const storeB = memoryBackend();
    const accountsB = memoryBackend();

    const configs: AgentRuntimeConfig[] = [
      {
        agentName: "Alpha",
        publicMode: true,
        serving: true,
        publicOrigin: "https://alpha.example",
        secureCookies: true,
        accountOrigins: ["https://alpha-shop.example"],
        storage: storeA,
        accountStorage: accountsA,
        freeModel: {
          binding: bindingA,
          turnstileSiteKey: "site-alpha",
          turnstileSecretKey: "secret-alpha",
          dailyNeurons: 3000,
        },
      },
      {
        agentName: "Beta",
        publicMode: false,
        serving: false,
        publicOrigin: "http://beta.localhost:3000",
        secureCookies: false,
        accountOrigins: ["https://beta-shop.example"],
        storage: storeB,
        accountStorage: accountsB,
        freeModel: {
          binding: undefined,
          turnstileSiteKey: "site-beta",
          turnstileSecretKey: "secret-beta",
          dailyNeurons: 9000,
        },
      },
    ];
    let index = 0;
    const provide = vi.fn(() => configs[index++]!);
    configureAgentRuntime(provide);

    const requestAEntered = deferred();
    const requestBEntered = deferred();
    const releaseA = deferred();
    const releaseB = deferred();

    const readSnapshot = () => ({
      name: agentName(),
      publicMode: publicMode(),
      serving: serving(),
      secureCookies: secureCookies(),
      alphaAllowed: isAccountCompany("https://alpha-shop.example"),
      betaAllowed: isAccountCompany("https://beta-shop.example"),
      storage: storage(),
      accountBackend: accountBackend(),
      freeModel: freeModelStatus(),
      dailyNeurons: dailyNeurons(),
      rp: relyingParty("http://localhost:3000"),
    });

    const reqA = withAgentRuntime(async () => {
      const before = readSnapshot();
      await storage().put("v1", "k", "from-A", null);
      requestAEntered.resolve();
      await requestBEntered.promise;
      await delay(5);
      const middle = readSnapshot();
      await releaseA.promise;
      const after = readSnapshot();
      const stored = await storage().get("v1", "k");
      return { before, middle, after, stored: stored?.value };
    });

    await requestAEntered.promise;

    const reqB = withAgentRuntime(async () => {
      const before = readSnapshot();
      await storage().put("v1", "k", "from-B", null);
      requestBEntered.resolve();
      await delay(5);
      const middle = readSnapshot();
      releaseA.resolve();
      await releaseB.promise;
      const after = readSnapshot();
      const stored = await storage().get("v1", "k");
      return { before, middle, after, stored: stored?.value };
    });

    releaseB.resolve();
    const [resA, resB] = await Promise.all([reqA, reqB]);

    expect(provide).toHaveBeenCalledTimes(2);

    const expectedA = {
      name: "Alpha",
      publicMode: true,
      serving: true,
      secureCookies: true,
      alphaAllowed: true,
      betaAllowed: false,
      storage: storeA,
      accountBackend: accountsA,
      freeModel: { available: true, siteKey: "site-alpha" },
      dailyNeurons: 3000,
      rp: { id: "alpha.example", origin: "https://alpha.example" },
    };
    const expectedB = {
      name: "Beta",
      publicMode: false,
      serving: false,
      secureCookies: false,
      alphaAllowed: false,
      betaAllowed: true,
      storage: storeB,
      accountBackend: accountsB,
      freeModel: {
        available: false,
        reason:
          "The free model runs only on the deployed site, where Workers AI is bound. Here, use Demo mode or your own model.",
      },
      dailyNeurons: 9000,
      rp: { id: "localhost", origin: "http://localhost:3000" },
    };

    expect(resA.before).toEqual(expectedA);
    expect(resA.middle).toEqual(expectedA);
    expect(resA.after).toEqual(expectedA);
    expect(resA.stored).toBe("from-A");

    expect(resB.before).toEqual(expectedB);
    expect(resB.middle).toEqual(expectedB);
    expect(resB.after).toEqual(expectedB);
    expect(resB.stored).toBe("from-B");
  });

  it("does not mutate an in-flight snapshot when underlying provider state, arrays, or env change mid-request", async () => {
    const store1 = memoryBackend();
    const store2 = memoryBackend();
    const binding1: WorkersAiBinding = { run: vi.fn() };
    const binding2: WorkersAiBinding = { run: vi.fn() };
    const mutableAccountOrigins = ["https://first.example"];
    const mutableLocalOrigins = ["http://juniper.localhost:4100"];
    const mutableConfig: AgentRuntimeConfig = {
      agentName: "First",
      publicMode: true,
      serving: true,
      publicOrigin: "https://first.example",
      localOrigins: mutableLocalOrigins,
      accountOrigins: mutableAccountOrigins,
      storage: store1,
      freeModel: {
        binding: binding1,
        turnstileSiteKey: "site-1",
        turnstileSecretKey: "secret-1",
        dailyNeurons: 2500,
      },
    };
    configureAgentRuntime(() => mutableConfig);

    const entered = deferred();
    const mutated = deferred();

    const inFlight = withAgentRuntime(async () => {
      const start = {
        name: agentName(),
        publicMode: publicMode(),
        serving: serving(),
        accountOrigins: accountOrigins(),
        firstAllowed: isAccountCompany("https://first.example"),
        secondAllowed: isAccountCompany("https://second.example"),
        localAllowed: isAccountCompany("http://juniper.localhost:4100"),
        storage: storage(),
        accountBackend: accountBackend(),
        freeModel: freeModelStatus(),
        dailyNeurons: dailyNeurons(),
      };
      // Mutating the array returned by accountOrigins() also cannot corrupt the snapshot.
      start.accountOrigins.push("https://injected.example");
      entered.resolve();
      await mutated.promise;
      await Promise.resolve();
      const end = {
        name: agentName(),
        publicMode: publicMode(),
        serving: serving(),
        accountOrigins: accountOrigins(),
        firstAllowed: isAccountCompany("https://first.example"),
        secondAllowed: isAccountCompany("https://second.example"),
        localAllowed: isAccountCompany("http://juniper.localhost:4100"),
        storage: storage(),
        accountBackend: accountBackend(),
        freeModel: freeModelStatus(),
        dailyNeurons: dailyNeurons(),
      };
      return { start, end };
    });

    await entered.promise;

    // Mutate the config object, its arrays, env vars, AND swap the registered provider mid-request.
    mutableConfig.agentName = "Second";
    mutableConfig.publicMode = false;
    mutableConfig.serving = false;
    mutableConfig.publicOrigin = "https://second.example";
    mutableConfig.storage = store2;
    mutableConfig.freeModel = {
      binding: binding2,
      turnstileSiteKey: "site-2",
      turnstileSecretKey: "secret-2",
      dailyNeurons: 8000,
    };
    mutableAccountOrigins.splice(
      0,
      mutableAccountOrigins.length,
      "https://second.example",
    );
    mutableLocalOrigins.length = 0;
    vi.stubEnv("AGENT_NAME", "EnvChanged");
    vi.stubEnv("POPPY_PUBLIC", "false");
    configureAgentRuntime(() => ({
      agentName: "Third",
      publicMode: false,
      serving: false,
      accountOrigins: ["https://third.example"],
      storage: store2,
    }));

    mutated.resolve();
    const { end } = await inFlight;

    expect(end).toEqual({
      name: "First",
      publicMode: true,
      serving: true,
      accountOrigins: ["https://first.example"],
      firstAllowed: true,
      secondAllowed: false,
      localAllowed: true,
      storage: store1,
      // When accountStorage is omitted, accounts stay in the request's storage.
      accountBackend: store1,
      freeModel: { available: true, siteKey: "site-1" },
      dailyNeurons: 2500,
    });

    // A new request started afterwards sees the newly configured provider.
    const next = withAgentRuntime(() => ({
      name: agentName(),
      publicMode: publicMode(),
      serving: serving(),
      accountOrigins: accountOrigins(),
      storage: storage(),
    }));
    expect(next).toEqual({
      name: "Third",
      publicMode: false,
      serving: false,
      accountOrigins: ["https://third.example"],
      storage: store2,
    });
  });

  it("wraps v1() requests in withAgentRuntime and evaluates the provider once per request", async () => {
    const storeA = memoryBackend();
    const storeB = memoryBackend();
    const configs: AgentRuntimeConfig[] = [
      { serving: false, storage: storeA },
      { serving: true, publicMode: false, storage: storeB },
    ];
    let i = 0;
    const provide = vi.fn(() => configs[i++]!);
    configureAgentRuntime(provide);

    const disabled = await v1(
      new Request("http://localhost:3000/api/v1/pending"),
      emptyCookies(),
    );
    expect(disabled.status).toBe(403);
    expect(await disabled.json()).toMatchObject({ code: "disabled" });

    const enabled = await v1(
      new Request("http://localhost:3000/api/v1/pending"),
      emptyCookies(),
    );
    expect(enabled.status).toBe(200);
    expect(provide).toHaveBeenCalledTimes(2);
  });

  it("remains backwards-compatible with direct configurators outside withAgentRuntime", () => {
    const directStore = memoryBackend();
    const directAccountStore = memoryBackend();
    const aiBinding: WorkersAiBinding = { run: vi.fn() };

    vi.stubEnv("AGENT_NAME", undefined);
    expect(agentName()).toBe(DEFAULT_AGENT_NAME);
    configureAgent({ name: "Legacy" });
    expect(agentName()).toBe("Legacy");

    configureBackend(directStore);
    expect(storage()).toBe(directStore);

    configureStorage(() => memoryBackend());
    // configureBackend still takes precedence as before once set.
    expect(storage()).toBe(directStore);

    configureAccountStorage(() => directAccountStore);
    expect(accountBackend()).toBe(directAccountStore);

    configureFreeModel({ binding: () => aiBinding });
    vi.stubEnv("TURNSTILE_SITE_KEY", "legacy-site");
    vi.stubEnv("TURNSTILE_SECRET_KEY", "legacy-secret");
    expect(freeModelStatus()).toEqual({
      available: true,
      siteKey: "legacy-site",
    });

    vi.stubEnv("POPPY_PUBLIC", "true");
    vi.stubEnv("AGENT_PUBLIC_ORIGIN", "https://legacy.example");
    vi.stubEnv("PAP_ACCOUNT_ORIGINS", "https://legacy-company.example");
    expect(publicMode()).toBe(true);
    expect(serving()).toBe(true);
    expect(isAccountCompany("https://legacy-company.example")).toBe(true);
  });
});
