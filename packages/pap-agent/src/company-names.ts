/**
 * A Company's name in the User's own words, matched exactly: "Lantern",
 * "Lantern Noodle Bar", "Harborline Bank". A Company is matched by its
 * name and by the words its name begins with, as whole words, read
 * without case, Latin accents or punctuation. Nothing else counts: no word for
 * what kind of company it is or what it sells, no article, plural or
 * typo. What a message means beyond a name it holds is the model's to
 * read (`message-reading.ts`, `routing.ts`). A name is only ever matched
 * against the Companies given: nothing here turns words into an address.
 *
 * Plain data and no I/O.
 */

/** A Company that can be named: where it is, and its names. */
export type Nameable = {
  url: string;
  name: string;
  /** Another name it goes by: the catalog's, for one of the catalog's Companies. */
  alias?: string;
};

/** Keep all scripts. Accent folding is for Latin search, not for marks that
 * distinguish names in other scripts (for example は and ば). Use canonical
 * decomposition, not compatibility transliteration, and recompose for search. */
export const plain = (text: string) =>
  text
    .toLowerCase()
    .normalize("NFD")
    .replace(/(\p{Script=Latin})[\u0300-\u036f]+/gu, "$1")
    .normalize("NFC")
    .replace(/&/g, " and ")
    .replace(/[’']/g, "")
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, " ")
    .trim();

/**
 * The same, with an apostrophe as the end of a word: "Lantern's menu"
 * holds the word "lantern". Punctuation only, in any language.
 */
export function nameKey(text: string) {
  const words = plain(text.replace(/[’']/g, " "));
  return /[\p{L}\p{N}]/u.test(words) ? words : "";
}

/** A name that is a host: what a Company not read yet goes by. */
const isHost = (name: string) => /^\S+\.\S+$/.test(name.trim());

/** A Company's names: its own, and the catalog's for it. */
const names = (company: Nameable) =>
  [company.name, company.alias ?? ""].filter((name) => nameKey(name));

/** The same, as they are said in full. */
const wholeNames = (company: Nameable) => names(company).map(nameKey);

/**
 * The ways to say a Company's name: in full, or by the words it begins
 * with ("Lantern", "Lantern Noodle"). A Company that hasn't been read yet
 * goes by its host, and a host is only said in full: the first label of
 * "noodles.localhost" is no name for it.
 */
const nameWays = (company: Nameable) =>
  names(company).flatMap((name) => {
    const whole = nameKey(name);
    if (isHost(name)) return [whole];
    const words = whole.split(" ");
    return words.map((_, i) => words.slice(0, i + 1).join(" "));
  });

/**
 * The Companies these words are the name of, and nothing more than the
 * name: "Lantern" names Lantern Noodle Bar, "Lantern's opening hours"
 * none. A name said in full is that Company alone, though another's name
 * begins with the same words.
 */
export function namedBy<T extends Nameable>(
  text: string,
  companies: readonly T[],
): T[] {
  const words = nameKey(text);
  if (!words) return [];
  const whole = companies.filter((c) => wholeNames(c).includes(words));
  return whole.length
    ? whole
    : companies.filter((c) => nameWays(c).includes(words));
}

/**
 * The Companies these words are the whole name of, and no shorter way of
 * saying it: "Yes Please Pay" is named by those three words, never by "yes".
 */
export function namedFully<T extends Nameable>(
  text: string,
  companies: readonly T[],
): T[] {
  const words = nameKey(text);
  return words ? companies.filter((c) => wholeNames(c).includes(words)) : [];
}

/** Distinguish a complete mention from another Company's shared first
 * word. A full name consumes only its own span, not other mentions. A
 * leading fragment with unmatched words ("Aster 大阪" vs "Aster 東京")
 * cannot by itself justify fallback to the only connected Company. */
export function routingNames<T extends Nameable>(
  text: string,
  companies: readonly T[],
  allowPrefix: (company: T) => boolean = () => true,
) {
  const words = nameKey(text).split(" ");
  const found = new Set<T>();
  let conflict = false;
  const byFirst = new Map<
    string,
    { company: T; parts: string[]; prefix: boolean }[]
  >();
  for (const company of companies)
    for (const name of names(company)) {
      const parts = nameKey(name).split(" ");
      const first = parts[0]!;
      const list = byFirst.get(first) ?? [];
      list.push({
        company,
        parts,
        prefix: allowPrefix(company) && !isHost(name),
      });
      byFirst.set(first, list);
    }
  for (let i = 0; i < words.length; i++) {
    const list = byFirst.get(words[i]!);
    if (!list) continue;
    const full = list.filter(({ parts }) =>
      parts.every((part, j) => words[i + j] === part),
    );
    if (full.length) {
      const length = Math.max(...full.map((m) => m.parts.length));
      const longest = new Set(
        full.filter((m) => m.parts.length === length).map((m) => m.company),
      );
      if (longest.size > 1) conflict = true;
      for (const company of longest) found.add(company);
      i += length - 1;
    } else {
      const prefixes = new Set(
        list.filter((m) => m.prefix).map((m) => m.company),
      );
      // The mention search also splits apostrophes. A fragment found only
      // that way ("Lantern's …") is not a standalone first word.
      const leadingWord =
        i === 0 &&
        words.length > 1 &&
        plain(text).split(" ", 1)[0] === words[0];
      if (leadingWord || prefixes.size > 1) conflict = true;
      for (const company of prefixes) found.add(company);
    }
  }
  return { matches: companies.filter((c) => found.has(c)), conflict };
}

/**
 * Whether a text names a Company, as whole words anywhere in it: "what's
 * new at Lantern", "Lantern's menu". By its name only: a word for its kind
 * ("the bank") or one later word of its name ("noodles", "air") is what a
 * request says about what a Company sells, never its name. `whole`: only
 * its whole names count, for a Company that isn't the catalog's.
 */
export function pointsAt(
  text: string,
  company: Nameable,
  whole = false,
): boolean {
  const words = ` ${nameKey(text)} `;
  return (whole ? wholeNames(company) : nameWays(company)).some((way) =>
    words.includes(` ${way} `),
  );
}
