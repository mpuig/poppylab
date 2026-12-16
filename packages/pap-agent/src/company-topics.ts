/** Presentation only: a published name is not a permission or a routing rule. */
import { demoTopics } from "./company-capability-demo";
import type { CatalogCompany } from "./company-catalog";
import { listIn, quoteIn, type Language } from "./language";
type Declaration = Pick<CatalogCompany, "key" | "topics">;

const TOPIC_LIMIT = 3;
const SCAN_LIMIT = 24;

/** Keep a label one short line; quote service-supplied text at the output seam. */
function labelOf(value: string) {
  const label = value.trim();
  return /^[\p{L}\p{M}\p{N} ._:\-’'()]{1,60}$/u.test(label) &&
    /[\p{L}\p{N}]/u.test(label)
    ? label
    : undefined;
}

export function topicsOf(language: Language, catalog?: Declaration): string[] {
  const declared = catalog?.topics ?? [];
  const demo = catalog?.key ? demoTopics(catalog.key, declared, language) : [];
  if (demo.length) return demo;
  // Connection notices precede session tools. Never fetch or infer labels.
  const labels = declared.slice(0, SCAN_LIMIT);
  const seen = new Set<string>();
  return labels
    .flatMap((value) => {
      const label = labelOf(value);
      if (!label) return [];
      const key = label.normalize("NFC").toLowerCase();
      if (seen.has(key)) return [];
      seen.add(key);
      return [quoteIn(language, label)];
    })
    .slice(0, TOPIC_LIMIT);
}

/** Announce declarations, not access. Without names, the connect reply invites a request. */
export function capabilityNotice(
  name: string,
  language: Language,
  catalog?: Declaration,
) {
  const topics = topicsOf(language, catalog);
  if (!topics.length) return undefined;
  const list = listIn(language, topics);
  return {
    en: `Listed for ${name}: ${list}.`,
    es: `Funciones indicadas para ${name}: ${list}.`,
    ca: `Funcions indicades per a ${name}: ${list}.`,
    fr: `Fonctions indiquées pour ${name} : ${list}.`,
  }[language];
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
  const areas = companies.map((company) =>
    labelOf(company?.area?.[language] ?? ""),
  );
  return areas.every((a): a is string => !!a) &&
    new Set(areas.map((a) => a.normalize("NFC").toLowerCase())).size ===
      areas.length
    ? areas
    : undefined;
}
