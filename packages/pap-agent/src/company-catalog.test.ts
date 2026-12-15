/**
 * The Companies a deployment offers, as configuration: checked once where
 * a channel sets it, read by routing and naming, listed for a client app,
 * and nothing offered when there is none.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { labCatalogFixture } from "./catalog-fixture";
import { v1 } from "./api-http";
import {
  checkedCatalog,
  companyCatalog,
  MAX_CATALOG_COMPANIES,
  type CompanyCatalogEntry,
} from "./company-catalog";
import { namedCommand } from "./connect-command";
import { demoExamplesFor, demoGuidedReply } from "./demo-examples";
import {
  clearAgentRuntime,
  configureAgentRuntime,
  withAgentRuntime,
} from "./runtime-config";
import { example } from "./runtime-fixture";
import { turnConnection } from "./routing";
import type { CookieStore } from "./web";

afterEach(() => {
  clearAgentRuntime();
  vi.unstubAllEnvs();
});

/** Two Companies of an app's own, made up for the test. */
const APP_CATALOG: readonly CompanyCatalogEntry[] = [
  {
    url: "https://pawpaw.example",
    name: "Pawpaw Vet Clinic",
    words: ["vet", "veterinario", "vétérinaire"],
    topics: ["appointment", "vaccine", "pet"],
    area: { en: "pet care", es: "mascotas" },
  },
  {
    url: "https://quill.example",
    name: "Quill Stationers",
    words: ["stationer", "papelería"],
    topics: ["notebook", "pen", "paper"],
    area: { en: "stationery" },
  },
];
const pawpaw = checkedCatalog(APP_CATALOG, false);

const emptyCookies: CookieStore = { get: () => undefined, set: () => {} };
const companiesOf = async (query = "") => {
  const response = await v1(
    new Request(`https://agent.example/api/v1/companies${query}`),
    emptyCookies,
  );
  return { status: response.status, body: await response.json() };
};

