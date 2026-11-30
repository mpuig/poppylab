import { describe, expect, it } from "vitest";
import { DEMO_SUGGESTIONS } from "./demo-examples";
import { nearlyNamed, type Nameable } from "./company-names";
import { connectCommand, namedCommand } from "./connect-command";
import { labCatalogFixture } from "./catalog-fixture";
import { nameable } from "./company-catalog";

const lab: readonly Nameable[] = labCatalogFixture("http://localhost:3000");
const url = (name: string) => lab.find((c) => c.name.startsWith(name))!.url;
/** Connected to Juniper, under the name its own discovery gives. */
const connected = [{ url: url("Juniper"), name: "Juniper" }];
const read = (message: string, known = { connected, catalog: lab }) => {
  const command = connectCommand(message, known);
  if (!command) return undefined;
  if ("companies" in command)
    return [
      command.verb,
      command.companies.map((c) => c.name).join(" + "),
      command.rest,
    ];
  if ("which" in command)
    return [command.verb, "which", command.which.map((c) => c.name)];
  return [command.verb, "unknown", command.unknown];
};
/** Whether the words are only ever meant for this. */
const sure = (message: string, known = { connected, catalog: lab }) =>
  connectCommand(message, known)?.sure;

describe("the lab's Companies, as a person may name them", () => {
  it("are the lab's five, with a few plain words each and none shared", () => {
    expect(lab.map((c) => c.name)).toEqual([
      "Juniper Market",
      "Lantern Noodle Bar",
      "Harborline Bank",
      "Northwind Air",
      "Fernwick Power & Light",
    ]);
    const words = lab.flatMap((c) => c.words ?? []);
    expect(words.length).toBeGreaterThanOrEqual(lab.length);
    expect(new Set(words).size).toBe(words.length);
    // Where each is depends on where the playground runs.
    expect(labCatalogFixture("https://poppylab.dev").map((c) => c.url)).toEqual(
      [
        "https://grocery-demo.poppylab.dev",
        "https://food-demo.poppylab.dev",
        "https://bank-demo.poppylab.dev",
        "https://airline-demo.poppylab.dev",
        "https://energy-demo.poppylab.dev",
      ],
    );
  });

  it("lists kinds of company for them, and nothing a Company sells", () => {
    expect(lab.flatMap((c) => c.words ?? [])).toEqual([
      "grocery store",
      "supermarket",
      "supermercado",
      "supermercat",
      "supermarché",
      "épicerie",
      "restaurant",
      "noodle bar",
      "restaurante",
      "bank",
      "banco",
      "banc",
      "banque",
      "airline",
      "aerolínea",
      "aerolínia",
      "compagnie aérienne",
      "utility",
      "power company",
      "energy company",
      "compañía eléctrica",
      "companyia elèctrica",
      "fournisseur d’électricité",
    ]);
  });
});

