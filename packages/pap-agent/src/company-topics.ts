/**
 * What a message is about, matched against what each connected Company
 * publishes about what it does: how it describes its APIs and its agent
 * (§3.1, §8.1), what each of its permissions covers, the skills it lists
 * (§9.4), and the tools its last turn loaded, with the values they take
 * ("pork-gyoza"). "What is the menu today?" is about Lantern Noodle Bar's
 * menu, "¿cuál es mi saldo?" about Harborline Bank's balances.
 *
 * A word counts for a Company only when no other Company of the
 * conversation uses it too: words they all use ("account", "read") say
 * nothing about which one is meant. The User's words in Spanish, Catalan
 * and French are read in English too, by a short fixed list of the words
 * people use for the lab's kinds of tasks, since the Companies describe
 * themselves in English.
 *
 * Only ever a choice among the connected Companies given: nothing here
 * turns words into an address. What a Company says about itself is Company
 * content, read here as words to compare and nothing else (§10.1).
 *
 * Plain data and no I/O.
 */
import { holds, plain, singular } from "./company-names";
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

/** "dishes" and "dish", "deliveries" and "delivery", read as one word. */
const stem = singular;

const list = (text: string) => text.trim().split(/\s+/);

/**
 * Words that say nothing about which Company a request is for: the
 * common words of English, what any request asks (read, change, send)
 * and the words of the protocol itself.
 */
const GENERIC = new Set(
  list(`
    the and for with from that this these those what whats which who whom
    how when where why there here your you yours our ours their them they
    its into onto over under about after before also just only than
    then too very can could would should will shall may might must does did
    done doing have has had having are was were been being not nor any all
    some each every one two other another same more most less least much
    many such own today tomorrow yesterday now please thanks thank hello
    yes yeah okay sure want need like let get got give show tell see look
    read list find know check help ask make made set put take send sent
    use used using add adding remove removing move moving change changes
    changing update updating cancel keep open close start stop try again
    first last next new old current latest public private fictional
    simulated real exact only data api apis tool tools mcp operation
    operations request requests structured agent agents automated personal
    customer customers user users company companies account accounts sign
    signed approve approval approves approved propose proposal proposes
    include includes doesn cant won undone cost costs price prices total
    totals item items thing things way part parts kind status detail
    details info information summary view shape support supported
    supports handle handles answer answers ids permission permissions
    scope scopes browser website site page web own nothing anything
    something everything url uri http https json cent cents usd
  `).map(stem),
);

/**
 * The words people use with the lab's Companies in Spanish, Catalan and
 * French, each with the English word a Company describes the same thing
 * by. A word that means two things is read as both ("carte").
 */
const ENGLISH: Record<string, readonly string[]> = Object.fromEntries(
  (
    [
      ["menu", "carta carte menus"],
      ["dish", "plato platos plat plats platillo platillos"],
      ["noodle", "fideo fideos fideu fideus nouille nouilles"],
      [
        "delivery",
        "entrega entregas reparto envio lliurament lliuraments livraison livraisons domicilio",
      ],
      ["slot", "franja franjas creneau creneaux"],
      ["hour", "horario horarios horari horaris horaire horaires"],
      ["opening", "apertura obertura ouverture"],
      ["order", "pedido pedidos comanda comandes commande commandes encargo"],
      [
        "refund",
        "reembolso reembolsar devolucion reemborsament reemborsar devolucio remboursement rembourser",
      ],
      ["missing", "falta faltaba faltan faltava faltaven manque manquait"],
      ["balance", "saldo saldos solde soldes"],
      [
        "transfer",
        "transferencia transferencias transferir transfiere transfereix traspaso traspas traspassar virement virements virer",
      ],
      ["checking", "corriente corrent"],
      ["saving", "ahorro ahorros estalvi estalvis epargne"],
      ["card", "tarjeta tarjetas targeta targetes carte cartes"],
      [
        "transaction",
        "movimiento movimientos moviment moviments transaccion transacciones transaccio transaccions",
      ],
      ["spending", "gasto gastos despesa despeses depense depenses"],
      ["budget", "presupuesto presupuestos pressupost pressupostos"],
      [
        "payment",
        "pago pagos pagar pague pagues pagament pagaments paiement paiements payer",
      ],
      [
        "recipient",
        "destinatario destinatarios destinatari destinataris beneficiario beneficiari beneficiaire",
      ],
      ["bill", "factura facturas factures facture"],
      ["flight", "vuelo vuelos vol vols"],
      ["baggage", "equipaje equipatge bagage bagages maleta maletas"],
      ["trip", "viaje viajes viatge viatges voyage voyages"],
      ["seat", "asiento asientos seient seients siege sieges"],
      ["usage", "consumo consum consommation"],
      ["meter", "contador comptador compteur"],
      ["electricity", "electricidad electricitat electricite luz llum"],
      ["outage", "apagon apagada panne coupure"],
      ["basket", "cesta carrito cistella panier"],
      ["product", "producto productos producte productes produit produits"],
      ["grocery", "compra compras courses epicerie"],
      // English verbs, said of what a Company names by a noun.
      ["delivery", "deliver delivered delivering"],
      ["payment", "pay paid paying"],
      ["spending", "spend spent"],
      ["flight", "fly flying flew"],
    ] as const
  ).flatMap(([english, said]) =>
    list(said).map((word) => [word, [english]] as const),
  ),
);
// "carte" is both a menu and a card.
ENGLISH.carte = ["menu", "card"];
ENGLISH.cartes = ["menu", "card"];

