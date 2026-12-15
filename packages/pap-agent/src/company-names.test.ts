/**
 * A Company's name in the User's words, matched exactly (`company-names.ts`):
 * its name or the words it begins with, as whole words, without case,
 * accents or punctuation, and nothing else. No word for its kind, no
 * article, plural or typo: those are the models' to read.
 */
import { describe, expect, it } from "vitest";
import { namedBy, namedFully, plain, pointsAt } from "./company-names";

const lantern = { url: "https://food.example", name: "Lantern Noodle Bar" };
const harborline = { url: "https://bank.example", name: "Harborline Bank" };
const fernwick = {
  url: "https://energy.example",
  name: "Fernwick Power & Light",
};
const all = [lantern, harborline, fernwick];
const names = (found: Array<{ name: string }>) => found.map((c) => c.name);

describe("the Companies a person names", () => {
  it("reads words without case, accents or punctuation", () => {
    expect(plain("  Fernwick Power & Light!  ")).toBe(
      "fernwick power and light",
    );
    expect(plain("It's the Café")).toBe("its the cafe");
  });

  it.each([
    ["Lantern Noodle Bar", "Lantern Noodle Bar"],
    ["lantern", "Lantern Noodle Bar"],
    ["LANTERN NOODLE", "Lantern Noodle Bar"],
    ["Lantern!", "Lantern Noodle Bar"],
    ["Harborline", "Harborline Bank"],
    ["Fernwick Power & Light", "Fernwick Power & Light"],
    ["fernwick power and light", "Fernwick Power & Light"],
  ])("takes “%s” for %s", (said, name) => {
    expect(names(namedBy(said, all))).toEqual([name]);
  });

  it.each([
    "",
    "noodle",
    "bar",
    "light",
    "harbor",
    "bank-demo.poppylab.dev",
    "https://food.example",
    // An article, a plural, a typo or a word for its kind is no name.
    "the lantern",
    "lanterns",
    "lanter",
    "harbrline",
    "the restaurant",
    "the bank",
    // More than the name.
    "lantern please show the menu",
  ])("takes “%s” for none: a name, and nothing more than a name", (said) => {
    expect(namedBy(said, all)).toEqual([]);
  });

  it.each([
    ["Aster 東京", "Aster 大阪"],
    ["東京銀行", "大阪銀行"],
    ["Aster 서울", "Aster 香港"],
    ["شركة النور", "شركة الشرق"],
    ["बैंक", "बक"],
    ["はな", "ばな"],
    ["Store ١", "Store ٢"],
    ["Астер", "Aстер"],
  ])("keeps distinct words and combining marks in %s and %s", (name, other) => {
    const a = { ...lantern, name },
      b = { ...harborline, name: other };
    expect(namedFully(name.normalize("NFD"), [b, a])).toEqual([a]);
    expect(namedBy(other, [a, b])).toEqual([b]);
    expect(pointsAt(`At ${name}?`, a, true)).toBe(true);
    expect(pointsAt(`At ${other}?`, a, true)).toBe(false);
    expect(namedFully(other, [a])).toEqual([]);
  });
  it("does not collapse a suffix into an exact name, or a nonword into a candidate", () => {
    const item = { ...harborline, name: "Aster 東京" };
    expect(namedFully("Aster", [item])).toEqual([]);
    expect(namedFully("東京銀行", [{ ...lantern, name: "大阪銀行" }])).toEqual(
      [],
    );
    expect(namedBy("…", [{ ...lantern, name: "…" }])).toEqual([]);
    expect(namedBy("Cafe", [{ ...lantern, name: "Café" }])).toHaveLength(1);
  });

  it("goes by the catalog's name for it as well as its own", () => {
    const juniper = {
      url: "https://shop.example",
      name: "Juniper",
      alias: "Juniper Market",
    };
    for (const said of ["Juniper", "Juniper Market", "juniper market."])
      expect(names(namedBy(said, [juniper, ...all]))).toEqual(["Juniper"]);
  });

  it("takes a host that stands in for a name in full only", () => {
    // Not read yet, so it goes by its host: "noodles" is no name for it.
    const unread = {
      url: "http://noodles.localhost:4200",
      name: "noodles.localhost:4200",
    };
    expect(namedBy("noodles", [unread])).toEqual([]);
    expect(pointsAt("placeholder noodles words", unread)).toBe(false);
    expect(names(namedBy("noodles.localhost:4200", [unread]))).toEqual([
      "noodles.localhost:4200",
    ]);
  });

  it("gives two when the words fit two, and one for a name said in full", () => {
    const twin = { url: "https://trust.example", name: "Harborline Trust" };
    expect(names(namedBy("Harborline", [...all, twin]))).toEqual([
      "Harborline Bank",
      "Harborline Trust",
    ]);
    expect(names(namedBy("Harborline Trust", [...all, twin]))).toEqual([
      "Harborline Trust",
    ]);
    // One Company's whole name is the start of another's.
    const short = { url: "https://h.example", name: "Harborline" };
    expect(names(namedBy("Harborline", [...all, short]))).toEqual([
      "Harborline",
    ]);
    expect(names(namedBy("Harborline Bank", [...all, short]))).toEqual([
      "Harborline Bank",
    ]);
  });

  it("takes a whole name alone for a Company that goes by nothing shorter", () => {
    const outside = { url: "https://a.example", name: "Yes Please Pay" };
    expect(names(namedFully("Yes Please Pay", [outside]))).toEqual([
      "Yes Please Pay",
    ]);
    expect(namedFully("yes", [outside])).toEqual([]);
    expect(names(namedBy("yes", [outside]))).toEqual(["Yes Please Pay"]);
  });
});

describe("a name somewhere in a sentence", () => {
  it("is found as whole words, an apostrophe ending a word", () => {
    for (const text of [
      "placeholder words Lantern placeholder",
      "placeholder Lantern's placeholder",
      "placeholder lantern noodle bar.",
      "LANTERN?",
    ])
      expect(pointsAt(text, lantern), text).toBe(true);
    for (const text of [
      "placeholder lanternfish placeholder",
      "placeholder noodle bar placeholder",
      "placeholder lanter placeholder",
      "placeholder restaurant placeholder",
    ])
      expect(pointsAt(text, lantern), text).toBe(false);
  });

  it("takes only a whole name for a Company that isn't the catalog's", () => {
    const outside = { url: "https://a.example", name: "Yes Please Pay" };
    expect(pointsAt("placeholder yes words", outside, true)).toBe(false);
    expect(pointsAt("placeholder yes please pay words", outside, true)).toBe(
      true,
    );
  });
});