describe("a request about the Companies in Spanish, Catalan or French", () => {
  it.each([
    ["Quita Lantern de esta conversación.", "remove", "Lantern Noodle Bar"],
    ["elimina Harborline", "remove", "Harborline Bank"],
    ["Treu Lantern d'aquesta conversa", "remove", "Lantern Noodle Bar"],
    ["Retire Harborline de cette conversation.", "remove", "Harborline Bank"],
    ["déconnecte Lantern", "remove", "Lantern Noodle Bar"],
    ["Conecta con Harborline, por favor", "connect", "Harborline Bank"],
    ["Afegeix Northwind", "connect", "Northwind Air"],
    ["ajoute Harborline", "connect", "Harborline Bank"],
    ["conéctate con Lantern", "connect", "Lantern Noodle Bar"],
    ["connecta't amb Harborline", "connect", "Harborline Bank"],
    ["connecte-toi à Northwind", "connect", "Northwind Air"],
  ])("%j: %s %s, after the User confirms", (message, verb, name) => {
    expect(
      connectCommand(message, { connected: [], catalog: lab }),
    ).toMatchObject({
      verb,
      sure: false,
      companies: [{ name }],
      rest: "",
    });
  });

  it.each([
    // The User's own case: two names, an "y" between them, and manners.
    [
      "Conecta Fernwick y Harborline, por favor",
      "Fernwick Power & Light + Harborline Bank",
    ],
    [
      "conecta Fernwick y Harborline",
      "Fernwick Power & Light + Harborline Bank",
    ],
    [
      "Please connect Northwind and Lantern",
      "Northwind Air + Lantern Noodle Bar",
    ],
    [
      "Por favor, conecta Juniper, Lantern y Northwind. Gracias",
      "Juniper + Lantern Noodle Bar + Northwind Air",
    ],
    [
      "¿Puedes conectar Lantern y Harborline?",
      "Lantern Noodle Bar + Harborline Bank",
    ],
    [
      "Connecta Harborline i Northwind, si us plau",
      "Harborline Bank + Northwind Air",
    ],
    [
      "afegeix Lantern i Fernwick",
      "Lantern Noodle Bar + Fernwick Power & Light",
    ],
    [
      "Ajoute Harborline et Lantern, s'il te plaît",
      "Harborline Bank + Lantern Noodle Bar",
    ],
    [
      "Peux-tu connecter Northwind et Juniper ? Merci",
      "Northwind Air + Juniper",
    ],
    // "también", and a kind of company after a verb that only adds.
    ["añade también el banco", "Harborline Bank"],
    ["añade tambien el banco", "Harborline Bank"],
    ["afegeix també el banc", "Harborline Bank"],
    ["ajoute aussi la banque", "Harborline Bank"],
  ])("%j connects %s, and asks nothing else", (message, names) => {
    expect(read(message)).toEqual(["connect", names, ""]);
  });

  it("goes on with what else the message asks of Iris, and only that", () => {
    expect(read("añade el banco y dime mi saldo")).toEqual([
      "connect",
      "Harborline Bank",
      "dime mi saldo",
    ]);
    expect(read("conecta Lantern y muéstrame la carta, por favor")).toEqual([
      "connect",
      "Lantern Noodle Bar",
      "muéstrame la carta, por favor",
    ]);
    expect(read("ajoute la banque et montre-moi le solde")).toEqual([
      "connect",
      "Harborline Bank",
      "montre-moi le solde",
    ]);
  });

  it("asks about a name typed with a typo, after words only ever meant for this", () => {
    const command = connectCommand("connect with Junipr", {
      connected: [],
      catalog: lab,
    });
    expect(command).toMatchObject({
      verb: "connect",
      unknown: "Junipr",
      near: { name: "Juniper Market" },
    });
    expect(
      namedCommand("connect", "Harbrline", { connected: [], catalog: lab }),
    ).toMatchObject({ near: { name: "Harborline Bank" } });
    // No typo of any: the list, as before.
    expect(
      connectCommand("connect with Acme", { connected: [], catalog: lab }),
    ).not.toHaveProperty("near");
    // Among other names, the others are connected and the typo asked about.
    expect(
      connectCommand("connect with Junipr and Lantern", {
        connected: [],
        catalog: lab,
      }),
    ).toMatchObject({
      companies: [{ name: "Lantern Noodle Bar" }],
      near: { name: "Juniper Market" },
    });
  });

  it.each([
    // The retest's: a slip in the command word and in the name.
    ["conectate cn fernwik", "Fernwick Power & Light"],
    ["conectate cn fernwick", "Fernwick Power & Light"],
    ["conecta con fernwik", "Fernwick Power & Light"],
    ["añade junipr", "Juniper Market"],
    ["conect with harborline", "Harborline Bank"],
    ["connect lantren", "Lantern Noodle Bar"],
    ["connecta amb northwnd", "Northwind Air"],
    ["conecte-toi à harbrline", "Harborline Bank"],
    ["ajoute fernwik", "Fernwick Power & Light"],
    ["connecta't amb el Lanturn, si us plau", "Lantern Noodle Bar"],
    ["por favor, conéctame cn harbrline", "Harborline Bank"],
  ])("asks about %j, a connect command typed with a slip", (message, name) => {
    const command = connectCommand(message, { connected: [], catalog: lab });
    expect(command).toMatchObject({ verb: "connect", near: { name } });
    expect(command).not.toHaveProperty("companies");
  });

  it.each([
    // An order, a request to a person, or a Company already here.
    "añade dos gyozas de cerdo",
    "añade juniper pan",
    "conectame con soporte",
    "connect me to a person",
    "a fernwik",
  ])("reads %j as no connect command typed with a slip", (message) => {
    expect(
      connectCommand(message, { connected: [], catalog: lab }) ?? {},
    ).not.toHaveProperty("near");
  });

  it.each([
    // Another real verb, near a connect word: never a slip of one.
    ["en", "contact Harborline"],
    ["en", "correct Harborline"],
    ["en", "collect Fernwick"],
    ["es", "contacta con Harborline"],
    ["es", "contactar con Harborline"],
    ["es", "contesta a Fernwick"],
    ["es", "contestar a Fernwick"],
    ["es", "comenta a Lantern"],
    ["ca", "contacta amb Harborline"],
    ["ca", "contactar amb Harborline"],
    ["ca", "contesta a Fernwick"],
    ["ca", "comenta a Lantern"],
    ["fr", "contacte Harborline"],
    ["fr", "contacter Harborline"],
    ["fr", "conteste Fernwick"],
    ["fr", "commente Lantern"],
    ["fr", "ajuste Fernwick"],
  ])(
    "(%s) reads %j as another verb, not a connect slip",
    (_language, message) => {
      expect(
        connectCommand(message, { connected: [], catalog: lab }) ?? {},
      ).not.toHaveProperty("near");
    },
  );

  it("asks nothing about a Company already connected", () => {
    expect(
      connectCommand("conectate cn junipr", { connected, catalog: lab }),
    ).toBeUndefined();
  });

  it.each([
    ["Junipr", "Juniper Market"],
    ["lanterna", "Lantern Noodle Bar"],
    ["Lantren", "Lantern Noodle Bar"],
    ["Harbrline", "Harborline Bank"],
    ["Northwnd", "Northwind Air"],
    ["Fernwik", "Fernwick Power & Light"],
  ])("reads %j as a typo of %s", (word, name) => {
    expect(nearlyNamed(word, lab)?.name).toBe(name);
  });

  it.each([
    // Spelt right, a plural, or a plain word near a short name.
    "juniper",
    "lanterns",
    "Junior",
    "fernweh",
    "market",
    "harbor",
    "Noodle",
    "strip",
    "strike",
  ])("reads %j as no typo of any Company", (word) => {
    const outside = { url: "https://stripe.example", name: "Stripe" };
    expect(nearlyNamed(word, [...lab, outside])).toBeUndefined();
  });

  it.each([
    // More of an order, or a wish for one: never a request to Iris.
    "añade el banco y que me traigan pan",
    "añade Juniper y pan y leche",
    "añade pan y leche",
    "añade el restaurante a mi pedido",
    "añade una mesa en el restaurante",
    "conecta Lantern y pide ramen",
    "añade Lantern y un té helado",
    "ajoute Lantern et un thé glacé",
    "añade dos cafés",
  ])("leaves %j to the turn", (message) => {
    expect(read(message)).toBeUndefined();
  });

  it("reads a whole name that holds a “y” as that name", () => {
    const ms = { url: "https://ms.example", name: "Marks y Spencer" };
    expect(
      read("añade Marks y Spencer", { connected, catalog: [...lab, ms] }),
    ).toEqual(["connect", "Marks y Spencer", ""]);
    expect(
      read("quita Marks y Spencer", { connected: [ms], catalog: lab }),
    ).toEqual(["remove", "Marks y Spencer", ""]);
  });

  it.each([
    "añade 2 gyoza vegetales",
    "quita el ramen",
    "treu les postres",
    "ajoute la banque et le menu",
    "retire le plat",
    "añade el ramen y la sopa",
    "conecta el ramen",
  ])("leaves %j, about an order or no name alone, to the turn", (message) => {
    expect(
      connectCommand(message, { connected: [], catalog: lab }),
    ).toBeUndefined();
  });
});