describe("a catalog, checked where the channel sets it", () => {
  it("keeps international names distinct and rejects empty or duplicate lookup keys", () => {
    const list = (...names: string[]) =>
      checkedCatalog(
        names.map((name, i) => ({ url: `https://org${i}.example`, name })),
        false,
      );
    expect(
      list(
        "Aster 東京",
        "Aster 大阪",
        "東京銀行",
        "大阪銀行",
        "Банк",
        "شركة الشرق",
      ),
    ).toHaveLength(6);
    expect(() => list("ばな", "は\u3099な")).toThrow(/repeats/);
    expect(() => list("Aster’s", "Aster s")).toThrow(/repeats/);
    expect(() => list("…")).toThrow(/name/);
  });
  it("takes the lab's five at their local addresses on the developer's machine", () => {
    const lab = labCatalogFixture();
    expect(lab.map((c) => [c.key, c.url, c.oneAccountPerSession])).toEqual([
      ["juniper", "http://juniper.localhost:4100", true],
      ["lantern", "http://noodles.localhost:4200", true],
      ["harborline", "http://harbor.localhost:4300", true],
      ["northwind", "http://northwind.localhost:4400", true],
      ["fernwick", "http://fernwick.localhost:4500", true],
    ]);
    expect(Object.isFrozen(lab)).toBe(true);
    expect(Object.isFrozen(lab[0])).toBe(true);
    // An app's Companies have no key, and take a second account in a
    // Session unless the catalog says they don't.
    expect(pawpaw[0]).toEqual({
      url: "https://pawpaw.example",
      name: "Pawpaw Vet Clinic",
      words: ["vet", "veterinario", "vétérinaire"],
      topics: ["appointment", "vaccine", "pet"],
      area: { en: "pet care", es: "mascotas" },
      oneAccountPerSession: false,
    });
  });

  it("refuses what isn't an exact HTTPS origin, or a local one outside production", () => {
    const one =
      (url: string, local = false) =>
      () =>
        checkedCatalog([{ url, name: "Acme" }], local);
    expect(one("http://juniper.localhost:4100")).toThrow(
      "Invalid companies catalog: companies[0].url must be an HTTPS origin.",
    );
    expect(one("http://bank.example", true)).toThrow(
      "companies[0].url must be an HTTPS origin, or a local one",
    );
    for (const url of [
      "https://bank.example/",
      "https://bank.example/api",
      "https://bank.example?x=1",
      "https://user@bank.example",
    ])
      expect(one(url)).toThrow(
        "companies[0].url must be an origin, with no path, query or trailing slash",
      );
    expect(one("bank.example")).toThrow("companies[0].url is not a URL");
    expect(one("https://bank.example")).not.toThrow();
    expect(one("http://127.0.0.1:4100", true)).not.toThrow();
  });

  it("refuses a local or private-network host over HTTPS too, outside development", () => {
    const one =
      (url: string, local = false) =>
      () =>
        checkedCatalog([{ url, name: "Acme" }], local);
    for (const url of [
      "https://localhost",
      "https://bank.localhost",
      "https://127.0.0.1",
      "https://10.0.0.5",
      "https://192.168.1.20:8443",
      "https://169.254.169.254",
      "https://[::1]",
      "https://[fe80::1]",
      "https://[::ffff:a00:5]", // 10.0.0.5, as a URL writes it
      "https://intranet",
      "https://printer.local",
    ]) {
      expect(one(url), url).toThrow(
        "companies[0].url must be on a public host: a local or private-network address is only for development.",
      );
      expect(one(url, true), url).not.toThrow();
    }
    expect(one("https://8.8.8.8")).not.toThrow();
  });

  it("takes a word two Companies share, and refuses one name twice", () => {
    // A kind word is the routing question's to weigh, never a name.
    const banks = checkedCatalog(
      [
        { url: "https://north.example", name: "North Bank", words: ["bank"] },
        { url: "https://south.example", name: "South Bank", words: ["bank"] },
      ],
      false,
    );
    expect(banks.map((c) => c.words)).toEqual([["bank"], ["bank"]]);
    expect(
      namedCommand("connect", "bank", { connected: [], catalog: banks }),
    ).toMatchObject({ unknown: "bank" });
    expect(() =>
      checkedCatalog(
        [
          { url: "https://north.example", name: "North Bank" },
          { url: "https://south.example", name: "north  bank" },
        ],
        false,
      ),
    ).toThrow(
      'Invalid companies catalog: companies[1].name repeats "north  bank".',
    );
  });

  it("refuses an origin or a key twice, a wrong field and too many Companies", () => {
    expect(() =>
      checkedCatalog([...APP_CATALOG, { ...APP_CATALOG[0]! }], false),
    ).toThrow(
      "Invalid companies catalog: companies[2].url repeats https://pawpaw.example.",
    );
    expect(() =>
      checkedCatalog(
        APP_CATALOG.map((c) => ({ ...c, key: "same" })),
        false,
      ),
    ).toThrow('companies[1].key repeats "same"');
    expect(() =>
      checkedCatalog([{ url: "https://a.example", name: " " }], false),
    ).toThrow("Invalid companies catalog: companies[0].name is invalid");
    expect(() =>
      checkedCatalog(
        [{ url: "https://a.example", name: "A", topic: ["pet"] }],
        false,
      ),
    ).toThrow("Invalid companies catalog: companies[0] is invalid");
    expect(() =>
      checkedCatalog(
        [{ url: "https://a.example", name: "A", area: { de: "Haustiere" } }],
        false,
      ),
    ).toThrow("companies[0].area");
    expect(() =>
      checkedCatalog(
        Array.from({ length: MAX_CATALOG_COMPANIES + 1 }, (_, i) => ({
          url: `https://c${i}.example`,
          name: `C${i}`,
        })),
        false,
      ),
    ).toThrow("Invalid companies catalog: companies is invalid");
    expect(() => checkedCatalog("pawpaw", false)).toThrow(
      "Invalid companies catalog: companies is invalid",
    );
  });

  it("fails every request of a channel that configured a wrong one, and says why", () => {
    configureAgentRuntime(() => ({
      companies: [{ url: "https://pawpaw.example/", name: "Pawpaw" }],
    }));
    expect(() => withAgentRuntime(() => companyCatalog())).toThrow(
      "Invalid companies catalog: companies[0].url must be an origin",
    );
  });

  it("allows local Companies only outside public mode", () => {
    const lab = labCatalogFixture().map(({ key, url, name }) => ({
      key,
      url,
      name,
    }));
    configureAgentRuntime(() => ({ companies: lab }));
    expect(withAgentRuntime(() => companyCatalog().length)).toBe(5);
    configureAgentRuntime(() => ({
      companies: lab,
      publicMode: true,
      publicOrigin: "https://agent.example",
    }));
    expect(() => withAgentRuntime(() => companyCatalog())).toThrow(
      "companies[0].url must be an HTTPS origin.",
    );
  });

  it("allows local Companies only outside production, public mode or not", () => {
    vi.stubEnv("NODE_ENV", "production");
    const lab = labCatalogFixture().map(({ url, name }) => ({ url, name }));
    configureAgentRuntime(() => ({ serving: true, companies: lab }));
    expect(() => withAgentRuntime(() => companyCatalog())).toThrow(
      "Invalid companies catalog: companies[0].url must be an HTTPS origin.",
    );
    configureAgentRuntime(() => ({
      serving: true,
      companies: [{ url: "https://localhost:4443", name: "Acme" }],
    }));
    expect(() => withAgentRuntime(() => companyCatalog())).toThrow(
      "companies[0].url must be on a public host",
    );
    configureAgentRuntime(() => ({ serving: true, companies: APP_CATALOG }));
    expect(withAgentRuntime(() => companyCatalog().length)).toBe(2);
    // The same local catalog, in development.
    vi.stubEnv("NODE_ENV", "development");
    configureAgentRuntime(() => ({ serving: true, companies: lab }));
    expect(withAgentRuntime(() => companyCatalog().length)).toBe(5);
  });

  it("is the request's own, checked once for each catalog, and none outside a request", () => {
    configureAgentRuntime(() => ({ companies: APP_CATALOG }));
    const first = withAgentRuntime(() => companyCatalog());
    const second = withAgentRuntime(() => companyCatalog());
    expect(first.map((c) => c.name)).toEqual([
      "Pawpaw Vet Clinic",
      "Quill Stationers",
    ]);
    expect(second).toBe(first);
    expect(companyCatalog()).toEqual([]);
    configureAgentRuntime(() => ({}));
    expect(withAgentRuntime(() => companyCatalog())).toEqual([]);
  });
});

