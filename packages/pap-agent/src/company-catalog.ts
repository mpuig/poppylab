/**
 * The Companies this deployment offers: the ones the User may name before
 * any is connected ("connect with Lantern"), that a request can be routed
 * to before it is connected, and that "which companies can you connect?"
 * lists. The catalog is configuration (`companies` in
 * `configureAgentRuntime`), as the agent's name is: the playground passes
 * the lab's five, an app may pass its own, or none.
 *
 * With none, the agent offers nothing by name: it routes among the
 * connected Companies only, and the User connects a Company by its
 * address. A catalog never makes an address trusted: connecting one of its
 * Companies reads that Company's discovery as connecting any other does
 * (§3), and private-network addresses still need `localOrigins`.
 */
import { isLocalHost } from "@poppy-lab/pap-client";
import { z } from "zod";
import { nameKey, type Nameable } from "./company-names";
import { companyName, originOf } from "./connections";
import { LANGUAGES, type Language } from "./language";
import { activeAgentRuntime } from "./runtime-snapshot";
import type { Connection } from "./runtime";

/** One Company of the catalog, as a channel configures it. */
export type CompanyCatalogEntry = {
  /** The Company's origin (`https://bank.example`), where its discovery is. */
  url: string;
  /** Its name, as the agent says it and the User may type it. */
  name: string;
  /**
   * Plain words for the kind of company it is, in any of the agent's
   * languages: "bank", "banco", "banque". The routing question is told
   * them as the deployment's own description of it (`routing.ts`): no
   * code matches them against the User's words.
   */
  words?: readonly string[] | undefined;
  /**
   * The kinds of task it is for, in English ("balance", "transfer"): the
   * routing question is told them, with its name and kind, before the
   * Company is connected.
   */
  topics?: readonly string[] | undefined;
  /** The kind of task it is for, in each language ("banking", "banco"). */
  area?: Partial<Record<Language, string>> | undefined;
  /**
   * The channel's own key for it ("lantern"), which the playground's
   * demo examples name their Company by. Nothing else reads it.
   */
  key?: string | undefined;
  /**
   * The Company refuses an access token for another account than the one
   * a Session used, with `session_ended` (§5.4 allows it; nothing a
   * Company publishes says so). Only then does the agent send a new
   * sign-in's token into an earlier Session to learn whether it is the
   * same account (`same-account.ts`).
   */
  oneAccountPerSession?: boolean | undefined;
};

/** One Company of the catalog, as the agent reads it. */
export type CatalogCompany = Nameable & {
  /** Plain words for the kind of company it is, for the routing question. */
  words?: readonly string[];
  key?: string;
  topics: readonly string[];
  area: Partial<Record<Language, string>>;
  oneAccountPerSession: boolean;
};

/** At most this many Companies in a catalog. */
export const MAX_CATALOG_COMPANIES = 50;

const text = (max: number) => z.string().trim().min(1).max(max);

const entrySchema = z.strictObject({
  url: z.string().max(2048),
  name: text(120),
  words: z.array(text(60)).max(30).optional(),
  topics: z.array(text(40)).max(40).optional(),
  area: z.partialRecord(z.enum(LANGUAGES), text(60)).optional(),
  key: z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]{0,39}$/)
    .optional(),
  oneAccountPerSession: z.boolean().optional(),
});

const catalogSchema = z.array(entrySchema).max(MAX_CATALOG_COMPANIES);

/** A host on the developer's own machine. */
const onThisMachine = (hostname: string) =>
  hostname === "localhost" ||
  hostname.endsWith(".localhost") ||
  hostname === "127.0.0.1" ||
  hostname === "[::1]";

/**
 * Where a catalog's Company may be: an exact HTTPS origin on a public
 * host, or, outside production and public mode (`local`), a local one
 * too: plain HTTP on this machine (the lab's Companies in development),
 * or HTTPS on this machine or a private network. A loopback, private or
 * link-local address, `localhost`, `*.localhost` and other local names
 * (`isLocalHost`, as discovery refuses them) are refused otherwise.
 */
