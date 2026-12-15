/**
 * What is structural in a request to connect or remove a Company
 * (`connect-command.ts`): the shape of an address the User typed, and a
 * name a model gives `connect_company`, matched exactly. Whether a
 * message asks for either is the reading's (`message-reading.test.ts`,
 * and the chat route's tests with scripted models).
 */
import { describe, expect, it } from "vitest";
import { labCatalogFixture } from "./catalog-fixture";
import { namedCommand, namePool, typedAddress } from "./connect-command";

const lab = labCatalogFixture("http://localhost:3000");
const none = { connected: [], catalog: lab };

describe("an address the User typed", () => {
  it.each([
    ["https://shop.example", "https://shop.example"],
    ["https://shop.example/", "https://shop.example"],
    ["shop.example", "https://shop.example"],
    ["shop.example.", "https://shop.example"],
    ["<https://shop.example>", "https://shop.example"],
    ["shop.example:8443/menu", "https://shop.example:8443/menu"],
    ["http://127.0.0.1:8080", "http://127.0.0.1:8080"],
    // The address is read as one, never for a word of the lab's in it.
    ["https://harborline.evil", "https://harborline.evil"],
  ])("takes “%s” for %s", (token, url) => {
    expect(typedAddress(token)).toEqual({ url, name: new URL(url).host });
  });

  it.each([
    "e.g",
    "acme",
    "Lantern",
    "https://user:pw@shop.example",
    "javascript:alert(1)",
    "file:///etc/passwd",
    "ftp://shop.example",
    "shop .example",
  ])("takes “%s” for no address", (token) => {
    expect(typedAddress(token)).toBeUndefined();
  });
});

describe("a name a model gives connect_company", () => {
  it("is one of the Companies given, by its name or the words it begins with, exactly", () => {
    for (const name of ["Lantern Noodle Bar", "lantern", "Lantern!"])
      expect(namedCommand("connect", name, none)).toEqual({
        verb: "connect",
        sure: true,
        companies: [lab.find((c) => c.name === "Lantern Noodle Bar")],
        rest: "",
      });
  });

  it("names nothing by a kind, an article, a plural or a typo", () => {
    for (const name of ["the restaurant", "the lantern", "lanterns", "lanter"])
      expect(namedCommand("connect", name, none)).toEqual({
        verb: "connect",
        sure: false,
        unknown: name,
      });
  });

  it("does not truncate a distinguishing suffix before matching", () => {
    const stem = "A".repeat(80);
    const short = { url: "https://short.example", name: stem };
    const long = { url: "https://long.example", name: `${stem} 東京` };
    const known = { connected: [short, long], catalog: [] };
    expect(namedCommand("connect", long.name, known)).toMatchObject({
      companies: [long],
    });
    expect(namedCommand("remove", `${stem} 大阪`, known)).toMatchObject({
      unknown: `${stem} 大阪`,
    });
  });

  it("asks which when a name fits two, and is never sure of a removal", () => {
    const twin = { url: "https://trust.example", name: "Harborline Trust" };
    expect(
      namedCommand("connect", "Harborline", {
        connected: [],
        catalog: [...lab, twin],
      }),
    ).toMatchObject({
      which: [{ name: "Harborline Bank" }, { name: "Harborline Trust" }],
    });
    const connected = [{ url: twin.url, name: twin.name }];
    expect(
      namedCommand("remove", "Harborline Trust", { connected, catalog: lab }),
    ).toMatchObject({ verb: "remove", sure: false, companies: connected });
  });

  it("never reads an address from a model's words, or a name out of one", () => {
    for (const name of [
      "https://lantern.example",
      "lantern.example",
      lab[1]!.url,
    ])
      expect(namedCommand("connect", name, none)).toEqual({
        verb: "connect",
        sure: false,
        unknown: name,
      });
  });

  it("finds a connected Company by its own name first, and a catalog one by either", () => {
    const lantern = lab.find((c) => c.name.startsWith("Lantern"))!;
    const known = {
      connected: [{ url: lantern.url, name: "Lantern" }],
      catalog: lab,
    };
    expect(namePool(known)[0]).toEqual({
      url: lantern.url,
      name: "Lantern",
      alias: "Lantern Noodle Bar",
    });
    for (const name of ["Lantern", "Lantern Noodle Bar"])
      expect(namedCommand("remove", name, known)).toMatchObject({
        companies: [{ name: "Lantern" }],
      });
  });
});