describe("an app's own catalog", () => {
  const none = { connections: [], history: [] };

  it("offers the one of its Companies the routing question chooses, told it as the agent's own data", async () => {
    let prompt = "";
    const routed = await turnConnection(none, "placeholder words", undefined, {
      catalog: pawpaw,
      ask: async (question) => {
        prompt = question.prompt;
        return JSON.stringify({ companies: [pawpaw[0]!.url] });
      },
    });
    expect(routed).toEqual({ offer: pawpaw[0], why: "routing" });
    expect(JSON.parse(prompt).catalog).toEqual([
      {
        origin: "https://pawpaw.example",
        name: "Pawpaw Vet Clinic",
        kind: "vet",
        for: ["appointment", "vaccine", "pet"],
        connected: false,
      },
      {
        origin: "https://quill.example",
        name: "Quill Stationers",
        kind: "stationer",
        for: ["notebook", "pen", "paper"],
        connected: false,
      },
    ]);
    expect(
      await turnConnection(none, "Quill Stationers", undefined, {
        catalog: pawpaw,
      }),
    ).toEqual({ offer: pawpaw[1], why: "name", alone: true });
  });

  it("names its Companies by their names, and no Company of the lab's", () => {
    const known = { connected: [], catalog: pawpaw };
    expect(namedCommand("connect", "Pawpaw", known)).toMatchObject({
      verb: "connect",
      companies: [{ name: "Pawpaw Vet Clinic" }],
    });
    for (const name of ["the vet", "Lantern"])
      expect(namedCommand("connect", name, known)).toEqual({
        verb: "connect",
        unknown: name,
        sure: false,
      });
  });

  it("is listed for a client app, with each area in the language asked for", async () => {
    configureAgentRuntime(() => ({ serving: true, companies: APP_CATALOG }));
    expect(await companiesOf()).toEqual({
      status: 200,
      body: {
        companies: [
          {
            url: "https://pawpaw.example",
            name: "Pawpaw Vet Clinic",
            area: "pet care",
          },
          {
            url: "https://quill.example",
            name: "Quill Stationers",
            area: "stationery",
          },
        ],
      },
    });
    expect((await companiesOf("?language=es")).body.companies).toEqual([
      {
        url: "https://pawpaw.example",
        name: "Pawpaw Vet Clinic",
        area: "mascotas",
      },
      { url: "https://quill.example", name: "Quill Stationers" },
    ]);
    expect(await companiesOf("?language=de")).toEqual({
      status: 400,
      body: {
        code: "invalid_request",
        error: "language must be one of en, es, ca, fr.",
      },
    });
  });
});

