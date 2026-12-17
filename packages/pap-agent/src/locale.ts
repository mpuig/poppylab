/** The longest locale or language hint read from a request. */
export const HINT_LONGEST = 200;

/** A canonical locale tag, independent of the languages with UI translations. */
export function localeHint(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > HINT_LONGEST)
    return undefined;
  try {
    // Device settings sometimes use underscores instead of hyphens.
    return Intl.getCanonicalLocales(value.trim().replaceAll("_", "-"))[0];
  } catch {
    return undefined;
  }
}

/** Prefer the formatting tag; older runs only kept a copy language and hint. */
export function localeOf(run?: {
  locale?: unknown;
  language?: unknown;
  hinted?: unknown;
}) {
  return (
    localeHint(run?.locale) ??
    localeHint(run?.language) ??
    localeHint(run?.hinted)
  );
}

/** Do not let an unsupported tag silently resolve to the machine's locale. */
export function supportsLocale(
  service: { supportedLocalesOf(locale: string): string[] } | undefined,
  locale: string,
) {
  return !!service?.supportedLocalesOf(locale).length;
}