describe("a request to connect a Company, in words only ever meant for that", () => {
  it.each([
    ["connect with Lantern", "Lantern Noodle Bar"],
    ["Connect with Lantern Noodle Bar.", "Lantern Noodle Bar"],
    ["connect to the bank", "Harborline Bank"],
    ["connect to Harborline Bank please", "Harborline Bank"],
    ["Please connect with the airline", "Northwind Air"],
    ["Can you connect with Fernwick Power & Light?", "Fernwick Power & Light"],
    ["hey Iris could you connect with Northwind", "Northwind Air"],
    ["I'd like to connect to the utility", "Fernwick Power & Light"],
    ["also connect with Lantern", "Lantern Noodle Bar"],
    // The plain words name a kind of company, after these words only.
    ["connect to the restaurant", "Lantern Noodle Bar"],
    ["connect with the noodle bar", "Lantern Noodle Bar"],
    ["connect to the grocery store", "Juniper"],
    ["connect with the supermarket", "Juniper"],
    ["connect to the power company", "Fernwick Power & Light"],
    ["connect with my energy company", "Fernwick Power & Light"],
    // A name inside a few words.
    ["connect with the Lantern restaurant", "Lantern Noodle Bar"],
    ["connect to my Harborline account", "Harborline Bank"],
  ])("takes “%s” for %s", (message, name) => {
    expect(read(message)).toEqual(["connect", name, ""]);
    expect(sure(message)).toBe(true);
  });

  it("takes several Companies at once, each once", () => {
    expect(read("connect with Lantern and Harborline")).toEqual([
      "connect",
      "Lantern Noodle Bar + Harborline Bank",
      "",
    ]);
    expect(read("connect with Lantern, the bank and Northwind")).toEqual([
      "connect",
      "Lantern Noodle Bar + Harborline Bank + Northwind Air",
      "",
    ]);
    expect(read("connect with Lantern and Lantern Noodle Bar")).toEqual([
      "connect",
      "Lantern Noodle Bar",
      "",
    ]);
  });

  it.each([
    ["connect with Lantern and show me the menu", "show me the menu"],
    ["Connect with Lantern. What's on the menu?", "What's on the menu?"],
    ["connect to Lantern, then show me the menu", "show me the menu"],
    [
      "also connect to Lantern and then what's on the menu",
      "what's on the menu",
    ],
    ["connect with Lantern; which slots are there?", "which slots are there?"],
  ])("keeps what else “%s” asks, in the User's words", (message, rest) => {
    expect(read(message)).toEqual(["connect", "Lantern Noodle Bar", rest]);
  });

  it("finds a connected Company by its own name first, and a lab one by either", () => {
    // Connected under the name "Juniper": the same place as the lab's.
    expect(read("connect with Juniper Market")).toEqual([
      "connect",
      "Juniper",
      "",
    ]);
    const other = [{ url: "https://acme.example", name: "Acme Travel" }];
    expect(
      read("connect with Acme", { connected: other, catalog: lab }),
    ).toEqual(["connect", "Acme Travel", ""]);
  });

  it("asks which when the words fit two", () => {
    expect(read("connect with Lantern or Harborline")).toEqual([
      "connect",
      "which",
      ["Lantern Noodle Bar", "Harborline Bank"],
    ]);
    const twin = [
      ...lab,
      { url: "https://trust.example", name: "Harborline Trust" },
    ];
    expect(read("add Harborline", { connected: [], catalog: twin })).toEqual([
      "connect",
      "which",
      ["Harborline Bank", "Harborline Trust"],
    ]);
    // A whole name is that Company, though another's begins with it.
    const short = [...lab, { url: "https://h.example", name: "Harborline" }];
    expect(
      read("connect with Harborline", { connected: [], catalog: short }),
    ).toEqual(["connect", "Harborline", ""]);
  });

  it.each([
    ["connect with Acme", "Acme"],
    ["connect to wifi please", "wifi"],
    ["connect with Lantern show me the menu now", "Lantern show me the menu"],
    // What a Company sells is no name for it, unless it is a word of the
    // name ("connect with noodles" is Lantern Noodle Bar).
    ["connect to flights", "flights"],
    ["connect with groceries", "groceries"],
    ["connect to electricity", "electricity"],
    ["connect with the takeaway", "the takeaway"],
    ["connect", ""],
    ["Connect.", ""],
    ["connect with a company", ""],
    ["connect to another one", ""],
  ])("says “%s” names no Company it knows", (message, unknown) => {
    expect(read(message)).toEqual(["connect", "unknown", unknown]);
  });
});

