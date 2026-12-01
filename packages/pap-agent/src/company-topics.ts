/**
 * What Iris says it can help with at a Company, and how it asks between
 * several: output only. Nothing here reads what the User means; which
 * Company a message is for is the routing question's (`routing.ts`).
 *
 * `topicsOf` reads what a connected Company publishes about what it does
 * (how it describes its APIs and its agent, §3.1, §8.1, what each of its
 * permissions covers, the skills it lists, §9.4, and the tools its last
 * turn loaded) only to see whether it names one of Iris's own kinds of
 * task, and says those in Iris's words: never the Company's sentences
 * (§10.1). `areasOf` says the catalog's kind of task for each Company,
 * which is the deployment's configuration.
 *
 * Plain data and no I/O.
 */
import type { Language } from "./language";
import type { Connection } from "./runtime";

/** Lower case, without accents, a word at a time; numbers left out. */
function words(text: string): string[] {
  return text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 2 && !/\d/.test(word));
}

/**
 * A word of a Company's English as the noun Iris names a kind of task by:
 * "menus" is "menu", "deliveries" is "delivery". Only for what a Company
 * publishes, never for the User's words.
 */
function stem(word: string): string {
  if (word.length > 4 && word.endsWith("ies")) return `${word.slice(0, -3)}y`;
  if (/(?:sses|shes|ches|xes)$/.test(word)) return word.slice(0, -2);
  if (word.length > 3 && word.endsWith("s") && !word.endsWith("ss"))
    return word.slice(0, -1);
  return word;
}

/**
 * What a connected Company publishes about what it does, as words. The
 * tasks it says it doesn't offer are left out: they say what it doesn't
 * do.
 */
function publishedWords(connection: Connection): Set<string> {
  const document = connection.company?.document;
  const tasks =
    connection.tasks?.sid === connection.sessionId
      ? (connection.tasks?.value.skills ?? [])
      : [];
  const texts = [
    ...(document?.apis ?? []).map((api) => api.description),
    ...(document?.agent?.protocols ?? []).map((entry) => entry.description),
    ...Object.values(document?.auth?.scopes ?? {}),
    ...tasks.flatMap((skill) => [skill.name, skill.description]),
    ...(connection.offered ?? []).flatMap((tool) => [
      tool.name,
      tool.description,
      ...(tool.values ?? []),
    ]),
  ];
  const out = new Set<string>();
  for (const text of texts) for (const word of words(text)) out.add(stem(word));
  return out;
}

/**
 * Each kind of task Iris names, in each language: the words it says what
 * it can do at a Company with, never the Company's.
 */
const TOPIC_NAMES: Record<string, Record<Language, string>> = {
  menu: { en: "the menu", es: "la carta", ca: "la carta", fr: "la carte" },
  order: {
    en: "orders",
    es: "los pedidos",
    ca: "les comandes",
    fr: "les commandes",
  },
  delivery: {
    en: "deliveries",
    es: "las entregas",
    ca: "els lliuraments",
    fr: "les livraisons",
  },
  basket: {
    en: "your basket",
    es: "la cesta",
    ca: "la cistella",
    fr: "le panier",
  },
  balance: {
    en: "balances",
    es: "los saldos",
    ca: "els saldos",
    fr: "les soldes",
  },
  transaction: {
    en: "transactions",
    es: "los movimientos",
    ca: "els moviments",
    fr: "les opérations",
  },
  transfer: {
    en: "transfers",
    es: "las transferencias",
    ca: "les transferències",
    fr: "les virements",
  },
  bill: {
    en: "bills",
    es: "las facturas",
    ca: "les factures",
    fr: "les factures",
  },
  usage: {
    en: "usage",
    es: "el consumo",
    ca: "el consum",
    fr: "la consommation",
  },
  outage: {
    en: "outages",
    es: "los cortes de suministro",
    ca: "els talls de subministrament",
    fr: "les coupures",
  },
  flight: { en: "flights", es: "los vuelos", ca: "els vols", fr: "les vols" },
  trip: { en: "trips", es: "los viajes", ca: "els viatges", fr: "les voyages" },
  baggage: {
    en: "baggage",
    es: "el equipaje",
    ca: "l'equipatge",
    fr: "les bagages",
  },
  hour: {
    en: "opening hours",
    es: "el horario",
    ca: "l'horari",
    fr: "les horaires",
  },
};

/**
 * What Iris can help with at a connected Company, in the conversation's
 * language and Iris's own words: at most three kinds of task, from what
 * the Company itself publishes (`publishedWords`). Never the Company's own
 * sentences: what they say is read as words to match, and a kind of task
 * it publishes nothing about is never listed.
 */
export function topicsOf(connection: Connection, language: Language): string[] {
  const published = publishedWords(connection);
  return Object.keys(TOPIC_NAMES)
    .filter((topic) => published.has(topic))
    .slice(0, 3)
    .map((topic) => TOPIC_NAMES[topic]![language]);
}

/** A Company that can be asked about by the kind of task it is for. */
type WithArea = { area?: Partial<Record<Language, string>> } | undefined;

/**
 * The kinds of task Iris asks between when a request could be for any of
 * these Companies ("¿Te refieres a pedidos, banco o viajes?"); none when
 * one of them has none, or two the same: their names are asked between.
 */
export function areasOf(
  companies: readonly WithArea[],
  language: Language,
): string[] | undefined {
  const areas = companies.map((company) => company?.area?.[language]);
  return areas.every((a): a is string => !!a) &&
    new Set(areas).size === areas.length
    ? areas
    : undefined;
}
