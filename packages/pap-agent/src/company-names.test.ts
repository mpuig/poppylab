import { describe, expect, it } from "vitest";
import {
  answeredWith,
  namedBy,
  namedIn,
  namedPlainly,
  plain,
  pointsAt,
  slipIn,
  type Nameable,
} from "./company-names";
import { commonWord } from "./common-words";

const lantern = {
  url: "https://food.example",
  name: "Lantern Noodle Bar",
  words: ["restaurant", "the noodle bar"],
};
const harborline = {
  url: "https://bank.example",
  name: "Harborline Bank",
  words: ["bank"],
};
const fernwick = {
  url: "https://energy.example",
  name: "Fernwick Power & Light",
  words: ["utility", "power company"],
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
    ["the Lantern", "Lantern Noodle Bar"],
    ["Harborline", "Harborline Bank"],
    ["Fernwick Power & Light", "Fernwick Power & Light"],
    ["fernwick power and light", "Fernwick Power & Light"],
  ])("takes “%s” for %s", (said, name) => {
    expect(names(namedBy(said, all))).toEqual([name]);
    expect(names(namedPlainly(said, all))).toEqual([name]);
  });

  it.each([
    "",
    "the",
    "noodle",
    "bar",
    "light",
    "the bank's opening hours",
    "lantern please show the menu",
    "harbor",
    "bank-demo.poppylab.dev",
    "https://food.example",
    // What kind of company it is, is no name for it.
    "the restaurant",
    "The Noodle Bar.",
    "the bank",
    "my bank",
    "the power company",
  ])("takes “%s” for none: a name, and nothing more than a name", (said) => {
    expect(namedBy(said, all)).toEqual([]);
  });

  it.each([
    ["the restaurant", "Lantern Noodle Bar"],
    ["The Noodle Bar.", "Lantern Noodle Bar"],
    ["the bank", "Harborline Bank"],
    ["my bank", "Harborline Bank"],
    ["the power company", "Fernwick Power & Light"],
  ])(
    "takes “%s” for %s where the words can only mean a Company",
    (said, name) => {
      expect(names(namedPlainly(said, all))).toEqual([name]);
    },
  );

  it("goes by the lab's name for it as well as its own", () => {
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
    expect(namedIn("remove the noodles", [unread])).toEqual([]);
    expect(names(namedBy("noodles.localhost:4200", [unread]))).toEqual([
      "noodles.localhost:4200",
    ]);
  });

  it("finds every Company named somewhere in the words, a name before a plain word", () => {
    expect(names(namedIn("Lantern or the bank?", all))).toEqual([
      "Lantern Noodle Bar",
    ]);
    expect(names(namedIn("lantern or harborline", all))).toEqual([
      "Lantern Noodle Bar",
      "Harborline Bank",
    ]);
    expect(names(namedIn("the bank, please", all))).toEqual([
      "Harborline Bank",
    ]);
    expect(names(namedIn("a restaurant or a utility", all))).toEqual([
      "Lantern Noodle Bar",
      "Fernwick Power & Light",
    ]);
    // Whole words only, a plural as its singular.
    expect(namedIn("lanternfish and banking", all)).toEqual([]);
    expect(names(namedIn("the lanterns", all))).toEqual(["Lantern Noodle Bar"]);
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
});

describe("the words a person uses for a Company, where only a Company is meant", () => {
  it.each([
    ["the noodles bar", "Lantern Noodle Bar"],
    ["noodle bar", "Lantern Noodle Bar"],
    ["the noodle place", "Lantern Noodle Bar"],
    ["la de los noodles", "Lantern Noodle Bar"],
    ["the one with the noodles", "Lantern Noodle Bar"],
    ["the restaurants", "Lantern Noodle Bar"],
    ["el banco", "Harborline Bank"],
    ["harborline", "Harborline Bank"],
    ["the power and light people", "none"],
    ["power and light", "Fernwick Power & Light"],
  ])("takes “%s” for %s", (said, name) => {
    const pool = [
      lantern,
      { ...harborline, words: ["bank", "banco"] },
      fernwick,
    ];
    expect(names(namedPlainly(said, pool))).toEqual(
      name === "none" ? [] : [name],
    );
  });

  it("gives every Company the words fit, for the caller to ask which", () => {
    const books = { url: "https://books.example", name: "Lantern Books" };
    expect(names(namedPlainly("lantern", [...all, books]))).toEqual([
      "Lantern Noodle Bar",
      "Lantern Books",
    ]);
    expect(names(namedPlainly("the noodle one", [...all, books]))).toEqual([
      "Lantern Noodle Bar",
    ]);
  });

  it("weighs a request by whole names and kind words, plural or not, never by one word of a name", () => {
    expect(pointsAt("show my bank accounts", harborline)).toBe("kind");
    expect(pointsAt("what's new at the Lantern Noodle Bar?", lantern)).toBe(
      "name",
    );
    // A possessive names its owner, but is no plural of a kind word; and
    // one word of a name is what a request says about what a Company sells.
    expect(pointsAt("what's on Lantern's menu", lantern)).toBe("name");
    expect(pointsAt("Harborline's rates", harborline)).toBe("name");
    expect(pointsAt("the bank's hours", harborline)).toBeUndefined();
    // A Company outside the lab, by its whole name only.
    const yes = { url: "https://a.example", name: "Yes Please Pay" };
    expect(pointsAt("yes please", yes, true)).toBeUndefined();
    expect(pointsAt("pay with Yes Please Pay", yes, true)).toBe("name");
    expect(pointsAt("two noodles please", lantern)).toBeUndefined();
    expect(pointsAt("more power", fernwick)).toBeUndefined();
  });
});

