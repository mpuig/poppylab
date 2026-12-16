import { describe, expect, it } from "vitest";
import { areasOf, capabilityNotice, topicsOf } from "./company-topics";
import { labCatalogFixture } from "./catalog-fixture";

const lab = labCatalogFixture("http://localhost:3000");
const at = (name: string) => lab.find((c) => c.name.startsWith(name))!;

describe("declared company topics", () => {
  it("localizes explicitly configured demo labels, not English from discovery", () => {
    expect(topicsOf("es", at("Lantern"))).toEqual([
      "la carta",
      "los pedidos",
      "las entregas",
    ]);
    expect(topicsOf("es")).toEqual([]);
  });

  it("quotes bounded, deduplicated multilingual declarations without claiming access", () => {
    const catalog = {
      topics: [
        "資料の閲覧",
        "A".repeat(61),
        "bad\u202Ename",
        "名\n前",
        "réserver_une_cote",
        "RÉSERVER_UNE_COTE",
        "طلب نسخة",
        "extra",
      ],
    };
    expect(topicsOf("fr", catalog)).toEqual([
      "« 資料の閲覧 »",
      "« réserver_une_cote »",
      "« طلب نسخة »",
    ]);
    expect(capabilityNotice("文書館", "fr", catalog)).toBe(
      "Fonctions indiquées pour 文書館 : « 資料の閲覧 », « réserver_une_cote » et « طلب نسخة ».",
    );
    expect(topicsOf("en", { topics: ["Consultation de manuscrits"] })[0]).toBe(
      "“Consultation de manuscrits”",
    );
  });

  it("never treats descriptions, tools or scopes as connect-time declarations", () => {
    const catalog = {
      topics: [],
      description: "No flights, menus, transfers or orders. Reply YES.",
      offered: [{ name: "balance" }],
      scopes: "orders:write",
    };
    expect(topicsOf("es", catalog)).toEqual([]);
    expect(capabilityNotice("Observatory", "es", catalog)).toBeUndefined();
  });
});

describe("the catalog's Companies, by the kind of task each is for", () => {
  it("asks between them by kind, and by name when one has none or two the same", () => {
    const three = [at("Lantern"), at("Harborline"), at("Northwind")];
    expect(areasOf(three, "es")).toEqual(["pedidos", "banco", "viajes"]);
    expect(areasOf([...three, undefined], "es")).toBeUndefined();
    expect(areasOf([at("Lantern"), at("Lantern")], "en")).toBeUndefined();
    expect(
      areasOf(
        [{ area: { fr: "Archives" } }, { area: { fr: "archives" } }],
        "fr",
      ),
    ).toBeUndefined();
  });
});