describe("a request to connect a Company, in words a person also says to a Company", () => {
  it.each([
    ["connect Lantern", "Lantern Noodle Bar"],
    ["Iris, connect me to Lantern", "Lantern Noodle Bar"],
    ["add Northwind", "Northwind Air"],
    ["add Harborline too", "Harborline Bank"],
    ["let's add Juniper", "Juniper"],
    ["add Juniper Market", "Juniper"],
    ["also Harborline Bank", "Harborline Bank"],
    ["also add Lantern", "Lantern Noodle Bar"],
    ["plus Northwind", "Northwind Air"],
    ["Harborline too", "Harborline Bank"],
    ["Harborline Bank as well", "Harborline Bank"],
    ["include Fernwick", "Fernwick Power & Light"],
    ["bring in Northwind Air", "Northwind Air"],
    ["link with Lantern", "Lantern Noodle Bar"],
    ["add Lantern please", "Lantern Noodle Bar"],
  ])(
    "takes “%s” for %s: a Company's name and nothing else",
    (message, name) => {
      expect(read(message)).toEqual(["connect", name, ""]);
      expect(sure(message)).toBe(false);
    },
  );

  it("takes several names, and nothing but names", () => {
    expect(read("add Lantern, Harborline and Northwind")).toEqual([
      "connect",
      "Lantern Noodle Bar + Harborline Bank + Northwind Air",
      "",
    ]);
    // After a verb that only ever adds, a kind of company names one.
    expect(read("add Lantern, the bank and Northwind")).toEqual([
      "connect",
      "Lantern Noodle Bar + Harborline Bank + Northwind Air",
      "",
    ]);
    expect(read("add the bank too")).toEqual([
      "connect",
      "Harborline Bank",
      "",
    ]);
    expect(read("let's add the grocery store")).toEqual([
      "connect",
      "Juniper",
      "",
    ]);
    // What follows the names goes on only when it is a request to Iris,
    // never more of an order.
    expect(read("add Lantern and then what's on the menu")).toEqual([
      "connect",
      "Lantern Noodle Bar",
      "what's on the menu",
    ]);
    expect(read("add Lantern and an iced tea")).toBeUndefined();
  });

  it.each([
    // A kind of company is no name after these words.
    "Iris, connect me to the restaurant",
    "plus the airline",
    "the bank as well",
    "include the utility",
    // Nor is what a Company sells.
    "add noodles",
    "add noodles please",
    "add groceries",
    "add flights",
    "also noodles",
    "plus noodles",
    "noodles too",
    "include noodles",
    "add electricity",
  ])("leaves “%s” as it is", (message) => {
    expect(read(message)).toBeUndefined();
  });
});