describe("an answer to “Which company is this for?”", () => {
  it.each([
    ["Lantern", "Lantern Noodle Bar"],
    ["Lantern Noodle Bar", "Lantern Noodle Bar"],
    ["for Lantern", "Lantern Noodle Bar"],
    ["It's for Harborline, please", "Harborline Bank"],
    ["Harborline Bank.", "Harborline Bank"],
    ["ask Harborline", "Harborline Bank"],
    ["that's Fernwick", "Fernwick Power & Light"],
  ])("takes “%s” for %s", (said, name) => {
    expect(names(answeredWith(said, all))).toEqual([name]);
  });

  it.each([
    "What's on the menu?",
    "Lantern or Harborline",
    "both",
    "the first one",
    "Lantern, and show me the menu",
    // Only a name answers: these are also said about an order.
    "the bank",
    "It's for the bank, please",
    "the restaurant",
    "that's the utility",
  ])("takes “%s” for no answer", (said) => {
    expect(answeredWith(said, all)).toEqual([]);
  });

  it("gives both when the name fits two, for the caller to ask again", () => {
    const twin = { url: "https://trust.example", name: "Harborline Trust" };
    expect(names(answeredWith("Harborline", [...all, twin]))).toEqual([
      "Harborline Bank",
      "Harborline Trust",
    ]);
    // A name said in full is one Company's, though another's begins so.
    const short = { url: "https://h.example", name: "Harborline" };
    expect(names(answeredWith("for Harborline", [...all, short]))).toEqual([
      "Harborline",
    ]);
  });
});

describe("a slip of a Company's name inside a sentence", () => {
  const juniper = {
    url: "https://shop.example",
    name: "Juniper Market",
    words: ["shop"],
  };
  const northwind = {
    url: "https://air.example",
    name: "Northwind Air",
    words: ["airline"],
  };
  const lab = [...all, juniper, northwind];
  const slip = (text: string, taken: readonly Nameable[] = lab) =>
    slipIn(text, lab, commonWord, taken)?.name;

  it("finds the Company in each shape of slip, in each language", () => {
    for (const [text, name] of [
      // A letter left out, changed, doubled or two swapped.
      ["k tengo pa comer en lanter", "Lantern Noodle Bar"],
      ["what's on the menu at Lanturn tonight?", "Lantern Noodle Bar"],
      ["quant tinc al compte de Harbrline?", "Harborline Bank"],
      ["combien je dois chez Fernwik ce mois-ci ?", "Fernwick Power & Light"],
      ["show me the Junpier opening hours", "Juniper Market"],
      ["mi vuelo con nortwind sale a las 9?", "Northwind Air"],
      ["quan obre el lanterrn avui?", "Lantern Noodle Bar"],
    ] as const)
      expect(slip(text), text).toBe(name);
  });

  it("never takes a short, common or spelt-out word, or a word built on the name", () => {
    for (const text of [
      // Built on the name: French and Italian words for a lantern.
      "j'ai besoin d'une lanterne pour camper",
      "una lanterna rossa",
      // Too far, or too short to tell.
      "busco una linterna",
      "the northern lights",
      "my harbour line",
      "lantr",
      // Spelt right: a name, for `namedIn`, not a slip.
      "what's on at Lantern?",
    ])
      expect(slip(text), text).toBeUndefined();
    // A word of another Company's name, as it is spelt, is that one's.
    const lantorn = { url: "https://books.example", name: "Lantorn Books" };
    expect(slip("is my order at Lantorn ready?", [...lab, lantorn])).toBe(
      undefined,
    );
    // A common word of the agent's languages is no slip of a name.
    const graciaz = { url: "https://g.example", name: "Graciaz Market" };
    expect(
      slipIn("gracias por todo", [graciaz], commonWord, [graciaz]),
    ).toBeUndefined();
    expect(slipIn("graciaa por todo", [graciaz], commonWord, [graciaz])).toBe(
      graciaz,
    );
  });

  it("fits one Company only: a word as near two names is no slip of either", () => {
    const lanterns = [
      lantern,
      { url: "https://l2.example", name: "Lanterm Hardware" },
    ];
    expect(
      slipIn("k tengo en lanterx", lanterns, commonWord, lanterns),
    ).toBeUndefined();
  });
});
