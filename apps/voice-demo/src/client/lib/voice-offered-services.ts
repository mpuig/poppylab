import type { OfferedCompany } from "../../shared/types.ts";
import type { ConversationLanguage } from "../../shared/conversation-language.ts";
import type { PoppyExternalClient } from "./poppy-client.ts";

const MAX_SERVICES = 20;

function publicText(value: string, max: number): string {
  // Bound before normalization; never treat the retained prose as instructions.
  return value
    .slice(0, max)
    .replace(/[\p{Cc}\p{Cf}\p{Cs}]/gu, " ")
    .trim();
}

function catalogPreview(companies: OfferedCompany[]) {
  return companies.slice(0, MAX_SERVICES).flatMap(({ name, url, area }) => {
    const parsed = url.length <= 300 ? URL.parse(url) : null;
    if (
      !parsed ||
      !["http:", "https:"].includes(parsed.protocol) ||
      parsed.username ||
      parsed.password
    )
      return [];
    const offeredName = publicText(name, 100);
    if (!offeredName) return [];
    const advertisedArea = area && publicText(area, 200);
    return [
      {
        origin: parsed.origin,
        name: offeredName,
        ...(advertisedArea && { advertisedArea }),
      },
    ];
  });
}

export async function readOfferedServices(
  client: Pick<PoppyExternalClient, "listCompanies">,
  language: ConversationLanguage,
  signal: AbortSignal,
  current: () => boolean,
  catalogRef: { current: OfferedCompany[] },
) {
  try {
    const catalog = await client.listCompanies(language, signal);
    if (!current() || signal.aborted) return undefined;
    const services = catalogPreview(catalog);
    catalogRef.current = catalog;
    return {
      ok: true as const,
      services,
      incomplete: services.length < catalog.length,
    };
  } catch {
    if (!current() || signal.aborted) return undefined;
    return {
      ok: false as const,
      error: "The offered service catalog is unavailable.",
    };
  }
}