describe("a request to remove a Company, in the User's words", () => {
  const both = {
    connected: [
      ...connected,
      { url: url("Harborline"), name: "Harborline Bank" },
    ],
    catalog: lab,
  };

  it.each([
    ["disconnect from Juniper", "Juniper"],
    ["Disconnect from the bank, please", "Harborline Bank"],
    ["disconnect from the grocery store", "Juniper"],
    ["please disconnect from Juniper Market", "Juniper"],
    // Not connected: the caller says so.
    ["disconnect from Lantern", "Lantern Noodle Bar"],
    ["disconnect from the restaurant", "Lantern Noodle Bar"],
  ])(
    "takes “%s” for %s, in words only ever meant for that",
    (message, name) => {
      expect(read(message, both)).toEqual(["remove", name, ""]);
      expect(sure(message, both)).toBe(true);
    },
  );

  it.each([
    ["remove Harborline", "Harborline Bank"],
    ["Remove Harborline Bank.", "Harborline Bank"],
    ["drop Juniper", "Juniper"],
    ["disconnect Harborline Bank", "Harborline Bank"],
    ["stop using Harborline", "Harborline Bank"],
    ["leave Juniper", "Juniper"],
    ["please remove Juniper Market", "Juniper"],
    ["remove Lantern", "Lantern Noodle Bar"],
  ])(
    "takes “%s” for %s: a Company's name and nothing else",
    (message, name) => {
      expect(read(message, both)).toEqual(["remove", name, ""]);
      // The caller asks before it removes anything on words like these.
      expect(sure(message, both)).toBe(false);
    },
  );

  it("keeps what else the message asks, and takes several at once", () => {
    expect(read("disconnect from Juniper and show my balances", both)).toEqual([
      "remove",
      "Juniper",
      "show my balances",
    ]);
    expect(read("disconnect from Juniper and the bank", both)).toEqual([
      "remove",
      "Juniper + Harborline Bank",
      "",
    ]);
    expect(read("remove Juniper and Harborline", both)).toEqual([
      "remove",
      "Juniper + Harborline Bank",
      "",
    ]);
    // Something else after a name: the message is for a Company.
    expect(read("remove Juniper and show my balances", both)).toBeUndefined();
  });

  it("says a name fits no Company only for words that are only ever meant for this", () => {
    expect(read("disconnect from Acme", both)).toEqual([
      "remove",
      "unknown",
      "Acme",
    ]);
    expect(read("disconnect from the pizzas", both)).toEqual([
      "remove",
      "unknown",
      "the pizzas",
    ]);
    // Words of a name name it, and a removal on them is asked first.
    expect(read("disconnect from the noodles", both)).toEqual([
      "remove",
      "Lantern Noodle Bar",
      "",
    ]);
    expect(sure("disconnect from the noodles", both)).toBe(false);
    expect(sure("disconnect from Lantern", both)).toBe(true);
    expect(read("remove Acme", both)).toBeUndefined();
  });

  // Lantern and Juniper connected, each under the lab's name and words.
  const eating = {
    connected: [
      nameable({ url: url("Lantern") }, lab),
      nameable({ url: url("Juniper") }, lab),
    ],
    catalog: lab,
  };
  it.each([
    "remove the noodles",
    "remove noodles",
    "drop the noodles",
    "remove the takeaway",
    "remove groceries",
    "leave the restaurant",
    "remove the noodles and add an iced tea",
    "remove the grocery store",
    "stop using the bank",
    "stop using electricity",
    "Remove the bank",
    "drop the restaurant",
  ])(
    "leaves “%s” as it is: an order is edited in the same words",
    (message) => {
      expect(read(message, eating)).toBeUndefined();
    },
  );
});

