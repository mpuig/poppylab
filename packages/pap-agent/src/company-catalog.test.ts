/**
 * The Companies a deployment offers, as configuration: checked once where
 * a channel sets it, read by routing and naming, listed for a client app,
 * and nothing offered when there is none.
 */
import { afterEach, describe, expect, it } from "vitest";
import { labCatalogFixture } from "./catalog-fixture";
import { v1 } from "./api-http";
import {
  checkedCatalog,
  companyCatalog,
  MAX_CATALOG_COMPANIES,
  type CompanyCatalogEntry,
} from "./company-catalog";
import { connectCommand } from "./connect-command";
import { demoExamplesFor, demoGuidedReply } from "./demo-examples";
import {
  clearAgentRuntime,
  configureAgentRuntime,
  withAgentRuntime,
} from "./runtime-config";
import { example } from "./runtime-fixture";
import { turnConnection } from "./routing";
import type { CookieStore } from "./web";

afterEach(() => clearAgentRuntime());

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

  it("routes a request to the one of its Companies it is about, and offers it", async () => {
    const routed = await turnConnection(
      none,
      "When is my pet's vaccine appointment?",
      undefined,
      { catalog: pawpaw },
    );
    expect(routed).toEqual({ offer: pawpaw[0], why: "topic" });
    expect(
      await turnConnection(none, "Quill Stationers", undefined, {
        catalog: pawpaw,
      }),
    ).toEqual({ connect: pawpaw[1], alone: true });
  });

  it("names its Companies by their names and words, and no Company of the lab's", () => {
    const known = { connected: [], catalog: pawpaw };
    expect(connectCommand("connect with the vet", known)).toMatchObject({
      verb: "connect",
      companies: [{ name: "Pawpaw Vet Clinic" }],
    });
    expect(connectCommand("conecta la papelería", known)).toMatchObject({
      verb: "connect",
      companies: [{ name: "Quill Stationers" }],
    });
    expect(connectCommand("connect with Lantern", known)).toEqual({
      verb: "connect",
      unknown: "Lantern",
      sure: true,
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
    const none = { connections: [], history: [] };
    for (const message of ["What's on the menu?", "lantern", "Lanter"]) {
      const routed = await turnConnection(none, message, undefined, {
        catalog: [],
      });
      expect(routed).not.toHaveProperty("offer");
      expect(routed).not.toHaveProperty("connect");
    }
    const food = example("food");
    const bank = example("bank");
    const run = { connections: [food, bank], history: [] };
    expect(await turnConnection(run, "food", undefined, {})).toEqual({
      connection: food,
    });
    expect(
      await turnConnection(run, "my balance", undefined, {
        catalog: [],
        ask: async () => bank.url,
      }),
    ).toEqual({ connection: bank });
  });

  it("offers nothing to connect by name", () => {
    const command = connectCommand("connect with Lantern", {
      connected: [],
      catalog: [],
    });
    expect(command).toEqual({
      verb: "connect",
      unknown: "Lantern",
      sure: true,
    });
  });

  it("has no demo examples to run, and says so", () => {
    expect(demoExamplesFor("What’s on the menu?", [])).toEqual([]);
    expect(demoGuidedReply([], [])).toEqual({
      text: "Demo mode runs scripted examples, and none of them is for a company offered here. To ask anything in your own words, choose a model of your own.",
      choices: [],
    });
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