describe("no catalog", () => {
  it("routes among the connected Companies only, and guesses no other", async () => {
    const lab = labCatalogFixture();
    const lantern = lab.find((c) => c.key === "lantern")!;
    const none = { connections: [], history: [] };
    const choosing = async () => JSON.stringify({ companies: [lantern.url] });
    // The same messages find Lantern when the catalog offers it…
    expect(
      await turnConnection(none, "placeholder words", undefined, {
        catalog: lab,
        ask: choosing,
      }),
    ).toEqual({ offer: lantern, why: "routing" });
    expect(
      await turnConnection(none, "lantern", undefined, { catalog: lab }),
    ).toEqual({ offer: lantern, why: "name", alone: true });
    // …and nothing without a catalog, whatever the model answers.
    for (const message of ["placeholder words", "lantern"]) {
      const routed = await turnConnection(none, message, undefined, {
        catalog: [],
        ask: choosing,
      });
      expect(routed).not.toHaveProperty("offer");
    }

    // With two connected, the model is offered those two and nothing else,
    // and an answer naming a Company that isn't connected doesn't count.
    const food = example("food");
    const bank = example("bank");
    const run = { connections: [food, bank], history: [] };
    const harborline = lab.find((c) => c.key === "harborline")!;
    const offered: string[] = [];
    const ask = async (question: { prompt: string }) => {
      offered.push(question.prompt);
      return harborline.url;
    };
    // One of the lab's the User didn't name: offered, not connected.
    expect(
      await turnConnection(run, "placeholder", undefined, {
        catalog: lab,
        ask,
      }),
    ).toEqual({ offer: harborline, why: "routing" });
    expect(offered.pop()).toContain(harborline.url);
    const routed = await turnConnection(run, "placeholder", undefined, {
      catalog: [],
      ask,
    });
    expect(routed).toEqual({ ask: [food, bank], why: "none" });
    expect(offered.pop()).not.toContain(harborline.url);
    // Chosen among the connected ones, the model's answer is taken.
    expect(
      await turnConnection(run, "placeholder", undefined, {
        catalog: [],
        ask: async () => bank.url,
      }),
    ).toEqual({ connection: bank });
  });

  it("offers nothing to connect by name", () => {
    const command = namedCommand("connect", "Lantern", {
      connected: [],
      catalog: [],
    });
    expect(command).toEqual({
      verb: "connect",
      unknown: "Lantern",
      sure: false,
    });
  });

  it("has no demo examples to run, and says so", () => {
    expect(demoExamplesFor("What’s on the menu?", [])).toEqual([]);
    expect(demoGuidedReply([], [])).toEqual({ none: true, examples: [] });
    // An example across two Companies runs only where both are offered.
    expect(
      demoExamplesFor("Pay my electricity bill from my checking account.", [
        "fernwick",
      ]),
    ).toEqual([]);
  });

  it("lists none for a client app", async () => {
    configureAgentRuntime(() => ({ serving: true }));
    expect(await companiesOf()).toEqual({
      status: 200,
      body: { companies: [] },
    });
  });
});
