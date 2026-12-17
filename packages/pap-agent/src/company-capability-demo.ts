import type { Language } from "./language";

const TOPIC_NAMES = {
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
};

const DEMO_TOPICS: Readonly<
  Record<string, readonly (keyof typeof TOPIC_NAMES)[]>
> = {
  juniper: ["order", "delivery", "basket"],
  lantern: ["menu", "order", "delivery"],
  harborline: ["balance", "transaction", "transfer"],
  fernwick: ["bill", "usage", "outage"],
  northwind: ["flight", "trip", "baggage"],
};

/** Localized catalog labels for the explicitly configured demos, not discovery. */
export function demoTopics(
  key: string,
  declared: readonly string[],
  language: Language,
) {
  return (Object.hasOwn(DEMO_TOPICS, key) ? DEMO_TOPICS[key]! : [])
    .filter((topic) => declared.includes(topic))
    .map((topic) => TOPIC_NAMES[topic][language]);
}
