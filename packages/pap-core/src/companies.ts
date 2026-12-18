/**
 * Single-source-of-truth registry of Poppy Lab's built-in fictional Companies.
 * Local origins (`local.ts`), site/catalog definitions (`lab.ts`), and port
 * allocation all derive from this list.
 */

export interface LabCompanySpec {
  readonly id: string;
  readonly label: string;
  readonly localHost: string;
  readonly localPort: number;
  readonly publicOrigin: string;
  /** Whether the Company advertises RFC 8628 Device Sign-In (§4.3). */
  readonly deviceSignIn: boolean;
  /** Whether keyless demo mode can prepare a scripted change at this Company. */
  readonly keylessDemoChange: boolean;
  /**
   * Plain words for the kind of company it is (English first, then Spanish,
   * Catalan and French). No two Companies share a word.
   */
  readonly words: readonly string[];
  /** English summary of the kinds of task the Company's APIs and tasks publish. */
  readonly topics: readonly string[];
  /** Kind of task in each language Iris speaks. */
  readonly area: Readonly<{ en: string; es: string; ca: string; fr: string }>;
}

/** Local development ports reserved for non-Company lab services. */
export const RESERVED_LOCAL_PORTS = Object.freeze({
  playground: 3000,
  voice: 4600,
  directory: 4700,
} as const);

/** The lab's built-in fictional Companies. */
export const LAB_COMPANIES = Object.freeze([
  {
    id: "juniper",
    label: "Juniper Market",
    localHost: "juniper.localhost",
    localPort: 4100,
    publicOrigin: "https://grocery-demo.poppylab.dev",
    deviceSignIn: true,
    keylessDemoChange: true,
    words: [
      "grocery store",
      "supermarket",
      "supermercado",
      "supermercat",
      "supermarché",
      "épicerie",
    ],
    topics: ["grocery", "basket", "product", "delivery", "slot", "order"],
    area: {
      en: "groceries",
      es: "la compra",
      ca: "la compra",
      fr: "courses",
    },
  },
  {
    id: "lantern",
    label: "Lantern Noodle Bar",
    localHost: "noodles.localhost",
    localPort: 4200,
    publicOrigin: "https://food-demo.poppylab.dev",
    deviceSignIn: true,
    keylessDemoChange: true,
    words: ["restaurant", "noodle bar", "restaurante"],
    topics: ["menu", "dish", "noodle", "delivery", "order", "hour", "opening"],
    area: {
      en: "orders",
      es: "pedidos",
      ca: "comandes",
      fr: "commandes",
    },
  },
  {
    id: "harborline",
    label: "Harborline Bank",
    localHost: "harbor.localhost",
    localPort: 4300,
    publicOrigin: "https://bank-demo.poppylab.dev",
    deviceSignIn: false,
    keylessDemoChange: true,
    words: ["bank", "banco", "banc", "banque"],
    topics: [
      "balance",
      "checking",
      "saving",
      "transfer",
      "card",
      "transaction",
      "spending",
      "budget",
      "recipient",
      "payment",
    ],
    area: {
      en: "banking",
      es: "banco",
      ca: "banc",
      fr: "banque",
    },
  },
  {
    id: "northwind",
    label: "Northwind Air",
    localHost: "northwind.localhost",
    localPort: 4400,
    publicOrigin: "https://airline-demo.poppylab.dev",
    deviceSignIn: true,
    keylessDemoChange: true,
    words: ["airline", "aerolínea", "aerolínia", "compagnie aérienne"],
    topics: ["flight", "baggage", "trip", "seat"],
    area: {
      en: "travel",
      es: "viajes",
      ca: "viatges",
      fr: "voyages",
    },
  },
  {
    id: "fernwick",
    label: "Fernwick Power & Light",
    localHost: "fernwick.localhost",
    localPort: 4500,
    publicOrigin: "https://energy-demo.poppylab.dev",
    deviceSignIn: true,
    keylessDemoChange: false,
    words: [
      "utility",
      "power company",
      "energy company",
      "compañía eléctrica",
      "companyia elèctrica",
      "fournisseur d’électricité",
    ],
    topics: ["bill", "usage", "meter", "electricity", "outage", "payment"],
    area: {
      en: "electricity",
      es: "luz",
      ca: "llum",
      fr: "électricité",
    },
  },
] as const satisfies readonly LabCompanySpec[]);

export type LabCompanyId = (typeof LAB_COMPANIES)[number]["id"];

/** Look up a built-in lab Company by its registry `id`. */
export function companyById(id: string): LabCompanySpec | undefined {
  return LAB_COMPANIES.find((company) => company.id === id);
}

/**
 * Return the lowest available local Company port starting at 4100 in steps
 * of 100, skipping `RESERVED_LOCAL_PORTS` and any ports already used by
 * `companies`.
 */
export function nextFreeCompanyPort(
  companies: readonly Pick<LabCompanySpec, "localPort">[] = LAB_COMPANIES,
): number {
  const taken = new Set<number>([
    ...Object.values(RESERVED_LOCAL_PORTS),
    ...companies.map((company) => company.localPort),
  ]);
  for (let port = 4100; ; port += 100) {
    if (!taken.has(port)) return port;
  }
}