describe("a message that is for a Company, and no request about the Companies", () => {
  it.each([
    "Add a matcha ice cream and move it to Sunday lunchtime.",
    "add 2 apples to my basket",
    "remove oranges from my basket",
    "remove it",
    "drop the last item",
    "leave a note for the driver",
    "also show me dessert",
    "also, what are your hours?",
    "connect me to a person",
    "connect me with support",
    "disconnect my service",
    "stop using my old card",
    "How do I connect with Lantern?",
    "don't connect with Lantern",
    "Is the bank open?",
    "What's on the menu at Lantern?",
    "Lantern",
    "the bank",
    "me too",
    "that works as well",
    "link my card",
    "include a receipt",
  ])("leaves “%s” as it is", (message) => {
    expect(read(message)).toBeUndefined();
  });

  it("leaves every request the demo suggests as it is", () => {
    for (const company of Object.values(DEMO_SUGGESTIONS))
      for (const phrase of [...company.open, ...company.account, company.ask])
        expect(read(phrase), phrase).toBeUndefined();
  });
});

describe("the ways a person names one of the lab's Companies after “connect with”", () => {
  const none = { connected: [], catalog: lab };
  it.each([
    // The words of a conversation that found no Company, and others like them.
    ["the noodles bar", "Lantern Noodle Bar"],
    ["noodle bar", "Lantern Noodle Bar"],
    ["the noodle place", "Lantern Noodle Bar"],
    ["lantern", "Lantern Noodle Bar"],
    ["the one with the noodles", "Lantern Noodle Bar"],
    ["la de los noodles", "Lantern Noodle Bar"],
    ["noodles", "Lantern Noodle Bar"],
    ["the bar", "Lantern Noodle Bar"],
    ["the market", "Juniper Market"],
    ["northwind", "Northwind Air"],
    ["power and light", "Fernwick Power & Light"],
    // Each kind word of the lab's, with its article, in four languages.
    ["the grocery store", "Juniper Market"],
    ["the supermarkets", "Juniper Market"],
    ["el supermercado", "Juniper Market"],
    ["el supermercat", "Juniper Market"],
    ["le supermarché", "Juniper Market"],
    ["l'épicerie", "Juniper Market"],
    ["the restaurant", "Lantern Noodle Bar"],
    ["el restaurante", "Lantern Noodle Bar"],
    ["le restaurant", "Lantern Noodle Bar"],
    ["the bank", "Harborline Bank"],
    ["el banco", "Harborline Bank"],
    ["el banc", "Harborline Bank"],
    ["la banque", "Harborline Bank"],
    ["the airline", "Northwind Air"],
    ["la aerolínea", "Northwind Air"],
    ["l'aerolínia", "Northwind Air"],
    ["la compagnie aérienne", "Northwind Air"],
    ["the utility", "Fernwick Power & Light"],
    ["my energy company", "Fernwick Power & Light"],
    ["la compañía eléctrica", "Fernwick Power & Light"],
    ["la companyia elèctrica", "Fernwick Power & Light"],
    ["le fournisseur d'électricité", "Fernwick Power & Light"],
  ])("takes “connect to %s” for %s", (words, name) => {
    expect(read(`connect to ${words}`, none)).toEqual(["connect", name, ""]);
  });

  it("asks which when several fit as well as each other", () => {
    const twins = [
      ...lab,
      { url: "https://lantern-books.example", name: "Lantern Books" },
    ];
    expect(
      read("connect to lantern", { connected: [], catalog: twins }),
    ).toEqual(["connect", "which", ["Lantern Noodle Bar", "Lantern Books"]]);
    // A word only one of them has still names that one.
    expect(
      read("connect to the noodle place", { connected: [], catalog: twins }),
    ).toEqual(["connect", "Lantern Noodle Bar", ""]);
  });

  it("takes them from a model's reading of any language, by the same rules", () => {
    for (const [words, name] of [
      ["la de los noodles", "Lantern Noodle Bar"],
      ["el banco", "Harborline Bank"],
      ["la aerolínea", "Northwind Air"],
    ] as const)
      expect(namedCommand("connect", words, none)).toMatchObject({
        verb: "connect",
        companies: [{ name }],
      });
  });

  it("never makes an address of a name, and takes an address the User typed as one", () => {
    expect(read("connect to acme", none)).toEqual([
      "connect",
      "unknown",
      "acme",
    ]);
    expect(read("connect to https://shop.example/", none)).toEqual([
      "connect",
      "shop.example",
      "",
    ]);
    expect(
      connectCommand("connect with shop.example and show me the menu", none),
    ).toMatchObject({
      companies: [{ url: "https://shop.example", name: "shop.example" }],
      rest: "show me the menu",
    });
    // The lab's own address is that Company, by its name.
    expect(read(`connect to ${url("Lantern")}`, none)).toEqual([
      "connect",
      "Lantern Noodle Bar",
      "",
    ]);
    // Only after words that are only ever meant for connecting, or the
    // plainest of them in Spanish, Catalan and French.
    expect(read("add shop.example", none)).toBeUndefined();
    expect(read("disconnect from shop.example", none)).toEqual([
      "remove",
      "unknown",
      "shop.example",
    ]);
    for (const no of [
      "connect to e.g",
      "connect to https://user:pw@shop.example",
      "connect to javascript:alert(1)",
      "connect to file:///etc/passwd",
    ])
      expect(read(no, none)?.[1], no).toBe("unknown");
  });

  it.each([
    // The address is read as one, never for a word of the lab's in it.
    ["connect to https://bank.example", "https://bank.example"],
    ["connect to https://shop.example/bank", "https://shop.example/bank"],
    ["connect to https://harborline.evil", "https://harborline.evil"],
    ["connect to lantern.example", "https://lantern.example"],
    ["connect with northwind.example", "https://northwind.example"],
    ["connect to <https://shop.example>.", "https://shop.example"],
    ["connect to http://127.0.0.1:8080", "http://127.0.0.1:8080"],
  ])(
    "takes “%s” for the address %s and no Company of the lab's",
    (message, address) => {
      expect(connectCommand(message, none)).toEqual({
        verb: "connect",
        sure: true,
        companies: [{ url: address, name: new URL(address).host }],
        rest: "",
      });
    },
  );

  it.each([
    "conecta con https://shop.example",
    "conéctate a shop.example",
    "connecta amb https://shop.example",
    "connecta't amb shop.example",
    "connecte-toi à https://shop.example",
    "ajoute shop.example",
    // A message that is an address and nothing more.
    "https://shop.example",
    "shop.example.",
  ])("takes “%s” for that address, in any of the four languages", (message) => {
    expect(connectCommand(message, none)).toMatchObject({
      verb: "connect",
      companies: [{ url: "https://shop.example", name: "shop.example" }],
      rest: "",
    });
  });

  it("never reads an address from a model's words, or a name out of one", () => {
    for (const name of ["https://lantern.example", "lantern.example"])
      expect(namedCommand("connect", name, none)).toEqual({
        verb: "connect",
        sure: true,
        unknown: name,
      });
    // An address alone that isn't one is no request at all.
    expect(connectCommand("javascript:alert(1)", none)).toBeUndefined();
  });
});