function placeError(url: string, local: boolean): string | undefined {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return "is not a URL";
  }
  if (parsed.origin !== url)
    return "must be an origin, with no path, query or trailing slash (https://bank.example)";
  if (parsed.protocol === "https:")
    return local || !isLocalHost(parsed.hostname)
      ? undefined
      : "must be on a public host: a local or private-network address is only for development";
  if (local && parsed.protocol === "http:" && onThisMachine(parsed.hostname))
    return undefined;
  return local
    ? "must be an HTTPS origin, or a local one (http://….localhost)"
    : "must be an HTTPS origin";
}

const frozenCopy = (
  entry: z.infer<typeof entrySchema>,
): Readonly<CatalogCompany> =>
  Object.freeze({
    url: entry.url,
    name: entry.name,
    ...(entry.words ? { words: Object.freeze([...entry.words]) } : {}),
    ...(entry.key ? { key: entry.key } : {}),
    topics: Object.freeze([...(entry.topics ?? [])]),
    area: Object.freeze({ ...entry.area }),
    oneAccountPerSession: entry.oneAccountPerSession === true,
  });

/**
 * The catalog a channel configured, checked: each Company at an exact
 * origin (HTTPS on a public host; local ones only when `local` allows
 * them), no origin, name or key twice, and at most `MAX_CATALOG_COMPANIES`. Throws an
 * error that says which entry is wrong and why.
 */
export function checkedCatalog(
  companies: unknown,
  local: boolean,
): readonly CatalogCompany[] {
  const fail = (where: string, why: string): never => {
    throw new Error(`Invalid companies catalog: ${where} ${why}.`);
  };
  const parsed = catalogSchema.safeParse(companies);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    const where = issue.path.length
      ? `companies${issue.path.map((p) => (typeof p === "number" ? `[${p}]` : `.${String(p)}`)).join("")}`
      : "companies";
    fail(where, `is invalid (${issue.message})`);
  }
  const entries = parsed.data!;
  const origins = new Set<string>();
  const names = new Set<string>();
  const keys = new Set<string>();
  entries.forEach((entry, i) => {
    const wrong = placeError(entry.url, local);
    if (wrong) fail(`companies[${i}].url`, wrong);
    if (origins.has(entry.url))
      fail(`companies[${i}].url`, `repeats ${entry.url}`);
    origins.add(entry.url);
    // Two Companies of one name could only be told apart by their
    // addresses: a question between them would show the same name twice.
    const name = nameKey(entry.name);
    if (!name) fail(`companies[${i}].name`, "must contain a letter or number");
    if (names.has(name))
      fail(`companies[${i}].name`, `repeats "${entry.name}"`);
    names.add(name);
    if (entry.key !== undefined) {
      if (keys.has(entry.key))
        fail(`companies[${i}].key`, `repeats "${entry.key}"`);
      keys.add(entry.key);
    }
  });
  return Object.freeze(entries.map(frozenCopy));
}

/**
 * The catalog of the active request, as its channel configured it;
 * empty outside a request or when none was configured.
 */
export function companyCatalog(): readonly CatalogCompany[] {
  return activeAgentRuntime()?.companies ?? [];
}

/** The catalog's Company at this origin, if it lists one. */
export const catalogCompanyAt = (
  url: string,
  catalog: readonly CatalogCompany[] = companyCatalog(),
) => catalog.find((c) => originOf(c) === originOf({ url }));

/** One Company of the catalog, as `GET /api/v1/companies` lists it. */
export type OfferedCompany = { url: string; name: string; area?: string };

/**
 * The active request's catalog as a client app shows it: each Company's
 * origin and name, and the kind of task it is for in `language` when the
 * catalog says it in that language. Nothing else of the configuration.
 */
export const offeredCompanies = (language: Language): OfferedCompany[] =>
  companyCatalog().map((c) => ({
    url: c.url,
    name: c.name,
    ...(c.area[language] ? { area: c.area[language] } : {}),
  }));

/** The channel's keys of the catalog's Companies, for its demo examples. */
export const catalogKeys = (catalog: readonly CatalogCompany[]) =>
  catalog.flatMap((c) => (c.key ? [c.key] : []));

/**
 * A connected Company as the User may name it: by its own name, and when
 * the catalog lists it, by the catalog's name for it too.
 */
export function nameable(
  connection: Pick<Connection, "url" | "company">,
  catalog: readonly Nameable[],
): Nameable {
  const listed = catalog.find((c) => originOf(c) === originOf(connection));
  return {
    url: connection.url,
    name: companyName(connection),
    ...(listed ? { alias: listed.name } : {}),
  };
}