/** The words of a message, each as a Company would say it in English. */
function said(message: string): Set<string> {
  const out = new Set<string>();
  for (const word of words(message)) {
    for (const english of ENGLISH[word] ?? ENGLISH[stem(word)] ?? [stem(word)])
      if (!GENERIC.has(english)) out.add(english);
  }
  return out;
}

/**
 * What a connected Company publishes about what it does, as words. The
 * tasks it says it doesn't offer are left out: they say what it doesn't
 * do.
 */
export function publishedWords(connection: Connection): Set<string> {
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
  for (const text of texts)
    for (const word of words(text)) {
      const stemmed = stem(word);
      if (!GENERIC.has(stemmed)) out.add(stemmed);
    }
  return out;
}

/**
 * For each Company, in the order given, how many of the message's words
 * it publishes (`any`), and how many of those it alone of them does
 * (`alone`). "When can you deliver?" fits a shop and a restaurant that
 * both deliver, and neither alone.
 */
export function topicFit(
  message: string,
  connections: readonly Connection[],
): { any: number[]; alone: number[] } {
  const asked = [...said(message)];
  const published = connections.map(publishedWords);
  return {
    any: published.map((own) => asked.filter((word) => own.has(word)).length),
    alone: published.map(
      (own, i) =>
        asked.filter(
          (word) =>
            own.has(word) &&
            published.every((other, j) => j === i || !other.has(word)),
        ).length,
    ),
  };
}

/** Iris's own words for kinds of task: what a person's words are read as. */
const VOCABULARY = new Set(Object.values(ENGLISH).flat());

/**
 * The connected Companies other than `at`, the one chosen, that only they
 * publish a kind of task the message names, in Iris's own vocabulary
 * (`vocabulary`, the catalog's topics, and the words above): "and is my
 * balance enough?" is the bank's. A word with several senses counts for
 * the chosen Company's sense when it has one ("la carte" at a restaurant
 * is its menu, not a bank card). A Company's description is read only to
 * see whether it publishes a word, never for words of its own: listing
 * "specials, dinner, table" makes no request about it. For Iris to ask
 * about, never to add a Company to a turn (§10.1).
 */
export function alsoFit(
  message: string,
  connections: readonly Connection[],
  at: Connection,
  vocabulary: Iterable<string> = [],
): Connection[] {
  const known = new Set([...VOCABULARY, ...vocabulary]);
  const published = connections.map(publishedWords);
  const chosen = connections.indexOf(at);
  const hits = new Set<number>();
  for (const word of words(message)) {
    const senses = (
      ENGLISH[word] ??
      ENGLISH[stem(word)] ?? [stem(word)]
    ).filter((sense) => known.has(sense) && !GENERIC.has(sense));
    if (senses.some((sense) => published[chosen]?.has(sense))) continue;
    for (const sense of senses) {
      const owners = published.flatMap((own, j) => (own.has(sense) ? [j] : []));
      if (owners.length === 1 && owners[0] !== chosen) hits.add(owners[0]!);
    }
  }
  return connections.filter((_, j) => hits.has(j));
}

/**
 * The one catalog Company a message is about, of those given, by the kinds of
 * task only it publishes (`topics`, in the catalog): "mueve la
 * compra al sábado" is Juniper Market's. None when no word fits, or when
 * two fit as well as each other. Only the catalog's: no other Company is ever
 * guessed, and the caller only asks before connecting it.
 */
export function catalogTopicFit<T extends { topics: readonly string[] }>(
  message: string,
  catalog: readonly T[],
): T | undefined {
  const asked = [...said(message)];
  const topics = catalog.map((c) => new Set(c.topics));
  const alone = topics.map(
    (own, i) =>
      asked.filter(
        (word) =>
          own.has(word) &&
          topics.every((other, j) => j === i || !other.has(word)),
      ).length,
  );
  const best = Math.max(0, ...alone);
  const fitting = catalog.filter((_, i) => alone[i] === best);
  return best > 0 && fitting.length === 1 ? fitting[0] : undefined;
}

/**
 * Each kind of task of the list above, as Iris names it in each language:
 * the words it says what it can do at a Company with, never the Company's.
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
 * The one of these Companies a short answer names by the kind of task Iris
 * asked it by ("banco", "the travel one"), in any of the languages: its
 * index, or -1 when it names none or several.
 */
export function answeredByArea(
  text: string,
  companies: readonly WithArea[],
): number {
  if (plain(text).split(" ").length > 6) return -1;
  const hits = companies.flatMap((company, i) =>
    company?.area &&
    Object.values(company.area).some((area) => !!area && holds(text, area))
      ? [i]
      : [],
  );
  return hits.length === 1 ? hits[0]! : -1;
}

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
