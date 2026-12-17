import type { OfferedCompany } from "../../shared/types.ts";
import type { ConversationLanguage } from "../../shared/conversation-language.ts";
import type { PoppyExternalClient } from "./poppy-client.ts";
import {
  MAX_OFFERED_SERVICES,
  MAX_OFFERED_SERVICES_PAGE,
  OFFERED_SERVICES_PAGE_SIZE,
} from "../../shared/offered-services.ts";

function publicText(value: string, max: number): string {
  // Bound before normalization; never treat the retained prose as instructions.
  return value
    .slice(0, max)
    .replace(/[\p{Cc}\p{Cf}\p{Cs}]/gu, " ")
    .trim();
}

function catalogPreview(companies: OfferedCompany[]) {
  return companies.flatMap(({ name, url, area }) => {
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
  requestedPage: unknown,
  signal: AbortSignal,
  current: () => boolean,
  catalogRef: { current: OfferedCompany[] },
) {
  const page = requestedPage === undefined ? 1 : requestedPage;
  if (
    typeof page !== "number" ||
    !Number.isInteger(page) ||
    page < 1 ||
    page > MAX_OFFERED_SERVICES_PAGE
  ) {
    return {
      ok: false as const,
      error: `Page must be an integer from 1 to ${MAX_OFFERED_SERVICES_PAGE}.`,
    };
  }

  try {
    const catalog = await client.listCompanies(language, signal);
    if (!current() || signal.aborted) return undefined;
    const start = (page - 1) * OFFERED_SERVICES_PAGE_SIZE;
    const end = Math.min(
      start + OFFERED_SERVICES_PAGE_SIZE,
      MAX_OFFERED_SERVICES,
    );
    const entries = catalog.slice(start, end);
    const services = catalogPreview(entries);
    catalogRef.current = catalog;
    return {
      ok: true as const,
      services,
      page,
      nextPage:
        end < Math.min(catalog.length, MAX_OFFERED_SERVICES) ? page + 1 : null,
      incomplete:
        services.length < entries.length ||
        catalog.length > MAX_OFFERED_SERVICES,
    };
  } catch {
    if (!current() || signal.aborted) return undefined;
    return {
      ok: false as const,
      error: "The offered service catalog is unavailable.",
    };
  }
}
